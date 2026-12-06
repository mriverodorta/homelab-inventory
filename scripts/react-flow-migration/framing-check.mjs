import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertLoopbackOrigin, repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'
import { settleCanvas, switchCanvas } from './browser-scenarios.mjs'

const [origin, fixturePath, playwrightModule, executablePath, output] = process.argv.slice(2)
assertLoopbackOrigin(origin)
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const baseline = JSON.parse(await readFile(join(repositoryRoot, 'test/react-flow-migration/framing-v12.json'), 'utf8'))
const { chromium } = await import(pathToFileURL(playwrightModule).href)
const browser = await chromium.launch({
  executablePath: join(repositoryRoot, 'scripts/react-flow-migration/chromium-loopback.sh'),
  env: { ...process.env, HLI_CHROMIUM_EXECUTABLE: executablePath, HLI_NETWORK_SANDBOX_POLICY: SANDBOX_POLICY },
  headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'],
})
const results = []
const blocked = []
const errors = []
const active = '[data-canvas-runtime-surface][aria-hidden="false"]'
const transform = locator => locator.evaluate(el => {
  const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform)
  return { x: matrix.e, y: matrix.f, zoom: matrix.a }
})
const closeEnough = (actual, expected, label) => {
  assert.ok(Math.abs(actual.x - expected.x) <= 1 && Math.abs(actual.y - expected.y) <= 1
    && Math.abs(actual.zoom - expected.zoom) <= 0.001, `${label}: ${JSON.stringify({ actual, expected })}`)
}
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    let lightStyle
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport, colorScheme, serviceWorkers: 'block' })
      try {
        await context.route('**/*', route => {
          if (new URL(route.request().url()).origin === origin) return route.continue()
          blocked.push(route.request().url())
          return route.abort('blockedbyclient')
        })
        await context.routeWebSocket('**/*', socket => { blocked.push('websocket'); socket.close() })
        const page = await context.newPage()
        page.on('pageerror', error => errors.push(error.message))
        let cases = 0
        for (const [index, entry] of baseline.cases.entries()) {
          if (entry.width !== viewport.width) continue
          await page.goto(`${origin}/framing/index.html?case=${index}`)
          await page.locator('.react-flow.light').waitFor()
          await page.waitForTimeout(120)
          if (entry.mode === 'viewer') await page.getByRole('button', { name: 'Fit view' }).click()
          await page.waitForTimeout(250)
          closeEnough(await transform(page.locator('.react-flow__viewport')), entry.expected, `${colorScheme}/${entry.mode}/${entry.scene}/${entry.width}`)
          if (entry.mode === 'all' && entry.scene === 'wide') {
            await page.getByRole('button', { name: 'Animate fit' }).click()
            await page.waitForTimeout(50)
            const duringFit = await transform(page.locator('.react-flow__viewport'))
            assert.ok(Math.abs(duringFit.zoom - entry.expected.zoom) > 0.01, 'Fit must still be animating.')
            await page.mouse.move(30, viewport.height - 60)
            await page.mouse.down()
            await page.mouse.move(65, viewport.height - 30, { steps: 5 })
            await page.mouse.up()
            const userViewport = await transform(page.locator('.react-flow__viewport'))
            assert.notDeepEqual(userViewport, duringFit)
            await page.waitForTimeout(800)
            closeEnough(await transform(page.locator('.react-flow__viewport')), userViewport, 'Interrupted controller fit')
          }
          if (entry.mode === 'viewer' && entry.scene === 'single') {
            const node = page.locator('.hi-share-viewer__canvas-node')
            assert.equal(await node.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)')
            assert.equal(await page.locator('.react-flow').evaluate(el => getComputedStyle(el).colorScheme), 'light')
            await page.screenshot({ path: join(output, `viewer-${viewport.width}-${colorScheme}.png`) })
          }
          cases++
        }
        console.log(JSON.stringify({ stage: 'framing', viewport, colorScheme, cases }))
        await page.goto(`${origin}/projects/${fixture.projectId}/workspaces/${fixture.canvases[0].id}`)
        await settleCanvas(page, fixture.canvases[0], fixture.nodeCount, fixture.cableCount)
        await page.waitForTimeout(1000)
        const surface = page.locator(active)
        const style = await surface.evaluate(el => {
          const css = selector => getComputedStyle(el.querySelector(selector))
          return {
            scheme: css('.react-flow').colorScheme,
            background: css('.react-flow').backgroundColor,
            controls: css('.react-flow__controls-button').backgroundColor,
            minimap: css('.react-flow__minimap').backgroundColor,
            minimapDisplay: css('.react-flow__minimap').display,
            nodes: css('.react-flow__nodes').zIndex,
            edges: css('.react-flow__edges').zIndex,
            labels: css('.react-flow__edgelabel-renderer').zIndex,
            cursor: getComputedStyle(el.querySelector('.react-flow__pane'), '::before').cursor,
          }
        })
        assert.equal(style.scheme, 'light')
        assert.equal(style.background, 'rgb(251, 248, 241)')
        assert.equal(style.controls, 'rgb(254, 254, 254)')
        assert.equal(style.minimap, 'rgb(255, 253, 248)')
        assert.equal(style.minimapDisplay === 'none', viewport.width < 768)
        assert.equal(style.nodes, '20'); assert.equal(style.edges, '8'); assert.equal(style.labels, 'auto')
        assert.equal(style.cursor, 'grab')
        if (colorScheme === 'light') lightStyle = style
        else assert.deepEqual(style, lightStyle)
        await page.screenshot({ path: join(output, `app-${viewport.width}-${colorScheme}.png`) })
        // The existing Controls fit is immediate; panning after it must also remain stable.
        await surface.getByRole('button', { name: 'Fit View', exact: true }).click()
        await page.waitForTimeout(50)
        const panPoint = await surface.evaluate(el => {
          const box = el.querySelector('.react-flow__pane').getBoundingClientRect()
          for (let y = box.y + 70; y < box.bottom - 70; y += 12) {
            for (let x = box.x + 30; x < box.right - 30; x += 12) {
              if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
            }
          }
        })
        assert.ok(panPoint, 'Unobscured pane required for real pan.')
        await page.mouse.move(panPoint.x, panPoint.y)
        await page.mouse.down()
        await page.mouse.move(panPoint.x + 30, panPoint.y + 30, { steps: 8 })
        await page.mouse.up()
        const afterPan = await transform(surface.locator('.react-flow__viewport'))
        await page.waitForTimeout(800)
        closeEnough(await transform(surface.locator('.react-flow__viewport')), afterPan, 'No late fit override')
        // Warm B first, then focus A and immediately park it before the 560ms correction.
        await switchCanvas(page, fixture.canvases[1], fixture)
        await page.waitForTimeout(700)
        const beforeB = await transform(surface.locator('.react-flow__viewport'))
        await switchCanvas(page, fixture.canvases[0], fixture)
        const enableCentering = surface.getByRole('button', { name: 'Enable selection centering', exact: true })
        if (await enableCentering.count()) await enableCentering.click()
        const beforeFocusA = await transform(surface.locator('.react-flow__viewport'))
        await surface.locator('.react-flow__node .server-node-drag-handle').first().evaluate(el => el.click())
        await page.locator('[data-testid="inspector-drawer"]').waitFor()
        await page.waitForTimeout(100)
        assert.notDeepEqual(await transform(surface.locator('.react-flow__viewport')), beforeFocusA, 'A focus must start before parking.')
        await switchCanvas(page, fixture.canvases[1], fixture)
        await page.waitForTimeout(900)
        closeEnough(await transform(surface.locator('.react-flow__viewport')), beforeB, 'B unchanged after A focus')
        results.push({ viewport, colorScheme, framingCases: cases, style, fitPanInterrupted: true, parkedFocusIsolated: true })
      } finally { await context.close() }
    }
  }
  assert.deepEqual(blocked, [])
  assert.deepEqual(errors, [])
  const report = { browser: browser.version(), results, blockedRequests: blocked.length, pageErrors: errors.length }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} finally { await browser.close() }
