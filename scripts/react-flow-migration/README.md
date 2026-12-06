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
