import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Database } from 'bun:sqlite'
import { seedFixture } from './seed'
import { repositoryRoot, startLocalRuntime } from './local-runtime.mjs'

const [playwright, chromium, destination] = process.argv.slice(2)
if (!playwright || !chromium || !destination) throw new Error('Provide browser tools and a task evidence directory.')
const output = resolve(destination)
if (resolve(output, '..') !== '/private/tmp' || !output.split('/').at(-1)!.startsWith('hli-rf13-')) {
  throw new Error('Use a task-scoped temporary evidence directory.')
}
await mkdir(output, { recursive: true, mode: 0o700 })
const root = `/private/tmp/hli-rf13-restart-${randomUUID()}`
let runtime
const reports = []
const caches = []
try {
  const fixture = await seedFixture(root, 'interaction')
  for (const phase of ['before', 'after']) {
    runtime = await startLocalRuntime({ root, port: 8892 })
    if (phase === 'before') {
      const response = await fetch(`${runtime.origin}/api/projects/${fixture.projectId}/workspaces/${fixture.canvases[0].id}/configuration`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewport: { x: 48, y: -24, zoom: 0.65 } }),
      })
      assert.equal(response.ok, true)
    }
    const file = join(root, `${phase}.json`)
    await new Promise<void>((yes, no) => {
      const child = spawn('node', [join(repositoryRoot, 'scripts/react-flow-migration/restart-check.mjs'),
        runtime.origin, join(root, 'fixture-receipt.json'), resolve(playwright), chromium, file],
      { cwd: repositoryRoot, stdio: 'inherit' })
      child.once('error', no)
      child.once('exit', code => code === 0 ? yes() : no(new Error(`Restart browser failed (${code}).`)))
    })
    reports.push(JSON.parse(await readFile(file, 'utf8')))
    await runtime.stop()
    runtime = undefined
    const db = new Database(join(root, 'data/databases/homelab-inventory.sqlite'), { readonly: true })
    try {
      caches.push(db.query('SELECT * FROM workspace_route_cache ORDER BY workspace_id, connection_id').all())
      assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), [])
    } finally { db.close() }
  }
  assert.deepEqual(reports[1].topology, reports[0].topology)
  assert.deepEqual(reports[1].viewport, reports[0].viewport)
  assert.deepEqual(reports[1].paths, reports[0].paths)
  assert.ok(caches[0].length > 0, 'Restart proof requires populated persisted routes.')
  assert.deepEqual(caches[1], caches[0])
  const summary = { passed: true, fixtureHash: fixture.fixtureHash, browser: reports[0].browser,
    topologyHash: createHash('sha256').update(JSON.stringify(reports[0].topology)).digest('hex'),
    routeCacheRows: caches[0].length, renderedPaths: reports[0].paths.length,
    viewport: reports[0].viewport, reports: reports.map(({ topology: _topology, paths: _paths, ...report }) => report) }
  await writeFile(join(output, 'restart.json'), JSON.stringify(summary, null, 2))
  console.log(JSON.stringify(summary))
} finally {
  try { await runtime?.stop() } finally { await rm(root, { recursive: true, force: true }) }
}
