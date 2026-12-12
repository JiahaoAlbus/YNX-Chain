import Foundation

// Product checks run against private inert lifecycle dependencies. These objects
// cannot issue qualification, create a Root, start a vendor or permit traffic.
// PRODUCT_ERRORS
enum PrivacyRouteError: Error { case stale, blocked }
enum FixtureError: String, Error { case normalQualificationLost, syntheticAuthorityLost, noPreparation, closureUnconfirmed }
enum Phase { case idle, starting, backendReady, connected, blocked }
enum LeasePhase { case idle, blocked, routeEntryConnected, lost }
struct ProtectionLeaseView { let phase: LeasePhase }
struct Configuration {
    let runID = "local-lifecycle-control"
    let epoch = UUID()
    let mode = "nym"
}
struct Receipt {
    var runID: String
    var epoch: String
    var mode: String
    var rootAuditTokenSHA256: String
}
@MainActor final class RoutedRootPreparation {
    static var beginFactory: (@MainActor () async throws -> RoutedRootPreparation)?
    static func begin(configuration: Configuration) async throws -> RoutedRootPreparation {
        guard let factory = beginFactory else { throw FixtureError.noPreparation }
        return try await factory()
    }
    let configuration = Configuration()
    var valid = true
    var connection: NSObject? = NSObject()
    var proxy: NSObject? = NSObject()
    let rootHash = "inert-root-lifecycle-only"
    var receipt: Receipt?
    private(set) var closed = false
    func close() { closed = true; valid = false; connection = nil; proxy = nil }
    init() {
        receipt = Receipt(runID: configuration.runID, epoch: configuration.epoch.uuidString,
                          mode: configuration.mode, rootAuditTokenSHA256: rootHash)
    }
    // PRODUCT_VALID_PREPARATION
}
@MainActor final class Lease {
    var phase = LeasePhase.idle
    var checks = 0
    func isLive(now: UInt64) -> Bool {
        checks += 1
        return phase == .blocked || phase == .routeEntryConnected
    }
}
@MainActor final class Client {
    let lease = Lease()
    var losses = 0
    static var now: UInt64 { 0 }
    var current: ProtectionLeaseView { .init(phase: lease.phase) }
    func lose(_ reason: ProtectionLeaseFailure) { losses += 1; lease.phase = .lost }
    // PRODUCT_LIVE_LEASE
}
@MainActor final class SyntheticAuthority { var current = true }
@MainActor final class Content { var invalidated = false }
@MainActor final class BrowserRouteProtection {
    let configuration = Configuration()
    var preparing = false
    let client = Client()
    let content = Content()
    var preparation: RoutedRootPreparation?
    var normalQualificationCurrent = true
    var syntheticAuthority: SyntheticAuthority?
    var normalChecks = 0
    var syntheticChecks = 0
    init(preparation: RoutedRootPreparation? = nil) { self.preparation = preparation }
    private func requireProductionQualification() throws {
        normalChecks += 1
        guard normalQualificationCurrent else { throw FixtureError.normalQualificationLost }
    }
    private func requireSyntheticTrialAuthority(_ authority: SyntheticAuthority) throws {
        syntheticChecks += 1
        guard authority.current else { throw FixtureError.syntheticAuthorityLost }
    }
    // PRODUCT_BOOTSTRAP_QUALIFICATION
    // PRODUCT_BEGIN_PREPARATION
    // PRODUCT_LEGACY_BEGIN
    // PRODUCT_PENDING_OWNER
    // PRODUCT_CONTROL_LEASE
}
@MainActor enum RootClosureObserver {
    static var seen: [RoutedRootPreparation] = []
    static var unknown: Set<UUID> = []
    static func awaitClosed(preparation: RoutedRootPreparation) async throws {
        seen.append(preparation)
        if unknown.contains(preparation.configuration.epoch) { throw FixtureError.closureUnconfirmed }
    }
}
@MainActor final class AcknowledgementBarrier {
    var entered = false
    private var continuation: CheckedContinuation<Void, Never>?
    func wait() async {
        entered = true
        await withCheckedContinuation { continuation = $0 }
    }
    func open() { continuation?.resume(); continuation = nil }
}
@MainActor final class Subject {
    enum Cleanup { case notStarted, reaped, unknown }
    var cleanup = Cleanup.notStarted
    var firstFailure: NymProtectedFailure?, lastFailure: NymProtectedFailure?
    var operationStage = NymProtectedStage.cleanup
    var firstFailureStage: NymProtectedStage?
    var observedRootClosures: Set<UUID> = []
    var auxiliaryPreparations: [RoutedRootPreparation] = []
    var generation = UUID()
    var phase = Phase.starting
    var selectionDeadline: Date? = Date().addingTimeInterval(60)
    var protection: BrowserRouteProtection?
    var preparation: RoutedRootPreparation?
    var trace: [String] = []
    // PRODUCT_PROVIDER_CHECKS
    func seedFirstFailure() { recordFailure(.qualificationLost) }
    func acknowledgedRuntime(owner: BrowserRouteProtection) async throws {
        let expected = generation
        let protection = owner
        let prep: RoutedRootPreparation
        // PRODUCT_RUNTIME_BEGIN
        // PRODUCT_RUNTIME_RETURN
    }
    func acknowledgedAuxiliary(owner: BrowserRouteProtection) async throws {
        let expected = generation
        let prep: RoutedRootPreparation
        // PRODUCT_AUXILIARY_BEGIN
        // PRODUCT_AUXILIARY_RETURN
        try requireAuxiliary(expected)
    }
    func awaitRootRetirement() async {
        // PRODUCT_AWAIT_ROOT_CLOSURES
    }
    func sequence(owner: BrowserRouteProtection, prep: RoutedRootPreparation,
                  hook: (String) -> Void) async throws {
        let expected = generation
        let protection = owner // Matches performStart's retained nonoptional local owner.
        preparation = prep
        hook("root")
        // PRODUCT_AFTER_ROOT
        trace.append("root-current")
        await Task.yield() // Owned vendor prepare may suspend; never resume it here.
        hook("vendor")
        // PRODUCT_AFTER_VENDOR
        trace.append("vendor-suspended")
        await Task.yield()
        hook("proof")
        // PRODUCT_AFTER_PROOF
        trace.append("proof-suspended")
        // A fixture state transition stands in for an ACK solely to test that the
        // next product check requires blocked/live. No graph or scope is issued.
        owner.client.lease.phase = .blocked
        hook("enrolled")
        try require(expected)
        trace.append("enrolled-live-check")
    }
}

@main struct Probe {
    @MainActor static func acknowledgedControls() async -> [[String: Any]] {
        var rows: [[String: Any]] = []
        for kind in ["runtime", "auxiliary"] {
            for scenario in ["success", "qualification-lost", "content-invalidated", "stop-before-ack",
                             "cancel-before-ack", "unknown-close", "no-ack"] {
                let subject = Subject(), owner = BrowserRouteProtection()
                let root = RoutedRootPreparation(), barrier = AcknowledgementBarrier()
                subject.protection = owner
                RootClosureObserver.seen = []; RootClosureObserver.unknown = []
                var begins = 0
                if scenario == "no-ack" { owner.normalQualificationCurrent = false }
                RoutedRootPreparation.beginFactory = {
                    begins += 1
                    if ["stop-before-ack", "cancel-before-ack"].contains(scenario) { await barrier.wait() }
                    if ["qualification-lost", "unknown-close"].contains(scenario) { owner.normalQualificationCurrent = false }
                    if scenario == "content-invalidated" { owner.content.invalidated = true }
                    return root
                }
                let original = Task { @MainActor in
                    if kind == "runtime" { try await subject.acknowledgedRuntime(owner: owner) }
                    else { try await subject.acknowledgedAuxiliary(owner: owner) }
                }
                if ["stop-before-ack", "cancel-before-ack"].contains(scenario) {
                    while !barrier.entered { await Task.yield() }
                    if scenario == "cancel-before-ack" { original.cancel() }
                    else {
                        subject.generation = UUID(); subject.phase = .blocked
                        owner.content.invalidated = true
                    }
                    barrier.open()
                }
                let outcome: String
                do { try await original.value; outcome = "completed" }
                catch { outcome = String(describing: error) }
                RoutedRootPreparation.beginFactory = nil
                let retained = (subject.preparation === root ? 1 : 0)
                    + subject.auxiliaryPreparations.filter { $0 === root }.count
                subject.preparation?.close()
                for prep in subject.auxiliaryPreparations { prep.close() }
                if scenario == "unknown-close" { RootClosureObserver.unknown.insert(root.configuration.epoch) }
                // A prior failure DATA value must survive a cleanup observation failure.
                if scenario != "success" { subject.seedFirstFailure() }
                await subject.awaitRootRetirement()
                if scenario != "unknown-close" { await subject.awaitRootRetirement() }
                let expected: String
                switch scenario {
                case "success": expected = "completed"
                case "qualification-lost", "unknown-close", "no-ack": expected = "normalQualificationLost"
                case "content-invalidated", "stop-before-ack": expected = "stale"
                default: expected = "CancellationError()"
                }
                let expectedRoots = scenario == "no-ack" ? 0 : 1
                let observations = RootClosureObserver.seen.filter { $0 === root }.count
                let confirmed = subject.observedRootClosures.contains(root.configuration.epoch)
                let passed = outcome == expected && retained == expectedRoots && observations == expectedRoots
                    && begins == expectedRoots && (scenario == "no-ack" || root.closed)
                    && confirmed == (scenario != "no-ack" && scenario != "unknown-close")
                    && (scenario != "unknown-close" || (subject.cleanup == .unknown && subject.firstFailure == .qualificationLost))
                rows.append(["scenario": kind + "-ack-" + scenario, "outcome": outcome, "expected": expected,
                             "retainedSameObject": retained, "closureObservations": observations,
                             "rootCloseObserved": confirmed, "passed": passed])
            }
        }
        return rows
    }
    @MainActor static func run(_ name: String) async -> [String: Any] {
        let subject = Subject()
        let prep = RoutedRootPreparation()
        let owner = BrowserRouteProtection(preparation: prep)
        subject.protection = owner
        if name.hasPrefix("synthetic") { owner.syntheticAuthority = SyntheticAuthority() }
        var outcome = "completed"
        do {
            try await subject.sequence(owner: owner, prep: prep) { stage in
                switch (name, stage) {
                case ("qualification-lost", "root"): owner.normalQualificationCurrent = false
                case ("synthetic-revoked", "root"): owner.syntheticAuthority?.current = false
                case ("root-closed", "root"): prep.valid = false
                case ("root-connection-lost", "root"): prep.connection = nil
                case ("root-proxy-lost", "root"): prep.proxy = nil
                case ("root-receipt-missing", "root"): prep.receipt = nil
                case ("root-epoch-mismatch", "root"): prep.receipt?.epoch = UUID().uuidString
                case ("root-mode-mismatch", "root"): prep.receipt?.mode = "tor"
                case ("root-run-mismatch", "root"): prep.receipt?.runID = "other"
                case ("root-identity-mismatch", "root"): prep.receipt?.rootAuditTokenSHA256 = "other"
                case ("owner-root-replaced", "root"): owner.preparation = RoutedRootPreparation()
                case ("content-invalidated", "root"): owner.content.invalidated = true
                case ("already-enrolled", "root"): owner.client.lease.phase = .blocked
                case ("lease-already-lost", "root"): owner.client.lease.phase = .lost
                case ("owner-replaced-after-vendor", "vendor"):
                    subject.protection = BrowserRouteProtection(preparation: prep)
                case ("preparation-replaced-after-proof", "proof"): subject.preparation = RoutedRootPreparation()
                case ("generation-changed-after-vendor", "vendor"): subject.generation = UUID()
                case ("blocked-after-proof", "proof"): subject.phase = .blocked
                case ("selection-expired-after-vendor", "vendor"): subject.selectionDeadline = .distantPast
                case ("selection-missing", "root"): subject.selectionDeadline = nil
                case ("pending-not-starting", "root"): subject.phase = .backendReady
                case ("post-enroll-lease-lost", "enrolled"): owner.client.lease.phase = .lost
                default: break
                }
            }
        } catch let error as NymProtectedFailure { outcome = error.rawValue }
        catch let error as ProtectionLeaseFailure { outcome = error.rawValue }
        catch let error as FixtureError { outcome = error.rawValue }
        catch let error as PrivacyRouteError { outcome = String(describing: error) }
        catch { outcome = String(describing: error) }
        let expected: String
        switch name {
        case "normal-sequence", "synthetic-sequence": expected = "completed"
        case "qualification-lost": expected = "normalQualificationLost"
        case "synthetic-revoked": expected = "syntheticAuthorityLost"
        case "root-closed", "root-connection-lost", "root-proxy-lost", "root-receipt-missing",
             "root-epoch-mismatch", "root-mode-mismatch", "root-run-mismatch", "root-identity-mismatch",
             "generation-changed-after-vendor", "blocked-after-proof", "pending-not-starting": expected = "cancelled"
        case "owner-root-replaced", "content-invalidated", "already-enrolled", "lease-already-lost": expected = "stale"
        case "owner-replaced-after-vendor", "preparation-replaced-after-proof": expected = "controlLeaseLost"
        case "selection-expired-after-vendor", "selection-missing": expected = "staleNumericPlan"
        case "post-enroll-lease-lost": expected = "heartbeatExpired"
        default: fatalError("unknown local scenario")
        }
        var passed = outcome == expected
        if expected == "completed" {
            passed = passed && subject.trace.count == 4 && owner.client.lease.checks == 1 && owner.client.losses == 0
            if name == "synthetic-sequence" { passed = passed && owner.syntheticChecks == 4 && owner.normalChecks == 0 }
            else { passed = passed && owner.normalChecks == 4 && owner.syntheticChecks == 0 }
        } else {
            passed = passed && !subject.trace.contains("enrolled-live-check")
        }
        return ["scenario": name, "outcome": outcome, "expected": expected, "passed": passed,
                "trace": subject.trace, "liveLeaseReads": owner.client.lease.checks,
                "leaseLosses": owner.client.losses]
    }
    @MainActor static func main() async throws {
        if CommandLine.arguments.contains("--acknowledged-only") {
            let rows = await acknowledgedControls()
            let passed = rows.allSatisfy { $0["passed"] as? Bool == true }
            print(String(decoding: try JSONSerialization.data(withJSONObject: [
                "passed": passed, "rows": rows, "realQualificationRootVendorOrNetwork": false,
            ], options: [.sortedKeys]), as: UTF8.self))
            if !passed { exit(1) }
            return
        }
        let names = ["normal-sequence", "synthetic-sequence", "qualification-lost", "synthetic-revoked",
                     "root-closed", "root-connection-lost", "root-proxy-lost", "root-receipt-missing",
                     "root-epoch-mismatch", "root-mode-mismatch", "root-run-mismatch", "root-identity-mismatch",
                     "owner-root-replaced", "content-invalidated", "already-enrolled", "lease-already-lost",
                     "owner-replaced-after-vendor", "preparation-replaced-after-proof", "generation-changed-after-vendor",
                     "blocked-after-proof", "selection-expired-after-vendor", "selection-missing",
                     "pending-not-starting", "post-enroll-lease-lost"]
        var rows: [[String: Any]] = []
        for name in names { rows.append(await run(name)) }
        // A cancelled caller cannot reach even the first pending-Root check.
        let cancelled = Task { @MainActor in
            while !Task.isCancelled { await Task.yield() }
            let result = await run("normal-sequence")
            return result["trace"] as? [String] == []
                && result["outcome"] as? String == "CancellationError()"
        }
        cancelled.cancel()
        rows.append(["scenario": "task-cancelled", "passed": await cancelled.value])
        rows.append(contentsOf: await acknowledgedControls())
        let passed = rows.allSatisfy { $0["passed"] as? Bool == true }
        print(String(decoding: try JSONSerialization.data(withJSONObject: [
            "passed": passed, "rows": rows, "realQualificationRootVendorOrNetwork": false,
        ], options: [.sortedKeys]), as: UTF8.self))
        if !passed { exit(1) }
    }
}
