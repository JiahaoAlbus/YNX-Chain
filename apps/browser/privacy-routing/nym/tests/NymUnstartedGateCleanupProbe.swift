import Foundation

// Actual consumer and gate predicate below; physical gate/Root/lease dependencies are controls.
// PRODUCT_FAILURES
struct BackendProcessExit { let pid: Int32; let code: Int32?; let signal: Int32?; let childReaped: Bool }
struct BackendStartGateFailure: Error {}
@MainActor final class NSWorkspace {
    static let shared = NSWorkspace()
    let notificationCenter = NotificationCenter()
}
@MainActor final class CloseOwner { func close() {} }
@MainActor final class Lease {
    var released = false
    func release() { released = true }
}
@MainActor final class Startup {
    var onJoin: (() -> Void)?
    func join() async { onJoin?(); await Task.yield() }
}
@MainActor final class Monitor { func cancel() {} }
@MainActor final class Preparation {
    struct Configuration { let epoch = UUID() }
    let configuration = Configuration()
    var failRootClosure = false
    var rootRequests = 0
    func close() {}
}
@MainActor enum RootClosureObserver {
    static func awaitClosed(preparation: Preparation) async throws -> Bool {
        preparation.rootRequests += 1
        await Task.yield()
        if preparation.failRootClosure { throw NSError(domain: "RootClosureFixture", code: 1) }
        return true
    }
}
@MainActor final class OwnedBackendStartGate {
    struct Prepared { let pid: Int32 }
    enum CloseState { case open, closed, unknown }
    var prepared: Prepared?
    var observedExit: BackendProcessExit?
    var cleanupChildPID: Int32?
    var cleanupChild: Int32?
    var stopFailure: BackendStartGateFailure?
    var cleanupConfirmed = false, stopped = false
    var helperRunAttempted = false, helperLaunched = false, cleanupChildConflict = false
    var unlaunchedPipeClose = CloseState.open
    var refuseCleanup = false
    var original: Process?
    // GATE_NEVER_STARTED
    func startHarmless() throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/true")
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        helperRunAttempted = true
        try process.run()
        helperLaunched = true
        original = process
        process.waitUntilExit()
        let pid = process.processIdentifier
        prepared = Prepared(pid: pid)
        cleanupChildPID = pid
        cleanupChild = pid
        observedExit = BackendProcessExit(pid: pid, code: process.terminationStatus,
                                         signal: nil, childReaped: true)
    }
    func stop() async {
        stopped = true
        if refuseCleanup { unlaunchedPipeClose = .unknown; return }
        if helperRunAttempted {
            cleanupConfirmed = observedExit?.childReaped == true
        } else {
            unlaunchedPipeClose = .closed
            cleanupConfirmed = true
        }
    }
    func poll() async throws -> BackendProcessExit? { observedExit }
}
@MainActor final class Journal {
    let marker: URL
    var records = 0
    init(marker: URL) { self.marker = marker }
    func recordEffectExit(operation: UUID, exit: BackendProcessExit) throws {
        records += 1
        try Data("unexpected effect record".utf8).write(to: marker)
    }
}
@MainActor final class Subject {
    enum Phase { case starting, blocked }
    enum Cleanup: String { case notStarted, reaped, unknown }
    struct Effect {
        let gate: OwnedBackendStartGate
        let preparation: Preparation
        let journal: Journal
        let operation: UUID
    }
    var generation = UUID(), phase = Phase.starting
    var cleanup = Cleanup.unknown
    var watchdog: Task<Void, Never>?
    var pathMonitor: Monitor?
    var observers: [NSObjectProtocol] = []
    var normalProofRefresh: Task<Void, Error>?
    var normalProofRegistration: CloseOwner?
    var protection: CloseOwner? = CloseOwner()
    var preparation: Preparation? = Preparation()
    var auxiliaryProtections: [CloseOwner] = []
    var auxiliaryPreparations: [Preparation] = []
    let startup = Startup()
    var operationStage = NymProtectedStage.profile
    var attempted: [OwnedBackendStartGate] = []
    var firstGateStopFailure: BackendStartGateFailure?
    var observedRootClosures: Set<UUID> = []
    var pendingGatewayEffects: [Effect] = []
    var vendor: OwnedBackendStartGate?, proofGate: OwnedBackendStartGate?
    var vendorOutputDiscardAcknowledgement: Bool?
    var profileLease: Lease? = Lease(), modeReceiptLease: Lease? = Lease()
    var selectionDeadline: Date?
    var firstFailure: NymProtectedFailure?, lastFailure: NymProtectedFailure?
    var firstFailureStage: NymProtectedStage?
    func finish() async { await performStop() }
    // PRODUCT_METHODS
}

@main struct Main {
    @MainActor static func main() async throws {
        let output = URL(fileURLWithPath: ProcessInfo.processInfo.environment["YNX_NYM_TEST_OUTPUT"]!)
        var rows: [[String: Any]] = []
        for name in ["never-started", "late-never-started", "root-unknown", "pipes-close-unknown",
                     "run-attempted-no-receipt", "conflicting-prepared", "prior-first-cause",
                     "unknown-effect-intent", "mixed-reaped-and-never"] {
            let subject = Subject(), gate = OwnedBackendStartGate()
            let originalLease = subject.profileLease!, receiptLease = subject.modeReceiptLease!
            let preparation = subject.preparation!
            subject.attempted = [gate]
            if name == "late-never-started" {
                subject.attempted = []
                subject.startup.onJoin = { subject.attempted.append(gate) }
            }
            if name == "root-unknown" { preparation.failRootClosure = true }
            if name == "pipes-close-unknown" { gate.refuseCleanup = true }
            if name == "run-attempted-no-receipt" { gate.helperRunAttempted = true }
            if name == "conflicting-prepared" { gate.prepared = .init(pid: 22001) }
            if name == "prior-first-cause" { subject.firstFailure = .networkChanged }
            var journal: Journal?
            let marker = output.appendingPathComponent("owned-unknown-intent.json")
            let unknown = Data("{\"state\":\"UNKNOWN\",\"fixtureOnly\":true}\n".utf8)
            if name == "unknown-effect-intent" {
                try unknown.write(to: marker, options: .withoutOverwriting)
                let owned = Journal(marker: marker)
                journal = owned
                subject.pendingGatewayEffects = [.init(gate: gate, preparation: preparation,
                                                       journal: owned, operation: UUID())]
            }
            var actualChild: [String: Any] = [:]
            if name == "mixed-reaped-and-never" {
                let actual = OwnedBackendStartGate()
                try actual.startHarmless()
                actualChild = ["PID": actual.observedExit!.pid, "code": actual.observedExit!.code!,
                               "originalProcessWaitReturned": actual.original?.isRunning == false,
                               "childReaped": actual.observedExit!.childReaped]
                subject.attempted.append(actual)
            }
            await subject.finish()
            let unresolved = ["root-unknown", "pipes-close-unknown", "run-attempted-no-receipt", "conflicting-prepared"].contains(name)
            var passed = unresolved
                ? subject.cleanup == .unknown && !originalLease.released && !receiptLease.released && !subject.attempted.isEmpty
                : subject.cleanup == (name == "mixed-reaped-and-never" ? .reaped : .notStarted)
                    && originalLease.released && receiptLease.released && subject.attempted.isEmpty
                    && subject.observedRootClosures.contains(preparation.configuration.epoch)
            if name == "prior-first-cause" { passed = passed && subject.firstFailure == .networkChanged }
            if let journal {
                let retained = try Data(contentsOf: marker)
                passed = passed && journal.records == 0 && retained == unknown
            }
            rows.append(["name": name, "passed": passed, "cleanup": subject.cleanup.rawValue,
                         "rootClosureRequests": preparation.rootRequests, "profileLeaseReleased": originalLease.released,
                         "firstFailure": subject.firstFailure?.rawValue ?? "none", "effectRecords": journal?.records ?? 0,
                         "actualHarmlessChild": actualChild])
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: [
            "passed": rows.allSatisfy { $0["passed"] as? Bool == true }, "rows": rows,
            "actualProviderCleanupMethod": true, "actualGatePredicate": true,
            "physicalGateAndRootDependencies": "controlled; original Gate physical cleanup verified separately by its owner",
            "networkOrVendorOrQualification": false,
        ], options: [.sortedKeys]), as: UTF8.self))
    }
}
