import Foundation
import Darwin

// PUBLIC synthetic values only; none is a process/Root/NE receipt.
struct PublicPrepared { let pid: Int32 }
struct PublicExit { let pid: Int32; let childReaped: Bool }
enum PublicFailure: Error { case pollFailed, cleanupUnconfirmed, originalFirstCause, ownershipConflict, cancelled }
@MainActor final class PublicRootPreparation {
    private var pending: CheckedContinuation<Int, Error>?
    private(set) var observationCalls = 0
    var closeCalls = 0
    var beforeObservation: (() -> Void)?
    func close() { closeCalls += 1 }
    func observe() async throws -> Int {
        observationCalls += 1; beforeObservation?()
        return try await withCheckedThrowingContinuation { pending = $0 }
    }
    func reply(confirmed: Bool) {
        let original = pending; pending = nil
        if confirmed { original?.resume(returning: 1) }
        else { original?.resume(throwing: PublicFailure.pollFailed) }
    }
}
@MainActor enum RootClosureObserver {
    static var calls = 0
    static func awaitClosed(preparation: PublicRootPreparation) async throws -> Int {
        calls += 1
        return try await preparation.observe()
    }
}
@MainActor final class PublicGate {
    var prepared: PublicPrepared? = .init(pid: 4242)
    var cleanupChildPID: Int32? = 4242 // Cleanup-only identity, never a resume/graph permit.
    var exit: PublicExit? = .init(pid: 4242, childReaped: true)
    var cleanupConfirmed = true
    var confirmedNeverStarted = false
    var throwsOnPoll = false
    var afterPoll: (@MainActor () -> Void)?
    func stop() async {}
    func poll() async throws -> PublicExit? {
        await Task.yield()
        afterPoll?()
        if throwsOnPoll { throw PublicFailure.pollFailed }
        return exit
    }
}
@MainActor final class PublicTransport {
    enum Cleanup { case notStarted, reaped, unconfirmed }
    var cleanupStatus: Cleanup = .reaped
    var stopCalls = 0
    func stop() async { stopCalls += 1 }
}

@MainActor class PublicLock {
    var ownershipFD: Int32 = -1
    let path: URL
    init(root: URL) throws {
        path = root.appendingPathComponent("PUBLIC-cleanup-" + UUID().uuidString)
        ownershipFD = open(path.path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard ownershipFD >= 0, flock(ownershipFD, LOCK_EX | LOCK_NB) == 0 else { throw PublicFailure.pollFailed }
    }
    func isHeld() throws -> Bool {
        let second = open(path.path, O_RDWR | O_NOFOLLOW | O_CLOEXEC)
        guard second >= 0 else { throw PublicFailure.pollFailed }; defer { close(second) }
        if flock(second, LOCK_EX | LOCK_NB) == 0 { _ = flock(second, LOCK_UN); return false }
        guard errno == EWOULDBLOCK || errno == EAGAIN else { throw PublicFailure.pollFailed }
        return true
    }
    func dispose() {
        if ownershipFD >= 0 { _ = flock(ownershipFD, LOCK_UN); close(ownershipFD); ownershipFD = -1 }
        try? FileManager.default.removeItem(at: path)
    }
}

// Generated source adds the actual two production stop method bodies to these
// fixtures. The test judges OS lock/owner postconditions, not a copied predicate.
@main struct GateCleanupConsumerDeltaProbe {
    @MainActor static func providerClosure(root: URL) async throws -> Int {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        var checks: [[String: Any]] = []
        func check(_ value: Bool, _ label: String) { checks.append(["name": label, "passed": value]) }
        // Genuine harmless local child wait; it supplies no backend/Root identity permit.
        let child = Process(); child.executableURL = URL(fileURLWithPath: "/usr/bin/true")
        child.standardInput = FileHandle.nullDevice; child.standardOutput = FileHandle.nullDevice; child.standardError = FileHandle.nullDevice
        try child.run(); child.waitUntilExit()
        check(!child.isRunning && child.terminationStatus == 0, "owned-child-original-wait0")
        let gate = PublicGate(); gate.prepared = .init(pid: child.processIdentifier)
        gate.cleanupChildPID = child.processIdentifier
        gate.exit = .init(pid: child.processIdentifier, childReaped: true)
        var childPolled = false; gate.afterPoll = { childPolled = true }
        let owner = try ActualArtiStopConsumer(root: root, gate: gate)
        defer { owner.dispose() }
        let preparation = PublicRootPreparation(); owner.preparation = preparation
        owner.firstFailure = .originalFirstCause
        let descriptor = owner.ownershipFD
        var observedAfterReaping = false
        preparation.beforeObservation = { observedAfterReaping = childPolled && owner.transport.stopCalls > 0 && !child.isRunning }
        var returned = false
        let first = Task { await owner.stop(); returned = true }
        for _ in 0..<100 {
            if preparation.observationCalls > 0 || returned { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        check(try owner.isHeld() && owner.ownershipFD == descriptor && owner.preparation === preparation && !returned,
              "reaped-children-provider-pending-keeps-same-preparation-flock")
        check(preparation.observationCalls == 1 && observedAfterReaping, "closure-observation-follows-child-reaping")
        var repeatedReturned = false
        let repeated = Task { await owner.stop(); repeatedReturned = true }
        for _ in 0..<10 { await Task.yield() }
        check(try preparation.observationCalls == 1 && !repeatedReturned && owner.isHeld(),
              "concurrent-stop-shares-original-confirmation")
        preparation.reply(confirmed: false)
        await first.value; await repeated.value
        check(try owner.isHeld() && owner.ownershipFD == descriptor && owner.preparation === preparation && owner.cleanupStatus == .unconfirmed,
              "provider-failure-keeps-original-preparation-flock")
        check(owner.firstFailure == .originalFirstCause, "provider-failure-does-not-replace-first-cause")
        var retryReturned = false
        let retry = Task { await owner.stop(); retryReturned = true }
        for _ in 0..<100 {
            if preparation.observationCalls == 2 || retryReturned { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        check(try preparation.observationCalls == 2 && owner.preparation === preparation && owner.isHeld() && !retryReturned,
              "retry-observes-same-object-before-release")
        preparation.reply(confirmed: true); await retry.value
        check(try !owner.isHeld() && owner.ownershipFD == -1 && owner.preparation == nil && owner.cleanupStatus == .complete,
              "confirmed-original-provider-reply-releases-flock")
        let observations = RootClosureObserver.calls
        await owner.stop()
        check(try RootClosureObserver.calls == observations && preparation.observationCalls == 2 && !owner.isHeld(),
              "completed-stop-does-not-repeat-provider-confirmation")
        let noRootGate = PublicGate(); noRootGate.prepared = nil; noRootGate.cleanupChildPID = nil
        noRootGate.exit = nil; noRootGate.confirmedNeverStarted = true
        let noRoot = try ActualArtiStopConsumer(root: root, gate: noRootGate)
        defer { noRoot.dispose() }
        await noRoot.stop()
        check(try RootClosureObserver.calls == observations && noRoot.preparation == nil && !noRoot.isHeld(),
              "no-preparation-does-not-request-provider-observation")
        let passed = checks.allSatisfy { $0["passed"] as? Bool == true }
        print("PROVIDER_CLOSURE_RESULT " + String(decoding: try JSONSerialization.data(withJSONObject:
            ["status": passed ? "PASS" : "FAIL", "checks": checks, "childPID": child.processIdentifier,
             "originalChildWait": child.terminationStatus, "providerReceipts": "PUBLIC_INJECTED_NOT_AUTHORITY",
             "flock": "ACTUAL_OWNED_OS", "signedNE": "NOT_RUN"], options: .sortedKeys), as: UTF8.self))
        if !passed { throw NSError(domain: "TorGateConsumerDelta.provider-closure", code: 1) }
        return checks.count
    }
    @MainActor static func neverStarted(root: URL) async throws -> Int {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        var checks = 0
        for consumer in ["arti", "pt"] {
            for edge in ["never-started-closed", "FD-unknown", "run-attempt-unknown", "lost-proof-after-poll", "receipt-still-required"] {
                let gate = PublicGate()
                gate.prepared = nil; gate.cleanupChildPID = nil; gate.exit = nil
                gate.confirmedNeverStarted = edge != "run-attempt-unknown" && edge != "receipt-still-required"
                if edge == "FD-unknown" { gate.cleanupConfirmed = false }
                if edge == "lost-proof-after-poll" { gate.afterPoll = { gate.confirmedNeverStarted = false } }
                let expected = edge == "never-started-closed"
                if consumer == "arti" {
                    let owner = try ActualArtiStopConsumer(root: root, gate: gate)
                    defer { owner.dispose() }
                    owner.firstFailure = .originalFirstCause
                    await owner.stop()
                    guard try owner.isHeld() != expected, (owner.artiGate == nil) == expected,
                          owner.firstFailure == .originalFirstCause else {
                        throw NSError(domain: "never-started-arti-" + edge, code: 1)
                    }
                } else {
                    let owner = try ActualPTStopConsumer(root: root, gate: gate)
                    defer { owner.dispose() }
                    await owner.stop()
                    guard try owner.isHeld() != expected, (owner.gate == nil) == expected,
                          !expected || owner.cleanupStatus == .notStarted else {
                        throw NSError(domain: "never-started-pt-" + edge, code: 1)
                    }
                }
                checks += 1
            }
        }
        return checks
    }
    @MainActor static func earlyCancel(root: URL) async throws -> Int {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        var checks = 0
        func check(_ condition: Bool) throws {
            guard condition else { throw NSError(domain: "TorGateConsumerDelta.early-cancel", code: checks) }
            checks += 1
        }
        // Same helper's authenticated post-exec frame may bind cleanupChildPID even
        // when cancelled preparation never creates a graph/resume identity.
        for mode in ["arti", "pt"] {
            for edge in ["confirmed", "missing-pid", "missing-exit", "wrong-pid"] {
                let gate = PublicGate(); gate.prepared = nil
                if edge == "missing-pid" { gate.cleanupChildPID = nil }
                if edge == "missing-exit" { gate.exit = nil }
                if edge == "wrong-pid" { gate.cleanupChildPID = 999 }
                if mode == "arti" {
                    let fixture = try ActualArtiStopConsumer(root: root, gate: gate)
                    defer { fixture.dispose() }
                    await fixture.stop()
                    try check(try fixture.isHeld() == (edge != "confirmed"))
                    try check(gate.prepared == nil && (fixture.artiGate == nil) == (edge == "confirmed"))
                } else {
                    let fixture = try ActualPTStopConsumer(root: root, gate: gate)
                    defer { fixture.dispose() }
                    await fixture.stop()
                    try check(try fixture.isHeld() == (edge != "confirmed"))
                    try check(gate.prepared == nil && (fixture.gate == nil) == (edge == "confirmed"))
                }
            }
        }
        return checks
    }
    @MainActor static func run(root: URL) async throws -> Int {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        var checks = 0
        func check(_ value: Bool, _ label: String) throws {
            guard value else { throw NSError(domain: "TorGateConsumerDelta." + label, code: 1) }
            checks += 1
        }
        for consumer in ["arti", "pt"] {
            for failure in ["pipes-pending", "wrong-pid", "not-reaped", "missing-exit", "poll-error", "late-pipe-loss"] {
                let gate = PublicGate()
                switch failure {
                case "pipes-pending": gate.cleanupConfirmed = false
                case "wrong-pid": gate.exit = .init(pid: 999, childReaped: true)
                case "not-reaped": gate.exit = .init(pid: 4242, childReaped: false)
                case "missing-exit": gate.exit = nil
                case "poll-error": gate.throwsOnPoll = true
                default: gate.afterPoll = { gate.cleanupConfirmed = false }
                }
                if consumer == "arti" {
                    let fixture = try ActualArtiStopConsumer(root: root, gate: gate)
                    defer { fixture.dispose() }
                    fixture.firstFailure = .originalFirstCause
                    await fixture.stop()
                    try check(try fixture.isHeld() && fixture.artiGate === gate && fixture.cleanupStatus == .unconfirmed,
                              consumer + failure + "-retains-original")
                    try check(fixture.firstFailure == .originalFirstCause, "first-cause-not-overwritten")
                    gate.afterPoll = nil; gate.cleanupConfirmed = true; gate.throwsOnPoll = false
                    gate.exit = .init(pid: 4242, childReaped: true)
                    await fixture.stop()
                    try check(try !fixture.isHeld() && fixture.artiGate == nil && fixture.cleanupStatus == .complete,
                              "arti-original-confirmed-retry")
                } else {
                    let fixture = try ActualPTStopConsumer(root: root, gate: gate)
                    defer { fixture.dispose() }
                    await fixture.stop()
                    try check(try fixture.isHeld() && fixture.gate === gate && fixture.cleanupStatus == .unconfirmed,
                              consumer + failure + "-retains-original")
                    try check(fixture.state == .failed, "pt-remains-failed")
                    gate.afterPoll = nil; gate.cleanupConfirmed = true; gate.throwsOnPoll = false
                    gate.exit = .init(pid: 4242, childReaped: true)
                    await fixture.stop()
                    try check(try !fixture.isHeld() && fixture.gate == nil && fixture.cleanupStatus == .reaped,
                              "pt-original-confirmed-retry")
                }
            }
        }
        do {
            let fixture = try ActualArtiStopConsumer(root: root, gate: PublicGate())
            defer { fixture.dispose() }
            fixture.transport.cleanupStatus = .unconfirmed
            await fixture.stop()
            try check(try fixture.isHeld() && fixture.artiGate != nil, "either-backend-unknown-retains-profile")
            fixture.transport.cleanupStatus = .reaped
            await fixture.stop()
            try check(try !fixture.isHeld(), "both-confirmed-release-profile")
        }
        return checks
    }
    static func main() async {
        guard [2, 3].contains(CommandLine.arguments.count) else { exit(64) }
        do {
            let root = URL(fileURLWithPath: CommandLine.arguments[1])
            if CommandLine.arguments.count == 3 {
                if CommandLine.arguments[2] == "--provider-closure-only" {
                    let count = try await providerClosure(root: root)
                    print("TOR_PROVIDER_CLOSURE_CONSUMER \(count) checks PASS; original38/16/10 NOT_REPEATED")
                    return
                }
                if CommandLine.arguments[2] == "--never-started-only" {
                    let count = try await neverStarted(root: root)
                    print("TOR_GATE_NEVER_STARTED_CONSUMERS \(count) cases PASS; actual stop methods and real owned flocks; injected gate evidence, no vendor/network")
                    return
                }
                guard CommandLine.arguments[2] == "--early-cancel-only" else { exit(64) }
                let count = try await earlyCancel(root: root)
                print("TOR_GATE_EARLY_CANCEL_CONSUMER_DELTA \(count) checks PASS; cleanup-only PID, prepared remains nil; PUBLIC fixtures/owned flocks, Root/NE NOT_RUN; original38 NOT_REPEATED")
            } else {
                let count = try await run(root: root)
                print("TOR_GATE_CLEANUP_CONSUMER_DELTA \(count) checks PASS; actual stop methods + fresh owned OS flocks; process/Root/NE receipts are PUBLIC fixtures only")
                let providerCount = try await providerClosure(root: root)
                print("TOR_PROVIDER_CLOSURE_CONSUMER \(providerCount) checks PASS")
            }
        } catch { FileHandle.standardError.write(Data("TOR_GATE_CLEANUP_CONSUMER_DELTA FAIL \(error)\n".utf8)); exit(1) }
    }
}
