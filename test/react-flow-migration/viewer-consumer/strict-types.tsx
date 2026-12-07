import { SharedCanvasViewer, SharedSystemsViewer, SharedWorkbookViewer,
  type SharedCanvasViewerProps, type SharedSystemsViewerProps, type SharedWorkbookViewerProps,
  type ShareViewerInitialFocus } from '@homelab-inventory/viewer-react'

declare const canvas: SharedCanvasViewerProps
declare const systems: SharedSystemsViewerProps
declare const workbook: SharedWorkbookViewerProps
declare const focus: ShareViewerInitialFocus | undefined

export const strictConsumers = [
  <SharedCanvasViewer {...canvas} selectedItemId={undefined} selectedConnectionId={undefined} initialFocus={focus} />,
  <SharedSystemsViewer {...systems} selectedItemId={undefined} />,
  <SharedWorkbookViewer {...workbook} activeViewId={undefined} selectedItemId={undefined}
    selectedConnectionId={undefined} initialFocus={focus} />,
]
