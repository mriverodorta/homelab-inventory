const activeSurface = '[data-canvas-runtime-surface][aria-hidden="false"]'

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
