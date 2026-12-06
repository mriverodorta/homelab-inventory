import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertLoopbackOrigin, repositoryRoot, SANDBOX_POLICY } from './local-runtime.mjs'
import { runCanvasScenarios } from './browser-scenarios.mjs'

const [origin, fixturePath, playwrightModule, executablePath, output, widthValue] = process.argv.slice(2)
assertLoopbackOrigin(origin)
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const { chromium } = await import(pathToFileURL(playwrightModule).href)
const browser = await chromium.launch({
  executablePath: join(repositoryRoot, 'scripts/react-flow-migration/chromium-loopback.sh'),
  env: { ...process.env, HLI_CHROMIUM_EXECUTABLE: executablePath, HLI_NETWORK_SANDBOX_POLICY: SANDBOX_POLICY },
  headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'],
})
const width = Number(widthValue)
const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: true, serviceWorkers: 'block' })
const blocked = []
const errors = []
let page
try {
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    blocked.push(new URL(route.request().url()).hostname)
    return route.abort('blockedbyclient')
  })
  await context.routeWebSocket('**/*', socket => { blocked.push('websocket'); socket.close() })
  page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const results = await runCanvasScenarios(page, { ...fixture, origin })
  assert.deepEqual(blocked, [])
  assert.deepEqual(errors, [])
  await page.screenshot({ path: join(output, `interaction-${width}.png`) })
  const report = { browser: browser.version(), width, results, blockedRequests: blocked.length, pageErrors: errors.length }
  await writeFile(join(output, `interaction-${width}.json`), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ width, checks: results.length, failed: results.filter(result => !result.passed), blockedRequests: blocked.length, pageErrors: errors.length }))
  assert.ok(results.every(result => result.passed), 'Interaction report contains compatibility failures.')
} catch (error) {
  console.error(JSON.stringify({ engineTrace: page?.__engineTrace }))
  if (page) {
    await page.screenshot({ path: join(output, `failure-${width}.png`) })
    console.error((await page.locator('body').innerText()).slice(-6000))
  }
  throw error
} finally { await context.close(); await browser.close() }
