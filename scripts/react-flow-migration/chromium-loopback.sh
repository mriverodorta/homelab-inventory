#!/bin/sh
set -eu
test -n "${HLI_CHROMIUM_EXECUTABLE:-}"
test -x "$HLI_CHROMIUM_EXECUTABLE"
test -n "${HLI_NETWORK_SANDBOX_POLICY:-}"
exec /usr/bin/sandbox-exec -p "$HLI_NETWORK_SANDBOX_POLICY" "$HLI_CHROMIUM_EXECUTABLE" "$@"
