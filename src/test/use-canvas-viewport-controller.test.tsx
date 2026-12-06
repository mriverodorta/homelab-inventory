import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasViewportController } from '@/components/canvas/use-canvas-viewport-controller'
import type { CanvasController } from '@/components/workbench-canvas-contract'
import { createEmptyProject } from '@/lib/project'

const project = createEmptyProject([{ id: 1, type: 'switch', name: 'Synthetic switch' }])
project.placements = [{ serverId: 'switch:1', x: 0, y: 0 }]

function setup() {
  const root = document.createElement('main')
  root.innerHTML = '<div data-testid="rf__node-equipment-node:switch:1"></div>'
  document.body.append(root)
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800))
  vi.spyOn(root.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(1100, 900, 200, 180))
  const viewportApi = {
    fitView: vi.fn().mockResolvedValue(true),
    getViewport: vi.fn(() => ({ x: 0, y: 0, zoom: 1 })),
    setViewport: vi.fn().mockResolvedValue(true),
    screenToFlowPosition: vi.fn(value => value),
  }
  let controller!: CanvasController
  const onViewportReady = (value: CanvasController) => { controller = value }
  const hook = renderHook(({ enabled }) => useCanvasViewportController({
    enabled, project, canvasRootRef: { current: root }, viewportApi, onViewportReady,
  }), { initialProps: { enabled: true } })
  return { ...hook, root, viewportApi, controller: () => controller }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('canvas focus ownership', () => {
  it('cancels A corrections before B activates and rejects the parked controller', () => {
    const a = setup()
    const b = setup()
    b.rerender({ enabled: false })
    const stale = a.controller()
    act(() => stale.focusItem('switch:1'))
    a.rerender({ enabled: false })
    b.rerender({ enabled: true })
    a.viewportApi.setViewport.mockClear()
    act(() => { stale.focusItem('switch:1'); stale.fitAll(); vi.advanceTimersByTime(1000) })
    expect(a.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(a.viewportApi.fitView).not.toHaveBeenCalled()
    expect(b.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels delayed corrections on unmount', () => {
    const scene = setup()
    act(() => scene.controller().focusItem('switch:1'))
    scene.unmount()
    scene.viewportApi.setViewport.mockClear()
    act(() => vi.advanceTimersByTime(1000))
    expect(scene.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('measures only the owning canvas when both contain the same inventory item', () => {
    const a = setup()
    const b = setup()
    vi.mocked(b.root.firstElementChild!.getBoundingClientRect).mockReturnValue(new DOMRect(100, 100, 200, 180))
    act(() => b.controller().focusItem('switch:1'))
    b.viewportApi.setViewport.mockClear()
    act(() => vi.advanceTimersByTime(1000))
    expect(b.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(a.viewportApi.setViewport).not.toHaveBeenCalled()
  })

  it('keeps corrections for programmatic moves but cancels them on user pan', async () => {
    const scene = setup()
    act(() => scene.controller().focusItem('switch:1'))
    act(() => scene.result.current.onMoveStart(null, { x: 0, y: 0, zoom: 1 }))
    expect(vi.getTimerCount()).toBe(2)
    act(() => scene.result.current.onMoveStart(new MouseEvent('mousedown'), { x: 20, y: 30, zoom: 1 }))
    scene.viewportApi.setViewport.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(scene.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not revive a stale controller after reactivation', () => {
    const scene = setup()
    const stale = scene.controller()
    scene.rerender({ enabled: false })
    scene.rerender({ enabled: true })
    act(() => { stale.focusItem('switch:1'); stale.fitAll() })
    expect(scene.viewportApi.setViewport).not.toHaveBeenCalled()
    expect(scene.viewportApi.fitView).not.toHaveBeenCalled()
    act(() => scene.controller().focusItem('switch:1'))
    expect(scene.viewportApi.setViewport).toHaveBeenCalledOnce()
  })

  it('retains 80/560ms corrections and replaces them for a newer focus request', () => {
    const scene = setup()
    act(() => scene.controller().focusItem('switch:1'))
    act(() => vi.advanceTimersByTime(79))
    expect(scene.viewportApi.setViewport).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1))
    expect(scene.viewportApi.setViewport).toHaveBeenCalledTimes(2)
    act(() => scene.controller().focusItem('switch:1'))
    expect(vi.getTimerCount()).toBe(2)
    act(() => vi.advanceTimersByTime(560))
    expect(scene.viewportApi.setViewport).toHaveBeenCalledTimes(5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts interrupted fit results without a late retry or an unhandled rejection', async () => {
    const scene = setup()
    scene.viewportApi.fitView.mockResolvedValue(false)
    await act(async () => {
      scene.controller().fitAll()
      scene.result.current.onMoveStart(new MouseEvent('mousedown'), { x: 20, y: 30, zoom: 1 })
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(scene.viewportApi.fitView).toHaveBeenCalledOnce()
    expect(scene.viewportApi.setViewport).not.toHaveBeenCalled()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    scene.viewportApi.fitView.mockRejectedValue(new Error('synthetic failure'))
    await act(async () => scene.controller().fitAll())
    expect(warning).toHaveBeenCalledExactlyOnceWith('Canvas viewport animation failed.')
  })

  it('does not cancel focus when React Flow supplies new helper function identities', () => {
    const scene = setup()
    act(() => scene.controller().focusItem('switch:1'))
    scene.viewportApi.setViewport = vi.fn().mockResolvedValue(true)
    scene.viewportApi.getViewport = vi.fn(() => ({ x: 0, y: 0, zoom: 1 }))
    scene.rerender({ enabled: true })
    expect(vi.getTimerCount()).toBe(2)
    expect(scene.viewportApi.setViewport).not.toHaveBeenCalled()
  })
})
