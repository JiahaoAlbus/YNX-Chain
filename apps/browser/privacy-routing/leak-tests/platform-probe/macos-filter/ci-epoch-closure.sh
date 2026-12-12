#!/bin/sh
# Only new provider epoch/closure scope policy and Swift7 compile, never OS activation.
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: ci-epoch-closure.sh /absolute/fresh-output-directory' >&2
  exit 64
fi
case "$1" in /*) ;; *) echo 'Absolute fresh output required.' >&2; exit 64 ;; esac
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'NOT_RUN: installed public SDK module requires macOS arm64.' >&2
  exit 77
fi
src="$(dirname "$0")"
/usr/bin/python3 "$src/build.py" --test-epoch-closure --output "$1"
xcrun swiftc -j1 -swift-version 5 -parse-as-library -import-objc-header "$src/IdentityBridge.h" \
  "$src/RunPolicy.swift" "$src/EpochProtectionPolicy.swift" "$src/ProtectionLease.swift" \
  "$src/RouteScopeSelfTest.swift" "$1/objects/IdentityBridge.o" -framework Security -lbsm -o "$1/scope-test"
"$1/scope-test"
