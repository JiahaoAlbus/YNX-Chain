#!/bin/bash
# Local checks do not install or start launchd jobs, create signing keys or request network access.
set -euo pipefail
cd "$(dirname "$0")"
d="$(mktemp -d -t ynx-approval)"
d="$(cd "$d" && pwd -P)"
trap 'rm -rf -- "$d"' EXIT
/usr/bin/python3 -B build-approval.py --disabled --output "$d/disabled"
rc=0
"$d/disabled/com.ynxweb4.browser.routeapproval" || rc=$?
test "$rc" = 78
test ! -f "$d/disabled/ReleasePins.swift"
for flag in '' '--request'; do
    rc=0
    "$d/disabled/evidence-intake" ${flag:+"$flag"} "$d/Route.app" "$d/Filter.systemextension" "$d/tor.request.json" 2>"$d/refused" || rc=$?
    test "$rc" = 1
    grep -q 'Release owner public pins unavailable' "$d/refused"
    test ! -e "$d/tor.request.json"
done
rc=0
"$d/disabled/evidence-intake" --measurement-request example.org dns "$d/Route.app" \
    "$d/Filter.systemextension" "$d/tor.request.json" 2>"$d/refused" || rc=$?
test "$rc" = 1
grep -q 'Release owner public pins unavailable' "$d/refused"
test ! -e "$d/tor.request.json"
for mode in tor nym; do
    rc=0
    "$d/disabled/evidence-intake" --network-measurement-request example.org \
        c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a \
        "$d/Route.app" "$d/Filter.systemextension" "$d/$mode.request.json" 2>"$d/refused" || rc=$?
    test "$rc" = 1
    grep -q 'Release owner public pins unavailable' "$d/refused"
    test ! -e "$d/$mode.request.json"
done
xcrun clang -fobjc-arc -c PeerIdentity.m -o "$d/peer.o"
xcrun swiftc -swift-version 6 -j1 -parse-as-library -D YNX_DENIAL_TESTS \
    -import-objc-header PeerIdentity.h Peer.swift Evidence.swift ApprovalMain.swift ApprovalSession.swift \
    ApprovalSource.swift MeasurementScope.swift MeasurementSession.swift RejectionTests.swift "$d/peer.o" -lbsm -framework Security -framework IOKit -o "$d/denials"
"$d/denials"
xcrun swiftc -swift-version 6 -j1 -parse-as-library Evidence.swift EvidenceTests.swift -o "$d/evidence"
"$d/evidence"
