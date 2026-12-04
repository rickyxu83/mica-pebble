#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> [1/2] Hygiene checks (zero legacy names / zero non-emery branches)"
if grep -rniE "billy|bobby" "$ROOT/app/src" "$ROOT/app/package.json"; then
  echo "FAIL: legacy identifier found in app/src or app/package.json" >&2
  exit 1
fi
if grep -rnE "PBL_ROUND|PBL_BW" "$ROOT/app/src" "$ROOT/app/package.json"; then
  echo "FAIL: non-emery platform guard found in app/src or app/package.json" >&2
  exit 1
fi

echo "==> [2/2] Building Pebble app (emery)"
cd "$ROOT/app"
pebble build

PBW="$ROOT/app/build/app.pbw"
if [ -f "$PBW" ]; then
  echo "==> Built: $PBW ($(stat -c%s "$PBW") bytes)"
fi
