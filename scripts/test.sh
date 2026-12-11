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
TMP_BIN4="$(mktemp /tmp/mica-c-preroll.XXXXXX)"
TMP_BIN5="$(mktemp /tmp/mica-c-sched-service.XXXXXX)"
TMP_BIN6="$(mktemp /tmp/mica-c-ring-sound.XXXXXX)"
TMP_BIN7="$(mktemp /tmp/mica-c-lifecycle.XXXXXX)"
trap 'rm -f "$TMP_BIN1" "$TMP_BIN2" "$TMP_BIN3" "$TMP_BIN4" "$TMP_BIN5" "$TMP_BIN6" "$TMP_BIN7"' EXIT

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

gcc -std=c11 -Wall -Wextra -Werror \
  -I"$ROOT/test/c/stubs" \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/audio/dsp_codec.c" \
  "$ROOT/app/src/c/audio/mic_capture_tx.c" \
  "$ROOT/app/src/c/service/voice_engine.c" \
  "$ROOT/test/c/test_voice_preroll.c" \
  -lm -o "$TMP_BIN4"
"$TMP_BIN4"

gcc -std=c11 -Wall -Wextra -Werror \
  -I"$ROOT/test/c/schedule_stubs" \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/service/schedule_service.c" \
  "$ROOT/test/c/test_schedule_service.c" \
  -Wl,--wrap=time -o "$TMP_BIN5"
"$TMP_BIN5"

gcc -std=c11 -Wall -Wextra -Werror \
  -I"$ROOT/test/c/speaker_stubs" \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/service/ring_sound.c" \
  "$ROOT/test/c/test_ring_sound.c" \
  -o "$TMP_BIN6"
"$TMP_BIN6"

gcc -std=c11 -Wall -Wextra -Werror \
  -I"$ROOT/test/c/lifecycle_stubs" \
  -I"$ROOT/app/src/c" \
  "$ROOT/app/src/c/service/app_lifecycle.c" \
  "$ROOT/test/c/test_app_lifecycle.c" \
  -o "$TMP_BIN7"
"$TMP_BIN7"

echo "==> [3/3] PKJS Node unit tests"
for f in "$ROOT"/test/pkjs/*.test.js; do
  echo "--- Running $(basename "$f")"
  node "$f"
done

echo "==> ALL TESTS PASSED"
