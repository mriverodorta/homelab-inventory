import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const VERSION = '1.24.0'
// Published docker/scout-cli release archive digests, reviewed independently of the download.
const ARCHIVES = Object.freeze({
  x64: ['amd64', 'f4e2814bd61040365153d5b964b144cb2dc6ee536a68b5bac4cadf00fc0ec34b'],
  arm64: ['arm64', '8b21594c72d4d9403a82a49e9dbdfc04c27c6a21933906f1eefbb0beabe22d58'],
})
const MAX_ATTEMPTS = 5

export function scoutAsset(architecture = process.arch) {
  const entry = ARCHIVES[architecture]
  if (!entry) throw new Error('Unsupported Scout runner architecture.')
  return {
    url: `https://github.com/docker/scout-cli/releases/download/v${VERSION}/docker-scout_${VERSION}_linux_${entry[0]}.tar.gz`,
    sha256: entry[1],
  }
}

export function scoutArguments(imageRef, platform) {
  if (!/^(?:docker\.io\/)?mriverodorta\/homelab-inventory@sha256:[a-f0-9]{64}$/.test(imageRef)
    || !['linux/amd64', 'linux/arm64'].includes(platform)) {
    throw new Error('Scout requires an immutable Homelab Inventory image and supported platform.')
  }
  return ['cves', '--exit-code', '--only-severity', 'critical,high,medium,low,unspecified',
    '--platform', platform, `registry://${imageRef}`]
}

async function readArchive(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new RangeError('Scout archive exceeds the download size limit.')
  }
  if (!response.body) throw new Error('Scout download has no body.')
  const chunks = []
  let size = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new RangeError('Scout archive exceeds the download size limit.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

export async function downloadScout(asset, {
  fetchImpl = fetch, sleep: wait = sleep, log = console.log, maxBytes = 200 * 1024 * 1024,
} = {}) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // A fresh public release URL avoids reusing an expired signed CDN redirect.
    const url = new URL(asset.url)
    url.searchParams.set('download_attempt', randomUUID())
    let bytes
    let status
    try {
      const response = await fetchImpl(url.href, { signal: AbortSignal.timeout(60_000), cache: 'no-store' })
      status = response.status
      if (response.ok) bytes = await readArchive(response, maxBytes)
      else await response.body?.cancel()
    } catch (error) {
      if (error instanceof RangeError) throw error
      // Do not log response bodies, redirect URLs, or raw transport errors.
      status = null
    }
    if (bytes) {
      if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
        throw new Error('Scout archive checksum verification failed.')
      }
      return bytes
    }
    if (status !== null && ![403, 408, 429].includes(status) && !(status >= 500 && status <= 599)) {
      throw new Error(`Scout archive download failed: HTTP ${status}.`)
    }
    if (attempt === MAX_ATTEMPTS) throw new Error(`Scout archive download failed after ${MAX_ATTEMPTS} attempts.`)
    const delay = 1000 * 2 ** (attempt - 1)
    log(`Scout download attempt ${attempt} failed (${status === null ? 'transport' : `HTTP ${status}`}); retrying in ${delay}ms.`)
    await wait(delay)
  }
}

function runCommand(command, args, { env = process.env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] })
    child.on('error', () => reject(new Error('Scout monitor command could not start.')))
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Scout monitor command failed with exit code ${code}.`))
    })
    if (input) {
      child.stdin.on('error', () => reject(new Error('Scout monitor credential input failed.')))
      child.stdin.end(input)
    }
  })
}

export async function runScoutMonitor({
  imageRef, platform, user, token, architecture = process.arch,
  tempRoot = os.tmpdir(), download = downloadScout, run = runCommand,
}) {
  const args = scoutArguments(imageRef, platform)
  if (!user || !token) throw new Error('Docker Hub credentials are required for Scout monitoring.')
  const asset = scoutAsset(architecture)
  const directory = await mkdtemp(path.join(tempRoot, 'hli-scout-monitor-'))
  try {
    const archive = path.join(directory, 'scout.tar.gz')
    await writeFile(archive, await download(asset), { mode: 0o600 })
    const dockerConfig = path.join(directory, 'docker')
    await mkdir(dockerConfig, { mode: 0o700 })
    const env = { ...process.env, DOCKER_CONFIG: dockerConfig, DOCKER_SCOUT_CACHE_DIR: path.join(directory, 'cache') }
    delete env.SCOUT_DOCKERHUB_TOKEN
    delete env.SCOUT_DOCKERHUB_USER
    await run('tar', ['-xzf', archive, '-C', directory, 'docker-scout'], { env })
    await run('docker', ['login', '--username', user, '--password-stdin'], { env, input: `${token}\n` })
    // Scan once: findings, authentication errors, and scanner failures must fail the job.
    await run(path.join(directory, 'docker-scout'), args, { env })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.platform !== 'linux') throw new Error('The scheduled Scout monitor requires a Linux runner.')
    await runScoutMonitor({
      imageRef: process.env.SCOUT_IMAGE_REF, platform: process.env.SCOUT_PLATFORM,
      user: process.env.SCOUT_DOCKERHUB_USER, token: process.env.SCOUT_DOCKERHUB_TOKEN,
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
