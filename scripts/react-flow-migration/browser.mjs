import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { assertLoopbackOrigin, repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'
import { canvasGeometry, panAndDrag, settleCanvas, switchCanvas } from './browser-scenarios.mjs'

export async function captureRun({ origin, fixture, viewport, playwrightModule, executablePath, screenshotPath }) {
  assertLoopbackOrigin(origin)
  const { chromium } = await import(pathToFileURL(resolve(playwrightModule)).href)
  const { version: playwrightVersion } = JSON.parse(await readFile(join(dirname(playwrightModule), 'package.json'), 'utf8'))
  const browser = await chromium.launch({
    executablePath: join(repositoryRoot, 'scripts/react-flow-migration/chromium-loopback.sh'),
    env: { ...process.env, HLI_CHROMIUM_EXECUTABLE: executablePath, HLI_NETWORK_SANDBOX_POLICY: SANDBOX_POLICY },
    headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'],
  })
  let context
  let page
  try {
    const blockedRequests = []
    const pageErrors = []
    context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'no-preference' })
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        // Express's absolute SPA fallback rejects hidden checkout directories.
        // Both versions receive the same static index, before timed warmup.
        if (route.request().resourceType() === 'document') {
          const response = await route.fetch({ url: `${origin}/index.html` })
          if (response.status() !== 200) throw new Error('Synthetic application index is unavailable.')
          return route.fulfill({ response })
        }
        return route.continue()
      }
      blockedRequests.push({ origin: url.origin, pathname: url.pathname })
      return route.abort('blockedbyclient')
    })
    await context.routeWebSocket('**/*', socket => {
      blockedRequests.push({ kind: 'websocket' })
      socket.close()
    })
    page = await context.newPage()
    page.on('pageerror', error => pageErrors.push(error.message.slice(0, 500)))
    await page.goto(`${origin}/projects/${fixture.projectId}/workspaces/${fixture.canvases[0].id}`)
    await settleCanvas(page, fixture.canvases[0], fixture.nodeCount, fixture.cableCount)
    for (const workspace of fixture.canvases.slice(1, 3)) await switchCanvas(page, workspace, fixture)
    await page.waitForTimeout(10000)
    const savedCanvases = () => page.evaluate(async fixture => {
      const states = []
      for (const canvas of fixture.canvases.slice(0, 3)) {
        const response = await fetch(`/api/projects/${fixture.projectId}/workspaces/${canvas.id}`)
        if (!response.ok) throw new Error('Could not read synthetic canvas.')
        const state = await response.json()
        states.push({ id: canvas.id, placements: state.placements, connections: state.connections, assignments: state.assignments })
      }
      return states
    }, fixture)
    const savedBefore = await savedCanvases()
    if (savedBefore.some(state => state.placements.length !== fixture.nodeCount || state.connections.length !== fixture.cableCount)) throw new Error('Persisted fixture counts differ.')
    const cdp = await context.newCDPSession(page)
    const counters = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      const heap = await cdp.send('Runtime.getHeapUsage')
      const dom = await cdp.send('Memory.getDOMCounters')
      return { heapBytes: heap.usedSize, nodes: dom.nodes, listeners: dom.jsEventListeners, documents: dom.documents, workers: page.workers().length }
    }
    const settled = await counters()
    const initialGeometry = await canvasGeometry(page)
    const switchMs = []
    // Switch timing uses only the two-paint observation, without continuous profiling.
    for (let i = 0; i < 30; i++) switchMs.push((await switchCanvas(page, fixture.canvases[i % 3], fixture, true)).durationMs)
    await page.evaluate(() => {
      const sample = { frameMs: [], longTasks: [] }
      let previous = performance.now()
      let active = true
      const frame = now => {
        if (!active) return
        sample.frameMs.push(now - previous)
        previous = now
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) sample.longTasks.push(entry.duration)
      })
      observer.observe({ type: 'longtask', buffered: false })
      globalThis.__migrationProfile = { sample, stop: () => { active = false; observer.disconnect() } }
    })
    const interaction = await panAndDrag(page)
    const afterInteraction = await counters()
    for (let i = 0; i < 100; i++) await switchCanvas(page, fixture.canvases[i % 3], fixture, true)
    await page.waitForTimeout(1000)
    const final = await counters()
    const profile = await page.evaluate(() => {
      globalThis.__migrationProfile.stop()
      const sample = globalThis.__migrationProfile.sample
      delete globalThis.__migrationProfile
      return sample
    })
    const savedAfter = await savedCanvases()
    const surfaces = await page.locator('[data-canvas-runtime-surface]').evaluateAll(surfaces => surfaces.map(surface => ({
      active: surface.getAttribute('aria-hidden') === 'false', inert: surface.inert,
      visibility: getComputedStyle(surface).visibility,
    })))
    if (surfaces.length !== 3 || surfaces.filter(s => s.active).length !== 1
      || surfaces.some(s => !s.active && (!s.inert || s.visibility !== 'hidden')) || final.workers !== 3) throw new Error('Warm surface ownership failed.')
    const positions = states => states.map(state => JSON.stringify(state.placements))
    const beforePositions = positions(savedBefore)
    const afterPositions = positions(savedAfter)
    const changedCanvases = beforePositions.map((before, index) => before !== afterPositions[index])
    if (changedCanvases[0] || changedCanvases[1] || !changedCanvases[2]) throw new Error(`Canvas-specific drag persistence failed: ${JSON.stringify({ changedCanvases, panChanged: interaction.panChanged, dragChanged: interaction.dragChanged })}`)
    if (savedAfter.some((state, i) => JSON.stringify(state.assignments) !== JSON.stringify(savedBefore[i].assignments))) throw new Error('Assignments changed during dragging.')
    const endpoints = state => JSON.stringify(state.connections.map(c => ({ id: c.id, from: c.from, to: c.to, type: c.type })))
    if (savedAfter.some((state, i) => endpoints(state) !== endpoints(savedBefore[i]))) throw new Error('Cable relationships changed during dragging.')
    if (screenshotPath) await page.screenshot({ path: screenshotPath })
    if (blockedRequests.length || pageErrors.length) throw new Error(`Browser failures: ${JSON.stringify({ blockedRequests, pageErrors })}`)
    if (!interaction.panChanged || !interaction.dragChanged) throw new Error(`Interaction failed: ${JSON.stringify(interaction)}`)
    return {
      browserVersion: browser.version(), playwrightVersion, blockedRequestCount: blockedRequests.length,
      functionalPassed: true, switchMs, frameMs: profile.frameMs,
      longTaskCount: profile.longTasks.length, longTaskDurationMs: profile.longTasks.reduce((a, b) => a + b, 0),
      settledHeapBytes: settled.heapBytes, settled, afterInteraction, final,
      geometryPassCount: null, routeRequestCount: null, rendererRssBytes: null,
      unavailable: { geometryPassCount: 'No public production instrumentation.', routeRequestCount: 'Engine routing is not an HTTP request.', rendererRssBytes: 'No reliable per-tab renderer attribution.' },
      initialGeometry, interaction,
      persistedStateHash: createHash('sha256').update(JSON.stringify(savedAfter)).digest('hex'),
      persistence: { draggedCanvasChanged: true, otherCanvasPlacementsPreserved: true, assignmentsPreserved: true, cableRelationshipsPreserved: true },
      surfaces,
      authentication: 'Standard staging policy disables authentication; this run does not certify owner setup.',
    }
  } catch (error) {
    if (page) {
      if (screenshotPath) await page.screenshot({ path: screenshotPath.replace(/\.png$/, '-failure.png') })
      console.error((await page.locator('body').innerText()).slice(-6000))
    }
    throw error
  } finally {
    await context?.close()
    await browser.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    origin: { type: 'string' }, fixture: { type: 'string' }, output: { type: 'string' },
    width: { type: 'string', default: '1440' }, height: { type: 'string', default: '900' },
    'playwright-module': { type: 'string' }, chromium: { type: 'string' }, screenshot: { type: 'string' },
  } })
  const run = await captureRun({
    origin: values.origin, fixture: JSON.parse(await readFile(values.fixture, 'utf8')),
    viewport: { width: Number(values.width), height: Number(values.height) },
    playwrightModule: values['playwright-module'], executablePath: values.chromium, screenshotPath: values.screenshot,
  })
  await writeFile(values.output, JSON.stringify(run, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ passed: run.functionalPassed, browser: run.browserVersion, heap: run.settledHeapBytes }))
}
