#!/usr/bin/env python3
"""Compile only the real observation methods with inert identity, time and transport.

The separate full Provider typecheck uses the actual platform APIs. This probe
does not instantiate an NE provider or perform XPC, signing, or network I/O.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys

sys.dont_write_bytecode = True
from test_provider_start_stop_generation import declaration

HERE = Path(__file__).resolve().parent
SERVICE = HERE.parents[2] / "approval-service"

PROBE = r'''
import Foundation
import CryptoKit
__CONTRACTS__
private final class ProbeChannel {
    var closed = false
    func invalidate() { closed = true }
}
private enum FilterCaller {
    case routed(RoutedIsolationMode)
    var requirement: String { "inert" }
}
private enum PublicIdentity {
    static func inspectCode(token: Data, requirement: String) throws -> Bool { true }
}
private struct ProbeRoot {
    let token: Data, sha256: String
}
private struct ProbeCache {
    var live = true
    func isCurrent(_ root: ProbeRoot) -> Bool { live }
}
private final class ProbeContext {
    let root: ProbeRoot, controlEpoch: UUID
    var runID = UUID().uuidString.lowercased(), epoch = UUID().uuidString
    var webKitSession = UUID(), mode: RoutedIsolationMode
    var preparationSession: UUID? = UUID(), ownerSession: UUID?
    var rules: Int?, graphRevision = 0, graphAuthorityValid = false, retained = [Int]()
    var cache = ProbeCache()
    init(_ root: ProbeRoot, _ epoch: UUID, _ mode: RoutedIsolationMode) {
        self.root = root; self.controlEpoch = epoch; self.mode = mode
    }
}
private final class DataProvider {
    let lock = NSRecursiveLock(), generation = UUID().uuidString
    var currentControlEpoch: UUID? = UUID(), normalProofFilterActive = true
    var normalCaptureLedger = NormalCaptureLedger(), normalCaptureSessions = NormalCaptureSessionFence()
    var contexts = [Data:ProbeContext](), backendOwners = [Data:Data]()
    struct Pending { let root: Data, session: UUID }
    var retainedFlowOwners = [UUID:Pending](), deferredFlowDrops = [UUID:Pending]()
    static var now: UInt64 = 1_000_000_000
    static var verify: () -> Bool = { true }
    static func measurementCodeCurrent(_ q: MeasurementObservationQuestion, owner: Data) -> Bool { verify() }
    var blocked = Set<Data>()
    func block(_ c: ProbeContext, all: Bool) { precondition(all); blocked.insert(c.root.token) }
    __IMPLEMENTATION__
    static var count = 0
    static func check(_ value: Bool, _ name: String) {
        if !value { fatalError("failed \(name)") }; count += 1
    }
    static func exercise(_ scenario: String, mode: RoutedIsolationMode = .tor) throws {
        let p = DataProvider(), capture = UUID(), captureID = UUID().uuidString
        let epoch = UUID().uuidString, token = Data(repeating: 33, count: 32)
        let binding = NormalArtifactBinding(mode: mode, team: "ABCDEFGHIJ", bundleID: mode.bundleIdentifier,
            browserSHA256: String(repeating:"a", count:64), browserCodeHash: String(repeating:"b", count:40),
            helperSHA256: String(repeating:"c", count:64), providerSHA256: String(repeating:"d", count:64),
            osBuild: ProcessInfo.processInfo.operatingSystemVersionString)
        let c = ProbeContext(ProbeRoot(token: token, sha256: binding.browserSHA256), p.currentControlEpoch!, mode)
        p.contexts[token] = c
        let prep = c.preparationSession!
        p.normalCaptureSessions.open(capture); p.normalCaptureSessions.open(prep)
        now = 1_000_000_000; verify = { true }
        defer { verify = { true } }
        func captureOp(_ op: String, sequence: UInt64) throws {
            let r = NormalArtifactRequest(schema: "P05_NORMAL_ARTIFACT_REQUEST_V1", captureID: captureID,
                captureEpoch: epoch, nonce: UUID().uuidString, sequence: sequence, operation: op,
                auditTokenHex: String(repeating:"21", count:32), binding: binding)
            _ = try p.normalCaptureLedger.handle(r, operation: op, owner: token, session: capture,
                                                   generation: p.generation, now: now)
        }
        try captureOp("capture", sequence: 1)
        if scenario != "captureOnly" { try captureOp("current", sequence: 2) }
        let peer = ProbeChannel(), reader = ApprovalWatch(provider: p, epoch: p.currentControlEpoch!)
        reader.channel = peer
        let question = MeasurementObservationQuestion(schema: "P05_MEASUREMENT_REVIEW_1", binding: binding,
            audit: ProtectionLease.hash(token), providerGeneration: p.generation, captureID: captureID,
            captureEpoch: epoch, runID: c.runID, epoch: c.epoch, sequence: 1, challenge: UUID().uuidString,
            previousGrant: nil, scopeSHA256: String(repeating:"f", count:64))
        var wire = try NormalCaptureWire.encode(question)
        let service = try MeasurementQuestion.parse(wire)
        check(try MeasurementWire.bytes(service) == wire, "actual service agreement")
        var fields = try JSONSerialization.jsonObject(with: wire) as! [String:Any]
        func json(_ object: [String:Any]) throws -> Data {
            try JSONSerialization.data(withJSONObject:object, options:[.sortedKeys,.withoutEscapingSlashes])
        }
        var production = fields
        production.removeValue(forKey: "scopeSHA256"); production["schema"] = "P05_ROUTE_REVIEW_1"
        let regular = try json(production)
        let pending = Pending(root: token, session: c.webKitSession)
        let successes = ["oneShot","replay","cross","closed","captureLost","prepLost","timeout",
                         "sleep","retired","staleCache","clock","newReader","filterStopped","captureDeadline"]
        switch scenario {
        case "wrongSchema": fields["schema"] = "P05_ROUTE_REVIEW_1"
        case "extra": fields["unknown"] = true
        case "previous": fields["previousGrant"] = UUID().uuidString
        case "nullPrevious": fields["previousGrant"] = NSNull()
        case "sequence": fields["sequence"] = 2
        case "unreviewed": fields["scopeSHA256"] = String(repeating:"0",count:64)
        case "uppercase": fields["scopeSHA256"] = String(repeating:"A",count:64)
        case "wrongOwner": fields["audit"] = String(repeating:"1",count:64)
        case "wrongEpoch","wrongGeneration","wrongCapture","wrongRun":
            let key = ["wrongEpoch":"epoch","wrongGeneration":"providerGeneration",
                       "wrongCapture":"captureEpoch","wrongRun":"runID"][scenario]!
            fields[key] = key == "runID" ? UUID().uuidString.lowercased() : UUID().uuidString
        case "foreignMode": c.mode = .nym
        case "missingRoot": p.contexts.removeAll()
        case "missingPreparation": c.preparationSession = nil
        case "preparationLost": p.normalCaptureSessions.close(prep)
        case "owner": c.ownerSession = UUID()
        case "graph": c.graphRevision = 1
        case "rules": c.rules = 1
        case "authorized": c.graphAuthorityValid = true
        case "pending": p.deferredFlowDrops[UUID()] = pending
        case "retained": p.retainedFlowOwners[UUID()] = pending
        case "inactive": p.normalProofFilterActive = false
        case "expiredCapture": now += 5_000_000_000
        case "captureDeadline": now += 4_900_000_000
        case "productionHistory": p.noteProduction(token)
        case "scopeUsed": p.measurementScopes.insert(question.scopeSHA256)
        case "challengeUsed": p.measurementChallenges.insert(question.challenge)
        case "usedRoot": p.measurementRoots.insert(token)
        case "lostDuringCheck": verify = { reader.transportLost(); return true }
        case "lateReply": verify = { now += 320_000_000; return true }
        case "expiredDuringCheck": now += 4_900_000_000; verify = { now += 100_000_000; return true }
        case "codeChanged": verify = { false }
        case "rootReplaced": verify = { c.webKitSession = UUID(); return true }
        case "controlReplaced": verify = { p.currentControlEpoch = UUID(); return true }
        case "captureClosed": verify = { p.normalCaptureLedger.close(session:capture); return true }
        case "productionFirst":
            check(p.observeApprovalCapture(regular, reader:reader) == Data(ProtectionLease.hash(regular).utf8), "production preserved")
        default: break
        }
        wire = try json(fields)
        if scenario == "trailing" { wire.append(32) }
        if scenario == "duplicate" { wire = Data("{\"sequence\":1,".utf8) + wire.dropFirst() }
        func observe(_ watch: ApprovalWatch) -> Data? {
            var count = 0, result: Data?
            watch.observeMeasurementRoot(wire) { value in count += 1; result = value }
            check(count == 1, "single completion")
            return result
        }
        let result = observe(reader)
        if !successes.contains(scenario) {
            check(result == nil && !reader.active && p.measurementWatches.isEmpty, scenario)
            return
        }
        check(result == Data(ProtectionLease.hash(wire).utf8) && p.measurementRoots.contains(token) &&
              p.measurementWatches[token] === reader && c.rules == nil && c.ownerSession == nil, scenario)
        switch scenario {
        case "oneShot": return
        case "replay": check(observe(reader) == nil, "same watch replay")
        case "cross": check(p.observeApprovalCapture(regular, reader:reader) == nil, "measurement to production")
        case "closed": reader.transportLost(); p.endMeasurement(reader)
        case "captureLost": p.expireMeasurements(lostSession: capture)
        case "prepLost": p.expireMeasurements(lostSession: prep)
        case "timeout": now += 750_000_000; p.expireMeasurements()
        case "captureDeadline":
            let state = reader.measurement!
            check(state.remaining(now, wall:state.wallStarted) == 100_000_000 &&
                  state.remaining(now+100_000_000, wall:state.wallStarted) == nil, "capture limits confirmation")
            now += 100_000_000; p.expireMeasurements()
        case "sleep": p.expireMeasurements(all:true)
        case "retired": try captureOp("retire", sequence:3); p.expireMeasurements()
        case "staleCache": c.cache.live = false; p.expireMeasurements()
        case "filterStopped": p.normalProofFilterActive = false; p.expireMeasurements()
        case "clock":
            let state = reader.measurement!, t = state.wallStarted
            check(!state.current(now-1, wall:t) && !state.current(now, wall:t.addingTimeInterval(-1)) &&
                  !state.current(now, wall:t.addingTimeInterval(0.75)) &&
                  !state.canAnswer(now+320_000_000, wall:t) &&
                  state.remaining(now+2, wall:t) == 749_999_998 &&
                  state.remaining(now, wall:t.addingTimeInterval(0.5)) == 250_000_000, "dual clocks")
            p.endMeasurement(reader)
        case "newReader":
            let another = ApprovalWatch(provider: p, epoch:p.currentControlEpoch!)
            another.channel = peer
            check(observe(another) == nil && reader.active, "independent reader replay")
            p.endMeasurement(reader)
        default: fatalError("unhandled case")
        }
        check(p.blocked == [token] && p.measurementWatches.isEmpty && !reader.active &&
              p.measurementRoots.contains(token) && (peer.closed || scenario == "closed"), "retirement \(scenario)")
    }
}
@main enum Probe {
    static func main() throws {
        let scenarios = ["oneShot","captureOnly","replay","cross","closed","captureLost","prepLost","timeout",
            "sleep","retired","staleCache","clock","newReader","filterStopped","wrongSchema","extra","previous",
            "nullPrevious","sequence","unreviewed","uppercase","wrongOwner","wrongEpoch","wrongGeneration",
            "wrongCapture","wrongRun","foreignMode","missingRoot","missingPreparation","preparationLost","owner",
            "graph","rules","authorized","pending","retained","inactive","expiredCapture","productionHistory",
            "scopeUsed","challengeUsed","usedRoot","lostDuringCheck","lateReply","expiredDuringCheck","codeChanged",
            "rootReplaced","controlReplaced","captureClosed","productionFirst","trailing","duplicate","captureDeadline"]
        for scenario in scenarios { try DataProvider.exercise(scenario) }
        try DataProvider.exercise("oneShot", mode:.nym)
        print("offline cases \(scenarios.count+1) assertions \(DataProvider.count)")
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    out = parser.parse_args().output
    if not out.is_absolute() or out.exists():
        parser.error("fresh absolute output directory required")
    out.mkdir(mode=0o700)
    for dirs in ("cache", "tmp"):
        (out / dirs).mkdir(mode=0o700)
    paths = [HERE / f for f in ("Provider.swift", "NormalCaptureProtocol.swift", "ProtectionLease.swift")]
    paths += [SERVICE / f for f in ("MeasurementScope.swift", "MeasurementSession.swift", "ApprovalSession.swift")]
    paths += [Path(__file__).resolve()]
    sources = {p: p.read_text() for p in paths}
    provider, capture, lease, scope, session, approval, _ = sources.values()
    contracts = [
        declaration(lease, "public enum RoutedIsolationMode:"),
        "private enum ProtectionLease {" + declaration(lease, "static func hash(") + "}",
        declaration(scope, "enum MeasurementError:"),
        declaration(scope, "enum MeasurementWire "),
        "struct ReviewQuestion {" + declaration(approval, "struct Binding:") + "}",
        declaration(session, "struct MeasurementQuestion:"),
        *[declaration(capture, marker) for marker in (
            "public enum RoutedNormalCaptureFailure:", "struct NormalCaptureSessionFence ",
            "struct NormalArtifactBinding:", "struct NormalArtifactRequest:",
            "public struct RoutedNormalArtifactObservation:", "enum NormalCaptureWire ", "struct NormalCaptureLedger ")],
        *[declaration(provider, marker) for marker in (
            "@objc private protocol ApprovalObservationRPC ", "private struct ApprovalObservationQuestion:",
            "private struct MeasurementObservationQuestion:", "private struct MeasurementObservation ",
            "private final class ApprovalWatch:")]]
    methods = provider[provider.index("private var claimedObservations"):provider.index("private static func measurementCodeCurrent(")]
    methods += "\n" + declaration(provider, "fileprivate func observeMeasurementRoot(")
    methods += "\n" + declaration(provider, "fileprivate func observeApprovalCapture(")
    for marker, guard in (("func preEnroll(_ data:", "!measurementRoots.contains(root.token)"),
                          ("func enroll(_ data: Data, caller:", "!measurementRoots.contains(c.root.token)"),
                          ("private func invalidateNormalProofs(", "expireMeasurements(all: true)"),
                          ("private func connectionLost(", "expireMeasurements(lostSession: session)"),
                          ("private func checkLiveness(", "expireMeasurements()"),
                          ("func normalCapture(", "expireMeasurements(lostSession: caller.sessionID)")):
        if guard not in declaration(provider, marker):
            raise RuntimeError("Missing production fence in " + marker)
    swift = PROBE.replace("__CONTRACTS__", "\n".join(contracts).replace("NSXPCConnection?", "ProbeChannel?"))
    (out / "Probe.swift").write_text(swift.replace("__IMPLEMENTATION__", methods))
    report = {"sha256": {p.name: hashlib.sha256(text.encode()).hexdigest() for p, text in sources.items()},
              "network": "NOT_RUN", "extension": "NOT_RUN", "routeAdmission": False,
              "controlledInputs": ["code identity", "clock", "inert connection", "filter graph"],
              "stages": []}
    env = dict(os.environ, TMPDIR=str(out / "tmp"), CLANG_MODULE_CACHE_PATH=str(out / "cache"))
    for name, command in [
        ("compile", ["xcrun", "swiftc", "-j1", "-swift-version", "5", "-parse-as-library",
                     "-target", platform.machine() + "-apple-macosx15.0",
                     "-module-cache-path", str(out / "cache"), "Probe.swift", "-o", "probe"]),
        ("probe", ["./probe"])]:
        with (out / (name + ".log")).open("wb") as log:
            proc = subprocess.run(command, cwd=out, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=90)
        report["stages"].append({"name": name, "code": proc.returncode})
        if proc.returncode:
            break
    report["sourceDrift"] = [p.name for p in paths if p.read_text() != sources[p]]
    (out / "result.json").write_text(json.dumps(report, indent=2) + "\n")
    return int(bool(proc.returncode or report["sourceDrift"]))


if __name__ == "__main__":
    sys.exit(main())
