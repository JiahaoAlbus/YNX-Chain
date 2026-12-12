#!/usr/bin/env python3
"""Exercise exact Provider lease/flow gate bodies with deterministic clock and policy doubles.

No sockets, NE instance, signed peer or system sleep. A permissive downstream policy
double ensures this check detects an upstream expired-owner gate bypass.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def declaration(source, marker):
    start = source.index(marker)
    opening = source.index("{", start)
    depth = 1
    end = opening + 1
    while depth:
        if source[end] == "{":
            depth += 1
        elif source[end] == "}":
            depth -= 1
        end += 1
    return source[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--provider-source", type=Path, default=HERE / "Provider.swift",
                        help="Preserved actual old Provider source for a separate RED control")
    parser.add_argument("--expect-red", action="store_true")
    parser.add_argument("--root-fence-only", action="store_true", help="Only new observed root/review invalidation and retained-flow revocation controls")
    parser.add_argument("--data-filter-only", action="store_true", help="Only retained-flow data callbacks and current authority checks; no NE/socket")
    args = parser.parse_args()
    out = args.output
    if not out.is_absolute() or out.exists():
        parser.error("Fresh absolute output required")
    out.mkdir(mode=0o700)
    (out / "tmp").mkdir(mode=0o700)
    inputs = [args.provider_source, HERE / "ProviderOwnerLeaseProbe.swift", HERE / "ProtectionLease.swift",
              HERE / "EpochProtectionPolicy.swift", HERE / "RunPolicy.swift", HERE / "RootClosureObserver.swift",
              Path(__file__).resolve()]
    contents = {p: p.read_bytes() for p in inputs}
    for i, (path, data) in enumerate(contents.items()):
        (out / (str(i) + "-" + path.name)).write_bytes(data)
    source = contents[args.provider_source].decode()
    lease = contents[HERE / "ProtectionLease.swift"].decode()
    epoch = contents[HERE / "EpochProtectionPolicy.swift"].decode()
    rules = contents[HERE / "RunPolicy.swift"].decode()
    closure = contents[HERE / "RootClosureObserver.swift"].decode()
    methods = []
    continuous = "private struct RetainedFlowOwner" in source
    if continuous:
        methods.append(declaration(source, "private struct RetainedFlowOwner"))
        methods.append("private var retainedFlowOwners: [UUID: RetainedFlowOwner] = [:]")
        if "private func flushDeferredFlowDrops(" in source:
            for line in source.splitlines():
                if line.strip().startswith(("private var callbackSocket:", "private var flowCallbackID:",
                                            "private var flowCallbackDepth ", "private var deferredFlowDrops:",
                                            "private var dropFlushScheduled ")):
                    methods.append(line)
            methods.append(declaration(source, "private func flushDeferredFlowDrops("))
        if "private func closureState(" in source:
            methods.append(declaration(source, "private func closureState("))
        for marker in ["override func handleInboundData(", "override func handleOutboundData(", "override func handleInboundDataComplete(", "override func handleOutboundDataComplete(", "private func retainedDataVerdict(", "private func drop(", "private func block("]:
            methods.append(declaration(source, marker).replace("override func", "func"))
        methods.append("var retainedAuthorityCount: Int { retainedFlowOwners.count }")
    else:
        methods.append("var retainedAuthorityCount: Int { 0 }")
        methods.append("func handleInboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict { .allow() }")
        methods.append("func handleOutboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict { .allow() }")
        methods.append("func handleInboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict { .allow() }")
        methods.append("func handleOutboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict { .allow() }")
    clock = declaration(source, "private static var now:")
    # Baseline uptime is only replaced in the generated fixture, never in the source.
    # Production new source retains its exact shared-clock accessor unchanged here.
    if "DispatchTime.now().uptimeNanoseconds" in clock:
        clock = clock.replace("DispatchTime.now().uptimeNanoseconds", "TestClock.value")
    methods.append(clock)
    for line in source.splitlines():
        if "private static let ownerLeaseMilliseconds:" in line:
            methods.append(line)
    if "private func ownerLeaseCurrent(" in source:
        methods.append(declaration(source, "private func ownerLeaseCurrent("))
    for marker in ("private func context(", "private func snapshot(", "func heartbeat(",
                   "func status(run:", "private func blockCaller(", "private func blockEveryBrowser(", "override func handleNewFlow(" ):
        # PerConnectionControl also has heartbeat/status forwarding; select the DataProvider body.
        body = source[source.index("final class DataProvider:"):]
        methods.append(declaration(body, marker).replace("override func handleNewFlow(", "func handleNewFlow("))
    types = "\n".join(declaration(lease, marker) for marker in (
        "public enum RoutedIsolationMode:", "public struct ProtectionLeaseSnapshot:", "struct ProtectionLeaseRequest:"))
    if 'override func handle(_ report: NEFilterReport)' in source:
        methods.append(declaration(source, 'override func handle(_ report: NEFilterReport)').replace('override func', 'func'))
    else:
        # Older retained sources have no socket closure handler.
        methods.append('func handle(_ report: NEFilterReport) {}')
    types += "\n" + declaration(epoch, "struct KnownBackendDenyLedger")
    types += "\n" + declaration(epoch, "struct KnownWebKitResponsibility")
    types += "\n" + declaration(epoch, "enum EpochProtectionFailure")
    types += "\n" + declaration(epoch, "enum RootEpochReplacement")
    types += "\n" + declaration(rules, "struct RetainedRouteFlows<")
    types += "\n" + declaration(closure, "public enum RootControlClosureState:")
    types += "\n" + declaration(closure, "public struct RootControlClosureReceipt:")
    fixture = contents[HERE / "ProviderOwnerLeaseProbe.swift"].decode()
    if continuous:
        fixture = fixture.replace(declaration(fixture, "    func block("), "    func revokeRouteProofs(_ c: FilterRunContext) {}\n    func update(_ flow: NEFilterSocketFlow, using verdict: NEFilterDataVerdict, for direction: TrafficDirection) { dropUpdates += 1 }")
    generated = "import Foundation\n" + types + "\n" + fixture.replace("    // ACTUAL_PROVIDER_METHODS", "\n".join(methods))
    (out / "ActualProviderOwnerLease.swift").write_text(generated)
    result = {"schema": "P05_PROVIDER_OWNER_LEASE_BOUNDARY_V1", "inputs": {
        str(p): hashlib.sha256(data).hexdigest() for p, data in contents.items()}, "commands": [],
        "injectedBoundaries": ["deterministic clock", "authenticated caller/process fixture", "permissive downstream policy", "retained verdict update counter"],
        "productionClockAccessor": declaration(source, "private static var now:"),
        "NEOrNetworkOrSystemSleep": "NOT_RUN", "productionQualification": False, "rootFenceOnly": args.root_fence_only, "continuousDataOnly": args.data_filter_only,
        "baselineMissingDataCallbacks": args.data_filter_only and not continuous}
    alias_dir = Path(tempfile.mkdtemp(prefix="p05-provider-owner-", dir="/tmp"))
    alias = alias_dir / "external"
    alias.symlink_to(out)

    def run(label, command, seconds):
        row = {"label": label, "argv": command}
        result["commands"].append(row)
        with (out / (label + ".stdout")).open("wb") as stdout, (out / (label + ".stderr")).open("wb") as stderr:
            child = subprocess.Popen(command, stdout=stdout, stderr=stderr, start_new_session=True,
                                     env=dict(os.environ, TMPDIR=str(alias / "tmp")))
            row["pid"] = child.pid
            try:
                child.wait(timeout=seconds)
            except subprocess.TimeoutExpired:
                row["timedOut"] = True
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
            row.update(exit=child.returncode, originalWaited=True)
        return row

    try:
        sdk_row = run("sdk", ["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"], 10)
        if sdk_row["exit"]:
            raise RuntimeError("SDK path failed")
        sdk = (out / "sdk.stdout").read_text().strip()
        binary = alias / "ProviderOwnerLeaseProbe"
        compiled = run("compile", ["/usr/bin/xcrun", "swiftc", "-j", "1", "-parse-as-library",
            "-swift-version", "5", "-sdk", sdk, "-target", platform.machine() + "-apple-macosx15.0",
            "-module-cache-path", str(alias / "cache"), str(alias / "ActualProviderOwnerLease.swift"), "-o", str(binary)], 45)
        if compiled["exit"]:
            raise RuntimeError("Fixture compile failed")
        runtime = run("probe", [str(binary)] + (["--data-filter-only"] if args.data_filter_only else ["--root-fence-only"] if args.root_fence_only else []), 8)
        result["checks"] = json.loads((out / "probe.stdout").read_text())
        failures = result["checks"]["failures"]
        if args.expect_red:
            if args.data_filter_only:
                expected = {"owned-flow-keeps-both-data-filters", "expired-lease-rejects-existing-data-without-watchdog", "old-epoch-data-cannot-rebind-current-context"}
                if runtime["exit"] != 1 or not expected.issubset(failures):
                    raise RuntimeError("Expected unmonitored accepted-flow counterexample missing")
            elif runtime["exit"] != 1 or (not {"root-loss-flow-revokes-prior-all", "root-loss-status-revokes-prior-all", "root-loss-heartbeat-revokes-prior-all", "expired-review-revokes-prior-all"}.issubset(failures) if args.root_fence_only else "late-heartbeat-cannot-revive-before-watchdog" not in failures):
                raise RuntimeError("Expected original source revival counterexample missing")
            result["outcome"] = "EXPECTED_RED"
        else:
            if runtime["exit"] != 0 or failures or len(result["checks"]["checks"]) != (31 if args.data_filter_only else 8 if args.root_fence_only else 16):
                raise RuntimeError("New owner gate checks failed or incomplete")
            if "ProtectionLease.clockNow" not in result["productionClockAccessor"]:
                raise RuntimeError("Provider must use the shared continuous clock")
            result["outcome"] = "PASS"
    except Exception as error:
        result["firstFailure"] = str(error)
        raise
    finally:
        result["sourceDrift"] = [str(p) for p, data in contents.items() if p.read_bytes() != data]
        (out / "receipt.json").write_text(json.dumps(result, indent=2) + "\n")
        alias.unlink()
        alias_dir.rmdir()
    if result["sourceDrift"]:
        raise RuntimeError("Source changed during check")
    print(out / "receipt.json")


if __name__ == "__main__":
    main()
