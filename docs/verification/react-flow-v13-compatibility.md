# React Flow v13 compatibility verification

Date: 2026-12-06. Scope: implementation-plan Task 6 only.

## Status

**Application bundle blocker resolved; coordinated release remains gated.**
The bundle budget follow-up below passes the unchanged limits. The original
Task 6 failure remains recorded as historical evidence. All 60 original
performance runs passed. The follow-up repeats all 36 interaction scenarios
and the runtime restart checkpoint successfully.
Task 7 documentation was authorized separately on 2026-12-07. Its
[review-only LabGD handoff](../handoffs/react-flow-v13-labgd.md) preserves the
separate approval gates. Package publication, container certification, and deployments have
not started. No application or package version changed in this task.

## Sources and measurement policy

- Baseline application: `50043b698e29e089717c2db59d073aa5dcdbc40c`, React Flow
  `12.12.1`, in a task-scoped detached worktree.
- Candidate application: `eba4b87990f43f5b9596683f934514a77eeb1a40`, React Flow `13.0.3`. This includes the
  Task 4 synchronization repair and Task 5 packaged-viewer changes.
- Comparator: `8fd9355`. Harness diagnostics and restart probe: `eba4b87`.
- Both versions use identical current benchmark files, including the seeder
  and interaction fixture. The baseline checkout contains those explicit
  harness-only overlays; its historical application source is unchanged.
- Harness SHA-256:
  `10c12c060e458227805d55c22159747b6c86e26ba797d5393b731808375595fd`.
- Chrome `158.0.8127.37`, Playwright `1.62.1`, Bun `1.3.14`, Node `24.20.0`,
  macOS/Darwin `27.0.0`, arm64 Apple M5 Pro.
- Production frontend/engine builds use standard staging isolation and
  synthetic SQLite data. The three warmed canvases each contain 20/30,
  100/150, or 300/450 nodes/cables. Viewports are 390x844 and 1440x900.
- Each version requires five independent application/browser runs for every
  scale and viewport. Each run waits ten seconds after warming, measures 30
  switches, performs pan/drag, and checks 100 additional switches.
- Statistics use independent-run medians and nearest-rank per-run p95.
  Heap fails above 10% growth. Latency fails only above both 10% and 5 ms.
  All five runs remain included. Missing or incompatible evidence fails closed.
- Heap counters measure retained main-thread JavaScript, not browser RSS,
  worker/WASM memory, or total tab RAM. Geometry/routing internal counters and
  attributable renderer RSS remain unavailable, not zero.

The earlier Task 1 baseline is retained separately but is not compared against
the changed harness. Two refreshed attempts stopped before collecting any
timing: the hidden worktree path caused Express's document fallback to return
404. The final shared harness fetches the same static `/index.html` before
warmup in both versions. Timed switches still execute actual tab handlers.
Those startup failures are not discarded measured outliers.

Fixture SHA-256 values are independent of the viewport:

| Scale | SHA-256 |
| --- | --- |
| Small | `0c71a55bbf004023af0c000f75465066056547f02b96b655ec08fa24b69732dd` |
| Medium | `3491cc9448f20b0c31b406f1498c0fcc4c9b620e253e79361eac15710f2d75de` |
| Large | `0c2b79d3c55608f296c7a93d24f01bbd330bca91873218c451763b05eb11f47b` |

## Validation

| Check | Result |
| --- | --- |
| Frozen installation | Passed; lockfile unchanged |
| Lint | Passed; 182 existing warnings |
| Complete `bun run test` | Passed, both test families |
| Vitest family | 2,861 passed, 381 files |
| Bun authentication | 10 passed, 4 files |
| Bun SQLite/tooling | 506 passed, 1 existing environment-dependent skip, 83 files |
| Production build, including TypeScript | Passed |
| Ordered migrations | Passed; 39, latest `0039_scoped_laptop_resources` |
| Public-package audit | Passed |
| Public-package tests | 268 passed, 38 files |
| Release-note check | Passed |
| Demo and external-access focused tests | 10 passed, 3 files |
| Comparator regression tests | 35 passed |
| Focused runtime-isolation and seed tests | 9 passed, 71 assertions |
| Bundle budget | **Failed: canvas route** |
| Dual-architecture image/Scout/Trivy gate | Not run; still mandatory before push or deployment |

The intentional SQLite skip concerns copying/verifying an existing local data
store. This task added no skipped tests or vulnerability exclusions.

Commands: `bun install --frozen-lockfile`, `bun run lint`, `bun run test`,
`bun run build`, `bun run db:migrations:check`, `bun run packages:public:check`,
`bun run test:public-packages`, `bun run release-notes:check`, and
`bun run bundle:check`. The full test supervisor passed Vitest in 26.85 seconds
and Bun in 38.40 seconds. Separate family runs supplied the exact counts above.
Builds used verified prebuilt WASM through the existing artifact workflow.
Final lint, migration, public-package, release-note, and bundle checks repeated
after the browser checkpoints; the bundle check failed again as expected.

## Original Task 6 Bundle Failure

| Metric | v12 | v13 | Existing limit |
| --- | ---: | ---: | ---: |
| Initial JavaScript gzip | 128.98 KiB | 129.05 KiB | Passed |
| Canvas route gzip | 435.70 KiB | 463.28 KiB | 450 KiB |
| Systems route gzip | 339.38 KiB | 341.20 KiB | Passed |
| Canvas route requests | 22 | 22 | Passed |
| Total JavaScript chunks | 65 | 65 | Passed |

The v13 canvas graph is 474,402 gzip bytes against a 460,800-byte budget:
13,602 bytes (13.28 KiB) over. The main React Flow vendor chunk increases
from 52,527 to 78,156 gzip bytes. No budget, threshold, assertion, or production
code was relaxed to accept this result. An optimization needs separate work
before release certification can pass.

## Performance and interaction evidence

All 30 baseline and 30 candidate runs passed, with no measured reruns or removed
samples. All six compatible comparisons pass both performance limits.

| Scale / viewport | v12 heap MiB | v13 heap MiB | Heap change | v12 p95 ms | v13 p95 ms | Latency change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small / 390x844 | 23.55 | 24.02 | +2.00% | 37.5 | 34.8 | -2.7 ms |
| Small / 1440x900 | 27.39 | 27.93 | +1.94% | 51.6 | 47.8 | -3.8 ms |
| Medium / 390x844 | 71.29 | 72.33 | +1.45% | 140.1 | 137.5 | -2.6 ms |
| Medium / 1440x900 | 85.64 | 86.93 | +1.51% | 191.2 | 174.8 | -16.4 ms |
| Large / 390x844 | 149.53 | 151.21 | +1.12% | 404.3 | 392.8 | -11.5 ms |
| Large / 1440x900 | 193.23 | 195.27 | +1.06% | 555.4 | 547.9 | -7.5 ms |

Heap and p95 columns are medians across five independent runs, not pooled
samples. Timings include the harness's frame-side DOM readiness observation.
They support matching-build comparison, not a claim about every user's latency.
The larger candidate medium-mobile heap sample in run two remains included.

Settled listener counts match exactly between versions: 886/1766 for small,
2930/4306 for medium, and 6088/8858 for large, mobile/desktop respectively.
Candidate DOM counts have three additional nodes across three retained surfaces.
Every final sample contains exactly three workers and one document. Each warm
switch shows exactly one active surface, without blank/loading frames; parked
surfaces remain hidden and inert. Dragging changes only its own canvas's saved
placements and preserves assignments and cable endpoints in every run.

After pan/drag and another 100 switches, candidate median heap increases
1.31-1.68 MiB from its post-interaction sample. Corresponding baseline increases
are 1.20-3.21 MiB. Final candidate heaps remain within 2.85% of baseline.
Listener counts decrease by 322 between those two observations in every case;
workers remain at three. This finite observation shows no listener/worker
accumulation, but does not prove the absence of an indefinite heap leak.

All twelve scale/viewport/version screenshots were inspected. The candidate
preserves layout, minimap, controls, node appearance, and single-surface display.
Recorded initial geometry, fit transforms, node colors, and sampled route paths
match for the first run of every pair. The only computed-style difference is
the intentional explicit canvas background: v12 transparent over the existing
background, v13 `rgb(251, 248, 241)`, preserving the same visible appearance.

The repeated interaction checkpoint passed all 18 scenarios at each viewport:
warm retention, selection and Systems round trips, fourth-canvas eviction,
snapped/unsnapped dragging and Undo/Redo, touch gestures, keyboard input, zoom
and fit, port remeasurement, route editing, three parked-topology updates,
metadata isolation, failed saves, unavailable engines, interrupted activation,
and unsupported-engine recovery. Warm navigation and metadata saves issued no
worker commands in their targeted assertions. Viewport preference writes and
read-only metadata POST queries remain allowed. Both reports contain zero
unexpected browser requests and zero page errors.

## Restart and isolation evidence

The two-lifetime restart checkpoint passed with the same synthetic database.
Assignments, placements, items, cable endpoints, three exact route-cache rows,
three rendered cable paths, and viewport `{x:48,y:-24,zoom:0.65}` remained
unchanged. Foreign-key checks returned no violations. The second startup
loaded the existing cache without issuing another cache write.

- Restart fixture SHA-256:
  `90194f669b7c600fcec8c028fe4f11bce8953221c7292491c87c93915bc0ae00`.
- Preserved topology SHA-256:
  `d683265268cc94ed19a231322ce80b121dbab955ca3abca6f8469a5213065551`.

| Browser request evidence | First lifetime | Restarted lifetime |
| --- | ---: | ---: |
| Allowed loopback requests | 45 | 44 |
| Included local API requests | 16 | 15 |
| Included routing-cache PUTs | 1 | 0 |
| Unexpected/blocked requests | 0 | 0 |
| Page errors | 0 | 0 |

The retained receipt lists methods and local paths. `/api/registry/updates`
reads local application state; it is not a request to the production Registry.
These browser counts exclude the runner's loopback health probes and initial
viewport PATCH. No production integration was contacted by either runtime.

Both application and Chromium use a loopback-only OS sandbox. The backend guard rejects external
fetch, socket, and DNS destinations before dispatch; the browser rejects
non-origin requests, WebSockets, and service workers. Every application run
checks absence of all centralized external-service identity paths before and
after execution. A blocked unexpected application attempt fails verification.
All successful benchmark, interaction, and restart lifetimes returned zero
unexpected backend/browser attempts and zero external identity files.

The dedicated guard regression deliberately submits forbidden destinations to
the guard, without dispatching them. Such unit probes are distinct from runtime
attempt counts. Package installation can contact npm; isolated application and
browser runtimes cannot contact production services.

## Scope and limitations

- No migration, public contract, package version, or persisted relationship
  schema changed during Tasks 2-6. React Flow is pinned to the same `13.0.3`
  in the application and local viewer package.
- Standard staging disables authentication. These checks do not certify OAuth,
  owner setup, account claims, protected sharing, or production enrollment.
- LabGD has not consumed or certified the unpublished candidate viewer.
- The Task 5 standalone viewer checkpoint remains separate evidence, not a
  LabGD deployment certification.
- Registry, LabGD, Cloudflare, SkyBolt, and SkyArk are outside this task.
- Local Agent artifact preparation invoked Docker while preparing the baseline;
  that is not application-image or vulnerability certification. An initial
  attempt failed because the detached worktree lacked its vendored Agent
  source. Preparing the exact pinned source then succeeded.
- Main-checkout artifact preparation subsequently restored its normal verified
  receipt. The Agent bundle remained
  `a780fb1ec04b280d7d971469b81054323706cf2c29bf4d86c4b76b5c7c75e82a`.
  WASM reused
  `0df3ede3283c05e8ae6049800b4e4ff271e95ce43bd0b97fab9376d8993dc80f`.

## Retained evidence

A local-only compact verification receipt preserves all 60 run records and
all 1,800 warm-switch samples, comparison metadata, counters, interaction
results, restart request counts, and bundle measurements. Continuous frame
arrays are reduced to counts/p95; screenshots and raw logs are disposable.
No measured run was removed.

- Location under the chat's existing visualization directory:
  `react-flow-v13/task6-verification/evidence.json`.
- Size: 387,734 bytes.
- SHA-256: `57f1de233fcc5d3fde6758fc24db4c75c341150c9021ebf947dc0221600a4e20`.
- The earlier 1.4 MB Task 1 receipt remains separate and was not substituted
  into this comparison.

## Cleanup

Removed the detached v12 worktree and its Codex attachment, temporary tool
installation, all task databases/logs/screenshots, frontend output, generated
WASM/Agent copies, and Vite/Vitest/TypeScript caches. No task temporary directory,
Rust target, or port-8892 listener remains. The main checkout is the only Git
worktree. Agent artifact tooling pruned its dedicated builder cache and removed
the builder while preserving Docker volumes.

- Repository: 531 MB, including 444 MB active development dependencies.
- Existing release support: 427 MB, preserved with valid main-checkout artifacts.
- New compact verification receipt: 380 KiB; retained for reproducible comparison.
- Existing Task 1 evidence: 1.4 MB, preserved.
- Shared Docker build cache: 8.443 GB, including 3.415 GB reported reclaimable;
  unrelated to the dedicated task builder and not globally pruned.
- All 19 Docker volumes remain. No volume or unrelated container was deleted.

No push, package publication, release, deployment, or production-service change
occurred. At that checkpoint, the next required work was reducing the canvas loading graph below its
existing budget, then repeating the affected checks. Task 7 documentation does
not convert this failed certification into release readiness.

## Task 7 Documentation Follow-up (2026-12-07)

The user authorized the review-only handoff without waiving the bundle failure.
The [LabGD handoff](../handoffs/react-flow-v13-labgd.md) identifies both consumer
manifests, the old web CSS import, the raw-text renderer CSS path, installed
package attestation, publication receipt updates, and independent certification.
It requires offline, nonblank canvas previews and preserves the separate package
publication and production-rollout approvals. No npm integrity was invented.

Read-only checks confirmed the concrete consumer paths, frozen fixture hashes,
package versions, unchanged Task 5 candidate source, and report links. LabGD
remained clean at `7dd0c99277e0bf8f43d14e7877ccbf620d4ede2e`. No source code,
dependency, contract, fixture, migration, or runtime changed. Full tests, builds,
browser benchmarks, and container scans were not rerun for these documentation
edits; the results above remain the December 6 evidence.

No task server, container, image, temporary database, tool download, or build
cache was created. The cleanup audit found no migration temporary directories,
generated output, or listeners on ports 8892/8893. Only the main Git worktree
remains. Repository size was 531 MiB; existing release support was 427 MiB.
The existing 1.4 MiB baseline and 380 KiB Task 6 receipt remain preserved.
A local-only `react-flow-v13/task7-verification/artifact-manifest.json` records
the documentation commit and retained-path audit in the chat visualization tree.
Shared Docker cache (9.52 GB, 4.451 GB reported reclaimable) and all 19 volumes
were unrelated to this documentation task and were not modified.

## Bundle Budget Follow-up

The user authorized this repair while LabGD performed its independent preparation.
The starting application commit was `e0459284c3bf121fa6e99290c90c30a7a16f189b`.

Module inspection found that `AppWorkspaceSurface` imported `SystemsWorkspace`
statically. Every Canvas startup therefore loaded Systems table features even
when Systems was never opened. The repair uses the existing retryable lazy
surface helper for Systems. It changes no table behavior, engine logic, schema,
dependency version, shared package, or persisted data.

The bundle checker now explicitly includes `systems-workspace` in the Systems
route and requires that lazy boundary. This prevents an apparent improvement
that merely stops measuring required Systems code. All numerical limits remain
unchanged. An emitted-module audit found zero Systems workspace or TanStack
table-core modules in the final Canvas graph.

| Metric | Fresh pre-fix build | Final build | Existing limit |
| --- | ---: | ---: | ---: |
| Canvas route gzip bytes | 474,427 | 431,913 | 460,800 |
| Canvas requests | 22 | 27 | 58 |
| Systems route gzip | 341.22 KiB | 345.48 KiB | 350 KiB |
| Systems requests | 12 | 20 | 48 |
| Total JavaScript chunks | 65 | 73 | 105 |

Canvas saves 42,514 gzip bytes (41.52 KiB, 8.96%) and has 28,887 bytes of
budget headroom. Code splitting increases requests and slightly increases the
Systems graph; both remain within their unchanged limits. Initial JavaScript
is 436,636 raw / 132,173 gzip bytes and passes. Measurements use Bun 1.3.14,
including its gzip implementation, consistently before and after the repair.
The fresh baseline differs slightly from the earlier detached-build receipt;
the before/after comparison above uses this checkout, not mixed gzip runtimes.

Verification:

- The new deferred-load regression failed before the repair and passed afterward.
  It proves Canvas does not evaluate the Systems module, selection callbacks
  survive, and a round trip reuses the loaded module.
- Focused lazy-surface, Systems layout, and inspector suites: 18 tests passed.
- Bundle analysis: six tests passed, including route accounting and eager
  regression coverage.
- Frozen install, lint (existing warnings), complete `bun run test`, full
  build/typecheck, all 39 migration checks, package audit, release-note checks,
  and all 268 public-package tests passed. The full test supervisor reported
  successful Vitest and Bun families in 30.02s and 42.46s respectively.
- Actual Chromium: all 18 interaction scenarios passed at both 1440x900 and
  390x844. Warm navigation sent zero worker commands. No unexpected requests
  or page errors occurred.
- Additional production-build browser checks at both sizes proved zero Systems
  chunk requests on Canvas startup, one on first Systems entry, none on a warm
  return, and one on a cold direct Systems load. Real table rows rendered.
  Screenshots confirmed the unchanged desktop and mobile table layout.
- Two-lifetime restart proof passed. Topology and assignments, three exact
  route-cache rows, three rendered cable paths, and viewport
  `{x:48,y:-24,zoom:0.65}` remained unchanged. Restart wrote no route cache.
- Every runtime used synthetic data, centralized staging settings, loopback
  sandboxing, and identity absence checks. No production service was contacted.
- The initial browser attempt stopped because the cleaned Agent artifact was
  absent. The existing pinned Agent 0.3.4 artifact was restored and verified
  before all successful browser runs. No check was bypassed.

The existing 60-run performance comparison was not repeated for this lazy-import
repair. The interaction and restart checks above verify the affected behavior;
they are not new quantitative heap or latency claims. No container/security
gate ran because this task does not prepare a push or deployment.

The local compact receipt is `react-flow-v13/bundle-budget/evidence.json` under
this chat's visualization directory. Temporary browser scripts, screenshots,
databases, generated Agent/WASM files, `dist`, Rust target, and Vite caches are
removed after verification. Docker resources and volumes remain untouched.

LabGD reported separate consumer findings at preparation commit
`a17f9cb66787a00f475ad0cd6b49589882398311`: offline CSS/SSR preview rendering
needs work, and deep-link centering semantics need clarification. This repair
does not certify those consumers or authorize npm publication or deployment.

## Coordinated Closeout: Initial Focus and Strict Types

The user authorized continuous coordinated implementation after the bundle repair.
The shared viewer now accepts optional initial item focus independently of selection.
It centers once at the current zoom, clamped to 10%-200%, without animation.
User gestures and view departure cancel pending focus. Unknown targets do nothing.
Mobile Inspector entry initially hides the canvas. A temporary ResizeObserver waits
for positive surface dimensions without polling. Centering uses those dimensions
directly because React Flow's internal size can lag the visibility transition.
The observer disconnects after centering, cancellation, or unmount.

Strict consumer compilation also exposed existing explicit-undefined incompatibilities.
Optional public props now accept undefined. Optional React Flow node zIndex and
defaultViewport values are conditionally included. No compiler setting was weakened.

Verification of this local, unpublished candidate:

- Viewer tests: 36 passed, including initial focus, StrictMode, cancellation,
  hidden-surface recovery, zoom limits, invalid targets, and workbook return behavior.
- Complete application test supervisor: Vitest passed in 27.27s; Bun passed in 39.48s.
- All 284 public-package tests passed. Frozen dependency installation made no changes.
- Lint passed with existing warnings. Full build/typecheck, 39 migration checks,
  and release-note validation passed.
- Bundle limits remain unchanged: Canvas 421.79 KiB gzip / 27 requests; Systems
  345.48 KiB / 20 requests; 73 JavaScript chunks.
- The actual packed viewer passed strict TypeScript compilation with
  exactOptionalPropertyTypes and no consumer-local declaration shadows.
- Eight actual Chromium cases passed: desktop/mobile, full/embed, light/dark.
  Each tested entry focus, saved 65% zoom, unknown/mismatched IDs, selection,
  cables, read-only gestures, zoom limits, fit, reload, and immutable input models.
  Full-page navigation away and back did not repeat initial focus. Mobile entry
  closed the Inspector before verifying the centered canvas.
- The first mobile attempts exposed hidden-surface timing, then stale library
  dimensions. Those failures were repaired and the complete matrix passed afterward.
- Browser/backend runtimes remained loopback-isolated. The packed consumer
  recorded zero unexpected requests, WebSocket attempts, and page errors.

Tested local package SHA-256:
`80164eb002e98173bf522292ffaa5e466a6282dab2c0bd08ba69dfc194531b06`.
It contains 11 allowlisted files and resolves React Flow 13.0.3 and viewer-model
0.1.1. Its local manifest still says 0.1.2; this is not the published v12 artifact
and is not a publication receipt. A future approved version requires a new receipt.

LabGD committed offline CSS bundling and hydration separately at
`4759551791d1ecf2cbc8cf74787a4ef59a031706`. Its report records 429 passing tests,
40 environment-dependent skips, successful systems/laptop/protected previews,
and zero renderer network requests. Its published
0.1.2 package still lacks the node anchors required for actual preview cables.
Final consumer adoption awaits explicit approval and verification of a new npm
version. Container certification and production deployment remain pending.

## Published Package and Strict Consumer Correction

Viewer-react 0.2.0 was published after explicit authorization and human npm
approval. The downloaded archive matched all approved bytes and all 11 files
from commit `cf389d4db00c6d3d07933d8943b5cc6f4c7e6c77`. Its immutable receipt is
[`react-flow-v13-viewer-0.2.0.json`](../handoffs/react-flow-v13-viewer-0.2.0.json).

LabGD then exposed a missing compiler-configuration gate: its
`noUncheckedIndexedAccess` setting makes an empty workbook descriptor optional.
Comparing two optional-chain values did not prove that the initial focus target
existed. TypeScript 5.9.2 reported TS2322 in workbook-viewer.tsx. The regression
reproduced that exact failure before an explicit presence guard and typed state
fixed it. No consumer declaration shadows or relaxed settings were introduced.

The packed-consumer harness now compiles with both TypeScript 5.9.2 and the
application's TypeScript 7.0.2. Both enable strict, exactOptionalPropertyTypes,
and noUncheckedIndexedAccess. DOM.Iterable explicitly supplies the browser API
types required by viewer-model. This is a type-library declaration, not a
relaxation of strictness.

Corrected local candidate verification:

- 19 focused focus tests passed, including absent targets and empty descriptors.
- Complete application tests passed: Vitest 28.38s, Bun 42.07s.
- All 288 public-package tests passed across 40 files.
- Frozen install made no changes. Lint passed with existing warnings.
- Full build/typecheck, release-note validation, and all 39 migration checks passed.
- Canvas remains 421.78 KiB gzip / 27 requests; Systems 345.46 KiB / 20 requests.
- Eight packed desktop/mobile, full/embed, light/dark browser cases passed again.
- Browser and server remained loopback-isolated with no unexpected requests.

The corrected candidate still uses local manifest version 0.2.0 pending explicit
0.2.1 authorization. Its SHA-256 is
`0fa50545d92145b29b36307d3fd06251524ec710ac5ec5cf46a2ea76a6e8fdbc`.
It is not the published 0.2.0 archive and must never replace that immutable
receipt. Repeat version-dependent verification before publishing the patch.
Container certification and production rollout remain pending.

## Approved 0.2.1 Candidate and Application Images

The user approved publication of viewer-react 0.2.1. Source commit:
`9b905249e63c935f15d84081dd83ba2f2fe20fd4`. Two final packs matched the exact
artifact used by both strict compiler checks and all eight browser cases.
Archive SHA-256:
`30601aea2df3a9f974729b1038c5003073f5d04a31cc2874b30877e718eeb57b`.
The 10,401-byte archive contains 11 files. npm browser authorization succeeded.
After npm processing completed, the downloaded archive matched every byte,
SHA-512 SRI, SHA-256, SHA-1, dependency pin, and committed source file.
The [verified publication receipt](../handoffs/react-flow-v13-viewer-0.2.1.json)
records the actual npm URL. LabGD received this receipt for independent adoption.

Version-specific verification passed again: frozen installation, lint with
existing warnings, full build, all 39 migration checks, public-package audit,
288 public-package tests, and the complete application test supervisor
(Vitest 31.59s, Bun 43.45s). Bundle limits remain unchanged.

The application container gate passed on both architectures with the same source
commit. These are local certification images, not deployed release images:

| Platform | Image index digest | Scout | Trivy |
| --- | --- | --- | --- |
| linux/amd64 | `sha256:2641c87435e08740147ef54b4a98bb909b6ca1237016bff1dd4bab22816d7284` | Zero findings | Zero findings |
| linux/arm64 | `sha256:1b659701dea45d15f99242cd8a0845314e3bb11abd76b784d5d70d0e93548ecb` | Zero findings | Zero findings |

All severity levels were included, without suppression or unfixed-finding
exclusions. Both staging and demo passed health, SQLite capability, and external
identity-absence checks. Staging passed API origin-boundary checks. All four
application runtime containers used `--network none`, explicit integration-disable
flags, and temporary `/data`; no production application integration was reachable.
The Agent installer smoke used its synthetic loopback server and passed rollback,
replacement, upgrade, and identity preservation assertions.

The first image gate stopped because the local Go compiler was absent. A temporary
Go 1.26.11 compiler was downloaded and verified against its official SHA-256.
The unchanged gate then completed successfully. No application version changed.
No Git push, Docker publication, deployment, or Docker-volume deletion occurred.

Task image cleanup completed. A targeted cache cleanup reclaimed 4.217 GB and
preserved all 102 pre-existing cache records. The 195 task-created cache records
were removed. LabGD image certification is now authorized against the corrected
published package. Production rollout still requires separate approval.

## Final LabGD Consumer Certification

LabGD independently completed local certification against published viewer-react
0.2.1. Implementation commit: `39c46ec0d0f521e2c884bad2dcae6c5f81df7f71`.
Documentation commit: `66071f3b32cb8bb3025bb39a9d2cb26fa46a95a6`.
The application chat reviewed the local JSON receipt and confirmed the clean
LabGD worktree. Its receipt is
`HomelabInventoryShare/runtime-status/viewer-021-certification-20261207.json`.
Its committed report is
`docs/superpowers/plans/2026-12-07-react-flow-v13-consumer-preparation.md`
inside that repository.

Both consumers pin viewer-react 0.2.1 and React Flow 13.0.3. LabGD independently
verified all three archive hashes and all 11 files against the publication source.
Actual published types pass strict, exactOptionalPropertyTypes, and
noUncheckedIndexedAccess without declaration shadows. Emitted web and renderer
bundles each contain one exact React, React DOM, React Flow, viewer-model, and
viewer-react instance. The existing React/React DOM 19.2.8 pair remains unchanged.

Validation evidence:

- Frozen install, lint/typecheck, web/embed/renderer builds, and Compose validation passed.
- 429 unit tests passed, with 40 environment-dependent skips and zero failures.
- Nine real synthetic PostgreSQL gates passed: 39 tests and 808 assertions.
- All 24 migration files validated. Repeated migrations, permission boundaries,
  and synthetic identity persistence across restart passed.
- Eight full/embed, desktop/mobile, light/dark browser cases passed. They cover
  mobile Inspector closure, initial focus, saved viewport restoration, read-only
  controls, unknown targets, zoom limits, and protected synthetic transport.
- Five actual renderer cases passed on the host and both image architectures.
  Container canvas output contains two visible nodes, one cable, and 1,436 sampled
  non-background pixels. Protected output contains zero scripts. Renderer page
  requests and unexpected browser requests remained zero.

Local certification image identities:

| Image | Digest | Boot | Scout / Trivy |
| --- | --- | --- | --- |
| API amd64 | `sha256:5f832e1e7383e3471f1d0a16b567d41b31be9ee95c9aedaf45c79adb6b278818` | Passed | Zero / zero |
| API arm64 | `sha256:cfd33704e7504de9fe43bc6edd9e57e98b8a5d934c18a739a3a9f98c412bf992` | Passed | Zero / zero |
| Renderer amd64 | `sha256:4557bac3c61864c4d5e7b97c00ac6be4ff36d8239aee4024c0f81fbed91d3564` | Passed | Zero / zero |
| Renderer arm64 | `sha256:316889c88b77fa5af12322f2adf1fae15878a5e9260eefe3fbfb6cc33694d4e2` | Passed | Zero / zero |

Scout 1.29.0 and Trivy 0.76.2 included every severity without exclusions.
API probes covered health, exact package evidence, Ed25519 signing, npm HTTPS,
and synthetic PostgreSQL. AMD64 ran through Docker Desktop on the ARM64 Mac;
this is not native AMD64-host certification. Protected browser tests used
synthetic intercepted responses, not production end-to-end authentication.
No production LabGD, Registry, Cloudflare, or SkyArk operation occurred.

LabGD removed 129 task cache records and reclaimed 6.424 GB. It preserved all
102 baseline cache records and all 19 Docker volumes. Candidate/tool images,
temporary databases, browser artifacts, and generated outputs were removed.
Its repository is 314 MiB, including 300 MiB dependencies and 428 KiB receipts.
Pre-existing Docker build cache remains 9.52 GB.

Local implementation, npm publication, and both consumers' certification are
complete. Neither repository was pushed or deployed. Application version remains
0.17.4. Production rollout requires explicit approval, matched backup verification,
rollback evidence, and final release gates. Existing shares need no republishing;
wire contracts, database schemas, Registry artifacts, and persistent IDs are unchanged.
