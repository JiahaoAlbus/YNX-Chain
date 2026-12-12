import Foundation

/// Additive protocol: the original four Native source files remain byte-for-byte frozen.
@objc public protocol ScopedRootPreparationControl {
    func preEnrollRootDeny(_ requestJSON: Data, withReply reply: @escaping (Data?, String?) -> Void)
    func reviewBootstrapBackendGraph(_ requestJSON: Data, withReply reply: @escaping (Data?, String?) -> Void)
}
@objc protocol ScopedRoutedControlV3: ScopedFilterControl, ScopedRootPreparationControl {}
struct RootPreparationRequest: Codable {
    let schema: String, runID: String, epoch: String
    let mode: RoutedIsolationMode
    let requestNonce: String
    let requestSequence: UInt64
    let providerGeneration: String?
    let browser: RootPreparationClaim
}
struct RootPreparationClaim: Codable { let auditTokenHex: String, path: String, sha256: String }
public struct RootDenyReceipt: Codable, Sendable {
    public let schema: String, runID: String, epoch: String
    public let mode: RoutedIsolationMode
    public let requestNonce: String
    public let requestSequence: UInt64
    public let providerGeneration: String
    public let rootAuditTokenSHA256: String
    // This acknowledges a deny-only policy, NOT OS source-app attribution or network permission.
}
public struct NymTorGraphApproval: Codable, Sendable, Equatable {
    public let schema, pairingID, publicationID, reviewSHA256: String
}
public struct BackendGraphAcknowledgement: Codable, Sendable, Equatable {
    public let schema: String, runID: String, epoch: String
    public let mode: RoutedIsolationMode
    public let requestNonce: String
    public let requestSequence: UInt64
    public let providerGeneration: String
    public let rootAuditTokenSHA256: String
    public let graphRevision: UInt64
    public let backendAuditTokenSHA256: [String]
    public internal(set) var nymTorApproval: NymTorGraphApproval? = nil
}

/// Pure request/reply reducer. A pending, failed, or late graph review never retains authority
/// from a previous graph. This is protocol validation, not a claim about OS enforcement.
struct RootGraphAcknowledgementState {
    private(set) var valid = true
    private(set) var latest: BackendGraphAcknowledgement?
    private var pending: RootPreparationRequest?
    private var lastRevision: UInt64 = 0
    mutating func revokeAccepted() { latest = nil }
    mutating func begin(_ request: RootPreparationRequest) throws {
        guard valid, pending == nil else { invalidate(); throw ProtectionLeaseFailure.cancelled }
        latest = nil; pending = request
    }
    mutating func accept(_ value: BackendGraphAcknowledgement, generation: String, rootHash: String) throws {
        guard valid, let request = pending, value.schema == "P05_BACKEND_GRAPH_ACK_V1", value.runID == request.runID, value.epoch == request.epoch, value.mode == request.mode, value.requestNonce == request.requestNonce, value.requestSequence == request.requestSequence, value.providerGeneration == generation, value.rootAuditTokenSHA256 == rootHash, value.graphRevision > lastRevision else { invalidate(); throw ProtectionLeaseFailure.bindingMismatch }
        pending = nil; lastRevision = value.graphRevision; latest = value
    }
    mutating func invalidate() { valid = false; pending = nil; latest = nil }
    func permits(_ value: BackendGraphAcknowledgement, backendHash: String) -> Bool {
        valid && pending == nil && latest == value && value.backendAuditTokenSHA256.contains(backendHash)
    }
}

@MainActor public final class RoutedRootPreparation {
    public let configuration: RoutedIsolationConfiguration
    public private(set) var receipt: RootDenyReceipt?
    private var connection: NSXPCConnection?
    private var proxy: ScopedRootPreparationControl?
    private var root: RootPreparationClaim?
    private var rootHash = ""
    private var sequence: UInt64 = 0
    private var valid = true
    private var busy = false
    private weak var controlLease: RoutedIsolationClient?
    private var graphState = RootGraphAcknowledgementState()
    private init(configuration: RoutedIsolationConfiguration) { self.configuration = configuration }
    public static func begin(configuration: RoutedIsolationConfiguration) async throws -> RoutedRootPreparation {
        let object = RoutedRootPreparation(configuration: configuration)
        do { try await object.prepare(); return object } catch { object.close(); throw error }
    }
    private func prepare() async throws {
        guard Bundle.main.bundleIdentifier == configuration.mode.bundleIdentifier, let executable = Bundle.main.executableURL?.resolvingSymlinksInPath(), ProtectionLease.hash(try Data(contentsOf: executable)) == configuration.expectedBrowserSHA256 else { throw ProtectionLeaseFailure.wrongApplicationInstance }
        let token = try RoutedOwnAuditToken.copy(); rootHash = ProtectionLease.hash(token)
        root = .init(auditTokenHex: token.map { String(format: "%02x", $0) }.joined(), path: executable.path, sha256: configuration.expectedBrowserSHA256)
        let xpc = NSXPCConnection(machServiceName: configuration.providerService, options: .privileged)
        xpc.setCodeSigningRequirement(configuration.providerRequirement); xpc.remoteObjectInterface = NSXPCInterface(with: ScopedRootPreparationControl.self)
        let lost: @Sendable () -> Void = { [weak self] in Task { @MainActor in self?.close() } }
        xpc.invalidationHandler = lost; xpc.interruptionHandler = lost
        connection = xpc // begin() closes even a proxy-creation/first-RPC failure.
        guard let remote = xpc.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? ScopedRootPreparationControl else { throw ProtectionLeaseFailure.transportLost }
        proxy = remote; xpc.resume()
        let request = try nextRequest(), bytes = try JSONEncoder().encode(request)
        let data = try await rpc { remote.preEnrollRootDeny(bytes, withReply: $0) }
        let value = try JSONDecoder().decode(RootDenyReceipt.self, from: data)
        guard value.schema == "P05_ROOT_DENY_ACK_V1", matches(value.runID, value.epoch, value.mode, value.requestNonce, value.requestSequence, request: request), UUID(uuidString: value.providerGeneration) != nil, value.rootAuditTokenSHA256 == rootHash else { close(); throw ProtectionLeaseFailure.bindingMismatch }
        receipt = value
    }
    public func reviewBootstrapBackendGraph(backendReviewJSON: Data) async throws -> BackendGraphAcknowledgement {
        graphState.revokeAccepted() // A pending/UNKNOWN update revokes every previously accepted ACK.
        do { return try await reviewGraph(backendReviewJSON) } catch { close(); throw error }
    }
    public func bindControlLease(_ client: RoutedIsolationClient) throws {
        try requireValidPreparation()
        guard valid, client.configuration.runID == configuration.runID, client.configuration.epoch == configuration.epoch, client.configuration.mode == configuration.mode, try client.requireLiveControlLease().phase == .blocked else { throw ProtectionLeaseFailure.bindingMismatch }
        controlLease = client
    }
    private func reviewGraph(_ backendReviewJSON: Data) async throws -> BackendGraphAcknowledgement {
        guard let controlLease, try controlLease.requireLiveControlLease().phase == .blocked else { throw ProtectionLeaseFailure.providerBlocked }
        guard valid, let remote = proxy, let receipt, backendReviewJSON.count <= 100000, let review = try JSONSerialization.jsonObject(with: backendReviewJSON) as? [String: Any] else { throw ProtectionLeaseFailure.bindingMismatch }
        let upstream = try RoutedReviewFields.validate(review, mode: receipt.mode)
        let request = try nextRequest()
        try graphState.begin(request)
        let payload: [String: Any] = ["context": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)), "backendReview": review]
        let bytes = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        let data = try await rpc { remote.reviewBootstrapBackendGraph(bytes, withReply: $0) }
        let acknowledgement = try JSONDecoder().decode(BackendGraphAcknowledgement.self, from: data)
        // Ordinary approval must never authorize the compound route, or vice versa.
        if let upstream {
            let canonical = try JSONSerialization.data(withJSONObject: review, options: [.sortedKeys])
            guard let approval = acknowledgement.nymTorApproval, approval.schema == "P05_NYM_TOR_GRAPH_ACK_1",
                  approval.pairingID == upstream["pairingID"] as? String,
                  approval.publicationID == upstream["publicationID"] as? String,
                  approval.reviewSHA256 == ProtectionLease.hash(canonical) else { throw ProtectionLeaseFailure.bindingMismatch }
        } else if acknowledgement.nymTorApproval != nil { throw ProtectionLeaseFailure.bindingMismatch }
        try graphState.accept(acknowledgement, generation: receipt.providerGeneration, rootHash: rootHash)
        return acknowledgement
    }
    public func close() { valid = false; graphState.invalidate(); proxy = nil; let old = connection; connection = nil; old?.invalidate() }
    public func requireValidPreparation() throws {
        guard valid, connection != nil, proxy != nil, let receipt, receipt.runID == configuration.runID, receipt.epoch == configuration.epoch.uuidString, receipt.mode == configuration.mode, receipt.rootAuditTokenSHA256 == rootHash else { throw ProtectionLeaseFailure.cancelled }
    }
    /// Lifecycle check only, not WebKit or OS-crash admission.
    func validate(_ acknowledgement: BackendGraphAcknowledgement, lease: ProtectionLeaseView, backendTokenHash: String) throws {
        guard let controlLease else { throw ProtectionLeaseFailure.heartbeatExpired }
        let current = try controlLease.requireLiveControlLease()
        try requireValidPreparation()
        guard let receipt, graphState.permits(acknowledgement, backendHash: backendTokenHash), acknowledgement.runID == configuration.runID, acknowledgement.epoch == configuration.epoch.uuidString, acknowledgement.mode == configuration.mode, acknowledgement.providerGeneration == receipt.providerGeneration, acknowledgement.rootAuditTokenSHA256 == rootHash, current.phase == .blocked, lease.generation == current.generation, lease.routeSequence == current.routeSequence, lease.phase == current.phase, lease.providerGeneration == current.providerGeneration, current.providerGeneration == receipt.providerGeneration else { throw ProtectionLeaseFailure.bindingMismatch }
    }
    private func nextRequest() throws -> RootPreparationRequest {
        guard valid, let root else { throw ProtectionLeaseFailure.transportLost }; sequence += 1
        return .init(schema: "P05_ROOT_PREPARATION_V1", runID: configuration.runID, epoch: configuration.epoch.uuidString, mode: configuration.mode, requestNonce: UUID().uuidString, requestSequence: sequence, providerGeneration: receipt?.providerGeneration, browser: root)
    }
    private func matches(_ run: String, _ epoch: String, _ mode: RoutedIsolationMode, _ nonce: String, _ sequence: UInt64, request: RootPreparationRequest) -> Bool { valid && run == request.runID && epoch == request.epoch && mode == request.mode && nonce == request.requestNonce && sequence == request.requestSequence }
    private func rpc(send: (@escaping (Data?, String?) -> Void) -> Void) async throws -> Data {
        guard valid, !busy else { throw ProtectionLeaseFailure.cancelled }; busy = true; defer { busy = false }
        return try await withCheckedThrowingContinuation { continuation in
            let pending = PendingRootPreparationReply(continuation)
            let timeout = Task { try? await Task.sleep(nanoseconds: 5_000_000_000); pending.finish(.failure(ProtectionLeaseFailure.replyTimeout)) }
            send { [weak self] data, error in Task { @MainActor in
                timeout.cancel(); guard self?.valid == true else { pending.finish(.failure(ProtectionLeaseFailure.transportLost)); return }
                if error != nil { pending.finish(.failure(ProtectionLeaseFailure.providerBlocked)) }
                else if let data, data.count <= 16384 { pending.finish(.success(data)) }
                else { pending.finish(.failure(ProtectionLeaseFailure.malformedReply)) }
            } }
        }
    }
}
@MainActor private final class PendingRootPreparationReply {
    private var continuation: CheckedContinuation<Data, Error>?
    init(_ value: CheckedContinuation<Data, Error>) { continuation = value }
    func finish(_ result: Result<Data, Error>) { guard let value = continuation else { return }; continuation = nil; value.resume(with: result) }
}
