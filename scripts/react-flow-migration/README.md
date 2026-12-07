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
