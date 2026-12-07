import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertLoopbackOrigin, repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'
import { settleCanvas } from './browser-scenarios.mjs'

const [origin, fixturePath, playwright, executablePath, output] = process.argv.slice(2)
assertLoopbackOrigin(origin)
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const { chromium } = await import(pathToFileURL(playwright).href)
const browser = await chromium.launch({ executablePath: join(repositoryRoot, 'scripts/react-flow-migration/chromium-loopback.sh'),
  env: { ...process.env, HLI_CHROMIUM_EXECUTABLE: executablePath, HLI_NETWORK_SANDBOX_POLICY: SANDBOX_POLICY },
  headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
const allowed = new Map(), blocked = [], errors = []
try {
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) { blocked.push(url.hostname); return route.abort('blockedbyclient') }
    const key = `${route.request().method()} ${url.pathname}`
    allowed.set(key, (allowed.get(key) ?? 0) + 1)
    return route.continue()
  })
  await context.routeWebSocket('**/*', socket => { blocked.push('websocket'); socket.close() })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const workspace = fixture.canvases[0]
  await page.goto(`${origin}/projects/${fixture.projectId}/workspaces/${workspace.id}`)
  await settleCanvas(page, workspace, fixture.nodeCount, fixture.cableCount)
  await page.waitForTimeout(1000)
  const surface = page.locator('[data-canvas-runtime-surface][aria-hidden="false"]')
  const viewport = await surface.locator('.react-flow__viewport').evaluate(el => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform)
    return { x: matrix.e, y: matrix.f, zoom: matrix.a }
  })
  assert.deepEqual(viewport, { x: 48, y: -24, zoom: 0.65 })
  const topology = await page.evaluate(async ({ projectId, id }) => {
    const response = await fetch(`/api/projects/${projectId}/workspaces/${id}`)
    if (!response.ok) throw new Error('Synthetic workspace read failed.')
    const { placements, assignments, connections, items } = await response.json()
    return { placements, assignments, connections, items }
  }, { projectId: fixture.projectId, id: workspace.id })
  assert.ok(topology.assignments.length > 0)
  const paths = await surface.locator('.react-flow__edge').evaluateAll(edges => edges.map(edge => ({
    id: edge.dataset.id, path: edge.querySelector('.react-flow__edge-path')?.getAttribute('d'),
  })).sort((a, b) => a.id.localeCompare(b.id)))
  assert.equal(paths.length, fixture.cableCount)
  assert.ok(paths.every(edge => edge.path))
  assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
  await writeFile(output, JSON.stringify({ browser: browser.version(), topology, paths, viewport,
    blocked, errors, allowed: Object.fromEntries([...allowed].sort()) }, null, 2))
} finally { await context.close(); await browser.close() }
