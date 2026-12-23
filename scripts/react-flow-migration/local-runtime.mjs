import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { access, mkdir, readFile, readdir, realpath, lstat } from 'node:fs/promises'
import { basename, dirname, resolve, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ISOLATED_RUNTIME_ENVIRONMENT, EXTERNAL_IDENTITY_PATHS } from '../../server/external-access-policy.mjs'

export const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url))
// /tmp resolves to /private/tmp on macOS and /tmp on Linux CI.
export const taskParent = realpathSync('/tmp')
// No DNS or outbound traffic is allowed. Literal loopback traffic is the only exception.
export const SANDBOX_POLICY = '(version 1)(allow default)(deny network-outbound)(deny network-inbound)(allow network-outbound (remote ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(allow network-inbound (local unix-socket))'

export function assertLoopbackOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) throw new Error('A literal loopback HTTP origin is required.')
  return url.origin
}

export function runtimeEnvironment(dataDir, port, inherited = process.env) {
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local runtime port.')
  return { ...inherited, ...ISOLATED_RUNTIME_ENVIRONMENT, NODE_ENV: 'production', DATA_DIR: dataDir, PORT: String(port) }
}

export function sandboxCommand(command, env, platform = process.platform) {
  if (platform !== 'darwin') throw new Error('This runner requires the macOS network sandbox.')
  for (const [key, value] of Object.entries(ISOLATED_RUNTIME_ENVIRONMENT)) {
    if (env[key] !== value) throw new Error(`Missing isolation flag: ${key}`)
  }
  return ['/usr/bin/sandbox-exec', '-p', SANDBOX_POLICY, ...command]
}

export async function assertNoIdentities(dataDir) {
  for (const path of EXTERNAL_IDENTITY_PATHS) {
    try { await access(join(dataDir, relative('/data', path))) } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    throw new Error('An external identity was created in the isolated runtime.')
  }
}

function assertTaskRoot(root) {
  const absolute = resolve(root)
  if (absolute !== root || dirname(absolute) !== taskParent || !basename(absolute).startsWith('hli-rf13-')) {
    throw new Error(`Use a new ${taskParent}/hli-rf13-* task directory.`)
  }
}

export async function reserveTaskRoot(root) {
  assertTaskRoot(root)
  await mkdir(root, { mode: 0o700 })
  return root
}

export async function assertFreePort(port) {
  const server = createServer()
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes) })
  await new Promise((yes, no) => server.close(error => error ? no(error) : yes()))
}

export async function startLocalRuntime({ root, port, bun = process.execPath }) {
  assertTaskRoot(root)
  const env = runtimeEnvironment(join(root, 'data'), port)
  const receipt = JSON.parse(await readFile(join(root, 'fixture-receipt.json'), 'utf8'))
  if (receipt.kind !== 'synthetic-react-flow-migration' || receipt.dataDir !== env.DATA_DIR) throw new Error('Missing synthetic fixture receipt.')
  if ((await lstat(root)).isSymbolicLink()) throw new Error('Task root cannot be a symbolic link.')
  if (await realpath(env.DATA_DIR) !== env.DATA_DIR) throw new Error('Task data cannot contain symbolic links.')
  await assertNoIdentities(env.DATA_DIR)
  await assertFreePort(port)
  const command = sandboxCommand([bun, '--preload', join(repositoryRoot, 'scripts/react-flow-migration/network-guard.mjs'), 'server/index.mjs'], env)
  let output = ''
  const child = spawn(command[0], command.slice(1), { cwd: repositoryRoot, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = new Promise(resolveExit => {
    child.once('error', error => resolveExit({ error }))
    child.once('exit', code => resolveExit({ code }))
  })
  child.stdout.on('data', data => { output = (output + data).slice(-20_000) })
  child.stderr.on('data', data => { output = (output + data).slice(-20_000) })
  const origin = assertLoopbackOrigin(`http://127.0.0.1:${port}`)
  async function stop() {
    if (child.exitCode === null) child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(timeout)
    await assertNoIdentities(env.DATA_DIR)
    const files = await readdir(root)
    if (files.includes('network-denials.jsonl')) throw new Error('Runtime attempted a forbidden network request.')
  }
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null) throw new Error(`Isolated app exited: ${output}`)
      try {
        const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })
        const health = await response.json()
        if (response.ok && health.ok && health.mode === 'staging') return { origin, dataDir: env.DATA_DIR, stop, diagnostics: () => output }
      } catch { /* Readiness is polled only by this task-scoped test runner. */ }
      await new Promise(done => setTimeout(done, 250))
    }
    throw new Error(`Isolated app did not become ready: ${output}`)
  } catch (error) {
    await stop()
    throw error
  }
}
