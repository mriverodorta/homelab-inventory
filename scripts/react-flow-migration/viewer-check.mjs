import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'

const [playwrightModule, executablePath, output] = process.argv.slice(2)
const { chromium } = await import(pathToFileURL(playwrightModule).href)
const origin = 'http://127.0.0.1:8893'
const browser = await chromium.launch({
  executablePath: join(repositoryRoot, 'scripts/react-flow-migration/chromium-loopback.sh'),
  env: { ...process.env, HLI_CHROMIUM_EXECUTABLE: executablePath, HLI_NETWORK_SANDBOX_POLICY: SANDBOX_POLICY },
  headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'],
})
const results = [], blocked = [], errors = []
const transform = page => page.locator('.react-flow__viewport').evaluate(el => {
  const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform)
  return { x: matrix.e, y: matrix.f, zoom: matrix.a }
})
const wait = async (page, predicate) => {
  for (let i = 0; i < 100; i++) { if (await predicate()) return; await page.waitForTimeout(50) }
  throw new Error('Standalone viewer assertion did not settle.')
}
try {
  for (const width of [1440, 390]) for (const layout of ['full', 'embed']) {
    let lightStyle
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme,
        hasTouch: true, serviceWorkers: 'block' })
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await context.route('**/*', route => {
        if (new URL(route.request().url()).origin === origin) return route.continue()
        blocked.push(new URL(route.request().url()).hostname)
        return route.abort('blockedbyclient')
      })
      await context.routeWebSocket('**/*', socket => { blocked.push('websocket'); socket.close() })
      try {
        await page.goto(`${origin}/?layout=${layout}`)
        await page.getByRole('button', { name: 'Fit view' }).waitFor()
        await wait(page, async () => await page.locator('.react-flow__node').count() === 2)
        assert.deepEqual(await transform(page), { x: 0, y: 0, zoom: 1 })
        await page.getByRole('button', { name: 'Fit view' }).click()
        await page.waitForTimeout(300)
        assert.equal(await page.evaluate(() => window.__viewerProof.intents.at(-1).type), 'fit-view')
        const edge = page.locator('.react-flow__edge-interaction')
        await edge.waitFor()
        const node = page.getByRole('button', { name: 'Dell OptiPlex Micro 7090', exact: true })
        await node.focus()
        await page.keyboard.press('Enter')
        await wait(page, () => page.evaluate(() => window.__viewerProof.intents.at(-1).type === 'select-item'))
        assert.deepEqual(await page.evaluate(() => window.__viewerProof.intents.at(-1)), {
          type: 'select-item', publicViewId: 'view_canvas_0001', publicItemId: 'item_server_0001',
        })
        if (layout === 'full') {
          await page.getByRole('complementary', { name: 'Dell OptiPlex Micro 7090 details' }).waitFor()
          await page.keyboard.press('Escape')
          await page.getByRole('complementary').waitFor({ state: 'detached' })
        } else {
          assert.equal(await node.getAttribute('aria-pressed'), 'true')
          await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } })
        }
        assert.deepEqual(await page.evaluate(() => window.__viewerProof.intents.at(-1)), { type: 'clear-selection' })
        await page.getByRole('button', { name: 'Fit view' }).click()
        await page.waitForTimeout(300)
        await edge.click()
        await wait(page, () => page.evaluate(() => window.__viewerProof.intents.at(-1).type === 'select-connection'))
        assert.deepEqual(await page.evaluate(() => window.__viewerProof.intents.at(-1)), {
          type: 'select-connection', publicViewId: 'view_canvas_0001', publicConnectionId: 'connection_uplink_001',
        })
        assert.equal(await page.locator('.react-flow__edge.selected').count(), 1)
        const positions = () => page.locator('.react-flow__node').evaluateAll(nodes => nodes.map(node => ({ id: node.dataset.id, transform: node.style.transform })))
        const before = await positions()
        await node.focus()
        await page.keyboard.press('Delete')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('ArrowRight')
        assert.deepEqual(await positions(), before)
        assert.equal(await page.locator('.react-flow__edge-interaction').count(), 1)
        const box = await node.boundingBox()
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 20, { steps: 5 })
        await page.mouse.up()
        assert.deepEqual(await positions(), before)
        await page.waitForTimeout(100)
        if (layout === 'full' && await page.getByRole('complementary').count()) {
          await page.keyboard.press('Escape')
          await page.getByRole('complementary').waitFor({ state: 'detached' })
        }
        await page.waitForTimeout(100)
        // A native Ctrl+wheel gesture is the browser's trackpad-pinch input path.
        const pane = await page.locator('.react-flow__pane').boundingBox()
        await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
        await page.mouse.wheel(0, -100000)
        await wait(page, async () => Math.abs((await transform(page)).zoom - 2) < 0.001)
        await page.mouse.wheel(0, 100000)
        await wait(page, async () => Math.abs((await transform(page)).zoom - 0.1) < 0.001)
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, -100000)
        await page.keyboard.up('Control')
        await wait(page, async () => Math.abs((await transform(page)).zoom - 2) < 0.001)
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, 100000)
        await page.keyboard.up('Control')
        await wait(page, async () => Math.abs((await transform(page)).zoom - 0.1) < 0.001)
        await page.getByRole('button', { name: 'Fit view' }).click()
        await page.waitForTimeout(300)
        const fit = await transform(page)
        // v13 floors viewport-relative padding in pixels. Use its public helper
        // with the approved padding and fixture bounds, not fractional DOM sizes.
        const expectedFit = await page.evaluate(() => window.__viewerProof.expectedFit())
        for (const key of ['x', 'y', 'zoom']) {
          assert.ok(Math.abs(fit[key] - expectedFit[key]) < 0.001, JSON.stringify({ fit, expectedFit, key }))
        }
        const style = await page.evaluate(() => {
          const css = selector => getComputedStyle(document.querySelector(selector))
          return { scheme: css('.react-flow').colorScheme, node: css('.hi-share-viewer__canvas-node').backgroundColor,
            padding: css('.hi-share-viewer__canvas-node').padding, fit: css('.hi-share-viewer__fit-button').backgroundColor,
            pageOverflow: document.documentElement.scrollWidth > innerWidth }
        })
        assert.equal(style.scheme, 'light'); assert.equal(style.node, 'rgb(255, 255, 255)')
        assert.equal(style.padding, '13px'); assert.equal(style.fit, 'rgb(255, 255, 255)'); assert.equal(style.pageOverflow, false)
        if (colorScheme === 'light') lightStyle = style
        else assert.deepEqual(style, lightStyle)
        assert.equal(await page.evaluate(() => window.__viewerProof.snapshot() === window.__viewerProof.original), true)
        await page.screenshot({ path: join(output, `viewer-${layout}-${width}-${colorScheme}.png`) })
        await page.reload()
        await page.getByRole('button', { name: 'Fit view' }).waitFor()
        assert.deepEqual(await transform(page), { x: 0, y: 0, zoom: 1 })
        await page.goto(`${origin}/?layout=${layout}&viewport=saved`)
        await page.getByRole('button', { name: 'Fit view' }).waitFor()
        assert.deepEqual(await transform(page), { x: 48, y: -24, zoom: 0.65 })
        await page.reload()
        await page.getByRole('button', { name: 'Fit view' }).waitFor()
        assert.deepEqual(await transform(page), { x: 48, y: -24, zoom: 0.65 })
        assert.equal(await page.evaluate(() => window.__viewerProof.snapshot() === window.__viewerProof.original), true)
        for (const focus of ['unknown', 'wrong-view']) {
          await page.goto(`${origin}/?layout=${layout}&viewport=saved&focus=${focus}`)
          await page.getByRole('button', { name: 'Fit view' }).waitFor()
          await page.waitForTimeout(100)
          assert.deepEqual(await transform(page), { x: 48, y: -24, zoom: 0.65 })
        }
        await page.goto(`${origin}/?layout=${layout}&viewport=saved&focus=target`)
        if (layout === 'full' && width === 390) {
          await page.getByRole('complementary', { name: 'Dell OptiPlex Micro 7090 details' }).waitFor()
          assert.deepEqual(await page.evaluate(() => window.__viewerProof.intents), [])
          await page.keyboard.press('Escape')
          await page.getByRole('complementary').waitFor({ state: 'detached' })
        }
        await page.getByRole('button', { name: 'Fit view' }).waitFor()
        await wait(page, async () => {
          const bounds = await node.boundingBox()
          const canvas = await page.locator('.react-flow').boundingBox()
          return bounds && canvas && Math.abs(bounds.x + bounds.width / 2 - canvas.x - canvas.width / 2) < 1
            && Math.abs(bounds.y + bounds.height / 2 - canvas.y - canvas.height / 2) < 1
        })
        assert.equal((await transform(page)).zoom, 0.65)
        const centered = await transform(page)
        await page.screenshot({ path: join(output, `viewer-focus-${layout}-${width}-${colorScheme}.png`) })
        assert.deepEqual(await page.evaluate(() => window.__viewerProof.intents),
          layout === 'full' && width === 390 ? [{ type: 'clear-selection' }] : [])
        if (layout === 'full') {
          await page.getByRole('tab', { name: 'Systems' }).click()
          await page.getByRole('tab', { name: 'Canvas' }).click()
          await page.getByRole('button', { name: 'Fit view' }).waitFor()
          await page.waitForTimeout(100)
          assert.deepEqual(await transform(page), { x: 48, y: -24, zoom: 0.65 })
        } else {
          await node.focus()
          await page.keyboard.press('Enter')
          await page.waitForTimeout(100)
          assert.deepEqual(await transform(page), centered)
        }
        assert.equal(await page.evaluate(() => window.__viewerProof.snapshot() === window.__viewerProof.original), true)
        results.push({ width, layout, colorScheme, selection: true, connectionSelection: true, readOnly: true,
          zoom: [0.1, 2], trackpadPinch: true, persistedViewport: true, initialFocus: true, centered, fit, style })
        console.log(JSON.stringify(results.at(-1)))
      } catch (error) {
        await page.screenshot({ path: join(output, `failure-${layout}-${width}-${colorScheme}.png`) })
        throw error
      } finally { await context.close() }
    }
  }
  assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
  await writeFile(join(output, 'viewer.json'), JSON.stringify({ browser: browser.version(), results, blocked, errors }, null, 2))
} finally { await browser.close() }
