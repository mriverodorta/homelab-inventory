import { useLayoutEffect } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import {
  NodeChangeset, ReactFlow, ReactFlowProvider, useNodesState, useReactFlowStoreApi,
  type Node, type NodeChange, type OnNodesChange, type ReactFlowStoreApi,
} from '@xyflow/react'
import { afterEach, describe, expect, it } from 'vitest'

type TestNode = Node<{ label: string }>
const nodeTypes = { fixture: () => <div>Fixture node</div> }

function mountFlow() {
  const changed: TestNode = { id: 'changed', type: 'fixture', position: { x: 10, y: 20 }, data: { label: 'Changed' } }
  const unchanged: TestNode = { id: 'unchanged', type: 'fixture', position: { x: 300, y: 20 }, data: { label: 'Unchanged' } }
  const initialNodes = [changed, unchanged]
  const received: NodeChangeset<TestNode>[] = []
  let latest = initialNodes
  let api: ReactFlowStoreApi<TestNode>
  let callback: OnNodesChange<TestNode>

  function Flow() {
    const store = useReactFlowStoreApi<TestNode>()
    const [nodes, , onNodesChange] = useNodesState(initialNodes)
    // Match the workbench's direct callback pass-through. Do not translate changes to arrays.
    const handleNodesChange: OnNodesChange<TestNode> = changes => {
      received.push(changes)
      onNodesChange(changes)
    }
    useLayoutEffect(() => { api = store; latest = nodes; callback = handleNodesChange })
    return <ReactFlow nodes={nodes} onNodesChange={handleNodesChange} nodeTypes={nodeTypes} width={800} height={600} />
  }
  render(<ReactFlowProvider><Flow /></ReactFlowProvider>)
  return {
    changed, unchanged, initialNodes, received,
    nodes: () => latest,
    emit: (changes: NodeChange<TestNode>[]) => act(() => api.optionsStore.getState().emitNodeChanges(changes)),
    pass: (changes: NodeChangeset<TestNode>) => act(() => callback(changes)),
  }
}

afterEach(cleanup)

describe('React Flow 13 real-library changesets', () => {
  it.each([
    { change: { id: 'changed', type: 'position', position: { x: 40, y: 52 }, dragging: true }, expected: { position: { x: 40, y: 52 }, dragging: true } },
    { change: { id: 'changed', type: 'select', selected: true }, expected: { selected: true } },
    { change: { id: 'changed', type: 'dimensions', dimensions: { width: 240, height: 120 }, setAttributes: true, resizing: false }, expected: { measured: { width: 240, height: 120 }, width: 240, height: 120, resizing: false } },
  ] satisfies { change: NodeChange<TestNode>; expected: Partial<TestNode> }[])('passes $change.type as a changeset without replacing untouched nodes', ({ change, expected }) => {
    const flow = mountFlow()
    flow.emit([change])
    expect(flow.received).toHaveLength(1)
    expect(Array.isArray(flow.received[0])).toBe(false)
    expect(flow.received[0]).toBeInstanceOf(NodeChangeset)
    expect(typeof flow.received[0].applyTo).toBe('function')
    expect(flow.nodes()[0]).toMatchObject(expected)
    expect(flow.nodes()[0]).not.toBe(flow.changed)
    expect(flow.nodes()[1]).toBe(flow.unchanged)
    expect(flow.changed.position).toEqual({ x: 10, y: 20 })
    expect(flow.changed.selected).toBeUndefined()
    expect(flow.changed.measured).toBeUndefined()
  })

  it('adds and removes nodes through the actual library callback', () => {
    const flow = mountFlow()
    const added: TestNode = { id: 'added', type: 'fixture', position: { x: 600, y: 20 }, data: { label: 'Added' } }
    flow.emit([{ id: added.id, type: 'add', item: added }])
    expect(flow.nodes().map(node => node.id)).toEqual(['changed', 'unchanged', 'added'])
    expect(flow.nodes()[0]).toBe(flow.changed)
    expect(flow.nodes()[1]).toBe(flow.unchanged)
    expect(flow.nodes()[2]).toEqual(added)
    flow.emit([{ id: 'added', type: 'remove' }])
    expect(flow.nodes()).toEqual(flow.initialNodes)
    expect(flow.nodes()[0]).toBe(flow.changed)
    expect(flow.nodes()[1]).toBe(flow.unchanged)
    expect(flow.received).toHaveLength(2)
    expect(flow.received.every(change => change instanceof NodeChangeset && !Array.isArray(change))).toBe(true)
  })

  it('applies a published NodeChangeset directly and preserves consecutive updates', () => {
    const flow = mountFlow()
    const change = new NodeChangeset<TestNode>([
      { id: 'changed', type: 'position', position: { x: 40, y: 52 }, dragging: true },
      { id: 'changed', type: 'select', selected: true },
    ])
    flow.pass(change)
    expect(flow.received[0]).toBe(change)
    flow.emit([{ id: 'changed', type: 'position', position: { x: 60, y: 72 }, dragging: false }])
    expect(flow.nodes()[0]).toMatchObject({ position: { x: 60, y: 72 }, dragging: false, selected: true })
    expect(flow.nodes()[1]).toBe(flow.unchanged)
    flow.emit([])
    expect(flow.received).toHaveLength(2)
  })
})
