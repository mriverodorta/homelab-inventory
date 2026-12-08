# React Flow migration baseline

This is macOS-only, task-scoped measurement tooling. It uses synthetic current-schema SQLite databases and the actual production frontend/engine. It does not acquire a production snapshot or change dependencies.

## Isolation

- Both the backend and Chromium run under `sandbox-exec` with non-loopback outbound traffic denied.
- The backend preloader binds HTTP listeners to `127.0.0.1`, rejects external fetch/socket/DNS destinations, and records bounded denial categories.
- The browser blocks non-origin requests, all WebSockets, and service workers.
- The centralized `ISOLATED_RUNTIME_ENVIRONMENT` overrides inherited integration settings.
- Every `EXTERNAL_IDENTITY_PATHS` entry must be absent before and after each runtime.
- A blocked application request fails the run. The isolated network-guard unit test intentionally probes the guard, without dispatching production requests.
- Standard staging mode disables authentication. These measurements do not certify owner setup, login, or OAuth. Do not enable production mode to obtain that coverage.

## Run

Prepare a production build using the existing verified WASM/agent artifact workflow. Then run:

```sh
bun scripts/react-flow-migration/baseline.ts \
  --label v12 \
  --output /private/tmp/hli-rf13-v12-baseline \
  --playwright-module /absolute/path/to/playwright/index.mjs \
  --chromium '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
```

The output directory must not exist. Port 8892 must be available; `--port` selects another port. Optional `--scale small|medium|large` and `--viewport desktop|mobile` narrow a diagnostic run. A complete baseline requires all six combinations with five independent runs each.

Each run creates a new `/private/tmp/hli-rf13-run-*` directory and a fresh Chromium process. Cleanup closes the application/browser, checks identities and denied destinations, and removes the database. The output contains synthetic screenshots and compact JSON only. Remove those artifacts after migration comparison. Never delete Docker volumes.

## Measurement rules

- Each canvas contains 20/30, 100/150, or 300/450 nodes/cables. Three canvases are warmed; a fourth exists for subsequent eviction scenarios.
- Wait ten seconds after warming. Measure 30 tab-handler-to-two-paint switches without continuous profiling. Run pan/drag and 100 additional switches with frame/long-task observation.
- The real UI virtualizes offscreen equipment. DOM counts are rendered counts, not persisted topology counts. Check complete counts through the local workspace API.
- Use CDP garbage collection and heap/DOM/listener counters consistently. Heap values describe retained main-thread JavaScript memory, not total browser RAM or worker/WASM memory. Worker count comes from the page's real dedicated workers.
- Choose an unobscured background point for panning and a central drag handle outside edge auto-pan zones. Disable selection centering through the existing toolbar for this deterministic drag scenario; separate compatibility scenarios must cover selection centering and edge auto-pan.
- Check that exactly one of three surfaces is active, parked surfaces are inert/hidden, and a drag changes only its own canvas's saved placements.
- Internal geometry/routing counters and renderer RSS are unavailable in this production build. Report `null` with reasons, not invented zeroes or total browser RSS.
- Continuous frame/long-task diagnostics span interaction, switching, and explicit CDP heap collection. Treat them as harness diagnostics, not isolated user-gesture timing. Warm-switch timing runs before that continuous observer starts.
- Browser, Playwright, fixture, lockfile, source, harness, viewport, and machine evidence identify each run. Record the later harness commit separately when capturing uncommitted tooling.
- Compare only matching environments and fixtures. `compareRuns` blocks functional/isolation failures, heap growth above 10%, and warm-switch p95 growth above both 10% and 5ms.

The browser loads the same static `/index.html` for initial document requests
in both versions. This avoids Express's SPA fallback rejecting a detached
checkout beneath the hidden `.codex` directory. The adapter runs before warmup;
timed switches still use the actual application tab handlers. Changing any
hashed harness file requires a matching baseline refresh, not selective reuse
of older samples.

## Runtime restart checkpoint

After building the application, run:

```sh
bun scripts/react-flow-migration/restart-browser.ts \
  /absolute/path/to/playwright/index.mjs \
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  /private/tmp/hli-rf13-restart-evidence
```

The runner uses one synthetic interaction database across two independent
application/browser lifetimes. It checks a non-default saved viewport, populated
assignments and routes, rendered cable paths, persisted topology, foreign keys,
and exact route-cache rows. The report lists allowed local requests separately
from forbidden requests. Runtime shutdown checks external identity absence and
backend network denials. Port 8892 must be free. The database and both processes
are removed on exit; inspect and remove the compact evidence afterward.

Restart or performance success does not override a failed bundle, test, or
isolation gate. Task 6 results belong in
`docs/verification/react-flow-v13-compatibility.md`. Container certification is
separate and remains mandatory before a main/stable push or deployment.

The fixture generator deliberately uses plain current-model data instead of importing application runtime modules with browser-only aliases. The seeder passes that data through the actual persistence repositories and maps their returned numeric IDs. It never writes fabricated relationship IDs directly into SQL.

## Framing and appearance checkpoint

`test/react-flow-migration/framing-v12.json` records 36 sanitized cases from
React Flow 12.12.1 / system 0.0.84, including the system source checksum.
`capture-framing.mjs /absolute/path/to/react-flow-v12` regenerates it from a
disposable exact-version installation. Do not add v12 as an application dependency.
Empty scenes retain the default viewport because `fitView` exits without nodes.

After building the application, run the Task 3 checkpoint:

```sh
bun scripts/react-flow-migration/framing-browser.ts \
  /absolute/path/to/playwright/index.mjs \
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  /private/tmp/hli-rf13-framing-evidence
```

This checks all numeric cases under both OS color preferences, using actual
React Flow instances and the shared viewer. The standalone viewer imports its
exported CSS without Tailwind. The actual application checks controls, minimap,
node/edge/label stacking, cursor overlay, user-interrupted fitting, and focus
cancellation across warm canvases. Translation tolerance is one CSS pixel;
zoom tolerance is 0.001. The animated-fit probe uses the application controller
and verifies that the transition has started before a real pointer gesture.

The runtime uses the same loopback sandbox and synthetic-data policy as the
baseline harness. It removes its database and `dist/framing` on exit. Inspect
and then remove the generated screenshots/report; they do not belong in Git.
This checkpoint does not replace later full interaction, package, or performance
certification.

## Interaction checkpoint

After building the application, run the Task 4 checkpoint:

```sh
bun scripts/react-flow-migration/interaction-browser.ts \
  /absolute/path/to/playwright/index.mjs \
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  /private/tmp/hli-rf13-interaction-evidence
```

The default run checks 1440x900 and 390x844 sequentially, with a fresh database
for each viewport. An optional final `1440` or `390` argument narrows a diagnostic
run. The runner uses the same isolated runtime and removes each database on exit.
Remove the output directory after inspecting the synthetic screenshots and reports.

The scenarios exercise actual React Flow instances, warm-surface retention and
eviction, Systems round trips, mouse/touch/keyboard input, snapping, undo/redo,
zoom limits, port remeasurement, cable routing, parked updates, metadata saves,
failed commands, engine retry, interrupted activation, and unsupported browsers.
The report separates HTTP mutation calls from decoded worker operations. It
compares persisted assignments, placements, items, and cable endpoints. Only
viewport preference writes and read-only metadata POST queries are permitted
during warm navigation. Cable geometry checks use the outward handle boundary,
which is the application's actual route anchor, with three CSS pixels of tolerance.

Worker instrumentation copies request bytes before transferring them and exists
only in the browser harness. A bounded failure trace records command kinds,
revisions, and synthetic workspace scope, never full payloads. Parked-update probes
send two real binary engine commands and a canonical workspace save through their
scoped endpoints. Each return checks the rendered placement, preserved assignments
and cables, and unchanged active-canvas topology. They do not inject artificial
SSE events or change application state through test-only production hooks.

Every failed assertion fails the command. Both viewport failures are collected
before the runner exits unsuccessfully. These functional results do not replace
Task 6 performance measurements.

### Task 4 synchronization repair

The original December 6 checkpoint exposed a pre-existing scoped-store identity
bug: commands and SSE subscriptions used different stores and independent commit
listeners. The repair reuses one store per project/workspace within each database
family. Canonical saves use that same store. Restore rebinds retained repositories,
and the server engine replaces handles when the database instance changes.

Missed-patch rebuilds now invalidate the UI projection, including parked canvases.
Delayed older patches do not rebuild the engine, and reloads cannot apply after a
canvas switch or unmount. Movement history ignores its incidental timestamp, so
Undo/Redo uses scoped placement commands. Rejected commands reload their own
workspace and retain the error after restoring canonical state.

The full interaction checkpoint contains 18 scenarios per viewport. Keep every
assertion strict; passing this checkpoint alone is not release certification.

## Packaged viewer checkpoint

Task 5 uses an actual npm tarball, not application Vite aliases. Commit package
changes locally before `bun run packages:public:check`, then run:

```sh
node scripts/react-flow-migration/viewer-package.mjs \
  /absolute/path/to/playwright/index.mjs \
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  /private/tmp/hli-rf13-task5-evidence
```

The runner packs the unchanged local package version without publishing it,
checks the file allowlist, and installs it only in a disposable consumer. The
consumer imports public exports and exported CSS without Tailwind or private
application modules. It copies the committed synthetic contract fixtures
byte-for-byte. Exact React/React DOM versions match the application; the
installed viewer must resolve React Flow `13.0.3` and viewer-model `0.1.1`.
Dependency installation can access npm, but the static server and browser run
under the loopback-only macOS sandbox. No application backend, external-service
identity, account, or share is created.

Before browser verification, the actual packed public exports compile with both
the application's installed TypeScript and LabGD's TypeScript 5.9.2. Both use
`strict`, `exactOptionalPropertyTypes`, and `noUncheckedIndexedAccess`, without
local declaration shadows. The evidence records both compiler versions.

Eight browser cases cover full/embed at 1440x900 and 390x844 under light/dark OS
preferences. They check actual node/connection selection, clear/fit intents,
Delete/Backspace/arrow keys, non-draggable nodes, wheel and native Ctrl+wheel
pinch limits, persisted viewport restoration, immutable models, explicit light
colors, padding, and page overflow. Fit checks use the public v13 geometry
helper with fixed approved padding and fixture bounds, including integer-pixel
rounding. The earlier v12 framing fixture remains the separate cross-version
comparison. Blocked browser requests and page errors fail the checkpoint.

Port 8893 must be free. The runner always removes its temporary consumer,
installed dependencies/cache, tarball, and server. Review the synthetic
screenshots and compact dependency/checksum reports in the evidence directory,
record the results, then remove that directory. This does not publish a package,
modify LabGD, test protected-share authorization, or replace Task 6 performance
certification.

### Task 5 local verification (2026-12-06)

- Implementation: `024e5cd`; additional saved-viewport regression: `122a8d4`.
- Candidate viewer tarball SHA-256: `4ebde4aaa26bcae6971c3e99adb71b8b17eaac174669a573e5bf1de42e2a7186`.
- The tarball contains ten allowlisted files, with no tests, fixtures, private
  application imports, credentials, or application configuration. Its unchanged
  local version is `0.1.2`, not an npm publication.
- The standalone installation resolves one React Flow `13.0.3`, React and
  React DOM `19.3.1`, and viewer-model `0.1.1`. Two consecutive final packs
  produced the same tarball checksum.
- Eight browser cases passed in Chrome `158.0.8127.37`, including the
  non-default saved viewport `{x:48,y:-24,zoom:0.65}` across reloads. Keyboard
  Enter, node and connection selection, clear/fit intents, read-only gestures,
  wheel/pinch bounds, layout, and frozen-model preservation passed. Desktop and
  mobile full/embed screenshots were inspected. External browser attempts: 0;
  page errors: 0. The static server and browser used the loopback sandbox.
- Public-package tests: 268 passed across 38 files. Focused viewer/application
  parity: four tests passed. The complete `bun run test` command passed both
  families; its final supervisor reported 27.33s for Vitest and 40.63s for Bun.
- Frozen install, lint (182 existing warnings), package TypeScript checking,
  production build, release-note checks, and the clean-package publication audit
  passed. The UI detector returned no findings. No dependency, fixture, schema,
  public contract, or package version changed in Task 5.
- Registry, LabGD, production services, and Docker were not used. No push,
  deployment, package publication, or container certification occurred.
  Task 6 performance comparison and coordinated LabGD verification remain pending.
- Cleanup removed the task tools, consumers, tarballs, screenshots, reports,
  generated WASM/agent copies, frontend output, and Vite/Vitest/TypeScript caches.
  No task temporary directory, Rust target, or port-8893 listener remained.
  Repository: 531 MB, including 444 MB development dependencies. Existing
  release support (427 MB), baseline evidence (1.4 MB), and Docker volumes were
  preserved.

Copied fixture SHA-256 values:

| Fixture | SHA-256 |
| --- | --- |
| `manifest-v1.json` | `01a348d68931a905e67ff991575785787a39cd00f27ff2087c2b88c66b9f6f62` |
| `systems-v1.json` | `6277ff090075d6efb2639f523cb6f6c254d9647f3e5162d266c01505ecada9fa` |
| `canvas-v1.json` | `7030fc67fd64a78ab9137c6ff5d353a50c2e42ccc3e386b25af5675a581ce60e` |
