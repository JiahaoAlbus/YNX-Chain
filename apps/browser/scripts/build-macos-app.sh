#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SUPPLY_ARGUMENTS=()
NYM_PROOF_ORIGIN=""
NYM_PROOF_RESPONSE_SHA256=""
NYM_SUPPLY_PRESENT=false
ROUTE_FILTER_PROVIDER=""
ROUTE_FILTER_PROVIDER_SHA256=""
REVIEW_INPUTS=""
BUILD_MODE="${1:-}"
RESUME_PINS=()
if [[ "$BUILD_MODE" == "--package-build-inputs" ]]; then
  if [[ $# -lt 4 || ! -d "$2" || ! "$3" =~ ^[0-9a-f]{64}$ || ! "$4" =~ ^[0-9a-f]{64}$ ]]; then
    echo "$BUILD_MODE requires the original build directory, browser SHA-256 and gate SHA-256" >&2
    exit 64
  fi
  REVIEW_INPUTS="$2"
  RESUME_PINS=(--browser-sha256 "$3" --gate-sha256 "$4")
  shift 4
  /usr/bin/python3 -B "$ROOT/scripts/package-macos-reviewed.py" verify-build-inputs \
    --build-directory "$REVIEW_INPUTS" "${RESUME_PINS[@]}"
elif [[ "$BUILD_MODE" == "--prepare-reviewed-inputs" || "$BUILD_MODE" == "--build-candidate" ]]; then
  if [[ $# -lt 2 || -z "${2:-}" || "$2" == --* || -e "$2" || -L "$2" || ! -d "$(dirname "$2")" ]]; then
    echo "$BUILD_MODE requires a fresh output path in an existing directory" >&2
    exit 64
  fi
  if [[ "$BUILD_MODE" == "--prepare-reviewed-inputs" && $# -ne 2 ]]; then
    echo "--prepare-reviewed-inputs takes only the output path" >&2
    exit 64
  fi
  REVIEW_INPUTS="$2"
  shift 2
fi
while [[ $# -gt 0 ]]; do
  case "$1" in
    --tor-supply|--nym-supply)
      [[ $# -ge 2 ]] || { echo "Missing offline supply directory" >&2; exit 64; }
      if [[ "$1" == --nym-supply ]]; then NYM_SUPPLY_PRESENT=true; fi
      SUPPLY_ARGUMENTS+=("$1" "$2"); shift 2 ;;
    --nym-proof-origin|--nym-proof-response-sha256)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || { echo "Missing Nym proof argument value" >&2; exit 64; }
      if [[ "$1" == --nym-proof-origin ]]; then
        [[ -z "$NYM_PROOF_ORIGIN" ]] || { echo "Duplicate Nym proof origin" >&2; exit 64; }
        NYM_PROOF_ORIGIN="$2"
      else
        [[ -z "$NYM_PROOF_RESPONSE_SHA256" ]] || { echo "Duplicate Nym proof response pin" >&2; exit 64; }
        NYM_PROOF_RESPONSE_SHA256="$2"
      fi
      SUPPLY_ARGUMENTS+=("$1" "$2"); shift 2 ;;
    --route-filter-provider|--route-filter-provider-sha256)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || { echo "Missing reviewed provider argument value" >&2; exit 64; }
      if [[ "$1" == --route-filter-provider ]]; then
        [[ -z "$ROUTE_FILTER_PROVIDER" ]] || { echo "Duplicate provider bundle" >&2; exit 64; }
        ROUTE_FILTER_PROVIDER="$2"
      else
        [[ -z "$ROUTE_FILTER_PROVIDER_SHA256" ]] || { echo "Duplicate provider pin" >&2; exit 64; }
        ROUTE_FILTER_PROVIDER_SHA256="$2"
      fi
      SUPPLY_ARGUMENTS+=("$1" "$2"); shift 2 ;;
    *) echo "Unknown build argument: $1" >&2; exit 64 ;;
  esac
done
# Reject incomplete or invalid proof input before compiling or removing an old
# app. The packager remains the single validator; this performs no network I/O.
PYTHONDONTWRITEBYTECODE=1 /usr/bin/python3 - "$ROOT/scripts" "$NYM_PROOF_ORIGIN" "$NYM_PROOF_RESPONSE_SHA256" "$NYM_SUPPLY_PRESENT" "$ROUTE_FILTER_PROVIDER" "$ROUTE_FILTER_PROVIDER_SHA256" <<'PY'
import runpy
import sys
import plistlib
import subprocess
from pathlib import Path
sys.path.insert(0, sys.argv[1])
packager = runpy.run_path(str(Path(sys.argv[1]) / 'package-macos-native.py'))
try:
    configuration = packager['validate_nym_proof_configuration'](sys.argv[2] or None, sys.argv[3] or None)
    if configuration is not None and sys.argv[4] != 'true':
        raise ValueError('Controlled Nym proof configuration requires a reviewed Nym runtime supply')
    info = packager['read_normal_template']()
    packager['validate_route_filter_provider'](Path(sys.argv[5]) if sys.argv[5] else None,
                                             sys.argv[6] or None, info.get('YNXReviewedTeamIdentifier'))
except (ValueError, OSError, plistlib.InvalidFileException, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
    print(str(error), file=sys.stderr)
    sys.exit(64)
PY
node "$ROOT/scripts/verify-route-protection-sources.mjs"
/usr/bin/python3 -B "$ROOT/scripts/nym_build_pins.py"
/usr/bin/python3 -B "$ROOT/scripts/embedded_search.py"
VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ynx-routed-package.XXXXXX")"
PACKAGE_COMPLETE=false
CANDIDATE_STAGE=""
clean_build() {
  local status=$?
  rm -rf "$VERIFY_DIR" || :
  if [[ -n "$CANDIDATE_STAGE" ]]; then rm -rf "$CANDIDATE_STAGE" || :; fi
  if [[ "$status" -eq 0 && "$PACKAGE_COMPLETE" != true ]]; then status=1; fi
  exit "$status"
}
trap clean_build EXIT
FILTER_SOURCE="$ROOT/privacy-routing/leak-tests/platform-probe/macos-filter"
MACOS_SDK="$(xcodebuild -version -sdk macosx Path)"
SWIFT_PLATFORM_ARGS=(-j 1 -sdk "$MACOS_SDK" -target "$(uname -m)-apple-macosx14.0")
if [[ "$BUILD_MODE" != "--package-build-inputs" ]]; then
  # This packaging job shares the build host with other products.
  swift build -c release --jobs 1 --package-path "$ROOT/native"
  xcrun clang -isysroot "$MACOS_SDK" -O2 -mmacosx-version-min=14.0 -c "$FILTER_SOURCE/IdentityBridge.c" \
    -Wno-deprecated-declarations -o "$VERIFY_DIR/IdentityBridge.o"
  xcrun clang -isysroot "$MACOS_SDK" -fobjc-arc -O2 -mmacosx-version-min=14.0 "$FILTER_SOURCE/BackendStartGate.m" "$VERIFY_DIR/IdentityBridge.o" \
    -framework Foundation -framework Security -lbsm -Wno-deprecated-declarations -o "$VERIFY_DIR/YNXBackendStartGate"
  BROWSER_BINARY="$ROOT/native/.build/release/YNXBrowserNative"
  START_GATE="$VERIFY_DIR/YNXBackendStartGate"
  if [[ -n "$REVIEW_INPUTS" ]]; then
    /usr/bin/python3 -B "$ROOT/scripts/package-macos-reviewed.py" export-build-inputs \
      --binary "$BROWSER_BINARY" --spawn-gate-helper "$START_GATE" --output-directory "$REVIEW_INPUTS"
    if [[ "$BUILD_MODE" == "--prepare-reviewed-inputs" ]]; then
      PACKAGE_COMPLETE=true
      exit 0
    fi
  fi
fi
if [[ -n "$REVIEW_INPUTS" ]]; then
  REVIEW_INPUTS="$(cd "$REVIEW_INPUTS" && pwd -P)"
  BROWSER_BINARY="$REVIEW_INPUTS/inputs/YNXBrowserNative"
  START_GATE="$REVIEW_INPUTS/inputs/YNXBackendStartGate"
  CANDIDATE_STAGE="$(mktemp -d "$REVIEW_INPUTS/.package.XXXXXXXX")"
  PACKAGE_DIR="$CANDIDATE_STAGE"
else
  PACKAGE_DIR="$ROOT/dist/macos"
  mkdir -p "$PACKAGE_DIR"
fi
APP="$PACKAGE_DIR/YNX Browser Testnet Preview.app"
if [[ -z "$CANDIDATE_STAGE" ]]; then rm -rf "$APP"; fi
# Bash 3.2 treats an empty array as unset under nounset.
/usr/bin/python3 "$ROOT/scripts/package-macos-native.py" --binary "$BROWSER_BINARY" --output "$APP" --spawn-gate-helper "$START_GATE" ${SUPPLY_ARGUMENTS[@]+"${SUPPLY_ARGUMENTS[@]}"}
swiftc "${SWIFT_PLATFORM_ARGS[@]}" -module-cache-path "$VERIFY_DIR/module-cache" -module-name YNXBrowserCore -parse-as-library "$ROOT"/native/Sources/YNXBrowserCore/*.swift \
  "$ROOT/native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/BundledTorBackend.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/TorExternalTransport.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/RoutedBrowserPage.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/RoutedDownloadMenu.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/PrivacyRouteWindow.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/MeasuredHTTPS.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/BrowserRouteProtection.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/BrowserRoutedApplication.swift" \
  "$ROOT/privacy-routing/tor/tests/RoutedPackageProbe.swift" -o "$VERIFY_DIR/verify-package"
"$VERIFY_DIR/verify-package" "$APP"
swiftc "${SWIFT_PLATFORM_ARGS[@]}" -module-cache-path "$VERIFY_DIR/module-cache" -module-name YNXBrowserCore -parse-as-library "$ROOT"/native/Sources/YNXBrowserCore/*.swift \
  "$ROOT/test/BundledNymPackageProbe.swift" -o "$VERIFY_DIR/verify-nym-supply"
"$VERIFY_DIR/verify-nym-supply" "${APP%.app}.package.json"

# Normalize archive metadata and entry order so identical source bytes produce
# an identical local Testnet Preview ZIP. This does not change the ad-hoc
# signing class or imply notarization.
export TZ=UTC
find "$APP" -exec touch -h -t 202001010000 {} +
ZIP="$PACKAGE_DIR/YNX-Browser-Testnet-Preview-macOS.zip"
rm -f "$ZIP"
(
  cd "$(dirname "$APP")"
  find "$(basename "$APP")" -print | LC_ALL=C sort | zip -X -q "$ZIP" -@
)
unzip -tq "$ZIP"
if [[ -n "$CANDIDATE_STAGE" ]]; then
  /usr/bin/python3 -B "$ROOT/scripts/package-macos-reviewed.py" finish-candidate \
    --build-directory "$REVIEW_INPUTS" --staging-directory "$CANDIDATE_STAGE" \
    ${RESUME_PINS[@]+"${RESUME_PINS[@]}"}
  CANDIDATE_STAGE=""
  ZIP="$REVIEW_INPUTS/candidate/$(basename "$ZIP")"
fi
shasum -a 256 "$ZIP"
PACKAGE_COMPLETE=true
