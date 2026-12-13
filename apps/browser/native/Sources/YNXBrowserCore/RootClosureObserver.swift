import Foundation

public enum RootControlClosureState: String, Codable, Sendable {
    case controlsOpen = "controls-open", flowDropsPending = "flow-drops-pending"
    case closedDenyOnly = "closed-deny-only", unknown
}
/// Authenticated observation of control closure only. Never permission to transmit or proof that
/// the OS completed a drop, attributed DNS, or remained closed after extension crash/disable.
public struct RootControlClosureReceipt: Codable, Equatable, Sendable {
    public let schema: String, runID: String, epoch: String
    public let mode: RoutedIsolationMode
    public let providerGeneration: String, rootAuditTokenSHA256: String
    public let ownerControlClosed: Bool, preparationControlClosed: Bool
    public let state: RootControlClosureState
}
private struct RootClosureStatusEnvelope: Decodable {
    let schema: String, runID: String, epoch: String, providerGeneration: String
    let controlClosure: RootControlClosureReceipt
}
struct RootClosureReplyBinding {
    let receipt: RootDenyReceipt
    func consume(_ data: Data, nowNanoseconds: UInt64 = DispatchTime.now().uptimeNanoseconds, deadlineNanoseconds: UInt64 = .max) throws -> RootControlClosureReceipt? {
        guard nowNanoseconds < deadlineNanoseconds else { throw ProtectionLeaseFailure.replyTimeout }
        guard data.count <= 16384 else { throw ProtectionLeaseFailure.malformedReply }
        let value = try JSONDecoder().decode(RootClosureStatusEnvelope.self, from: data), closure = value.controlClosure
        guard value.schema == "P05_FILTER_RUNTIME_STATUS_V3", value.runID == receipt.runID, value.epoch == receipt.epoch, value.providerGeneration == receipt.providerGeneration,
              closure.schema == "P05_OBSERVED_CONTROL_CLOSURE_V1", closure.runID == receipt.runID, closure.epoch == receipt.epoch, closure.mode == receipt.mode,
              closure.providerGeneration == receipt.providerGeneration, closure.rootAuditTokenSHA256 == receipt.rootAuditTokenSHA256 else { throw ProtectionLeaseFailure.bindingMismatch }
        switch closure.state {
        case .unknown: throw ProtectionLeaseFailure.providerBlocked
        case .controlsOpen:
            guard !closure.ownerControlClosed || !closure.preparationControlClosed else { throw ProtectionLeaseFailure.bindingMismatch }
            return nil
        case .flowDropsPending:
            guard closure.ownerControlClosed && closure.preparationControlClosed else { throw ProtectionLeaseFailure.bindingMismatch }
            return nil
        case .closedDenyOnly:
            guard closure.ownerControlClosed && closure.preparationControlClosed else { throw ProtectionLeaseFailure.bindingMismatch }
            return closure
        }
    }
}

// Keep both controls held until the signed Provider has observed NOTE_EXIT
// and fenced the child. Owner closure is a separate, later observation.
struct NymExitObservation: Decodable {
    let schema, runID, epoch, providerGeneration, state: String
    let graphRevision: UInt64
    let controlClosure: RootControlClosureReceipt
    let ownFlowCounts: [String:Int]
    let productionRouteAdmission: Bool
    func validate(_ receipt: RootDenyReceipt) throws -> Bool {
        let child = controlClosure
        guard receipt.mode == .nym, schema == "P05_FILTER_RUNTIME_STATUS_V3",
              state == "blocked", !productionRouteAdmission, graphRevision == 2,
              runID == receipt.runID, epoch == receipt.epoch,
              providerGeneration == receipt.providerGeneration,
              child.schema == "P05_OBSERVED_CONTROL_CLOSURE_V1",
              child.mode == receipt.mode, child.runID == receipt.runID,
              child.epoch == epoch, child.providerGeneration == providerGeneration,
              child.rootAuditTokenSHA256 == receipt.rootAuditTokenSHA256,
              !child.ownerControlClosed, !child.preparationControlClosed,
              child.state == .controlsOpen else { throw ProtectionLeaseFailure.bindingMismatch }
        guard let count = ownFlowCounts["directoryChildExitDenyOnly"] else { return false }
        guard count == 1 else { throw ProtectionLeaseFailure.bindingMismatch }
        return true
    }
}

@MainActor public enum RootClosureObserver {
    /// Inspects a finite child only. The owner subsequently closes the
    /// two controls and authenticates a separate .closedDenyOnly receipt.
    public static func awaitNymChildExit(preparation: RoutedRootPreparation) async throws {
        let config = preparation.configuration
        try preparation.requireValidPreparation()
        guard let receipt = preparation.receipt, config.mode == .nym,
              receipt.mode == config.mode, receipt.runID == config.runID,
              receipt.schema == "P05_ROOT_DENY_ACK_V1", receipt.epoch == config.epoch.uuidString,
              ProtectionLease.hash(try RoutedOwnAuditToken.copy()) == receipt.rootAuditTokenSHA256
        else { throw ProtectionLeaseFailure.bindingMismatch }
        let transport = RootClosureTransport(configuration: config)
        defer { transport.close() }
        try transport.open()
        let limit = ContinuousClock.now.advanced(by: .milliseconds(1500))
        while ContinuousClock.now < limit {
            try Task.checkCancellation()
            let data = try await transport.status(run: receipt.runID, epoch: receipt.epoch)
            try Task.checkCancellation()
            try preparation.requireValidPreparation()
            guard ContinuousClock.now < limit else { throw ProtectionLeaseFailure.replyTimeout }
            guard (1...16384).contains(data.count) else { throw ProtectionLeaseFailure.malformedReply }
            if try JSONDecoder().decode(NymExitObservation.self, from: data).validate(receipt) { return }
            try await Task.sleep(for: .milliseconds(40))
        }
        throw ProtectionLeaseFailure.replyTimeout
    }

    public static func awaitClosed(preparation: RoutedRootPreparation, timeoutMilliseconds: UInt32 = 5000) async throws -> RootControlClosureReceipt {
        let configuration = preparation.configuration
        guard (100...10000).contains(timeoutMilliseconds), let receipt = preparation.receipt,
              receipt.schema == "P05_ROOT_DENY_ACK_V1", receipt.runID == configuration.runID,
              receipt.epoch == configuration.epoch.uuidString, receipt.mode == configuration.mode,
              UUID(uuidString: receipt.providerGeneration) != nil,
              ProtectionLease.hash(try RoutedOwnAuditToken.copy()) == receipt.rootAuditTokenSHA256 else { throw ProtectionLeaseFailure.bindingMismatch }
        // Owner client is independently closed by Native. Closing preparation is idempotent and
        // status never accepts our local invalidation as proof of remote closure.
        preparation.close()
        let transport = RootClosureTransport(configuration: configuration)
        defer { transport.close() }
        try transport.open()
        let binding = RootClosureReplyBinding(receipt: receipt)
        let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(timeoutMilliseconds) * 1_000_000
        while DispatchTime.now().uptimeNanoseconds < deadline {
            try Task.checkCancellation()
            let data = try await transport.status(run: receipt.runID, epoch: receipt.epoch)
            try Task.checkCancellation()
            if let observed = try binding.consume(data, deadlineNanoseconds: deadline) { return observed }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw ProtectionLeaseFailure.replyTimeout
    }
}
@MainActor private final class RootClosureTransport {
    let configuration: RoutedIsolationConfiguration
    var connection: NSXPCConnection?
    var proxy: ScopedFilterControl?
    var valid = true
    init(configuration: RoutedIsolationConfiguration) { self.configuration = configuration }
    func open() throws {
        let xpc = NSXPCConnection(machServiceName: configuration.providerService, options: .privileged)
        xpc.setCodeSigningRequirement(configuration.providerRequirement)
        xpc.remoteObjectInterface = NSXPCInterface(with: ScopedFilterControl.self)
        let lost: @Sendable () -> Void = { [weak self] in Task { @MainActor in self?.close() } }
        xpc.invalidationHandler = lost; xpc.interruptionHandler = lost; connection = xpc
        guard let remote = xpc.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? ScopedFilterControl else { close(); throw ProtectionLeaseFailure.transportLost }
        proxy = remote; xpc.resume()
    }
    func close() { valid = false; proxy = nil; let old = connection; connection = nil; old?.invalidate() }
    func status(run: String, epoch: String) async throws -> Data {
        guard valid, let proxy else { throw ProtectionLeaseFailure.transportLost }
        return try await withCheckedThrowingContinuation { continuation in
            let pending = PendingRootClosureReply(continuation)
            let timeout = Task { try? await Task.sleep(nanoseconds: 500_000_000); pending.finish(.failure(ProtectionLeaseFailure.replyTimeout)) }
            proxy.status(run, epoch: epoch) { [weak self] data, error in Task { @MainActor in
                timeout.cancel()
                guard self?.valid == true else { pending.finish(.failure(ProtectionLeaseFailure.transportLost)); return }
                if error != nil { pending.finish(.failure(ProtectionLeaseFailure.providerBlocked)) }
                else if let data { pending.finish(.success(data)) }
                else { pending.finish(.failure(ProtectionLeaseFailure.malformedReply)) }
            } }
        }
    }
}
@MainActor private final class PendingRootClosureReply {
    private var continuation: CheckedContinuation<Data, Error>?
    init(_ value: CheckedContinuation<Data, Error>) { continuation = value }
    func finish(_ result: Result<Data, Error>) { guard let value = continuation else { return }; continuation = nil; value.resume(with: result) }
}
