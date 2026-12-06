import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CanvasViewportSurface } from '@/components/canvas/canvas-viewport-surface'

const flowProps = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
const controlProps = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  return {
    ...actual,
    ReactFlow: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
      flowProps.current = props
      return <div data-testid="react-flow">{props.children}</div>
    },
    Background: () => <div data-testid="background" />,
    Controls: (props: Record<string, unknown>) => {
      controlProps.current = props
      return <div data-testid="controls" />
    },
    MiniMap: () => <div data-testid="minimap" />,
  }
})

vi.mock('@/components/canvas-command-bar', () => ({
  CanvasCommandBar: () => <div data-testid="command-bar" />,
}))

function renderSurface(active: boolean, hasPlacements = true) {
  return render(<CanvasViewportSurface
    active={active}
    canvasRootRef={{ current: null }}
    droppableRef={() => undefined}
    isDropTarget={false}
    hasPlacements={hasPlacements}
    nodes={[]}
    edges={[]}
    flowEvents={{
      onPaneClick: vi.fn(), onMoveStart: vi.fn(), onNodesChange: vi.fn(), onNodeDragStop: vi.fn(),
      onPointerDownCapture: vi.fn(), onTouchStartCapture: vi.fn(), onEdgeClick: vi.fn(),
    }}
    nodeDragThreshold={4}
    snapItemsToGrid={false}
    initialViewport={null}
    onViewportChange={vi.fn()}
    forceRenderAllNodes={false}
    nodesDraggable
    activity={null}
    validationMessage={null}
    validationSeverity="error"
    commandBar={{} as never}
  />)
}

describe('CanvasViewportSurface', () => {
  it('removes active-only chrome and interactions while parked', () => {
    renderSurface(false)

    expect(screen.queryByTestId('command-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('controls')).not.toBeInTheDocument()
    expect(screen.queryByTestId('minimap')).not.toBeInTheDocument()
    expect(flowProps.current).toMatchObject({
      connectOnClick: false,
      nodesConnectable: false,
      nodesDraggable: false,
      panOnDrag: false,
      zoomOnScroll: false,
      zoomOnPinch: false,
      nodesFocusable: false,
      edgesFocusable: false,
      elementsSelectable: false,
    })
    for (const event of ['onPaneClick', 'onMoveStart', 'onNodesChange', 'onNodeDragStop', 'onMoveEnd',
      'onPointerDownCapture', 'onTouchStartCapture', 'onEdgeClick']) expect(flowProps.current[event]).toBeUndefined()
  })

  it('renders one active chrome set and preserves custom flow events while active', () => {
    renderSurface(true)

    expect(screen.getByTestId('command-bar')).toBeInTheDocument()
    expect(screen.getByTestId('controls')).toBeInTheDocument()
    expect(screen.getByTestId('minimap')).toBeInTheDocument()
    expect(flowProps.current).toMatchObject({
      minZoom: 0.1,
      maxZoom: 2,
      forceColorMode: 'light',
      elevateEdgesOnSelect: false,
      elevateNodesOnSelect: false,
      fitViewOptions: { padding: `${(1 - 1 / 1.1) * 50}%` },
    })
    expect(flowProps.current.onPaneClick).toBeTypeOf('function')
    expect(flowProps.current.onMoveStart).toBeTypeOf('function')
    expect(controlProps.current.fitViewOptions).toEqual({ padding: `${(1 - 1 / 1.1) * 50}%` })
  })

  it('leaves an empty canvas at its default viewport without fitting', () => {
    renderSurface(true, false)
    expect(flowProps.current.fitView).toBe(false)
    expect(flowProps.current.defaultViewport).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})
