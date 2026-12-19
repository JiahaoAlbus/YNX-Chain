#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${YNX_ANDROID_POLICY_TEST_OUTPUT:?Set an owned external output directory}"
mkdir -p "$YNX_ANDROID_POLICY_TEST_OUTPUT"
OUT="$(mktemp -d "$YNX_ANDROID_POLICY_TEST_OUTPUT/profile.XXXXXX")"
SRC="$ROOT/app/src/main/java/com/ynxweb4/browser"
JAVAC="${YNX_ANDROID_JAVAC:-javac}"
JAVA="${YNX_ANDROID_JAVA:-java}"
"$JAVAC" -version > "$OUT/compiler.txt" 2>&1
"$JAVAC" --release 11 -encoding UTF-8 -Xlint:all -d "$OUT/classes" \
  "$SRC/BrowserNavigationPolicy.java" "$SRC/BrowserStateJson.java" "$SRC/BrowserProfileStore.java" "$SRC/BrowserSearchEngines.java" \
  "$ROOT/offline-tests/com/ynxweb4/browser/BrowserProfilePolicyTest.java" "$ROOT/offline-tests/com/ynxweb4/browser/SearchEnginesDeltaTest.java" > "$OUT/compile.log" 2>&1
"$JAVA" -ea -cp "$OUT/classes" com.ynxweb4.browser.BrowserProfilePolicyTest | tee "$OUT/result.log"
"$JAVA" -ea -cp "$OUT/classes" com.ynxweb4.browser.SearchEnginesDeltaTest | tee "$OUT/search-engine-result.log"
shasum -a 256 "$SRC/BrowserNavigationPolicy.java" "$SRC/BrowserStateJson.java" "$SRC/BrowserProfileStore.java" "$SRC/BrowserSearchEngines.java" \
  "$ROOT/offline-tests/com/ynxweb4/browser/BrowserProfilePolicyTest.java" "$ROOT/offline-tests/com/ynxweb4/browser/SearchEnginesDeltaTest.java" > "$OUT/sources.sha256"
printf 'evidence=%s\n' "$OUT"
