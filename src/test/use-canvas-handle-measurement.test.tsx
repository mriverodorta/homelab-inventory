import { StrictMode, useLayoutEffect } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { Position, ReactFlow, ReactFlowProvider, useReactFlowStoreApi } from '@xyflow/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasHandleMeasurement } from '@/components/canvas/use-canvas-handle-measurement'
import type { WorkbenchFlowNode } from '@/components/canvas/flow-reconciliation'
import type { CableFlowEdge } from '@/components/cable-edge'
import { buildCanvasProjectIndex } from '@/lib/canvas-project-index'
import { createEmptyProject } from '@/lib/project'

const project = createEmptyProject([{ id: 1, type: 'switch', name: 'Synthetic switch' }])
project.placements = [{ serverId: 'switch:1', x: 0, y: 0 }]
const requiredHandleIds = new Set(['source-right'])
const flowNodes: WorkbenchFlowNode[] = [{
  id: 'equipment-node:switch:1', type: 'equipment', position: { x: 0, y: 0 },
  data: {
    project, canvasIndex: buildCanvasProjectIndex(project), itemId: 'switch:1', requiredHandleIds,
    selectedItemId: null, focusedItemIds: [], focusActive: false, spotlightItemId: null,
    pendingEndpoint: null, draggingEndpoint: null,
    onSelect() {}, onEndpointClick() {}, onEndpointDragStart() {}, onEndpointDrop() {},
  },
}]
const canvasHandleIndex = new Map([['switch:1', requiredHandleIds]])
const affectedItemIds = new Set<string>()
const nodeTypes = { equipment: () => <div>Measured node</div> }
type FlowApi = ReturnType<typeof useReactFlowStoreApi<WorkbenchFlowNode, CableFlowEdge>>
type FlowStore = FlowApi['nodesStore']
type Measurement = ReturnType<typeof useCanvasHandleMeasurement>

let store: FlowStore
let flowApi: FlowApi
let measurement: Measurement
let frames: Map<number, FrameRequestCallback>
let nextFrame: number

function Probe({ enabled }: { enabled: boolean }) {
  const api = useReactFlowStoreApi<WorkbenchFlowNode, CableFlowEdge>()
  const result = useCanvasHandleMeasurement({ enabled, project, flowNodes, canvasHandleIndex, affectedItemIds })
  useLayoutEffect(() => { flowApi = api; store = api.nodesStore; measurement = result })
  return null
}

function Scene({ enabled = true, probeKey = 'measurement' }: { enabled?: boolean; probeKey?: string }) {
  return <ReactFlowProvider initialNodes={flowNodes} initialWidth={800} initialHeight={600}>
    <ReactFlow nodes={flowNodes} nodeTypes={nodeTypes} width={800} height={600}>
      <Probe key={probeKey} enabled={enabled} />
    </ReactFlow>
  </ReactFlowProvider>
}

function flushFrames() {
  for (let pass = 0; frames.size && pass < 20; pass++) {
    const pending = [...frames.entries()]
    frames.clear()
    act(() => { for (const [, callback] of pending) callback(performance.now()) })
  }
  expect(frames.size).toBe(0)
}

function setMeasuredHandle(x = 100, missing = false) {
  const state = store.getState()
  const node = state.nodeLookup.get(flowNodes[0].id)!
  node.internals.handleBounds = {
    source: missing ? [] : [{ id: 'source-right', nodeId: node.id, type: 'source', position: Position.Right, x, y: 20, width: 8, height: 8 }],
    target: [],
  }
  act(() => store.setState({ nodeLookup: new Map(state.nodeLookup) }))
}

beforeEach(() => {
  frames = new Map()
  nextFrame = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('useCanvasHandleMeasurement with the real React Flow store', () => {
  it('measures initial geometry and preserves equivalent geometry identity', () => {
    render(<Scene />)
    flushFrames()
    setMeasuredHandle()
    flushFrames()
    const before = measurement.measuredHandleGeometry
    expect(before[0].source[0].x).toBe(100)
    expect(measurement.geometryMeasurementPending).toBe(false)
    expect(measurement.forceRenderAllNodes).toBe(false)
    setMeasuredHandle()
    flushFrames()
    expect(measurement.measuredHandleGeometry).toBe(before)
  })

  it('retains required handles during disappearance and accepts their measured return', () => {
    render(<Scene />)
    flushFrames()
    setMeasuredHandle()
    flushFrames()
    const before = measurement.measuredHandleGeometry
    setMeasuredHandle(100, true)
    flushFrames()
    expect(measurement.measuredHandleGeometry).toBe(before)
    setMeasuredHandle(112)
    flushFrames()
    expect(measurement.measuredHandleGeometry[0].source[0].x).toBe(before[0].source[0].x + 12)
  })

  it('observes measured changes when the node lookup and nodes retain their references', () => {
    render(<Scene />)
    flushFrames()
    setMeasuredHandle()
    flushFrames()
    const before = measurement.measuredHandleGeometry
    const state = store.getState()
    state.nodeLookup.get(flowNodes[0].id)!.internals.handleBounds!.source![0].x = 112
    act(() => store.setState({ nodeLookup: state.nodeLookup }))
    expect(store.getState().nodes).toBe(state.nodes)
    expect(store.getState().nodeLookup).toBe(state.nodeLookup)
    flushFrames()
    expect(measurement.measuredHandleGeometry[0].source[0].x).toBe(before[0].source[0].x + 12)
  })

  it('cancels pending work when parked and measures the latest geometry on reactivation', () => {
    const view = render(<Scene />)
    flushFrames()
    setMeasuredHandle()
    view.rerender(<Scene enabled={false} />)
    flushFrames()
    const before = measurement.measuredHandleGeometry
    setMeasuredHandle(124)
    expect(frames.size).toBe(0)
    expect(measurement.measuredHandleGeometry).toBe(before)
    view.rerender(<Scene />)
    flushFrames()
    expect(measurement.measuredHandleGeometry[0].source[0].x).toBe(124)
    setMeasuredHandle(136)
    expect(frames.size).toBeGreaterThan(0)
    view.unmount()
    expect(frames.size).toBe(0)
  })

  it('cleans up repeated StrictMode setup and unmount', () => {
    const view = render(<StrictMode><Scene enabled={false} /></StrictMode>)
    flushFrames()
    const subscribe = store.subscribe
    let activeSubscriptions = 0
    const subscriptionSpy = vi.spyOn(store, 'subscribe').mockImplementation(listener => {
      activeSubscriptions++
      const unsubscribe = subscribe(listener)
      return () => { activeSubscriptions--; unsubscribe() }
    })
    view.rerender(<StrictMode><Scene probeKey="strict-remount" /></StrictMode>)
    flushFrames()
    expect(subscriptionSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(activeSubscriptions).toBe(1)
    setMeasuredHandle()
    flushFrames()
    expect(measurement.measuredHandleGeometry[0].source[0].x).toBe(100)
    setMeasuredHandle(112)
    view.unmount()
    expect(activeSubscriptions).toBe(0)
    expect(frames.size).toBe(0)
  })

  it('subscribes only while active and coalesces nodes-store notifications into one frame', () => {
    const view = render(<Scene enabled={false} />)
    flushFrames()
    const subscribe = store.subscribe
    let activeSubscriptions = 0
    vi.spyOn(store, 'subscribe').mockImplementation(listener => {
      activeSubscriptions++
      const unsubscribe = subscribe(listener)
      return () => { activeSubscriptions--; unsubscribe() }
    })
    view.rerender(<Scene />)
    flushFrames()
    expect(activeSubscriptions).toBe(1)
    setMeasuredHandle()
    flushFrames()
    const before = measurement.measuredHandleGeometry
    act(() => {
      for (let i = 0; i < 10; i++) store.setState({})
    })
    expect(frames.size).toBe(1)
    flushFrames()
    expect(measurement.measuredHandleGeometry).toBe(before)
    act(() => {
      flowApi.viewportStore.setState({ transform: [10, 20, 1.2] })
      flowApi.optionsStore.setState({ nodesDraggable: false })
    })
    expect(frames.size).toBe(0)
    view.rerender(<Scene enabled={false} />)
    expect(activeSubscriptions).toBe(0)
    act(() => store.setState({}))
    expect(frames.size).toBe(0)
    view.rerender(<Scene />)
    flushFrames()
    expect(activeSubscriptions).toBe(1)
    act(() => store.setState({}))
    expect(frames.size).toBe(1)
    view.unmount()
    expect(activeSubscriptions).toBe(0)
    expect(frames.size).toBe(0)
  })
})
