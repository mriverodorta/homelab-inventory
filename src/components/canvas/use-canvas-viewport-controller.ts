import type { ReactFlowInstance, OnMove, Viewport } from '@xyflow/react'
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { CableFlowEdge } from '@/components/cable-edge'
import type {
  CanvasController,
  CanvasFocusOptions,
} from '@/components/workbench-canvas-contract'
import { getCanvasNodeId, type WorkbenchFlowNode } from '@/components/canvas/flow-reconciliation'
import { getCanvasItemHeight, getCanvasItemWidth } from '@/lib/project'
import type { ProjectState } from '@/types/inventory'
import { CANVAS_FIT_ALL_PADDING } from './canvas-framing'

const INSPECTOR_DRAWER_SELECTOR = '[data-testid="inspector-drawer"]'
const FOCUS_MARGIN = 72

type CanvasViewportApi = Pick<
  ReactFlowInstance<WorkbenchFlowNode, CableFlowEdge>,
  'fitView' | 'getViewport' | 'screenToFlowPosition' | 'setViewport'
>

type UseCanvasViewportControllerOptions = {
  enabled?: boolean
  project: ProjectState
  canvasRootRef: RefObject<HTMLElement | null>
  viewportApi: CanvasViewportApi
  onViewportReady: (canvasController: CanvasController) => void
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum)
}

export function useCanvasViewportController({
  enabled = true,
  project,
  canvasRootRef,
  viewportApi,
  onViewportReady,
}: UseCanvasViewportControllerOptions) {
  const { fitView, getViewport, screenToFlowPosition, setViewport } = viewportApi
  const activeRef = useRef(false)
  const generationRef = useRef(0)
  const timersRef = useRef(new Set<number>())
  const animationRef = useRef<Promise<boolean> | null>(null)
  const viewportApiRef = useRef(viewportApi)
  useLayoutEffect(() => { viewportApiRef.current = viewportApi })

  const cancelCorrections = useCallback(() => {
    generationRef.current++
    for (const timer of timersRef.current) window.clearTimeout(timer)
    timersRef.current.clear()
  }, [])

  const runAnimation = useCallback((animation: Promise<boolean>) => {
    animationRef.current = animation
    void animation.catch(() => {
      console.warn('Canvas viewport animation failed.')
    }).finally(() => {
      if (animationRef.current === animation) animationRef.current = null
    })
  }, [])

  useLayoutEffect(() => {
    activeRef.current = enabled
    return () => {
      activeRef.current = false
      cancelCorrections()
      if (animationRef.current) {
        // An immediate transform interrupts React Flow's in-flight D3 transition.
        const api = viewportApiRef.current
        runAnimation(api.setViewport(api.getViewport(), { duration: 0 }))
      }
    }
  }, [enabled, cancelCorrections, runAnimation])

  const onMoveStart: OnMove = useCallback(event => {
    // Programmatic transitions have no input event; only user input cancels focus correction.
    if (event) cancelCorrections()
  }, [cancelCorrections])

  const correctFocusViewport = useCallback(
    (placedItemId: string) => {
      const rootRect = canvasRootRef.current?.getBoundingClientRect()
      const item = project.items[placedItemId]

      if (!rootRect || !item) return

      const nodeElement = canvasRootRef.current?.querySelector(
        `[data-testid="rf__node-${getCanvasNodeId(item)}"]`,
      )
      const rectangles = [nodeElement]
        .filter((element): element is Element => Boolean(element))
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)

      if (rectangles.length === 0) return

      const drawer = document.querySelector(INSPECTOR_DRAWER_SELECTOR)
      const drawerRect = drawer?.getAttribute('aria-hidden') === 'true'
        ? null
        : drawer?.getBoundingClientRect()
      const visibleRight = drawerRect
        ? Math.max(rootRect.left, Math.min(rootRect.right, drawerRect.left))
        : rootRect.right
      const bounds = {
        left: Math.min(...rectangles.map((rect) => rect.left)),
        right: Math.max(...rectangles.map((rect) => rect.right)),
        top: Math.min(...rectangles.map((rect) => rect.top)),
        bottom: Math.max(...rectangles.map((rect) => rect.bottom)),
      }
      const viewport = getViewport()
      const horizontalMargin = 24
      const verticalMargin = 28
      const availableWidth = visibleRight - rootRect.left
      const boundsWidth = bounds.right - bounds.left
      const canFitHorizontally = boundsWidth <= availableWidth - horizontalMargin * 2
      let nextX = viewport.x
      let nextY = viewport.y

      if (bounds.right > visibleRight - horizontalMargin) {
        nextX -= bounds.right - (visibleRight - horizontalMargin)
      }

      if (canFitHorizontally && bounds.left < rootRect.left + horizontalMargin) {
        nextX += rootRect.left + horizontalMargin - bounds.left
      }

      if (bounds.bottom > rootRect.bottom - verticalMargin) {
        nextY -= bounds.bottom - (rootRect.bottom - verticalMargin)
      }

      if (bounds.top < rootRect.top + verticalMargin) {
        nextY += rootRect.top + verticalMargin - bounds.top
      }

      if (Math.abs(nextX - viewport.x) <= 1 && Math.abs(nextY - viewport.y) <= 1) return

      runAnimation(setViewport({ ...viewport, x: nextX, y: nextY }, { duration: 220 }))
    },
    [canvasRootRef, getViewport, project.items, runAnimation, setViewport],
  )

  const focusItem = useCallback(
    (itemId: string, _options: CanvasFocusOptions = {}) => {
      if (!activeRef.current) return
      cancelCorrections()
      const placedItemId = project.placements.some((candidate) => candidate.serverId === itemId)
        ? itemId
        : project.assignments.find((assignment) => assignment.itemId === itemId)?.serverId ?? itemId
      const placement = project.placements.find((candidate) => candidate.serverId === placedItemId)
      const rootRect = canvasRootRef.current?.getBoundingClientRect()

      if (!placement || !rootRect) return

      const focusWidth = getCanvasItemWidth(project, placedItemId)
      const focusHeight = getCanvasItemHeight(project, placedItemId)
      const drawer = document.querySelector(INSPECTOR_DRAWER_SELECTOR)
      const drawerRect = drawer?.getAttribute('aria-hidden') === 'true'
        ? null
        : drawer?.getBoundingClientRect()
      const visibleRight = drawerRect
        ? Math.max(rootRect.left, Math.min(rootRect.right, drawerRect.left))
        : rootRect.right
      const availableWidth = Math.max(280, visibleRight - rootRect.left)
      const availableHeight = Math.max(280, rootRect.height)
      const zoom = clamp(
        Math.min(
          0.95,
          (availableWidth - FOCUS_MARGIN) / focusWidth,
          (availableHeight - FOCUS_MARGIN) / focusHeight,
        ),
        0.25,
        0.95,
      )
      const focusCenter = {
        x: placement.x + focusWidth / 2,
        y: placement.y + focusHeight / 2,
      }
      const viewport: Viewport = {
        x: availableWidth / 2 - focusCenter.x * zoom,
        y: availableHeight / 2 - focusCenter.y * zoom,
        zoom,
      }

      runAnimation(setViewport(viewport, { duration: 500 }))
      const generation = generationRef.current
      for (const delay of [80, 560]) {
        const timer = window.setTimeout(() => {
          timersRef.current.delete(timer)
          if (activeRef.current && generationRef.current === generation) correctFocusViewport(placedItemId)
        }, delay)
        timersRef.current.add(timer)
      }
    },
    [cancelCorrections, canvasRootRef, correctFocusViewport, project, runAnimation, setViewport],
  )

  useEffect(() => {
    if (!enabled) return
    let registered = true
    onViewportReady({
      screenToFlowPosition,
      getViewportZoom: () => getViewport().zoom,
      focusItem: (...args) => { if (registered) focusItem(...args) },
      fitAll: () => {
        if (!registered || !activeRef.current) return
        cancelCorrections()
        runAnimation(fitView({
          padding: CANVAS_FIT_ALL_PADDING,
          duration: 500,
        }))
      },
    })
    return () => { registered = false }
  }, [cancelCorrections, enabled, fitView, focusItem, getViewport, onViewportReady, runAnimation, screenToFlowPosition])

  return { onMoveStart }
}
