# @homelab-inventory/viewer-react

Reusable read-only React components for Homelab Inventory Systems, Canvas, workbook tabs, and Inspector views.

## API

- `SharedWorkbookViewer`
- `SharedSystemsViewer`
- `SharedCanvasViewer`
- `SharedInspector`
- `ShareViewerIntent`

Import `@homelab-inventory/viewer-react/viewer.css` once in the consuming application. Styles are scoped beneath `.hi-share-viewer`.

`SharedWorkbookViewer` supplies that root class for the full-page layout. When
composing an embed with `SharedCanvasViewer` directly, supply a
`.hi-share-viewer` parent and a bounded height. Use the public exports and CSS;
do not import private application components or recreate the viewer styles.

The Canvas uses XYFlow only for pan, zoom, fit, centering, and selection. It does not include drag and drop, editing, route calculation, workers, persistence, API clients, or authentication.

## Canvas Style Compatibility (Unreleased)

The local v13 migration pins React Flow to `13.0.3`. The viewer explicitly keeps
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

Viewer props, intents, saved viewports, and share contracts do not change.
These local changes have not been published under the existing package version.
The candidate retains viewer-model `0.1.1` and the unchanged Share Contract v1
fixtures. Consumers must resolve one React Flow `13.0.3` copy per bundle, with
matching React/React DOM 19 versions. An authorized future publication must use
a new viewer package version; LabGD must pin that exact published version in
both its web and renderer consumers. Do not install these local changes as
published `0.1.2` or add production `file:` dependencies.

## Versioning

Version 0.1.2 raises the React Flow dependency floor to 12.12.1 for reviewed
selection and observer cleanup fixes. The viewer contract and viewer-model
0.1.1 dependency are unchanged; existing shares do not need republishing.

Version 0.1.1 displays the shared model's physical computer labels consistently in systems, canvas and Inspector, including server-rendered previews. Pass verified exact Registry presentation context to viewer-model constructors; the React package performs no Registry fetches and uses the shared model's single label implementation. Existing signed shares do not need republishing.

Package versions follow independent SemVer. Private service consumers should pin exact package versions so a deployed renderer remains reproducible for the share contracts it advertises.
