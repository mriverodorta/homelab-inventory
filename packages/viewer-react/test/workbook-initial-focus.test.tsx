import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SharedCanvasModel, SharedSystemsModel, SharedWorkbookModel } from '@homelab-inventory/viewer-model'
import type { SharedCanvasViewerProps } from '../src/canvas-viewer'
import { SharedWorkbookViewer } from '../src/workbook-viewer'

const captured = vi.hoisted(() => ({ props: null as SharedCanvasViewerProps | null }))
vi.mock('../src/canvas-viewer', () => ({
  SharedCanvasViewer: (props: SharedCanvasViewerProps) => { captured.props = props; return null },
}))

const focus = { publicViewId: 'view_canvas', publicItemId: 'item_host' }
const canvas: SharedCanvasModel = { publicViewId: 'view_canvas', items: [], nodes: [], connections: [] }
const systems: SharedSystemsModel = { publicViewId: 'view_systems', rows: [] }
const workbook: SharedWorkbookModel = {
  projectPublicId: 'project_test', projectLabel: 'Synthetic project', title: 'Synthetic share',
  initialViewPublicId: 'view_canvas', description: '',
  views: [
    { publicViewId: 'view_canvas', name: 'Canvas', type: 'canvas', schemaVersion: 1, contentHash: 'a'.repeat(64), sortOrder: 0 },
    { publicViewId: 'view_systems', name: 'Systems', type: 'systems', schemaVersion: 1, contentHash: 'b'.repeat(64), sortOrder: 1 },
  ],
}
const props = { model: workbook, viewModels: { view_canvas: canvas, view_systems: systems }, onIntent: vi.fn() }

describe('workbook entry focus', () => {
  it.each([undefined, null])('keeps an absent entry target disabled (%s)', (initialFocus) => {
    const { rerender } = render(<SharedWorkbookViewer {...props} initialFocus={initialFocus} />)
    expect(captured.props?.initialFocus).toBeNull()
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} />)
    expect(captured.props?.initialFocus).toBeNull()
  })

  it('does not capture a target without an initial view descriptor', () => {
    const { rerender } = render(<SharedWorkbookViewer {...props} model={{ ...workbook, views: [] }} initialFocus={focus} />)
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} />)
    expect(captured.props?.initialFocus).toBeNull()
  })

  it('retains the entry target while the initial model loads, independently of selection', () => {
    const { rerender } = render(<SharedWorkbookViewer {...props} viewModels={{}} initialFocus={focus} />)
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} selectedItemId="another_item" />)
    expect(captured.props?.initialFocus).toEqual(focus)
    rerender(<SharedWorkbookViewer {...props} initialFocus={{ ...focus, publicItemId: 'another_item' }} />)
    expect(captured.props?.initialFocus).toEqual(focus)
  })

  it('does not repeat entry focus after leaving and returning to the canvas', () => {
    const { rerender } = render(<SharedWorkbookViewer {...props} initialFocus={focus} />)
    expect(captured.props?.initialFocus).toEqual(focus)
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} activeViewId="view_systems" />)
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} activeViewId="view_canvas" />)
    expect(captured.props?.initialFocus).toBeNull()
  })

  it('ignores targets for another initial view and targets supplied later', () => {
    const { rerender } = render(<SharedWorkbookViewer {...props} initialFocus={{ ...focus, publicViewId: 'unknown_view' }} />)
    expect(captured.props?.initialFocus).toBeNull()
    rerender(<SharedWorkbookViewer {...props} initialFocus={focus} />)
    expect(captured.props?.initialFocus).toBeNull()
  })
})
