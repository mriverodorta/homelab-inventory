# @homelab-inventory/viewer-react

Reusable read-only React components for Homelab Inventory Systems, Canvas, workbook tabs, and Inspector views.

## API

- `SharedWorkbookViewer`
- `SharedSystemsViewer`
- `SharedCanvasViewer`
- `SharedInspector`
- `ShareViewerIntent`
- `ShareViewerInitialFocus`

Import `@homelab-inventory/viewer-react/viewer.css` once in the consuming application. Styles are scoped beneath `.hi-share-viewer`.

`SharedWorkbookViewer` supplies that root class for the full-page layout. When
composing an embed with `SharedCanvasViewer` directly, supply a
`.hi-share-viewer` parent and a bounded height. Use the public exports and CSS;
do not import private application components or recreate the viewer styles.

The Canvas uses XYFlow only for pan, zoom, fit, centering, and selection. It does not include drag and drop, editing, route calculation, workers, persistence, API clients, or authentication.

## Canvas Style Compatibility (0.2.0)

Version 0.2.0 pins React Flow to `13.0.3`. The viewer explicitly keeps
light colors regardless of the operating system preference and does not elevate
selected edges. Its fit button preserves v12 framing: numeric padding `0.14`
becomes approximately `6.14035%` on each side, not `14%` or `0.14px`.
React Flow 13 rounds viewport-relative padding to integer pixels. Browser
checks use the actual client dimensions and public geometry helper for those
rounding boundaries. Hidden, non-connectable node anchors keep shared cables
visible and selectable without adding editing controls.

The exported CSS imports `@xyflow/react/style.css`, which uses the `xyflow`
layer. Standalone consumers do not need Tailwind. Tailwind hosts should declare
their layer order before any imports:

```css
@layer theme, base, xyflow, components, utilities;
```

Existing props, intents, saved viewports, and share contracts retain their behavior.
`SharedCanvasViewer` and `SharedWorkbookViewer` additionally accept optional
`initialFocus: { publicViewId, publicItemId } | null`. Supply the validated entry
deep link when mounting the viewer. It centers that canvas item once, at the
current saved zoom clamped to 10%-200%, without animation or selection intents.
Ordinary selection remains independent and does not move the viewport.
Absent, unknown, or mismatched targets leave the viewport unchanged. Pointer,
wheel, or keyboard input cancels pending centering. Leaving the initial view
discards the request; returning does not center again. Later prop changes do not
create another entry request. Remount for a new share entry. The workbook can
wait for its initial view model before forwarding the request. If a mobile
Inspector hides the canvas, focus waits for visible dimensions without polling.

Public optional props accept explicit `undefined`, including consumers using
TypeScript `exactOptionalPropertyTypes`. Package verification compiles a
standalone consumer against the actual packed source, without local declarations.
It also enables `noUncheckedIndexedAccess` under TypeScript 5.9.2 and the
application compiler. Absent initial focus targets remain null.
Version 0.2.1 retains viewer-model `0.1.1` and the unchanged Share Contract v1
fixtures. Consumers must resolve one React Flow `13.0.3` copy per bundle, with
matching React/React DOM 19 versions. LabGD must pin `0.2.1` in both its web and
renderer consumers after verifying the publication receipt. Published `0.1.2`
remains the v12 artifact. Do not add production `file:` dependencies.

## Versioning

Version 0.2.1 fixes strict consumer typing when an initial view or focus target
is absent. It preserves the 0.2.0 API and runtime behavior. Consumers with
unchecked-index checking must use this patch rather than 0.2.0.

Version 0.2.0 migrates the renderer to React Flow 13.0.3, restores cable anchors,
adds optional one-time deep-link focus, and supports strict optional-property
typechecking. Existing share payloads, IDs, viewports, and intents remain unchanged.
Existing shares do not need republishing. Offline consumers must bundle the public
CSS and hydrate through public exports to render measured canvas nodes and cables.

Version 0.1.2 raises the React Flow dependency floor to 12.12.1 for reviewed
selection and observer cleanup fixes. The viewer contract and viewer-model
0.1.1 dependency are unchanged; existing shares do not need republishing.

Version 0.1.1 displays the shared model's physical computer labels consistently in systems, canvas and Inspector, including server-rendered previews. Pass verified exact Registry presentation context to viewer-model constructors; the React package performs no Registry fetches and uses the shared model's single label implementation. Existing signed shares do not need republishing.

Package versions follow independent SemVer. Private service consumers should pin exact package versions so a deployed renderer remains reproducible for the share contracts it advertises.
