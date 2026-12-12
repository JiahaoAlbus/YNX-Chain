#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
[[ -n "$SDK" ]] || { echo "ANDROID_SDK_ROOT or ANDROID_HOME is required" >&2; exit 1; }
PYTHON="${YNX_ANDROID_PYTHON:-/usr/bin/python3}"
exec "$PYTHON" "$ROOT/scripts/package-android-native.py" --sdk "$SDK" \
  --build-root "${YNX_ANDROID_BUILD_ROOT:-$ROOT/android/.manual-build}" \
  --output-dir "${YNX_ANDROID_DIST_DIR:-$ROOT/dist/android}" "$@"
