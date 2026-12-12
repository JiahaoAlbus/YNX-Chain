import Foundation

// PRODUCT_ERRORS
struct BackendProcessExit { let pid: Int32, code: Int32?; let signal: Int32?; let childReaped: Bool }
struct BackendStartGateFailure: Error { let operation: String, detail: String }
enum FixtureError: Error { case incompleteOutput, rootClosureUnknown }
enum Phase { case starting, blocked }
enum LeasePhase { case blocked, lost }
struct Lease { let phase: LeasePhase }
enum Mode { case nym }

// Private synchronous callback controls, never an issuer or signed Provider.
@MainActor final class BrowserRouteProtection {
    var closed = false, leaseLive = true, closeCalls = 0
    static var beforeAcquisitionReturns: (() -> Void)?
    var closeReason = ProtectionLeaseFailure.closed
    var onClose: (() -> Void)?
    let onLeaseLost: @MainActor (ProtectionLeaseFailure) -> Void
    init(mode: Mode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        self.onLeaseLost = onLeaseLost
    }
    static func acquire(mode: Mode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) async throws -> BrowserRouteProtection {
        let owner = try BrowserRouteProtection(mode: mode, onLeaseLost: onLeaseLost)
        await Task.yield()
        beforeAcquisitionReturns?()
        return owner
    }
    var bootstrapControlLease: Lease { get throws { Lease(phase: leaseLive ? .blocked : .lost) } }
    func close() {
        guard !closed else { return }
        closed = true
        closeCalls += 1
        onLeaseLost(closeReason)
        onClose?()
    }
}

@MainActor final class RoutedRootPreparation {
    struct Configuration { let epoch = UUID() }
    let configuration = Configuration()
    var closed = false, rootConfirmed = false, rootRequests = 0
    var failRootClosure = false
    var beforeRootConfirmation: (() -> Void)?
    func close() { closed = true }
}

@MainActor enum RootClosureObserver {
    static func awaitClosed(preparation: RoutedRootPreparation) async throws -> Bool {
        preparation.rootRequests += 1
        preparation.beforeRootConfirmation?()
        await Task.yield()
        if preparation.failRootClosure { throw FixtureError.rootClosureUnknown }
        preparation.rootConfirmed = true
        return true
    }
}

@MainActor final class Gate {
    struct Prepared { let pid: Int32 }
    var receipt = BackendProcessExit(pid: 22001, code: 0, signal: nil, childReaped: true)
    let prepared: Prepared? = Prepared(pid: 22001)
    let cleanupChildPID: Int32? = 22001
    var cleanupConfirmed = true, completeOutput = true, stopped = false, captureChecks = 0
    var stopFailure: BackendStartGateFailure?
    var onStop: (() -> Void)?
    func poll() async throws -> BackendProcessExit? { receipt }
    func stop() async { stopped = true; onStop?(); await Task.yield() }
    func requireCompleteOutputCapture() throws {
        captureChecks += 1
        if !completeOutput { throw FixtureError.incompleteOutput }
    }
}

@MainActor final class Subject {
    var generation = UUID(), phase = Phase.starting
    var firstFailure: NymProtectedFailure?, lastFailure: NymProtectedFailure?
    var operationStage = NymProtectedStage.directory, firstFailureStage: NymProtectedStage?
    var protection: BrowserRouteProtection?, preparation: RoutedRootPreparation?
    var auxiliaryProtections: [BrowserRouteProtection] = []
    var auxiliaryPreparations: [RoutedRootPreparation] = []
    var firstGateStopFailure: BackendStartGateFailure?
    var observedRootClosures: Set<UUID> = []
    var stops = 0
    func stop() async { stops += 1 }
    func cancel() { fence(.cancelled) }
    func recordObservedFailure(_ failure: NymProtectedFailure) { recordFailure(failure) }

    func makeOwner(expected: UUID) async throws -> BrowserRouteProtection {
        // PRODUCT_CALLBACK_SETUP
        // PRODUCT_OWNER
        return owner
    }

    func run(scenario: String, gate: Gate, prep: RoutedRootPreparation,
             arguments: [String] = ["init"]) async throws -> (bytes: Data, exit: BackendProcessExit) {
        let expected = generation
        // PRODUCT_CALLBACK_SETUP
        // PRODUCT_OWNER
        auxiliaryPreparations.append(prep)
        let output = Data("bounded public output fixture".utf8)
        let deadline = ContinuousClock.now.advanced(by: .seconds(scenario.hasPrefix("elapsed-") ? -1 : 1))
        func drain() throws {}
        if scenario == "incomplete-output" { gate.completeOutput = false }
        if scenario == "failed-exit" {
            gate.receipt = BackendProcessExit(pid: 22001, code: 1, signal: nil, childReaped: true)
        }
        if scenario == "unreaped-exit" {
            gate.receipt = BackendProcessExit(pid: 22001, code: 0, signal: nil, childReaped: false)
        }
        if scenario == "missing-helper-cleanup" { gate.cleanupConfirmed = false }
        if scenario == "lease-lost-during-stop" { gate.onStop = { owner.leaseLive = false } }
        if scenario == "unexpected-closed-before-stop" { owner.onLeaseLost(.closed) }
        if scenario == "restart-during-local-close" { owner.closeReason = .providerRestarted }
        if scenario == "another-owner-lost-during-local-close" {
            let other = try await makeOwner(expected: expected)
            owner.onClose = { other.onLeaseLost(.closed) }
        }
        if scenario == "root-closure-unknown" { prep.failRootClosure = true }
        if scenario == "cancel-during-stop" { gate.onStop = { self.cancel() } }
        if scenario == "late-closed-after-local-close" {
            prep.beforeRootConfirmation = { owner.onLeaseLost(.closed) }
        }
        if scenario == "reentrant-local-close" { owner.onClose = { owner.close() } }
        // PRODUCT_SUCCESS_BRANCH
        throw NymProtectedFailure.bootstrapTimedOut
    }

    // PRODUCT_METHODS
}

@main struct Probe {
    @MainActor static func readonlyFailures() async throws -> [String: Any] {
        // Harmless real local child supplies an actual confirmed normal nonzero exit.
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        child.arguments = ["-c", "exit 7"]
        try child.run()
        child.waitUntilExit()
        let original = BackendProcessExit(pid: child.processIdentifier, code: child.terminationStatus,
                                         signal: nil, childReaped: !child.isRunning)
        precondition(child.terminationReason == .exit && original.code == 7 && original.childReaped)
        let cases: [(String, String, BackendProcessExit, String, Bool)] = [
            ("directory-confirmed-nonzero", "ynx-reviewed-directory", original, "directoryFailed", false),
            ("list-confirmed-nonzero", "list-gateways", original, "gatewayFailed", false),
            ("init-effects-unknown", "init", original, "provisioningUnknown", false),
            ("add-effects-unknown", "add-gateway", original, "provisioningUnknown", false),
            ("switch-effects-unknown", "switch-gateway", original, "provisioningUnknown", false),
            ("elapsed-directory", "ynx-reviewed-directory", original, "directoryTimedOut", false),
            ("elapsed-list", "list-gateways", original, "gatewayTimedOut", false),
            ("elapsed-init", "init", original, "provisioningUnknown", false),
            ("elapsed-add", "add-gateway", original, "provisioningUnknown", false),
            ("elapsed-switch", "switch-gateway", original, "provisioningUnknown", false),
            ("unrecognized-effects-unknown", "other", original, "provisioningUnknown", false),
            ("unreaped-stays-unknown", "ynx-reviewed-directory",
             .init(pid: original.pid, code: 7, signal: nil, childReaped: false), "provisioningUnknown", false),
            ("signal-stays-unknown", "list-gateways",
             .init(pid: original.pid, code: nil, signal: 15, childReaped: true), "provisioningUnknown", false),
            ("missing-code-stays-unknown", "ynx-reviewed-directory",
             .init(pid: original.pid, code: nil, signal: nil, childReaped: true), "provisioningUnknown", false),
            ("directory-success-unchanged", "ynx-reviewed-directory",
             .init(pid: 22001, code: 0, signal: nil, childReaped: true), "accepted", false),
            ("list-success-unchanged", "list-gateways",
             .init(pid: 22001, code: 0, signal: nil, childReaped: true), "accepted", false),
            ("prior-failure-retained", "ynx-reviewed-directory", original, "directoryFailed", true),
        ]
        var rows: [[String: Any]] = []
        for (name, command, receipt, expected, prior) in cases {
            let subject = Subject(), gate = Gate(), prep = RoutedRootPreparation()
            gate.receipt = receipt
            if prior { subject.recordObservedFailure(.networkChanged) }
            var outcome = "accepted"
            do { _ = try await subject.run(scenario: name, gate: gate, prep: prep, arguments: [command]) }
            catch let error as NymProtectedFailure {
                outcome = error.rawValue
                subject.recordObservedFailure(error)
            }
            let success = expected == "accepted"
            let priorRetained = !prior || subject.firstFailure == .networkChanged
            let cleanupBoundary = success
                ? gate.stopped && prep.rootConfirmed && gate.captureChecks == 2
                : !gate.stopped && !prep.rootConfirmed && gate.captureChecks == 0
            rows.append(["scenario": name, "outcome": outcome,
                         "passed": outcome == expected && cleanupBoundary && priorRetained,
                         "firstFailure": subject.firstFailure?.rawValue ?? "none",
                         "successOrEffectCompletionGranted": success,
                         "originalCleanupBoundaryPreserved": cleanupBoundary])
            subject.generation = UUID()
            subject.phase = .blocked
            for owner in subject.auxiliaryProtections { owner.close() }
            for preparation in subject.auxiliaryPreparations { preparation.close() }
        }
        let passed = rows.allSatisfy { $0["passed"] as? Bool == true }
        return [
            "passed": passed, "rows": rows,
            "harmlessOriginalChild": ["pid": original.pid, "originalWait": 7, "reaped": true],
            "actualSignedProviderOrVendorOrNetwork": false,
        ]
    }
    @MainActor static func main() async throws {
        if CommandLine.arguments.contains("--readonly-failure-only") {
            let result = try await readonlyFailures()
            print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
            if result["passed"] as? Bool != true { exit(1) }
            return
        }
        let expected: [String: String] = [
            "complete-local-close": "accepted", "reentrant-local-close": "accepted",
            "incomplete-output": "incompleteOutput", "failed-exit": "provisioningUnknown",
            "unreaped-exit": "provisioningUnknown",
            "missing-helper-cleanup": "cleanupUnconfirmed", "lease-lost-during-stop": "controlLeaseLost",
            "unexpected-closed-before-stop": "cancelled", "restart-during-local-close": "cancelled",
            "another-owner-lost-during-local-close": "cancelled", "root-closure-unknown": "rootClosureUnknown",
            "cancel-during-stop": "cancelled", "late-closed-after-local-close": "cancelled",
        ]
        var rows: [[String: Any]] = []
        var passed = true
        for scenario in ["generation-replaced-before-owner-return", "task-cancelled-before-owner-return"] {
            let subject = Subject(), gate = Gate(), prep = RoutedRootPreparation()
            BrowserRouteProtection.beforeAcquisitionReturns = {
                if scenario.hasPrefix("generation-") { subject.generation = UUID() }
                else { withUnsafeCurrentTask { $0?.cancel() } }
            }
            let rejected = await Task { @MainActor in
                do { _ = try await subject.run(scenario: scenario, gate: gate, prep: prep); return false }
                catch NymProtectedFailure.cancelled { return scenario.hasPrefix("generation-") }
                catch is CancellationError { return scenario.hasPrefix("task-") }
                catch { return false }
            }.value
            BrowserRouteProtection.beforeAcquisitionReturns = nil
            let correct = rejected && subject.auxiliaryProtections.count == 1
                && subject.auxiliaryProtections.first?.closed == true
                && subject.auxiliaryPreparations.isEmpty && !gate.stopped && subject.firstFailure == nil
            rows.append(["scenario": scenario, "passed": correct])
            passed = passed && correct
        }
        for scenario in expected.keys.sorted() {
            let subject = Subject(), gate = Gate(), prep = RoutedRootPreparation()
            var outcome = "accepted"
            do { _ = try await subject.run(scenario: scenario, gate: gate, prep: prep) }
            catch let error as NymProtectedFailure { outcome = error.rawValue }
            catch { outcome = String(describing: error) }
            var correct = outcome == expected[scenario]
            if scenario == "complete-local-close" || scenario == "reentrant-local-close" {
                correct = correct && subject.firstFailure == nil && prep.rootConfirmed
                    && subject.observedRootClosures.contains(prep.configuration.epoch) && gate.captureChecks == 2
            }
            if ["incomplete-output", "failed-exit", "unreaped-exit", "missing-helper-cleanup", "lease-lost-during-stop"].contains(scenario) {
                correct = correct && subject.auxiliaryProtections[0].closeCalls == 0 && prep.rootRequests == 0
            }
            if ["unexpected-closed-before-stop", "restart-during-local-close",
                "another-owner-lost-during-local-close", "late-closed-after-local-close"].contains(scenario) {
                correct = correct && subject.firstFailure == .controlLeaseLost
            }
            if scenario == "cancel-during-stop" { correct = correct && subject.firstFailure == .cancelled }
            passed = passed && correct
            rows.append(["scenario": scenario, "outcome": outcome, "passed": correct,
                         "firstFailure": subject.firstFailure?.rawValue ?? "none",
                         "closeCalls": subject.auxiliaryProtections[0].closeCalls,
                         "rootConfirmationRequests": prep.rootRequests,
                         "rootConfirmed": prep.rootConfirmed, "captureChecks": gate.captureChecks])
            // End only this fixture's owners after taking the acceptance observation.
            subject.generation = UUID()
            subject.phase = .blocked
            for owner in subject.auxiliaryProtections { owner.close() }
            for preparation in subject.auxiliaryPreparations { preparation.close() }
            for _ in 0..<10 { await Task.yield() }
        }
        do {
            let subject = Subject(), old = subject.generation
            let owner = try await subject.makeOwner(expected: old)
            subject.generation = UUID()
            owner.onLeaseLost(.providerRestarted)
            let ignored = subject.firstFailure == nil && subject.phase == .starting
            passed = passed && ignored
            rows.append(["scenario": "old-generation-callback", "passed": ignored])
            owner.close()
        }
        let readonly = try await readonlyFailures()
        rows.append(contentsOf: readonly["rows"] as! [[String: Any]])
        passed = passed && readonly["passed"] as? Bool == true
        print(String(decoding: try JSONSerialization.data(withJSONObject: [
            "passed": passed, "rows": rows, "actualSignedProviderOrVendorOrNetwork": false,
            "harmlessOriginalChild": readonly["harmlessOriginalChild"]!,
        ], options: [.sortedKeys]), as: UTF8.self))
        if !passed { exit(1) }
    }
}
