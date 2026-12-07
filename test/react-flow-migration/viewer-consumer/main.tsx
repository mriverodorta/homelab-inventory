import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createSharedCanvasModel, createSharedSystemsModel, createSharedWorkbookModel } from '@homelab-inventory/viewer-model'
import { SharedCanvasViewer, SharedWorkbookViewer, type ShareViewerIntent } from '@homelab-inventory/viewer-react'
import { getViewportForBounds } from '@xyflow/react'
import '@homelab-inventory/viewer-react/viewer.css'
import manifest from './manifest-v1.json'
import canvasBlob from './canvas-v1.json'
import systemsBlob from './systems-v1.json'
import './page.css'

const savedViewport = { x: 48, y: -24, zoom: 0.65 }
const canvas = createSharedCanvasModel(new URLSearchParams(location.search).get('viewport') === 'saved'
  ? { ...canvasBlob, viewport: savedViewport } : canvasBlob)
const systems = createSharedSystemsModel(systemsBlob)
const workbook = createSharedWorkbookModel(manifest)
const original = JSON.stringify({ canvas, systems, workbook })
const intents: ShareViewerIntent[] = []
const focusQuery = new URLSearchParams(location.search).get('focus')
const initialFocus = focusQuery ? {
  publicViewId: focusQuery === 'wrong-view' ? 'unknown_view' : canvas.publicViewId,
  publicItemId: focusQuery === 'unknown' ? 'unknown_item' : canvas.nodes[0].publicItemId,
} : null
// This observer exists only in the disposable consumer, never in package exports.
Object.assign(window, { __viewerProof: {
  original, snapshot: () => JSON.stringify({ canvas, systems, workbook }), intents,
  expectedFit: () => {
    const flow = document.querySelector('.react-flow')!
    return getViewportForBounds({ x: 96, y: 120, width: 672, height: 144 },
      flow.clientWidth, flow.clientHeight, 0.1, 2, `${(1 - 1 / 1.14) * 50}%`)
  },
} })

export function Consumer() {
  const [activeViewId, setActiveViewId] = useState(canvas.publicViewId)
  const [selectedItemId, setItem] = useState<string | null>(focusQuery === 'target' ? canvas.nodes[0].publicItemId : null)
  const [selectedConnectionId, setConnection] = useState<string | null>(null)
  const onIntent = (intent: ShareViewerIntent) => {
    intents.push(intent)
    if (intent.type === 'select-item') { setItem(intent.publicItemId); setConnection(null) }
    if (intent.type === 'select-connection') { setConnection(intent.publicConnectionId); setItem(null) }
    if (intent.type === 'clear-selection') { setItem(null); setConnection(null) }
    if (intent.type === 'select-view') { setActiveViewId(intent.publicViewId); setItem(null); setConnection(null) }
  }
  const props = { selectedItemId, selectedConnectionId, initialFocus, onIntent }
  return new URLSearchParams(location.search).get('layout') === 'embed'
    ? <section className="hi-share-viewer synthetic-embed" aria-label={workbook.title}>
        <header className="synthetic-embed-title">{workbook.title}</header>
        <SharedCanvasViewer model={canvas} {...props} />
      </section>
    : <SharedWorkbookViewer model={workbook} activeViewId={activeViewId}
        viewModels={{ [canvas.publicViewId]: canvas, [systems.publicViewId]: systems }} {...props} />
}

createRoot(document.getElementById('root')!).render(<Consumer />)
