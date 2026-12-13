#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d "${YNX_BROWSER_TEST_TMPDIR:-${TMPDIR:-/tmp}}/ynx-tor-evidence-test.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT
MACOS_SDK="$(xcodebuild -version -sdk macosx Path)"
SWIFT_PLATFORM_ARGS=(-sdk "$MACOS_SDK" -target "$(uname -m)-apple-macosx14.0")
swiftc "${SWIFT_PLATFORM_ARGS[@]}" -module-cache-path "$OUT/module-cache" "$ROOT/privacy-routing/tor/tests/BackendResponse.swift" \
  "$ROOT/privacy-routing/tor/tests/BackendEvidenceProbe.swift" -o "$OUT/evidence-test"
"$OUT/evidence-test"
swiftc "${SWIFT_PLATFORM_ARGS[@]}" -module-cache-path "$OUT/module-cache" -swift-version 6 -module-name YNXBrowserCore -parse-as-library \
  "$ROOT"/native/Sources/YNXBrowserCore/*.swift \
  "$ROOT/native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/MeasuredHTTPS.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/BrowserRouteProtection.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/RoutedBrowserPage.swift" \
  "$ROOT/native/Sources/YNXBrowserNative/RoutedDownloadMenu.swift" \
  "$ROOT/privacy-routing/tor/tests/NativeProtectionConsumerProbe.swift" -o "$OUT/native-consumer-test"
"$OUT/native-consumer-test"

# Existing focused coordinator/PT contracts become regular CI checks. These probes do not
# start a vendor, XPC connection or WebKit instance; actual route evidence stays separate.
for PROBE in ExternalTransportProbe ProtectedRouteCoordinatorProbe BundledTorBackendProbe; do
  swiftc "${SWIFT_PLATFORM_ARGS[@]}" -module-cache-path "$OUT/module-cache" -swift-version 6 -module-name YNXBrowserCore -parse-as-library \
    "$ROOT"/native/Sources/YNXBrowserCore/*.swift \
    "$ROOT/native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/MeasuredHTTPS.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/BrowserRouteProtection.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/BundledTorBackend.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/TorExternalTransport.swift" \
    "$ROOT/native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift" \
    "$ROOT/privacy-routing/tor/tests/$PROBE.swift" -o "$OUT/$PROBE"
  "$OUT/$PROBE"
done
