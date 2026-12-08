# React Flow v13: LabGD Consumer Handoff

Date: 2026-12-07

## Status and Authorization

**Viewer-react 0.2.1 is published and independently verified. Application and LabGD local certification passed. Production push and deployment still require separate approval.**

Consumer verification found a strict typing failure when both
`noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are enabled in
TypeScript 5.9.2. The source now explicitly checks for an initial focus target.
The packed-consumer regression checks both compiler versions with those settings.
Do not deploy 0.2.0. Use the approved 0.2.1 patch and its verified receipt.
The 0.2.0 receipt remains unchanged as historical publication evidence.

The user authorized Task 7 documentation after Task 6 verification, then
authorized the application bundle repair while LabGD prepared its review.
The repaired application canvas graph is 431,913 gzip bytes against its
unchanged 460,800-byte limit. The Systems graph includes its new lazy entry
and passes at 353,771 bytes against 358,400 bytes. No limit increased.
See the verification report's bundle budget follow-up for the repeated checks.

The user subsequently authorized continuous coordinated migration work. LabGD
completed offline-preview preparation while the application completed initial focus
and strict actual-package type verification. The user approved 0.2.0 publication
and then approved the strict-compatibility patch 0.2.1. Use the [verified receipt](react-flow-v13-viewer-0.2.1.json)
to update local consumer pins. This does not authorize production changes or Git pushes.

Three gates remain separate:

1. Application certification passed at source `9b905249e63c935f15d84081dd83ba2f2fe20fd4`, including both architecture image gates with zero Scout/Trivy findings.
2. Completed: explicitly authorized viewer 0.2.1 publication and downloaded-byte verification.
3. Completed: LabGD independently validated that exact package in both consumers at `39c46ec0d0f521e2c884bad2dcae6c5f81df7f71`. Documentation commit: `66071f3b32cb8bb3025bb39a9d2cb26fa46a95a6`.

Production rollout requires separate operator authorization after all three pass.

All three local gates now pass. LabGD recorded 429 passing unit tests, 39 passing
PostgreSQL integration tests, eight passing browser cases, and five passing
renderer cases on the host and both container architectures. Its four images
passed boot checks and zero-finding Scout/Trivy scans. AMD64 ran through Docker
Desktop emulation on the ARM64 Mac, not a native AMD64 host. See the verification
report's final consumer certification section for exact image identities and limits.

## Repositories and Evidence

- Application: `/Users/maikeldorta/Code/home-datacenter/ServerSpecsInventory`.
- LabGD: `/Users/maikeldorta/Code/home-datacenter/HomelabInventoryShare`.
- Tested application: `eba4b87990f43f5b9596683f934514a77eeb1a40`.
- Task 6 report commit: `9537b9cb1394faf064a2789d21cbd30a81ccd202`.
- Viewer implementation: `024e5cd988ade07eac1cf86fc99664cca986458e`.
- Saved-viewport regression: `122a8d4bd5351de39dfedc17168fe8441a1e9a18`.
- Application synchronization repair: `3c8bb3eb1ed921b7971692e9cb415f21ecbb5501`.
- LabGD source inspected read-only: `7dd0c99277e0bf8f43d14e7877ccbf620d4ede2e`.

See the [application verification report](../verification/react-flow-v13-compatibility.md)
and [package checkpoint](../../scripts/react-flow-migration/README.md#packaged-viewer-checkpoint).
The inspected LabGD checkout was clean. This task did not modify LabGD or Registry.
Recheck its current source before implementation if another chat advances it.

## Candidate Identity

| Component | Tested value | Policy |
| --- | --- | --- |
| React Flow | `13.0.3` | One exact resolved copy per consumer bundle |
| Published viewer-react | `0.2.1` | Verified npm receipt, exact consumer pins required |
| viewer-model | `0.1.1` | Unchanged |
| share-contract | `0.1.0` | Unchanged; Share Contract v1 fixtures |
| catalog-protocol | `0.2.1` | Unchanged |

Task 5's local candidate tarball SHA-256:

```text
4ebde4aaa26bcae6971c3e99adb71b8b17eaac174669a573e5bf1de42e2a7186
```

The pack contained ten allowlisted files. Two final packs produced the same
checksum. The temporary tarball was removed after verification. Subsequent
initial-focus and strict-type fixes changed the candidate source. This historical
checksum must not be used as a receipt for the current or published artifact.

**Publication is verified against source commit `9b905249e63c935f15d84081dd83ba2f2fe20fd4`.**
The downloaded npm tarball is 10,401 bytes with 11 allowlisted files. SHA-256:
`30601aea2df3a9f974729b1038c5003073f5d04a31cc2874b30877e718eeb57b`.
The machine-readable receipt records npm's actual URL, SHA-512 SRI, SHA-1,
complete file list, and dependency pins. Every file matched the committed source.
Published viewer-react 0.1.2 remains the existing v12 consumer package. Do not
overwrite it, label the local v13 source as that published artifact, or install
the migration through a production `file:`, workspace, Git, or tarball dependency.

The application consumer test used React/React DOM `19.3.1`. The inspected LabGD
consumers pin both to `19.2.8`. Keep LabGD's matching React pair unchanged unless
a separate incompatibility requires review. Its exact pair needs its own tests;
application testing does not certify it automatically.

## Concrete Consumer Changes

Apply these only after the publication gate supplies the final exact package receipt.

| LabGD file | Required work |
| --- | --- |
| `apps/web/package.json` | Pin the new published viewer version exactly. Replace direct React Flow `12.12.1` with exact `13.0.3`. |
| `workers/renderer/package.json` | Use the same exact viewer and React Flow versions as web. |
| `bun.lock` | Regenerate through the package manager. Verify both consumer dependency graphs and immutable npm integrity. |
| `apps/web/src/main.tsx` | Remove the obsolete `@xyflow/react/dist/style.css` import. Keep the public viewer CSS import once. Validate full and embed entry builds. |
| `workers/renderer/src/render-share.ts` | Resolve the exported viewer CSS into self-contained offline CSS. Verify actual canvas rendering, not only PNG creation. |
| `Dockerfile` | Update the hardcoded viewer 0.1.2 installed-manifest copy path to the new verified package. Preserve exact installed-version verification. |
| `ops/verify-viewer-publication.ts` | Replace only the viewer-react receipt with the actual new version, source commit, digest, and verified file count. Preserve the unchanged viewer-model receipt. |
| `workers/renderer/test/render-share.test.ts` | Add actual canvas/node/cable evidence alongside systems and protected renderer coverage. |

Search for additional version assertions and generated package evidence before
editing. Do not retain mixed v12/v13 dependencies. Prove one React Flow copy
from each consumer's resolution and final bundle graph, not only the root lockfile.
Keep one compatible React/React DOM pair in each bundle as well.

Continue using the public `SharedWorkbookViewer`, `SharedCanvasViewer`,
`SharedSystemsViewer`, `SharedInspector`, and intent types. Do not import private
application components, duplicate viewer logic, or add canvas editing/engine code.

### Initial deep-link focus

The public canvas and workbook components accept optional
`initialFocus: { publicViewId, publicItemId } | null`. Derive this value from the
validated initial deep link, not the mutable selected item. Pass it when the
viewer first mounts. The package centers that item once at the existing zoom,
clamped to 10%-200%, without animation. Ordinary selection does not center.
Unknown items, mismatched views, or absent targets do not change the viewport.
Pointer, wheel, and keyboard gestures cancel pending focus. Leaving the entry
view discards focus; returning does not repeat it. Mobile inspectors can hide
the canvas, so the package waits for visible dimensions through ResizeObserver,
without polling, before centering. The observer disconnects after focus or cancellation.

The package's optional props accept explicit `undefined`. The disposable packed
consumer compiles actual installed sources with `strict` and
`exactOptionalPropertyTypes`, without consumer-local declaration shadows.

### CSS and offline renderer requirements

The public stylesheet is:

```ts
import '@homelab-inventory/viewer-react/viewer.css'
```

It imports `@xyflow/react/style.css`, which uses the `xyflow` cascade layer.
Standalone consumers do not need Tailwind. If a host uses Tailwind, declare this
order before imports:

```css
@layer theme, base, xyflow, components, utilities;
```

`SharedWorkbookViewer` supplies `.hi-share-viewer`. Direct embed composition
must supply that parent class and a bounded height. Preserve explicit light
colors, existing edge stacking, 10%-200% zoom, and v12-compatible fit padding.
Do not substitute new geometry or padding defaults in LabGD.

The inspected renderer imports `viewer.css` with `{ type: 'text' }` and inserts
it into HTML. It uses `renderToStaticMarkup` and blocks all page requests.
The candidate stylesheet's package `@import` therefore needs explicit build-time
resolution. A raw package import inside an HTML style tag is not sufficient
evidence that React Flow styles reached the renderer. Produce a self-contained
CSS artifact without unresolved package or external imports. Do not enable
renderer networking to retrieve styles, fonts, scripts, or images.

Run an actual canvas preview through the isolated Chromium renderer. Assert
expected node labels, visible nodes, nonempty cable paths, correct viewport,
and non-background pixels in the expected region. A nonempty PNG alone can be
a blank canvas. If the current static-markup path cannot meet these assertions,
report the precise rendering limitation. Adapt the consumer using public package
exports or request an application-side package fix; do not fork the renderer UI
or silently drop canvas/cable assertions.

## Frozen Synthetic Fixtures

Copy these application files byte-for-byte only if the corresponding LabGD
fixture is absent. Otherwise compare checksums before use. Never overwrite a
different fixture without explaining the mismatch.

Source directory: `docs/handoffs/lab-gd-contract-v1/fixtures/`.

| File | SHA-256 |
| --- | --- |
| `manifest-v1.json` | `01a348d68931a905e67ff991575785787a39cd00f27ff2087c2b88c66b9f6f62` |
| `systems-v1.json` | `6277ff090075d6efb2639f523cb6f6c254d9647f3e5162d266c01505ecada9fa` |
| `canvas-v1.json` | `7030fc67fd64a78ab9137c6ff5d353a50c2e42ccc3e386b25af5675a581ce60e` |

Use fixture IDs for synthetic deep links and selections. Do not create a real
share, installation, claim, or Registry publication. Preserve manifests, hashes,
saved viewports, resource IDs, and the existing view/intents contract.

## Application Evidence Already Available

- Full suite: 2,861 Vitest tests, 10 Bun authentication tests, and 506 Bun
  SQLite/tooling tests passed. One existing local-data-dependent test skipped.
- Public-package tests: 268 passed. Frozen install, lint, build/typecheck,
  migrations, public-package audit, and release-note checks passed.
- Task 5 installed the actual locally packed viewer into a disposable consumer.
  Eight full/embed, desktop/mobile, light/dark cases passed without Tailwind.
  Selection, read-only input, fit, zoom, and saved viewport restoration passed.
- Task 6: 30 v12 plus 30 v13 independent runs passed. All six performance
  comparisons passed. Median settled heap grew 1.06%-2.00%; median per-run
  warm-switch p95 improved 2.6-16.4 ms. No measured run was dropped.
- All 36 repeated desktop/mobile interaction scenarios passed. Restart preserved
  topology, assignments, three cache rows, rendered paths, and saved viewport.
- Isolated runtimes created zero external-service identities and attempted zero
  unexpected browser/backend requests. No production integrations were used.
- **Repaired:** canvas route bundle budget. Systems no longer loads during
  Canvas startup. Full tests, build/typecheck, 36 interaction scenarios, actual
  desktop/mobile chunk-loading checks, and the restart checkpoint pass again.
- **Passed subsequently:** application dual-architecture image/Scout/Trivy
  certification at source `9b905249e63c935f15d84081dd83ba2f2fe20fd4`.
  Final release preparation must preserve the mandatory pre-push gate.

These results do not certify LabGD authentication, its existing React pair,
protected pages, deep links, SSR previews, or production deployment.

LabGD reported preparation commit `a17f9cb66787a00f475ad0cd6b49589882398311`.
Its report identified unresolved offline CSS/SSR preview rendering and missing
deep-link centering. Both findings are now resolved and locally certified using
the semantics above. Production certification remains a separate rollout step.

## Separate Package Publication Protocol

The application chat owns this publication protocol. It completed these steps
for 0.2.1 after explicit authorization and a resolved application bundle gate.

1. Verify current npm versions and obtain approval for an unused viewer version.
   Version 0.2.0 introduced initialFocus and React Flow 13; version 0.2.1 corrected
   strict consumer typing. Do not reuse any published version or guess availability.
2. Update `packages/viewer-react/package.json`, root `bun.lock` workspace metadata,
   `scripts/check-share-packages.mjs` expected versions,
   `scripts/check-share-packages.test.mjs`, package README, and affected release
   documentation together. Do not bump the application version for this alone.
3. Commit the final package source locally. Re-run the package audit, public tests,
   tarball consumer browser checks, and full affected application validation.
   Recheck file allowlists, CSS behavior, dependency resolution, and byte-for-byte
   fixture preservation. Do not reuse the old candidate checksum as the new pack.
4. Pack that exact commit. Record SHA-256, SHA-512 SRI, file count, package version,
   and dependency pins. Publish only the approved new viewer version.
5. Retrieve npm `dist.integrity` and the actual tarball for that exact version.
   Compare both against the final packed bytes and committed source. Stop on
   any mismatch. Authentication approval alone is not proof of publication.
6. Give LabGD the exact version, verified npm integrity, tarball SHA-256, source
   commit, and file count. Only then may it update both exact consumer pins.

Do not publish viewer-model, share-contract, or catalog-protocol for this migration.
Their versions and wire contracts remain unchanged.

## LabGD Verification After Publication

Run each stage sequentially. Use only synthetic fixtures, injected transports,
or loopback-only ephemeral services. Package downloads and vulnerability database
downloads are tooling activity; isolated application/renderer runtimes must not
contact production LabGD, Registry, OAuth, updates, analytics, or contribution services.

1. Verify the new npm receipt and both consumer graphs. Update installed-package
   attestation and preview version/cache identity through existing mechanisms.
   A new renderer package must not masquerade as the previous preview asset version.
2. Run frozen installation, lint/typecheck, complete unit/integration tests, ordered
   migration checks, and the relevant real PostgreSQL suites in disposable isolated
   databases. Report skips separately. Do not call `test:e2e:production` for this work.
3. Build both `apps/web` full and embed outputs. Test 1440x900 and 390x844 under
   light/dark OS preferences. Inspect screenshots and assert no blank or overlapping
   canvas, no page overflow regression, visible cables, selection/clear/fit intents,
   correct inspector state, wheel/pinch limits, and saved viewport restoration.
4. Test synthetic full/embed deep links, including selection/centering on a valid
   node and safe handling of unknown IDs. Keep Delete, Backspace, arrow keys,
   dragging, and connection gestures read-only. Assert frozen input models unchanged.
5. Test protected full/embed entry before and after authorization. Before authorization,
   verify generic HTML, metadata, previews, and API denial without private labels,
   descriptions, blobs, or topology leakage. Preserve exact-origin embed enforcement.
6. Run actual systems and canvas preview rendering under the hardened, read-only,
   non-root, network-isolated Chromium runtime. Keep protected previews generic.
   Prove meaningful canvas pixels, node labels, cable paths, and bounded output.
7. Run LabGD's own complete dual-architecture API/renderer security gate. Require
   amd64/arm64 boots and Docker Scout/Trivy zero findings at every severity.
   Do not suppress failures or weaken existing sandbox/resource limits.
8. Remove task containers, temporary databases, screenshots, logs, tool downloads,
   generated outputs, images, and task builder/scanner cache. Preserve every Docker
   volume, user data, unrelated resources, and compact verification receipts.

The inspected repository exposes `bun run lint`, `bun run test`, `bun run build`,
`bun run db:migrations:check`, and `bun run security:container`. Full/embed builds
use `bun run --cwd apps/web build` and `bun run --cwd apps/web build:embed`.
Review the current scripts before executing them; this handoff does not authorize
production SSH, public E2E probes, backups, or rollout.

Return the exact LabGD commit, both package pins and resolution evidence, npm
integrity, fixture checksums, test/build/browser/renderer results, image digests,
scanner findings, isolation proof, and cleanup sizes. State every failed or
unexecuted gate explicitly. Do not report migration completion from builds alone.

## Release and Rollback Gates

The wire contract and database schema do not change. Existing shares require no
republishing. Sequential application/LabGD releases are possible only after both
sides pass and the operator separately approves rollout.

Before that future rollout, record verified previous application and LabGD image
digests and their matching configuration/package receipts. Use those exact images
for rollback, not mutable tag guesses. No data downgrade is expected. Preserve
normal matched-backup requirements through SkyBolt when deployment is authorized.
Never access SkyArk directly.

Any newly discovered persisted-contract or relational-ID change stops this plan
for a new design review. Do not modify Registry, signed catalog revisions,
Cloudflare routing, authentication policy, or share ownership to accommodate the
UI-library migration. Do not close unrelated issues or dependency PRs.
