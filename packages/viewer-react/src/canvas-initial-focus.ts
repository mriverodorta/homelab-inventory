import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export interface ShareViewerInitialFocus {
  publicViewId: string
  publicItemId: string
}

interface FocusModel {
  readonly publicViewId: string
  readonly nodes: ReadonlyArray<{
    readonly publicItemId: string
    readonly position: { readonly x: number; readonly y: number }
    readonly size: { readonly width: number; readonly height: number }
  }>
}

interface FocusViewport {
  getZoom: () => number
  setViewport: (viewport: { x: number; y: number; zoom: number }, options: { duration: number }) => unknown
}

export function useInitialCanvasFocus(
  model: FocusModel,
  initialFocus: ShareViewerInitialFocus | null | undefined,
  containerRef: RefObject<HTMLElement | null>,
) {
  const [request] = useState(() => {
    if (initialFocus?.publicViewId !== model.publicViewId) return null
    const node = model.nodes.find((entry) => entry.publicItemId === initialFocus.publicItemId)
    return node ? {
      publicViewId: model.publicViewId,
      x: node.position.x + node.size.width / 2,
      y: node.position.y + node.size.height / 2,
    } : null
  })
  const [viewport, setViewport] = useState<FocusViewport | null>(null)
  const consumed = useRef(false)
  const cleanup = useRef<(() => void) | null>(null)
  const cancel = useCallback(() => { consumed.current = true; cleanup.current?.() }, [])
  const initialize = useCallback((instance: FocusViewport) => {
    if (request && !consumed.current) setViewport(instance)
  }, [request])

  useEffect(() => {
    if (request && model.publicViewId !== request.publicViewId) consumed.current = true
    if (!request || !viewport || consumed.current) return
    let frame: number | null = null
    let observer: ResizeObserver | null = null
    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame)
      observer?.disconnect()
    }
    // Mobile inspectors can hide the canvas. Wait for real dimensions without polling.
    const schedule = () => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (consumed.current) return stop()
        const container = containerRef.current
        if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) return
        consumed.current = true
        stop()
        const currentZoom = viewport.getZoom()
        const zoom = Number.isFinite(currentZoom) ? Math.min(2, Math.max(0.1, currentZoom)) : 1
        // React Flow's store dimensions can lag visibility; use the measured surface.
        void viewport.setViewport({
          x: container.clientWidth / 2 - request.x * zoom,
          y: container.clientHeight / 2 - request.y * zoom,
          zoom,
        }, { duration: 0 })
      })
    }
    cleanup.current = stop
    if (containerRef.current) {
      observer = new ResizeObserver(schedule)
      observer.observe(containerRef.current)
    }
    schedule()
    return stop
  }, [containerRef, model.publicViewId, request, viewport])

  return { initialize, cancel }
}
