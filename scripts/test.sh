#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> [1/3] Hygiene checks"
if grep -rniE "billy|bobby" "$ROOT/app/src" "$ROOT/app/package.json"; then
  echo "FAIL: legacy identifier found" >&2
  exit 1
fi
if grep -rnE "PBL_ROUND|PBL_BW" "$ROOT/app/src" "$ROOT/app/package.json"; then
  echo "FAIL: non-emery platform guard found" >&2
  exit 1
fi
echo "OK: hygiene clean"

echo "==> [2/3] Host C unit tests"
TMP_BIN="$(mktemp /tmp/mica-c-test.XXXXXX)"
trap 'rm -f "$TMP_BIN"' EXIT
gcc -std=c11 -Wall -Wextra -Werror -DMICA_HOST_TEST \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/core/settings.c" \
  "$ROOT/test/c/test_core.c" \
  -o "$TMP_BIN"
"$TMP_BIN"

echo "==> [3/3] PKJS Node unit tests"
for f in "$ROOT"/test/pkjs/*.test.js; do
  echo "--- Running $(basename "$f")"
  node "$f"
done

echo "==> ALL PHASE 0 TESTS PASSED"
