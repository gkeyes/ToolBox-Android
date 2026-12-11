#!/usr/bin/env bash
# Prefer existing dependency cache; do not hammer Maven Central on rate limits.
set -euo pipefail
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
run_gradle() {
  local status
  if ./gradlew "$@" 2>&1 | tee "$log"; then
    return 0
  else
    status=${PIPESTATUS[0]}
    if (( status == 0 )); then status=1; fi
    return "$status"
  fi
}
# On CI, attempt cached artifacts first. Missing offline artifacts may use the
# configured mirror and Central; real compilation/test failures remain fatal.
if [[ "${CI:-}" == true ]]; then
  if run_gradle --offline "$@"; then exit 0; else status=$?; fi
  if ! grep -Eiq 'No cached version|not available in offline mode|offline mode|Could not resolve plugin artifact|Plugin .* was not found in any of the following sources' "$log"; then
    exit "$status"
  fi
  echo "Offline dependencies incomplete; resolving from configured repositories." >&2
fi
if run_gradle "$@"; then exit 0; else status=$?; fi
# Rate limiting is not an invitation to repeatedly query the server.
if grep -Eiq 'Received status code (429|403)' "$log"; then
  echo "Repository rate limit or access restriction; stopping without repeated requests." >&2
  exit "$status"
fi
if grep -Eiq 'Received status code 50[234]|Connection reset|Read timed out|Connect timed out' "$log"; then
  sleep 30
  run_gradle "$@"
else
  exit "$status"
fi
