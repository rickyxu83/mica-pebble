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
TMP_BIN1="$(mktemp /tmp/mica-c-core.XXXXXX)"
TMP_BIN2="$(mktemp /tmp/mica-c-dsp.XXXXXX)"
TMP_BIN3="$(mktemp /tmp/mica-c-sched.XXXXXX)"
trap 'rm -f "$TMP_BIN1" "$TMP_BIN2" "$TMP_BIN3"' EXIT

gcc -std=c11 -Wall -Wextra -Werror -DMICA_HOST_TEST \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/core/settings.c" \
  "$ROOT/test/c/test_core.c" \
  -o "$TMP_BIN1"
"$TMP_BIN1"

gcc -std=c11 -Wall -Wextra -Werror -DMICA_HOST_TEST \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/audio/dsp_codec.c" \
  "$ROOT/test/c/test_dsp_codec.c" \
  -lm -o "$TMP_BIN2"
"$TMP_BIN2"

gcc -std=c11 -Wall -Wextra -Werror -DMICA_HOST_TEST \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/service/schedule_service.c" \
  "$ROOT/test/c/test_schedule.c" \
  -o "$TMP_BIN3"
"$TMP_BIN3"

echo "==> [3/3] PKJS Node unit tests"
for f in "$ROOT"/test/pkjs/*.test.js; do
  echo "--- Running $(basename "$f")"
  node "$f"
done

echo "==> ALL TESTS PASSED"
