import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { assertAllowedTarballFiles, parsePackManifest } from '../check-share-packages.mjs'
import { assertFreePort, repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'

const [playwright, chromium, outputArgument] = process.argv.slice(2)
if (!playwright || !chromium || !outputArgument) throw new Error('Provide Playwright, Chromium, and a task evidence directory.')
const output = resolve(outputArgument)
if (!output.startsWith('/private/tmp/hli-rf13-')) throw new Error('Use a task-scoped evidence directory.')
const root = `/private/tmp/hli-rf13-viewer-${randomUUID()}`
let server
let exited
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
try {
  await mkdir(root, { mode: 0o700 })
  await mkdir(output, { recursive: true, mode: 0o700 })
  const pack = parsePackManifest(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', root],
    join(repositoryRoot, 'packages/viewer-react')), '@homelab-inventory/viewer-react')
  assertAllowedTarballFiles(pack.name, pack.files.map(file => file.path))
  const tarball = join(root, pack.filename)
  const sha256 = createHash('sha256').update(await readFile(tarball)).digest('hex')
  await cp(join(repositoryRoot, 'test/react-flow-migration/viewer-consumer'), root, { recursive: true })
  const fixtureHashes = {}
  for (const name of ['manifest-v1.json', 'systems-v1.json', 'canvas-v1.json']) {
    const source = join(repositoryRoot, 'docs/handoffs/lab-gd-contract-v1/fixtures', name)
    await cp(source, join(root, name))
    const bytes = await readFile(source)
    assert.deepEqual(await readFile(join(root, name)), bytes)
    fixtureHashes[name] = createHash('sha256').update(bytes).digest('hex')
  }
  const installed = async name => JSON.parse(await readFile(join(repositoryRoot, 'node_modules', name, 'package.json'), 'utf8')).version
  const dependencies = { '@homelab-inventory/viewer-react': `file:./${pack.filename}`,
    '@homelab-inventory/viewer-model': '0.1.1', react: await installed('react'), 'react-dom': await installed('react-dom'),
    vite: await installed('vite'), typescript: await installed('typescript'),
    'typescript-labgd': 'npm:typescript@5.9.2',
    '@types/react': await installed('@types/react'), '@types/react-dom': await installed('@types/react-dom') }
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'synthetic-viewer-consumer', private: true, type: 'module', dependencies }))
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', join(root, 'npm-cache')])
  const tree = JSON.parse(run('npm', ['ls', '@xyflow/react', 'react', 'react-dom', '@homelab-inventory/viewer-model', '--json']))
  const viewer = JSON.parse(await readFile(join(root, 'node_modules/@homelab-inventory/viewer-react/package.json'), 'utf8'))
  assert.equal(viewer.version, '0.2.1')
  assert.equal(viewer.dependencies['@xyflow/react'], '13.1.0')
  const flow = JSON.parse(await readFile(join(root, 'node_modules/@xyflow/react/package.json'), 'utf8'))
  assert.equal(flow.version, viewer.dependencies['@xyflow/react'])
  assert.equal(flow.version, await installed('@xyflow/react'))
  const model = JSON.parse(await readFile(join(root, 'node_modules/@homelab-inventory/viewer-model/package.json'), 'utf8'))
  assert.equal(model.version, '0.1.1')
  const rootRequire = createRequire(join(root, 'package.json'))
  const viewerRequire = createRequire(join(root, 'node_modules/@homelab-inventory/viewer-react/package.json'))
  const flowRequire = createRequire(join(root, 'node_modules/@xyflow/react/package.json'))
  for (const name of ['@xyflow/react', 'react', 'react-dom', '@homelab-inventory/viewer-model']) {
    assert.equal(viewerRequire.resolve(name), rootRequire.resolve(name), `${name} must have one resolved consumer copy.`)
  }
  for (const name of ['react', 'react-dom']) {
    assert.equal(flowRequire.resolve(name), rootRequire.resolve(name))
  }
  const strictTypeScriptVersions = {}
  for (const compiler of ['typescript', 'typescript-labgd']) {
    const version = JSON.parse(await readFile(join(root, 'node_modules', compiler, 'package.json'), 'utf8')).version
    run(process.execPath, [join(root, 'node_modules', compiler, 'bin/tsc'), '--project', 'tsconfig.json'])
    strictTypeScriptVersions[compiler] = version
  }
  run(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'])
  await assertFreePort(8893)
  server = spawn('/usr/bin/sandbox-exec', ['-p', SANDBOX_POLICY, process.execPath,
    join(repositoryRoot, 'scripts/react-flow-migration/viewer-serve.mjs'), root], { stdio: ['ignore', 'pipe', 'pipe'] })
  let diagnostics = ''
  server.stdout.on('data', data => { diagnostics = (diagnostics + data).slice(-4000) })
  server.stderr.on('data', data => { diagnostics = (diagnostics + data).slice(-4000) })
  exited = new Promise(done => { server.once('exit', done); server.once('error', done) })
  let ready = false
  for (let i = 0; i < 80; i++) {
    try { ready = (await fetch('http://127.0.0.1:8893', { signal: AbortSignal.timeout(500) })).ok } catch { /* Loopback readiness only. */ }
    if (ready) break
    if (server.exitCode !== null) throw new Error(diagnostics)
    await new Promise(done => setTimeout(done, 100))
  }
  assert.ok(ready, diagnostics || 'Standalone viewer did not start.')
  await new Promise((yes, no) => {
    const child = spawn(process.execPath, [join(repositoryRoot, 'scripts/react-flow-migration/viewer-check.mjs'),
      resolve(playwright), chromium, output], { stdio: 'inherit' })
    child.once('error', no)
    child.once('exit', code => code === 0 ? yes() : no(new Error(`Viewer browser failed (${code}).`)))
  })
  await writeFile(join(output, 'package.json'), JSON.stringify({ sha256, fixtureHashes, strictPublishedTypes: true, strictTypeScriptVersions,
    files: pack.files.map(file => file.path), tree }, null, 2))
  console.log(JSON.stringify({ sha256, files: pack.files.length, flow: flow.version, packageVersion: viewer.version }))
} finally {
  if (server) {
    server.kill('SIGTERM')
    const timer = setTimeout(() => server.kill('SIGKILL'), 3000)
    await exited
    clearTimeout(timer)
  }
  await rm(root, { recursive: true, force: true })
}
