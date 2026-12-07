import { createHash, randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { arch, cpus, platform, release } from 'node:os'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { seedFixture } from './seed'
import { assertNoIdentities, repositoryRoot, startLocalRuntime } from './local-runtime.mjs'

const { values } = parseArgs({ options: {
  output: { type: 'string' }, 'playwright-module': { type: 'string' }, chromium: { type: 'string' },
  label: { type: 'string', default: 'v12' }, scale: { type: 'string' }, viewport: { type: 'string' },
  port: { type: 'string', default: '8892' },
} })
if (!values.output || !values['playwright-module'] || !values.chromium || !['v12', 'v13'].includes(values.label!)) throw new Error('Provide output, tools, and a valid label.')
const output = resolve(values.output)
await mkdir(output, { mode: 0o700 })
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const applicationCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8' }).trim()
const lockfileHash = hash(await readFile(join(repositoryRoot, 'bun.lock')))
const harnessFiles = ['browser.mjs', 'browser-scenarios.mjs', 'local-runtime.mjs', 'network-guard.mjs', 'seed.ts', 'baseline.ts', 'chromium-loopback.sh']
const harnessHash = hash((await Promise.all(harnessFiles.map(file => readFile(join(repositoryRoot, 'scripts/react-flow-migration', file), 'utf8')))).join('\n'))
const machine = `${platform()} ${release()} ${arch()} ${cpus()[0].model}`
const scales = ['large', 'medium', 'small'] as const
const viewports = [{ width: 390, height: 844 }, { width: 1440, height: 900 }]
if (values.scale && !scales.includes(values.scale as typeof scales[number])) throw new Error('Invalid scale.')
if (values.viewport && !['desktop', 'mobile'].includes(values.viewport)) throw new Error('Invalid viewport.')
for (const scale of scales.filter(scale => !values.scale || values.scale === scale)) {
  for (const viewport of viewports.filter(viewport => !values.viewport || values.viewport === (viewport.width < 500 ? 'mobile' : 'desktop'))) {
    const runs = []
    let fixtureHash = ''
    for (let index = 0; index < 5; index++) {
      const root = `/private/tmp/hli-rf13-run-${randomUUID()}`
      let runtime
      const started = performance.now()
      try {
        const fixture = await seedFixture(root, scale)
        fixtureHash = fixture.fixtureHash
        runtime = await startLocalRuntime({ root, port: Number(values.port) })
        const runPath = join(root, 'run.json')
        const screenshotPath = join(output, `${scale}-${viewport.width}-${index + 1}.png`)
        const args = [
          'scripts/react-flow-migration/browser.mjs', '--origin', runtime.origin,
          '--fixture', join(root, 'fixture-receipt.json'), '--output', runPath,
          '--width', String(viewport.width), '--height', String(viewport.height),
          '--playwright-module', values['playwright-module']!, '--chromium', values.chromium!,
          ...(index === 0 ? ['--screenshot', screenshotPath] : []),
        ]
        await new Promise<void>((yes, no) => {
          const child = spawn('node', args, { cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe'] })
          let error = ''
          child.stderr.on('data', bytes => { error = (error + bytes).slice(-8000) })
          child.stdout.resume()
          child.once('error', no)
          child.once('exit', code => code === 0 ? yes() : no(new Error(`Browser failed (${code}): ${error}`)))
        })
        runs.push(JSON.parse(await readFile(runPath, 'utf8')))
        await assertNoIdentities(runtime.dataDir)
        console.log(JSON.stringify({ scale, viewport: viewport.width, run: index + 1, elapsedSeconds: Math.round((performance.now() - started) / 1000), heap: runs.at(-1).settledHeapBytes }))
      } catch (error) {
        console.error(runtime?.diagnostics())
        throw error
      } finally {
        try { await runtime?.stop() } finally { await rm(root, { recursive: true, force: true }) }
      }
    }
    const report = {
      schemaVersion: 1, label: values.label, applicationCommit, harnessCommit: null, harnessHash, lockfileHash,
      fixtureHash, machine, viewport, scale, browserVersion: runs[0].browserVersion, playwrightVersion: runs[0].playwrightVersion,
      runtime: 'macOS sandboxed production build, standard staging policy, synthetic SQLite',
      identityFileCount: 0, blockedRequestCount: runs.reduce((n, r) => n + r.blockedRequestCount, 0),
      functionalPassed: runs.every(r => r.functionalPassed), runs,
    }
    await writeFile(join(output, `${scale}-${viewport.width}.json`), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
}
