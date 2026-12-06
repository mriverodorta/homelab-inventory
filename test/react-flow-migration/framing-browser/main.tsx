import React, { useCallback, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react'
import { SharedCanvasViewer } from '@homelab-inventory/viewer-react'
import { createSharedCanvasModel } from '@homelab-inventory/viewer-model'
import '@homelab-inventory/viewer-react/viewer.css'
import { CANVAS_INITIAL_FIT_PADDING, CANVAS_FIT_ALL_PADDING } from '../../../src/components/canvas/canvas-framing'
import { useCanvasViewportController } from '../../../src/components/canvas/use-canvas-viewport-controller'
import type { CanvasController } from '../../../src/components/workbench-canvas-contract'
import { createEmptyProject } from '../../../src/lib/project'
import baseline from '../framing-v12.json'
import './page.css'

const index = Number(new URLSearchParams(location.search).get('case'))
const fixture = baseline.cases[index]
if (!fixture) throw new Error('Unknown synthetic framing case.')
const { bounds, scene, mode } = fixture
const item = { publicItemId: 'item_synthetic_1', type: 'switch', name: `Synthetic ${scene}`, source: { type: 'custom', definition: {} }, ports: [] }
const model = createSharedCanvasModel({
  shareContractVersion: 1, schemaVersion: 1, viewType: 'canvas', publicViewId: 'view_synthetic_1',
  items: scene === 'empty' ? [] : [item], connections: [],
  nodes: scene === 'empty' ? [] : [{ publicItemId: item.publicItemId, publicNodeId: 'node_synthetic_1', position: { x: bounds.x, y: bounds.y }, size: { width: bounds.width, height: bounds.height } }],
  viewport: { x: 0, y: 0, zoom: 1 },
})
const nodes = model.nodes.map(node => ({ id: node.publicNodeId, position: node.position, width: node.size.width, height: node.size.height, style: node.size, data: { label: item.name } }))
const project = createEmptyProject([])
export function ApplicationScene() {
  const canvasRootRef = useRef<HTMLDivElement>(null)
  const controller = useRef<CanvasController | null>(null)
  const viewportApi = useReactFlow()
  const onViewportReady = useCallback((value: CanvasController) => { controller.current = value }, [])
  const { onMoveStart } = useCanvasViewportController({ project, canvasRootRef, viewportApi, onViewportReady })
  return <div ref={canvasRootRef} className="synthetic-scene">
    <ReactFlow nodes={nodes} minZoom={0.1} maxZoom={2} forceColorMode="light" fitView={nodes.length > 0}
      onMoveStart={onMoveStart}
      fitViewOptions={{ padding: mode === 'initial' ? CANVAS_INITIAL_FIT_PADDING : CANVAS_FIT_ALL_PADDING }}
      proOptions={{ hideAttribution: true }} />
    <button className="synthetic-fit" onClick={async () => {
      await viewportApi.setViewport({ x: -200, y: -200, zoom: 1.8 })
      controller.current?.fitAll()
    }}>Animate fit</button>
  </div>
}
createRoot(document.getElementById('root')!).render(mode === 'viewer'
  ? <div className="hi-share-viewer synthetic-viewer"><SharedCanvasViewer model={model} onIntent={() => {}} /></div>
  : <ReactFlowProvider><ApplicationScene /></ReactFlowProvider>)
