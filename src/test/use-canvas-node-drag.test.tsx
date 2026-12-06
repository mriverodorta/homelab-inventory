import { act, renderHook } from '@testing-library/react'
import { NodeChangeset, useNodesState } from '@xyflow/react'
import { describe, expect, it, vi } from 'vitest'
import { useCanvasNodeDrag } from '@/components/canvas/use-canvas-node-drag'
import type { WorkbenchFlowNode } from '@/components/canvas/flow-reconciliation'
import { snapToGrid } from '@/components/workbench-canvas-contract'
import { createEmptyProject } from '@/lib/project'
import { buildCanvasProjectIndex } from '@/lib/canvas-project-index'

const project = createEmptyProject([1, 2, 3].map(id => ({ id, type: 'switch', name: `Synthetic switch ${id}` })))
const canvasIndex = buildCanvasProjectIndex(project)
const saved: WorkbenchFlowNode[] = [1, 2, 3].map(id => ({
  id: `equipment-node:switch:${id}`, type: 'equipment', position: { x: id * 48, y: 24 },
  data: {
    project, canvasIndex, itemId: `switch:${id}`, requiredHandleIds: new Set<string>(),
    selectedItemId: null, focusedItemIds: [], focusActive: false, spotlightItemId: null,
    pendingEndpoint: null, draggingEndpoint: null,
    onSelect() {}, onEndpointClick() {}, onEndpointDragStart() {}, onEndpointDrop() {},
  },
}))

function setup(snapItemsToGrid = false, succeeds = true) {
  const onMoveItem = vi.fn(async () => succeeds)
  const onMoveItems = vi.fn(async () => succeeds)
  const resetTouchNodeDragGate = vi.fn()
  const hook = renderHook(() => {
    const [nodes, setNodes, onNodesChange] = useNodesState(saved)
    const stop = useCanvasNodeDrag({ flowNodes: saved, setNodes, snapItemsToGrid, onMoveItem, onMoveItems, resetTouchNodeDragGate })
    return { nodes, onNodesChange, stop }
  })
  return { ...hook, onMoveItem, onMoveItems, resetTouchNodeDragGate }
}

describe('canvas drag persistence with v13 changesets', () => {
  for (const snap of [false, true]) {
    for (const count of [1, 2]) {
      for (const succeeds of [false, true]) {
        it(`${count} nodes, snap ${snap}, persistence ${succeeds}`, async () => {
          const scene = setup(snap, succeeds)
          const moved = saved.slice(0, count).map(node => ({ ...node, position: { x: 89, y: -37 } }))
          act(() => scene.result.current.onNodesChange(new NodeChangeset(moved.map(node => ({
            type: 'position' as const, id: node.id, position: node.position, dragging: true,
          })))))
          expect(scene.onMoveItem).not.toHaveBeenCalled()
          expect(scene.onMoveItems).not.toHaveBeenCalled()
          await act(async () => { await scene.result.current.stop(new MouseEvent('mouseup'), moved[0], moved) })
          const position = { x: snap ? snapToGrid(89) : 89, y: snap ? snapToGrid(-37) : -37 }
          if (count === 1) {
            expect(scene.onMoveItem).toHaveBeenCalledExactlyOnceWith('switch:1', position)
            expect(scene.onMoveItems).not.toHaveBeenCalled()
          } else {
            expect(scene.onMoveItem).not.toHaveBeenCalled()
            expect(scene.onMoveItems).toHaveBeenCalledExactlyOnceWith([1, 2].map(id => ({ serverId: `switch:${id}`, ...position })))
          }
          expect(scene.resetTouchNodeDragGate).toHaveBeenCalledOnce()
          for (let index = 0; index < count; index++) {
            expect(scene.result.current.nodes[index].position).toEqual(succeeds ? position : saved[index].position)
          }
          expect(scene.result.current.nodes[2]).toBe(saved[2])
        })
      }
    }
  }

  it('uses the stopped node when the library provides an empty dragged-node list', async () => {
    const scene = setup()
    await act(async () => { await scene.result.current.stop(new MouseEvent('mouseup'), saved[0], []) })
    expect(scene.onMoveItem).toHaveBeenCalledExactlyOnceWith('switch:1', saved[0].position)
    expect(scene.onMoveItems).not.toHaveBeenCalled()
    expect(scene.resetTouchNodeDragGate).toHaveBeenCalledOnce()
  })
})
