import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useInitialCanvasFocus as useFocus } from '../src/canvas-initial-focus'

const target = { publicViewId: 'view_canvas', publicItemId: 'item_host' }
const model = {
  publicViewId: target.publicViewId,
  nodes: [{ publicItemId: target.publicItemId, position: { x: 300, y: -100 }, size: { width: 200, height: 80 } }],
}
let surface: { current: HTMLDivElement }
function useInitialCanvasFocus(view: typeof model, focus?: typeof target | null, container = surface) {
  return useFocus(view, focus, container)
}

describe('initial canvas focus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    surface = { current: document.createElement('div') }
    Object.defineProperties(surface.current, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('centers once at the existing zoom, including StrictMode effect replay', () => {
    const api = { getZoom: () => 0.65, setViewport: vi.fn() }
    const { result, rerender } = renderHook(
      () => useInitialCanvasFocus(model, target),
      { wrapper: StrictMode },
    )
    act(() => result.current.initialize(api))
    act(() => vi.runAllTimers())
    expect(api.setViewport).toHaveBeenCalledExactlyOnceWith({ x: 140, y: 339, zoom: 0.65 }, { duration: 0 })
    rerender()
    act(() => result.current.initialize(api))
    act(() => vi.runAllTimers())
    expect(api.setViewport).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, null, { ...target, publicViewId: 'other_view' }, { ...target, publicItemId: 'unknown' }])(
    'does not move for absent or unmatched targets: %s', (focus) => {
      const api = { getZoom: vi.fn(() => 1), setViewport: vi.fn() }
      const { result } = renderHook(() => useInitialCanvasFocus(model, focus))
      act(() => result.current.initialize(api))
      act(() => vi.runAllTimers())
      expect(api.setViewport).not.toHaveBeenCalled()
      expect(api.getZoom).not.toHaveBeenCalled()
    },
  )

  it.each([0.01, 4])('clamps zoom %s to the supported range', (zoom) => {
    const api = { getZoom: () => zoom, setViewport: vi.fn() }
    const { result } = renderHook(() => useInitialCanvasFocus(model, target))
    act(() => result.current.initialize(api))
    act(() => vi.runAllTimers())
    const clamped = zoom < 0.1 ? 0.1 : 2
    expect(api.setViewport).toHaveBeenCalledWith({ x: 400 - 400 * clamped, y: 300 + 60 * clamped, zoom: clamped }, { duration: 0 })
  })

  it.each(['before-init', 'after-init'])('lets user input cancel centering %s', (timing) => {
    const api = { getZoom: () => 1, setViewport: vi.fn() }
    const { result } = renderHook(() => useInitialCanvasFocus(model, target))
    if (timing === 'before-init') act(() => result.current.cancel())
    act(() => result.current.initialize(api))
    if (timing === 'after-init') act(() => result.current.cancel())
    act(() => vi.runAllTimers())
    expect(api.setViewport).not.toHaveBeenCalled()
  })

  it('cancels on unmount', () => {
    const api = { getZoom: () => 1, setViewport: vi.fn() }
    const { result, unmount } = renderHook(() => useInitialCanvasFocus(model, target))
    act(() => result.current.initialize(api))
    unmount()
    act(() => vi.runAllTimers())
    expect(api.setViewport).not.toHaveBeenCalled()
  })

  it('never follows subsequent target or view changes', () => {
    const api = { getZoom: () => 1, setViewport: vi.fn() }
    const { result, rerender } = renderHook(
      ({ view, focus }) => useInitialCanvasFocus(view, focus),
      { initialProps: { view: model, focus: target } },
    )
    act(() => result.current.initialize(api))
    rerender({ view: { ...model, publicViewId: 'other_view' }, focus: target })
    rerender({ view: model, focus: target })
    act(() => vi.runAllTimers())
    expect(api.setViewport).not.toHaveBeenCalled()
  })

  it('does not adopt a target supplied after initial render', () => {
    const api = { getZoom: () => 1, setViewport: vi.fn() }
    const { result, rerender } = renderHook(
      ({ focus }) => useInitialCanvasFocus(model, focus),
      { initialProps: { focus: null as typeof target | null } },
    )
    rerender({ focus: target })
    act(() => result.current.initialize(api))
    act(() => vi.runAllTimers())
    expect(api.setViewport).not.toHaveBeenCalled()
  })

  it('waits for a hidden canvas to become visible without polling, then removes its observer', () => {
    let resize = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe() {}
      disconnect = disconnect
    })
    const element = document.createElement('div')
    Object.defineProperties(element, {
      clientWidth: { value: 0, configurable: true }, clientHeight: { value: 0, configurable: true },
    })
    const container = { current: element }
    const api = { getZoom: () => 0.65, setViewport: vi.fn() }
    const { result } = renderHook(() => useInitialCanvasFocus(model, target, container))
    act(() => result.current.initialize(api))
    act(() => vi.runAllTimers())
    expect(api.setViewport).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    Object.defineProperties(element, { clientWidth: { value: 390 }, clientHeight: { value: 600 } })
    act(() => resize())
    act(() => vi.runAllTimers())
    expect(api.setViewport).toHaveBeenCalledExactlyOnceWith({ x: -65, y: 339, zoom: 0.65 }, { duration: 0 })
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})
