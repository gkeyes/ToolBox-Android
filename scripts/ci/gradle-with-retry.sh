#!/usr/bin/env bash
# Retry only dependency/plugin resolution failures; never hide failed tests or compiler errors.
set -euo pipefail
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
for attempt in 1 2 3; do
  set +e
  ./gradlew "$@" 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  set -e
  if (( status == 0 )); then exit 0; fi
  if (( attempt == 3 )); then exit "$status"; fi
  if ! grep -Eiq 'Received status code (429|50[234])|Could not resolve plugin artifact|Plugin .* was not found in any of the following sources' "$log"; then
    exit "$status"
  fi
  echo "Gradle repository resolution failed; retrying (attempt $((attempt + 1))/3)." >&2
  sleep "$((attempt * 30))"
done
