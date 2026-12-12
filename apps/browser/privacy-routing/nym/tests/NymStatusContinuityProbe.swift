import Foundation
enum PrivacyRouteStatus: Equatable { case connected, connecting, blocked(String) }
enum Failure: String, Error { case backendExited, helperContractMismatch, staleNumericPlan, controlLeaseLost, cancelled }
typealias NymProtectedFailure = Failure
enum Stage { case connected }
@MainActor final class Provider {
    enum Phase { case starting, backendReady, connected, blocked }
    struct Lease {
        enum Phase { case routeEntryConnected, blocked }
        var phase = Phase.routeEntryConnected
        var generation: UInt64 = 4, routeSequence: UInt64 = 11
        var providerGeneration = UUID().uuidString
    }
    final class Control {
        var actual = Lease()
        var bootstrapControlLease: Lease { get throws { actual } }
    }
    struct Prep { let configuration = (runID:"normal",epoch:UUID()) }
    struct Ack { var pid: Int; let runID, epoch, providerGeneration: String }
    struct Process { var pid = 9 }
    @MainActor final class Gate {
        let prepared: Process? = Process()
        var paused = false
        var entered: CheckedContinuation<Void,Never>?
        func poll() async throws -> Int? {
            if paused { await withCheckedContinuation { entered = $0 } }
            try Task.checkCancellation()
            return nil
        }
    }
    var phase = Phase.connected
    var protection: Control? = Control()
    var vendor: Gate? = Gate(), proofGate: Gate? = Gate()
    var preparation: Prep? = Prep()
    var vendorOutputDiscardAcknowledgement: Ack?
    var followed = 0
    var generation = UUID()
    var selectionDeadline: Date? = .now.addingTimeInterval(90)
    var firstFailure: Failure?, lastFailure: Failure?
    init() {
        let c = preparation!.configuration
        vendorOutputDiscardAcknowledgement = .init(pid:9,runID:c.runID,epoch:c.epoch.uuidString,
                                                   providerGeneration:protection!.actual.providerGeneration)
    }
    func requireNormalProofRegistration() async throws {}
    func requiredBackendFailure(_ gate: Gate, exit: Int) -> Failure { .backendExited }
    func rememberAuthorityFailure(_ error: Error) {}
    static func classify(_ error: Error, stage: Stage) -> Failure { error as? Failure ?? .cancelled }
    func fence(_ why: Failure) { firstFailure = why; phase = .blocked; followed += 1 }
    // PRODUCTION STATUS
}

@main @MainActor struct Probe {
    static func main() async {
        var failures: [String] = []
        for change in ["none","cancelledReader","sequence","controlGeneration","providerGeneration"] {
            let subject = Provider()
            let gate = subject.vendor!
            gate.paused = true
            let task = Task { await subject.status() }
            while gate.entered == nil { await Task.yield() }
            switch change {
            case "cancelledReader": task.cancel()
            case "controlGeneration": subject.protection?.actual.generation += 1
            case "providerGeneration": subject.protection?.actual.providerGeneration = UUID().uuidString
            case "sequence": subject.protection?.actual.routeSequence += 1
            default: break
            }
            gate.entered?.resume()
            let status = await task.value
            switch change {
            case "none":
                if status != .connected || subject.followed != 0 { failures.append(change) }
            case "cancelledReader":
                if status == .connected || subject.followed != 0 || subject.phase != .connected { failures.append(change) }
            default:
                if status == .connected || subject.followed != 1 || subject.firstFailure != .controlLeaseLost { failures.append(change) }
            }
        }
        if !failures.isEmpty { print("FAILED",failures.joined(separator:",")); exit(1) }
        print("PASS stable health, caller cancellation preserves session, stale control generation/sequence rejected")
    }
}
