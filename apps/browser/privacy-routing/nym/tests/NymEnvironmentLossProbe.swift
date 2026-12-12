import Foundation

// PRODUCT_FAILURES
enum Phase { case starting, backendReady, connected, blocked }

@MainActor final class CloseOwner {
    var closed = false
    func close() { closed = true }
}

// Owned notifications use Foundation delivery, never OS power notifications.
@MainActor final class OwnedCenter {
    let center = NotificationCenter()
    var retained: [@Sendable (Notification) -> Void] = []
    func addObserver(forName name: Notification.Name, object: Any?, queue: OperationQueue?,
                     using block: @escaping @Sendable (Notification) -> Void) -> NSObjectProtocol {
        retained.append(block)
        return center.addObserver(forName: name, object: object, queue: queue, using: block)
    }
    func removeObserver(_ token: NSObjectProtocol) { center.removeObserver(token) }
    func post(_ name: Notification.Name) { center.post(name: name, object: nil) }
}

@MainActor final class NSWorkspace {
    static let shared = NSWorkspace()
    static let willSleepNotification = Notification.Name("owned-test-sleep")
    static let didWakeNotification = Notification.Name("owned-test-wake")
    let notificationCenter = OwnedCenter()
}

struct NWPath: Sendable {
    enum Status: Sendable { case satisfied, unsatisfied }
    let status: Status
}

// A deterministic path-source seam. No real NWPathMonitor or network is started.
final class NWPathMonitor: @unchecked Sendable {
    var pathUpdateHandler: (@Sendable (NWPath) -> Void)?
    private var queue: DispatchQueue?
    func start(queue: DispatchQueue) { self.queue = queue }
    func cancel() {}
    func emit(_ status: NWPath.Status) {
        let handler = pathUpdateHandler
        queue!.sync { handler?(NWPath(status: status)) }
    }
}

@MainActor final class Subject {
    var generation = UUID(), phase = Phase.starting
    var operationStage = 0, firstFailureStage: Int?
    var firstFailure: NymProtectedFailure?, lastFailure: NymProtectedFailure?
    var protection: CloseOwner? = CloseOwner(), preparation: CloseOwner? = CloseOwner()
    var auxiliaryProtections = [CloseOwner()], auxiliaryPreparations = [CloseOwner()]
    var observers: [NSObjectProtocol] = []
    var pathMonitor: NWPathMonitor?, pathSeen = false
    var stops = 0, cleanupCompleted = false

    func install() { installEnvironmentObservers(generation) }
    func explicitCancel() { fence(.cancelled) }
    func stop() async { stops += 1; cleanupCompleted = true }
    func remove() {
        pathMonitor?.cancel()
        for token in observers { NSWorkspace.shared.notificationCenter.removeObserver(token) }
        observers.removeAll()
    }
    var allOwnedScopesClosed: Bool {
        protection!.closed && preparation!.closed
            && auxiliaryProtections.allSatisfy { $0.closed }
            && auxiliaryPreparations.allSatisfy { $0.closed }
    }
    // PRODUCT_METHODS
}

@main struct Probe {
    @MainActor static func flushTasks() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(for: .milliseconds(2))
    }

    @MainActor static func main() async throws {
        var rows: [[String: Any]] = []
        var passed = true
        for (stage, phase) in [("directory", Phase.starting), ("gateway", .starting),
                               ("proof", .starting), ("connected", .connected)] {
            for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification] {
                let subject = Subject()
                subject.phase = phase
                subject.operationStage = rows.count + 1
                subject.install()
                NSWorkspace.shared.notificationCenter.post(name)
                let expected: NymProtectedFailure = name == NSWorkspace.willSleepNotification
                    ? .systemSleep : .systemWake
                let immediate = subject.phase == .blocked && subject.allOwnedScopesClosed
                    && !subject.cleanupCompleted && subject.firstFailure == expected
                passed = passed && immediate
                await flushTasks()
                rows.append(["scenario": stage + "-" + name.rawValue,
                             "synchronouslyWithdrawn": immediate,
                             "firstFailure": subject.firstFailure?.rawValue ?? "none",
                             "stopCalls": subject.stops,
                             "firstFailureStage": subject.firstFailureStage ?? -1])
                subject.remove()
            }
        }
        do {
            let subject = Subject()
            subject.install()
            subject.pathMonitor!.emit(.satisfied)
            await flushTasks()
            let initialOK = subject.pathSeen && subject.firstFailure == nil
            subject.pathMonitor!.emit(.satisfied)
            await flushTasks()
            let changed = subject.firstFailure == .networkChanged && subject.allOwnedScopesClosed
            passed = passed && initialOK && changed
            rows.append(["scenario": "initial-available-then-path-update",
                         "initialAvailableIsNotRevocation": initialOK,
                         "nextUpdateWithdrawsAllScopes": changed])
            subject.remove()
        }
        do {
            let subject = Subject()
            subject.install()
            subject.pathMonitor!.emit(.unsatisfied)
            await flushTasks()
            let revoked = subject.firstFailure == .networkChanged && subject.allOwnedScopesClosed
            passed = passed && revoked
            rows.append(["scenario": "initial-unavailable-during-bootstrap", "revoked": revoked])
            subject.remove()
        }
        for replacement in [false, true] {
            let subject = Subject()
            subject.install()
            let callbacks = Array(NSWorkspace.shared.notificationCenter.retained.suffix(2))
            let monitor = subject.pathMonitor!
            subject.remove()
            if replacement { subject.generation = UUID(); subject.phase = .connected }
            else { subject.phase = .blocked }
            for callback in callbacks { callback(Notification(name: NSWorkspace.willSleepNotification)) }
            monitor.emit(.unsatisfied)
            await flushTasks()
            let ignored = subject.firstFailure == nil && !subject.allOwnedScopesClosed && subject.stops == 0
            passed = passed && ignored
            rows.append(["scenario": replacement ? "old-generation-callbacks" : "blocked-phase-callbacks",
                         "ignored": ignored])
        }
        do {
            let subject = Subject()
            subject.phase = .backendReady
            subject.install()
            subject.pathMonitor!.emit(.unsatisfied) // Queued main-actor path work.
            NSWorkspace.shared.notificationCenter.post(NSWorkspace.willSleepNotification)
            NSWorkspace.shared.notificationCenter.post(NSWorkspace.didWakeNotification)
            await flushTasks()
            let kept = subject.firstFailure == .systemSleep && subject.stops == 1
                && subject.allOwnedScopesClosed
            passed = passed && kept
            rows.append(["scenario": "sleep-before-late-path-and-wake", "firstCauseAndSingleStop": kept])
            subject.remove()
        }
        do {
            let subject = Subject()
            subject.install()
            subject.explicitCancel()
            NSWorkspace.shared.notificationCenter.post(NSWorkspace.didWakeNotification)
            await flushTasks()
            let cancelled = subject.firstFailure == .cancelled && subject.stops == 1
            passed = passed && cancelled
            rows.append(["scenario": "explicit-cancel-before-wake", "manualCancelRetained": cancelled])
            subject.remove()
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: [
            "passed": passed, "rows": rows, "publicNetwork": false,
            "OSPowerEvents": false, "formalAuthorityOrActualProvider": false,
        ], options: [.sortedKeys]), as: UTF8.self))
    }
}
