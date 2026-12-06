import assert from 'node:assert/strict'
import { decodeEngineRequest, decodeEngineResponse, encodeEngineRequest } from '../../shared/engine/protocol.mjs'

const activeSurface = '[data-canvas-runtime-surface][aria-hidden="false"]'

export async function runCanvasScenarios(page, fixture) {
  const { origin } = fixture
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  const [a, b, c, d] = fixture.canvases
  const workerCommands = []
  const engineTrace = []
  page.__engineTrace = engineTrace
  const trace = value => { engineTrace.push(value); if (engineTrace.length > 100) engineTrace.shift() }
  await page.exposeBinding('__recordCanvasCommand', (_source, bytes) => {
    const request = decodeEngineRequest(Uint8Array.from(bytes))
    workerCommands.push(request.operation.kind)
    trace({ phase: 'worker', id: request.request_id, base: request.base_revision, kind: request.operation.kind })
  })
  await page.exposeBinding('__recordCanvasEvent', (_source, url, kind, data) => {
    const payload = JSON.parse(data)
    const response = kind === 'project-patch' ? decodeEngineResponse(Buffer.from(payload.payload, 'base64')) : null
    trace({ phase: 'sse', scope: new URL(url).search, kind, id: response?.request_id,
      base: response?.base_revision ?? payload.baseRevision, revision: response?.result.payload?.revision ?? payload.revision })
  })
  await page.addInitScript(() => {
    const listen = EventSource.prototype.addEventListener
    EventSource.prototype.addEventListener = function (kind, callback, options) {
      if (!['project-patch', 'project-invalidated'].includes(kind)) return listen.call(this, kind, callback, options)
      return listen.call(this, kind, event => {
        void window.__recordCanvasEvent(this.url, kind, event.data)
        callback.call(this, event)
      }, options)
    }
    if (sessionStorage.getItem('synthetic-no-worker') === 'true') {
      Object.defineProperty(window, 'Worker', { value: undefined, configurable: true })
      return
    }
    const original = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.kind === 'dispatch') {
        void window.__recordCanvasCommand(Array.from(new Uint8Array(message.request)))
      }
      return original.call(this, message, ...rest)
    }
  })
  let releaseSnapshot
  const delayedSnapshot = async route => {
    await new Promise(resolve => { releaseSnapshot = resolve })
    await route.continue()
  }
  await page.route('**/api/engine/snapshot?*', delayedSnapshot)
  await page.goto(`${origin}/projects/${fixture.projectId}/workspaces/${a.id}`)
  await page.getByRole('heading', { name: 'Loading workspace engine', exact: true }).waitFor()
  for (let attempt = 0; !releaseSnapshot && attempt < 100; attempt++) await page.waitForTimeout(10)
  assert.equal(typeof releaseSnapshot, 'function')
  releaseSnapshot()
  await settleCanvas(page, a, fixture.nodeCount, fixture.cableCount)
  await page.unroute('**/api/engine/snapshot?*', delayedSnapshot)
  await page.waitForTimeout(1000)
  const surface = page.locator(activeSurface)
  const read = workspace => page.evaluate(async url => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Workspace read failed: ${response.status}`)
    return response.json()
  }, `/api/projects/${fixture.projectId}/workspaces/${workspace.id}`)
  const topology = state => ({ placements: state.placements, assignments: state.assignments, connections: state.connections, items: state.items })
  const wait = async predicate => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return
      await page.waitForTimeout(100)
    }
    throw new Error('Persisted-state assertion did not settle.')
  }
  const results = []
  const mutations = []
  let stageStarted = performance.now()
  page.on('request', request => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) return
    const url = new URL(request.url())
    let kind = null
    if (url.pathname === '/api/engine/commands') {
      const decoded = decodeEngineRequest(request.postDataBuffer())
      kind = decoded.operation.kind
      trace({ phase: 'http', scope: url.search, id: decoded.request_id, base: decoded.base_revision, kind })
    } else trace({ phase: 'http', path: url.pathname, method: request.method() })
    mutations.push({ method: request.method(), path: url.pathname + url.search, kind })
  })
  const mark = name => {
    const result = { name, passed: true, durationMs: Math.round(performance.now() - stageStarted), mutationCalls: mutations.splice(0), workerCommands: workerCommands.splice(0) }
    stageStarted = performance.now()
    results.push(result)
    console.log(JSON.stringify({ name, mutationCalls: result.mutationCalls.length, workerCommands: result.workerCommands.length }))
    engineTrace.splice(0)
  }
  const closeInspector = async () => {
    const close = page.getByRole('button', { name: 'Close inspector', exact: true })
    if (await close.count()) await close.click()
    await page.waitForTimeout(200)
  }
  const fit = async () => {
    await surface.getByRole('button', { name: 'Fit View', exact: true }).click()
    await page.waitForTimeout(650)
  }
  const verifyEndpoints = async () => {
    const state = await read(a)
    const evidence = await surface.evaluate((root, connections) => connections.map(connection => {
      const path = root.querySelector(`[data-id="cable:${connection.id}"] .react-flow__edge-path`)
      if (!path || !path.getAttribute('d')) return { id: connection.id, valid: false }
      const distance = (endpoint, end) => {
        const point = path.getPointAtLength(end ? path.getTotalLength() : 0).matrixTransform(path.getScreenCTM())
        const suffix = `${endpoint.portId}:${endpoint.endpointId ?? 'port'}`
        const handles = [...root.querySelectorAll('.react-flow__handle')].filter(handle =>
          handle.getAttribute('data-nodeid')?.endsWith(`:${endpoint.itemId}`) && handle.getAttribute('data-handleid')?.endsWith(suffix))
        return Math.min(...handles.map(handle => {
          const rect = handle.getBoundingClientRect()
          const side = handle.getAttribute('data-handlepos')
          const x = side === 'left' ? rect.left : side === 'right' ? rect.right : rect.x + rect.width / 2
          const y = side === 'top' ? rect.top : side === 'bottom' ? rect.bottom : rect.y + rect.height / 2
          return Math.hypot(x - point.x, y - point.y)
        }))
      }
      return { id: connection.id, from: distance(connection.from, false), to: distance(connection.to, true) }
    }), state.connections)
    assert.ok(evidence.every(edge => edge.from <= 3 && edge.to <= 3), `Cable endpoint geometry: ${JSON.stringify(evidence)}`)
    return evidence
  }
  for (const workspace of [b, c, a]) { await switchCanvas(page, workspace, fixture); await page.waitForTimeout(700) }
  mark('cold-warmup')
  const beforeNavigation = await read(a)
  const hostKey = Object.values(beforeNavigation.items).find(item => item.name === 'Synthetic Host').key
  const host = () => surface.locator(`.react-flow__node[data-id="server-node:${hostKey}"]`)
  await page.evaluate(() => {
    window.__warmSurfaces = new Map([...document.querySelectorAll('[data-canvas-runtime-surface]')]
      .map(el => [el.getAttribute('data-canvas-runtime-surface'), el.querySelector('.react-flow')]))
  })
  await host().locator('.server-node-drag-handle').click()
  await page.getByRole('tab', { name: 'Ports', exact: true }).click()
  for (const workspace of [b, c, a]) {
    await switchCanvas(page, workspace, fixture, true)
    await page.waitForTimeout(700)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-canvas-runtime-surface]')].every(el =>
      window.__warmSurfaces.get(el.getAttribute('data-canvas-runtime-surface')) === el.querySelector('.react-flow'))), true)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-canvas-runtime-surface]')].every(el =>
      el.inert === (el.getAttribute('aria-hidden') === 'true'))), true)
  }
  const mobile = page.viewportSize().width < 768
  if (mobile) await closeInspector()
  await page.getByRole('tab', { name: 'Systems', exact: true }).click()
  await surface.waitFor({ state: 'hidden' })
  await switchCanvas(page, a, fixture, true)
  await page.waitForTimeout(700)
  // Systems owns a separate Inspector instance in both v12 and v13. Its return mounts the default tab.
  if (!mobile) assert.equal(await page.getByRole('tab', { name: 'Specs', exact: true }).getAttribute('aria-selected'), 'true')
  await closeInspector()
  await fit()
  assert.deepEqual(topology(await read(a)), topology(beforeNavigation), 'Navigation, selection and fit must preserve topology.')
  assert.ok(mutations.every(call => call.path.endsWith('/configuration') || call.path.endsWith('/inventory-metadata/query')),
    'Warm navigation can write viewport preferences, not topology or routing caches.')
  mark('warm-roundtrips-selection-systems-fit')
  await switchCanvas(page, d, fixture)
  await page.waitForTimeout(700)
  assert.equal(await page.locator('[data-canvas-runtime-surface]').count(), 3)
  await switchCanvas(page, b, fixture)
  await page.waitForTimeout(700)
  assert.equal(await page.evaluate(id => {
    const el = [...document.querySelectorAll('[data-canvas-runtime-surface]')].find(el => el.getAttribute('data-canvas-runtime-surface').endsWith(`:${id}:canvas`))
    return window.__warmSurfaces.get(el.getAttribute('data-canvas-runtime-surface')) !== el.querySelector('.react-flow')
  }, b.id), true, 'Evicted B must have a new React Flow instance.')
  await switchCanvas(page, a, fixture)
  await page.waitForTimeout(700)
  mark('fourth-canvas-eviction')
  const centering = surface.getByRole('button', { name: 'Disable selection centering', exact: true })
  if (await centering.count()) await centering.click()
  for (const snap of [false, true]) {
    await surface.getByRole('button', { name: 'Settings', exact: true }).click()
    const toggle = page.getByRole('switch', { name: 'Snap canvas items to grid', exact: true })
    if ((await toggle.getAttribute('aria-checked') === 'true') !== snap) await toggle.click()
    await page.keyboard.press('Escape')
    await fit()
    const before = (await read(a)).placements
    const original = before.find(p => p.serverId === hostKey)
    const rect = await host().locator('.server-node-drag-handle').boundingBox()
    assert.ok(rect)
    const movesBefore = mutations.length
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width / 2 + 37, rect.y + rect.height / 2 + 29, { steps: 12 })
    await page.mouse.up()
    await wait(async () => (await read(a)).placements.find(p => p.serverId === hostKey).x !== original.x)
    await page.waitForTimeout(700)
    const moved = (await read(a)).placements
    if (snap) {
      const position = moved.find(p => p.serverId === hostKey)
      assert.equal(position.x % 24, 0); assert.equal(position.y % 24, 0)
    }
    assert.equal(mutations.slice(movesBefore).filter(call => call.kind === 'update-placements').length, 1)
    assert.ok(mutations.slice(movesBefore).every(call => call.path.includes(`workspaceId=${a.id}`)), 'Drag must only mutate A.')
    await closeInspector()
    await surface.getByRole('button', { name: 'Undo', exact: true }).click()
    await wait(async () => JSON.stringify((await read(a)).placements) === JSON.stringify(before))
    await surface.getByRole('button', { name: 'Redo', exact: true }).click()
    await wait(async () => JSON.stringify((await read(a)).placements) === JSON.stringify(moved))
    await surface.getByRole('button', { name: 'Undo', exact: true }).click()
    await wait(async () => JSON.stringify((await read(a)).placements) === JSON.stringify(before))
    mark(`drag-snap-${snap}-undo-redo`)
  }
  await closeInspector()
  await fit()
  const beforeTouch = await read(a)
  await host().locator('.server-node-drag-handle').tap()
  await page.getByRole('button', { name: 'Close inspector', exact: true }).waitFor()
  assert.deepEqual((await read(a)).placements, beforeTouch.placements)
  await closeInspector()
  await fit()
  const cdp = await page.context().newCDPSession(page)
  const touch = async (holdMs, dx, dy) => {
    const box = await host().locator('.server-node-drag-handle').boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    if (holdMs) await page.waitForTimeout(holdMs)
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(800)
  }
  const panBefore = await canvasGeometry(page)
  await touch(0, 34, 30)
  assert.notEqual((await canvasGeometry(page)).transform, panBefore.transform)
  assert.deepEqual((await read(a)).placements, beforeTouch.placements, 'Short touch movement pans without moving equipment.')
  await fit()
  await touch(450, 40, 30)
  await wait(async () => JSON.stringify((await read(a)).placements) !== JSON.stringify(beforeTouch.placements))
  await cdp.detach()
  await closeInspector()
  mark('touch-tap-pan-longpress')

  await fit()
  await host().focus()
  assert.equal(await host().evaluate(el => document.activeElement === el), true)
  await page.keyboard.press('Enter')
  const keyboardBefore = await host().evaluate(el => el.style.transform)
  const keyboardSaved = (await read(a)).placements
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(300)
  assert.notEqual(await host().evaluate(el => el.style.transform), keyboardBefore)
  // Existing arrow movement is React Flow-local; only drag-stop persists a placement.
  assert.deepEqual((await read(a)).placements, keyboardSaved)
  await page.keyboard.press('Escape')
  await closeInspector()
  mark('keyboard-focus-and-local-movement')
  for (const [label, expected] of [['Zoom Out', 0.1], ['Zoom In', 2]]) {
    for (let index = 0; index < 30; index++) {
      const button = surface.getByRole('button', { name: label, exact: true })
      if (await button.isDisabled()) break
      await button.click()
      await page.waitForTimeout(220)
    }
    await page.waitForTimeout(700)
    const zoom = await surface.locator('.react-flow__viewport').evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a)
    assert.ok(Math.abs(zoom - expected) < 0.001, `${label} limit: ${zoom}`)
  }
  await fit()
  mark('zoom-limits-and-fit')

  const panelKey = Object.values(beforeNavigation.items).find(item => item.type === 'patchPanel').key
  const panel = surface.locator(`.react-flow__node[data-id="equipment-node:${panelKey}"]`)
  await panel.locator('.server-node-drag-handle').click()
  await page.getByRole('tab', { name: 'Ports', exact: true }).click()
  const portsBefore = await read(a)
  const widthBefore = await panel.evaluate(el => el.offsetWidth)
  await page.getByRole('spinbutton', { name: 'Port group 1 count', exact: true }).fill('12')
  await page.getByRole('tab', { name: 'Ports', exact: true }).click()
  await wait(async () => (await read(a)).items[panelKey].ports.length === 12)
  await closeInspector()
  await fit()
  await wait(async () => await panel.evaluate(el => el.offsetWidth) !== widthBefore)
  assert.deepEqual((await read(a)).connections.map(({ from, to }) => ({ from, to })), portsBefore.connections.map(({ from, to }) => ({ from, to })))
  assert.ok(workerCommands.includes('replace-geometry') || workerCommands.includes('update-geometry'))
  await verifyEndpoints()
  mark('ports-remeasurement-endpoint-preservation')

  const cableBefore = await read(a)
  const cable = cableBefore.connections.find(connection => connection.type === 'network')
  const edge = surface.locator(`.react-flow__edge[data-id="cable:${cable.id}"]`)
  await edge.locator('.react-flow__edge-interaction').dispatchEvent('click')
  const fromSide = page.getByRole('combobox', { name: 'From side', exact: true })
  await fromSide.click()
  const nextSide = cable.route.sourceSide === 'top' ? 'Bottom' : 'Top'
  await page.getByRole('option', { name: nextSide, exact: true }).click()
  await wait(async () => (await read(a)).connections.find(connection => connection.id === cable.id).route.sourceSide === nextSide.toLowerCase())
  await closeInspector()
  await settleCanvas(page, a, fixture.nodeCount, fixture.cableCount)
  assert.deepEqual((await read(a)).connections.map(({ from, to }) => ({ from, to })), cableBefore.connections.map(({ from, to }) => ({ from, to })))
  await page.waitForTimeout(700)
  await verifyEndpoints()
  mark('cable-route-edit')

  const api = async (path, method, body) => page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const value = await response.json()
    if (!response.ok) throw new Error(`Synthetic mutation failed ${response.status}: ${JSON.stringify(value)}`)
    return value
  }, { path, method, body })
  for (const [index, mode] of ['engine', 'engine', 'canonical'].entries()) {
    await switchCanvas(page, b, fixture)
    await page.waitForTimeout(700)
    const bBeforeHidden = topology(await read(b))
    const hiddenA = await read(a)
    const movedA = { ...hiddenA, placements: hiddenA.placements.map(p => p.serverId === hostKey ? { ...p, x: p.x + 24 } : p) }
    const previous = hiddenA.placements.find(p => p.serverId === hostKey)
    const [item_type, itemId] = hostKey.split(':')
    const item = { item_type, id: Number(itemId) }
    const requestBytes = encodeEngineRequest({
      protocol_version: 1, request_id: 10001 + index, base_revision: hiddenA.revision,
      operation: { kind: 'update-placements', payload: { changes: [{
        previous: { item, x: previous.x, y: previous.y },
        next: { item, x: previous.x + 24, y: previous.y },
      }] } },
    })
    if (mode === 'canonical') {
      await api(`/api/projects/${fixture.projectId}/workspaces/${a.id}`, 'PUT', movedA)
    } else {
      const responseBytes = await page.evaluate(async ({ path, bytes }) => {
        const response = await fetch(path, {
          method: 'POST', headers: { 'Content-Type': 'application/vnd.homelab-engine+msgpack' },
          body: Uint8Array.from(bytes),
        })
        if (!response.ok) throw new Error(`Synthetic engine mutation failed: ${response.status}`)
        return Array.from(new Uint8Array(await response.arrayBuffer()))
      }, { path: `/api/engine/commands?projectId=${fixture.projectId}&workspaceId=${a.id}`, bytes: Array.from(requestBytes) })
      const committed = decodeEngineResponse(Uint8Array.from(responseBytes))
      assert.equal(committed.result.kind, 'patch')
      assert.equal(committed.result.payload.revision, hiddenA.revision + 1)
    }
    await page.waitForTimeout(500)
    assert.deepEqual(topology(await read(b)), bBeforeHidden)
    await switchCanvas(page, a, fixture, true)
    await settleCanvas(page, a, fixture.nodeCount, fixture.cableCount)
    assert.deepEqual((await read(a)).placements, movedA.placements)
    const expectedX = movedA.placements.find(p => p.serverId === hostKey).x
    await wait(async () => await host().evaluate(el => new DOMMatrixReadOnly(el.style.transform).e) === expectedX)
    const actualX = await host().evaluate(el => new DOMMatrixReadOnly(el.style.transform).e)
    assert.equal(actualX, expectedX)
    assert.deepEqual((await read(a)).assignments, hiddenA.assignments)
    assert.deepEqual((await read(a)).connections, hiddenA.connections)
    mark(`hidden-topology-reactivation-${mode}-${index + 1}`)
  }

  await page.waitForTimeout(800)
  const { tag } = await api('/api/inventory-metadata/tags', 'POST', { name: 'Synthetic verification', colorToken: 'blue' })
  await page.waitForTimeout(500)
  await host().locator('.server-node-drag-handle').click()
  await page.getByRole('tab', { name: 'Metadata', exact: true }).click()
  const metadataBefore = topology(await read(a))
  workerCommands.splice(0); mutations.splice(0)
  await page.getByRole('checkbox', { name: 'Synthetic verification', exact: true }).click()
  await wait(async () => page.evaluate(async ({ hostKey, tagId }) => {
    const [type, id] = hostKey.split(':')
    const metadata = await (await fetch(`/api/inventory/items/${type}/${id}/metadata`)).json()
    return metadata.tags.some(tag => tag.id === tagId)
  }, { hostKey, tagId: tag.id }))
  await page.waitForTimeout(900)
  assert.deepEqual(topology(await read(a)), metadataBefore)
  assert.ok(!workerCommands.some(kind => ['plan-cable-routes', 'route-around-obstacles', 'replace-geometry', 'update-geometry'].includes(kind)))
  assert.equal(mutations.filter(call => call.method === 'PUT' && call.path.endsWith('/metadata')).length, 1)
  mark('metadata-no-topology-or-routing-work')
  await closeInspector()

  await fit()
  const failedBefore = await read(a)
  let rejectedMoves = 0
  const failMove = async route => {
    const request = decodeEngineRequest(route.request().postDataBuffer())
    if (request.operation.kind !== 'update-placements') return route.continue()
    rejectedMoves++
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic placement failure.' }) })
  }
  await page.route('**/api/engine/commands?*', failMove)
  const failedHandle = await host().locator('.server-node-drag-handle').boundingBox()
  await page.mouse.move(failedHandle.x + failedHandle.width / 2, failedHandle.y + failedHandle.height / 2)
  await page.mouse.down()
  await page.mouse.move(failedHandle.x + failedHandle.width / 2 - 30, failedHandle.y + failedHandle.height / 2 - 25, { steps: 8 })
  await page.mouse.up()
  await wait(() => rejectedMoves === 1)
  await page.getByTestId('canvas-validation-message').filter({ hasText: 'Synthetic placement failure.' }).waitFor()
  await wait(async () => {
    const transform = await host().evaluate(el => new DOMMatrixReadOnly(el.style.transform).e)
    return transform === failedBefore.placements.find(p => p.serverId === hostKey).x
  })
  assert.deepEqual(topology(await read(a)), topology(failedBefore))
  await page.unroute('**/api/engine/commands?*', failMove)
  mark('failed-save-restores-position')

  const unavailable = route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic engine unavailable.' }) })
  await page.route('**/api/engine/snapshot?*', unavailable)
  await page.reload()
  await page.getByRole('heading', { name: 'Workspace engine failed', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Retry', exact: true }).waitFor()
  assert.deepEqual(topology(await read(a)), topology(failedBefore))
  await page.unroute('**/api/engine/snapshot?*', unavailable)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await settleCanvas(page, a, fixture.nodeCount, fixture.cableCount)
  await page.waitForTimeout(700)
  mark('engine-unavailable-and-retry')

  const delayedB = async route => {
    if (new URL(route.request().url()).searchParams.get('workspaceId') !== String(b.id)) return route.continue()
    await new Promise(resolve => { releaseSnapshot = resolve })
    await route.continue()
  }
  releaseSnapshot = undefined
  await page.route('**/api/engine/snapshot?*', delayedB)
  await page.getByRole('tab', { name: b.name, exact: true }).click()
  await wait(() => typeof releaseSnapshot === 'function')
  await page.getByRole('tab', { name: c.name, exact: true }).evaluate(el => el.click())
  await settleCanvas(page, c, fixture.nodeCount, fixture.cableCount)
  releaseSnapshot()
  await page.waitForTimeout(800)
  assert.ok((await surface.getAttribute('data-canvas-runtime-surface')).endsWith(`:${c.id}:canvas`))
  assert.equal(await surface.count(), 1)
  await page.unroute('**/api/engine/snapshot?*', delayedB)
  mark('interrupted-activation')

  await page.evaluate(() => sessionStorage.setItem('synthetic-no-worker', 'true'))
  await page.reload()
  await page.getByRole('heading', { name: 'Browser not supported', exact: true }).waitFor()
  await page.getByText('This workspace requires WebAssembly and Web Worker support.', { exact: true }).waitFor()
  await page.evaluate(() => sessionStorage.removeItem('synthetic-no-worker'))
  await page.reload()
  await settleCanvas(page, c, fixture.nodeCount, fixture.cableCount)
  mark('unsupported-engine-recovery')
  return results
}

export async function settleCanvas(page, workspace, nodeCount, cableCount) {
  await page.waitForFunction(({ selector, id, nodeCount, cableCount }) => {
    const surfaces = document.querySelectorAll(selector)
    const surface = surfaces[0]
    return surfaces.length === 1 && surface?.getAttribute('data-canvas-runtime-surface')?.endsWith(`:${id}:canvas`)
      && surface.querySelectorAll('.react-flow__node').length > 0
      && surface.querySelectorAll('.react-flow__node').length <= nodeCount
      && surface.querySelectorAll('.react-flow__edge').length <= cableCount
      && !/Preparing workspace|Loading workspace|Routing cables|Synchronizing workspace/i.test(surface.innerText)
  }, { selector: activeSurface, id: workspace.id, nodeCount, cableCount }, { timeout: 60000 })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

export async function switchCanvas(page, workspace, fixture, measure = false) {
  const tab = page.getByRole('tab', { name: workspace.name, exact: true })
  await tab.scrollIntoViewIfNeeded()
  const bounds = await tab.boundingBox()
  if (!bounds) throw new Error('Workspace tab is not visible.')
  const result = await page.evaluate(({ selector, id, name, measure }) => new Promise(resolve => {
    const tab = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent.trim() === name)
    if (!tab) throw new Error('Workspace tab not found.')
    const started = performance.now()
    let blankFrames = 0
    let loadingFrames = 0
    let readyFrames = 0
    const sample = () => {
      const surfaces = document.querySelectorAll(selector)
      const surface = surfaces[0]
      if (surfaces.length !== 1 || !surface?.querySelector('.react-flow__node')) blankFrames++
      if (/Preparing workspace interaction|Loading workspace canvas/.test(document.body.innerText)) loadingFrames++
      const ready = surfaces.length === 1 && surface?.getAttribute('data-canvas-runtime-surface')?.endsWith(`:${id}:canvas`)
        && surface.querySelector('.react-flow__node')
      readyFrames = ready ? readyFrames + 1 : 0
      if (readyFrames >= 2 || performance.now() - started > 60000) {
        resolve({ durationMs: performance.now() - started, blankFrames, loadingFrames, ready: readyFrames >= 2, measured: measure })
      } else requestAnimationFrame(sample)
    }
    // Dispatch through the real tab handler. This removes protocol latency from switch-to-paint timing.
    tab.click()
    requestAnimationFrame(sample)
  }), { selector: activeSurface, id: workspace.id, name: workspace.name, measure })
  await settleCanvas(page, workspace, fixture.nodeCount, fixture.cableCount)
  if (!result.ready || (measure && (result.blankFrames || result.loadingFrames))) throw new Error(`Warm surface failed: ${JSON.stringify(result)}`)
  return result
}

export async function canvasGeometry(page) {
  return page.locator(activeSurface).evaluate(surface => {
    const node = surface.querySelector('.react-flow__node')
    const flow = surface.querySelector('.react-flow')
    const viewport = surface.querySelector('.react-flow__viewport')
    const rect = element => {
      const r = element.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    return {
      surface: surface.getAttribute('data-canvas-runtime-surface'),
      bounds: rect(flow), firstNode: rect(node), transform: viewport.style.transform,
      backgroundColor: getComputedStyle(flow).backgroundColor,
      nodeColor: getComputedStyle(node.firstElementChild).backgroundColor,
      nodes: surface.querySelectorAll('.react-flow__node').length,
      cables: surface.querySelectorAll('.react-flow__edge').length,
      cablePaths: [...surface.querySelectorAll('.react-flow__edge-path')].slice(0, 3).map(p => p.getAttribute('d')),
    }
  })
}

export async function panAndDrag(page) {
  const surface = page.locator(activeSurface)
  // Keep the scripted drag independent of selection-triggered viewport animations.
  const centering = surface.getByRole('button', { name: 'Disable selection centering', exact: true })
  if (await centering.count()) await centering.click()
  const before = await canvasGeometry(page)
  const panPoint = await surface.evaluate(surface => {
    const box = surface.querySelector('.react-flow__pane').getBoundingClientRect()
    for (let y = box.y + box.height * 0.6; y < box.bottom - 100; y += 12) {
      for (let x = box.x + 60; x < box.right - 60; x += 12) {
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
      }
    }
    return null
  })
  if (!panPoint) throw new Error('No unobscured canvas background is available for panning.')
  const { x, y } = panPoint
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x - 40, y - 30, { steps: 12 })
  await page.mouse.up({ button: 'middle' })
  const afterPan = await canvasGeometry(page)
  await surface.getByRole('button', { name: 'Fit View', exact: true }).click()
  await page.waitForTimeout(500)
  const visibleId = await surface.evaluate(surface => {
    const flow = surface.querySelector('.react-flow').getBoundingClientRect()
    return [...surface.querySelectorAll('.react-flow__node')].filter(node => {
      const r = node.getBoundingClientRect()
      return r.x > flow.x + 100 && r.right < flow.right - 100 && r.y > flow.y + 100 && r.bottom < flow.bottom - 100
    }).sort((a, b) => {
      const distance = node => {
        const r = node.getBoundingClientRect()
        return Math.hypot(r.x + r.width / 2 - flow.x - flow.width / 2, r.y + r.height / 2 - flow.y - flow.height / 2)
      }
      return distance(a) - distance(b)
    })[0]?.getAttribute('data-id')
  })
  if (!visibleId) throw new Error('No unobscured node is available for the drag scenario.')
  const target = surface.locator(`[data-id="${visibleId}"]`)
  const position = await target.locator('.server-node-drag-handle').boundingBox()
  const oldTransform = await target.evaluate(node => node.style.transform)
  const hit = await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y)
    return {
      surface: hit?.closest('[data-canvas-runtime-surface]')?.getAttribute('data-canvas-runtime-surface'),
      node: hit?.closest('.react-flow__node')?.getAttribute('data-id'),
      handle: Boolean(hit?.closest('.server-node-drag-handle')),
    }
  }, { x: position.x + position.width / 2, y: position.y + position.height / 2 })
  if (hit.node !== visibleId || hit.surface !== before.surface || !hit.handle) throw new Error(`Drag handle is obstructed: ${JSON.stringify(hit)}`)
  await page.mouse.move(position.x + position.width / 2, position.y + position.height / 2)
  await page.mouse.down()
  // Cross the drag threshold, then finish with a 20-world-pixel move at minimum zoom.
  await page.mouse.move(position.x + position.width / 2 + 10, position.y + position.height / 2 + 10, { steps: 12 })
  await page.mouse.move(position.x + position.width / 2 + 2, position.y + position.height / 2 + 2, { steps: 4 })
  const draggedTransform = await target.evaluate(node => node.style.transform)
  await page.mouse.up()
  await page.waitForTimeout(1000)
  if (oldTransform === await target.evaluate(node => node.style.transform)) {
    const alerts = await page.locator('[role="alert"], [role="status"]').allTextContents()
    throw new Error(`Drag did not persist: ${JSON.stringify({ hit, oldTransform, draggedTransform, alerts })}`)
  }
  return { panChanged: before.transform !== afterPan.transform, dragChanged: oldTransform !== await target.evaluate(node => node.style.transform), draggedNode: visibleId, geometry: await canvasGeometry(page) }
}
