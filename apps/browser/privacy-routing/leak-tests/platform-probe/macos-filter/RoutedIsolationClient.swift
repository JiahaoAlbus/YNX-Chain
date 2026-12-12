import Foundation
import CryptoKit

/// Native consumes this file, ProtectionLease.swift and ControlProtocol.swift unchanged.
/// Activation/configuration belongs to the LS host. This client grants no production admission.
@MainActor public final class RoutedIsolationClient {
    public let configuration: RoutedIsolationConfiguration
    public var current: ProtectionLeaseView { lease.view }
    private var lease: ProtectionLease
    private var connection: NSXPCConnection?
    private var proxy: ScopedFilterControl?
    private var requestSequence: UInt64 = 0
    private var rpcInFlight = false
    private var heartbeat: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private let onLeaseLost: @MainActor (ProtectionLeaseFailure) -> Void
    private static var now: UInt64 { ProtectionLease.clockNow }
    public init(configuration: RoutedIsolationConfiguration, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) {
        self.configuration = configuration; lease = ProtectionLease(configuration: configuration); self.onLeaseLost = onLeaseLost
    }
    /// Trusted backend graph and, only for a paired Tor launch, its upstream observation.
    /// No URLs, profiles, credentials, Boolean permission or ordinary-browser state is accepted.
    @discardableResult public func enroll(backendReviewJSON: Data) async throws -> ProtectionLeaseView {
        guard Bundle.main.bundleIdentifier == configuration.mode.bundleIdentifier, let executable = Bundle.main.executableURL?.resolvingSymlinksInPath(), ProtectionLease.hash(try Data(contentsOf: executable)) == configuration.expectedBrowserSHA256, backendReviewJSON.count <= 100000, let backend = try JSONSerialization.jsonObject(with: backendReviewJSON) as? [String: Any] else { throw ProtectionLeaseFailure.wrongApplicationInstance }
        _ = try RoutedReviewFields.validate(backend, mode: configuration.mode)
        let token = try RoutedOwnAuditToken.copy(); try lease.begin(rootToken: token)
        let xpc = NSXPCConnection(machServiceName: configuration.providerService, options: .privileged)
        xpc.setCodeSigningRequirement(configuration.providerRequirement)
        xpc.remoteObjectInterface = NSXPCInterface(with: ScopedFilterControl.self)
        let generation = lease.generation
        let lost: @Sendable () -> Void = { [weak self] in Task { @MainActor in guard let self, self.lease.generation == generation else { return }; self.lose(.transportLost) } }
        xpc.interruptionHandler = lost; xpc.invalidationHandler = lost
        connection = xpc
        guard let remote = xpc.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? ScopedFilterControl else { lose(.transportLost); throw ProtectionLeaseFailure.transportLost }
        proxy = remote; xpc.resume()
        let request = nextRequest()
        let root: [String: Any] = ["auditTokenHex": token.map { String(format: "%02x", $0) }.joined(), "path": executable.path, "sha256": configuration.expectedBrowserSHA256]
        let payload: [String: Any] = ["schema": "P05_ROUTED_ENROLLMENT_V2", "lease": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)), "expiresAt": Date().timeIntervalSince1970 + Double(configuration.lifetimeSeconds), "browser": root, "backendReview": backend]
        do {
            let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
            let reply = try await rpc(generation: generation, milliseconds: 5000) { callback in remote.enrollRouted(data, withReply: callback) }
            try accept(reply, request: request, generation: generation)
            startHeartbeat(generation: generation)
            return current
        } catch { lose((error as? ProtectionLeaseFailure) ?? .malformedReply); throw error }
    }
    /// Records an explicit Native user request. Route readiness is independently checked by NE.
    @discardableResult public func connect(userActionID: UUID) async throws -> ProtectionLeaseView {
        guard lease.isLive(now: Self.now), let remote = proxy else { lose(.heartbeatExpired); throw ProtectionLeaseFailure.heartbeatExpired }
        try await awaitRPCSlot(); let request = nextRequest(), generation = lease.generation
        let change = ProtectionRouteRequest(lease: request, routeSequence: lease.routeSequence + 1, state: "connected", userActionReference: userActionID.uuidString)
        do { let data = try JSONEncoder().encode(change); let reply = try await rpc(generation: generation) { remote.changeRoute(data, withReply: $0) }; try accept(reply, request: request, generation: generation, routeSequence: change.routeSequence); return current }
        catch { lose((error as? ProtectionLeaseFailure) ?? .transportLost); throw error }
    }
    /// Native must stop/remove WK and cancel active downloads in onLeaseLost immediately.
    public func block() async {
        let generation = lease.generation
        if let remote = proxy, lease.isLive(now: Self.now) {
            do { try await awaitRPCSlot(); let request = nextRequest(), change = ProtectionRouteRequest(lease: request, routeSequence: lease.routeSequence + 1, state: "blocked", userActionReference: nil), data = try JSONEncoder().encode(change); _ = try await rpc(generation: generation) { remote.changeRoute(data, withReply: $0) } } catch {}
        }
        lose(.providerBlocked)
    }
    public func invalidateForSystemSleep() { lose(.systemSleep) }
    public func close() { lose(.closed) }
    /// Health check only. Combine with the unchanged platform admission gate; never use alone.
    public func requireLiveControlLease() throws -> ProtectionLeaseView { guard lease.isLive(now: Self.now) else { lose(.heartbeatExpired); throw ProtectionLeaseFailure.heartbeatExpired }; return current }
    private func nextRequest() -> ProtectionLeaseRequest { requestSequence += 1; return .init(runID: configuration.runID, epoch: configuration.epoch.uuidString, mode: configuration.mode, requestNonce: UUID().uuidString, requestSequence: requestSequence, providerGeneration: lease.providerGeneration) }
    private func accept(_ data: Data, request: ProtectionLeaseRequest, generation: UInt64, routeSequence: UInt64? = nil) throws {
        guard data.count <= 16384 else { throw ProtectionLeaseFailure.malformedReply }
        let wasConnected = lease.phase == .routeEntryConnected
        try lease.accept(JSONDecoder().decode(ProtectionLeaseSnapshot.self, from: data), request: request, generation: generation, now: Self.now, expectedRouteSequence: routeSequence)
        if wasConnected && lease.phase == .blocked { lose(.providerBlocked); throw ProtectionLeaseFailure.providerBlocked }
    }
    private func startHeartbeat(generation: UInt64) {
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 200_000_000)
                guard let self, self.lease.generation == generation else { return }
                if self.rpcInFlight { continue }
                do { guard let remote = self.proxy else { throw ProtectionLeaseFailure.transportLost }; let request = self.nextRequest(), data = try JSONEncoder().encode(request); let reply = try await self.rpc(generation: generation) { remote.heartbeat(data, withReply: $0) }; try self.accept(reply, request: request, generation: generation) }
                catch { self.lose((error as? ProtectionLeaseFailure) ?? .transportLost); return }
            }
        }
        watchdog = Task { [weak self] in
            while !Task.isCancelled { try? await Task.sleep(nanoseconds: 50_000_000); guard let self, self.lease.generation == generation else { return }; if !self.lease.isLive(now: Self.now) { self.lose(.heartbeatExpired); return } }
        }
    }
    private func awaitRPCSlot() async throws { let limit = Self.now + 500_000_000; while rpcInFlight { guard Self.now < limit, lease.isLive(now: Self.now) else { throw ProtectionLeaseFailure.replyTimeout }; try await Task.sleep(nanoseconds: 10_000_000) } }
    private func rpc(generation: UInt64, milliseconds: UInt64 = 500, send: (@escaping (Data?, String?) -> Void) -> Void) async throws -> Data {
        guard !rpcInFlight, generation == lease.generation else { throw ProtectionLeaseFailure.cancelled }
        let started = Self.now
        guard lease.phase == .enrolling || lease.isLive(now: started) else { throw ProtectionLeaseFailure.heartbeatExpired }
        let deadline = started + milliseconds * 1_000_000
        rpcInFlight = true
        defer { rpcInFlight = false }
        return try await withCheckedThrowingContinuation { continuation in
            let pending = PendingIsolationReply(continuation: continuation)
            let timeout = Task {
                do { try await Task.sleep(for: .milliseconds(milliseconds), clock: .continuous) } catch { return }
                pending.finish(.failure(ProtectionLeaseFailure.replyTimeout))
            }
            send { [weak self] data, error in Task { @MainActor in
                timeout.cancel()
                guard let self, self.lease.generation == generation else { pending.finish(.failure(ProtectionLeaseFailure.cancelled)); return }
                guard Self.now < deadline else { pending.finish(.failure(ProtectionLeaseFailure.replyTimeout)); return }
                if error != nil { pending.finish(.failure(ProtectionLeaseFailure.providerBlocked)) }
                else if let data { pending.finish(.success(data)) }
                else { pending.finish(.failure(ProtectionLeaseFailure.malformedReply)) }
            } }
        }
    }
    private func lose(_ reason: ProtectionLeaseFailure) {
        guard ![.lost, .closed].contains(lease.phase) else { return }
        lease.invalidate(reason); heartbeat?.cancel(); watchdog?.cancel(); heartbeat = nil; watchdog = nil
        proxy = nil; let old = connection; connection = nil; old?.invalidate()
        onLeaseLost(reason) // MainActor; invalidates WK/download generation before another request.
    }
}
@MainActor private final class PendingIsolationReply {
    private var continuation: CheckedContinuation<Data, Error>?
    init(continuation: CheckedContinuation<Data, Error>) { self.continuation = continuation }
    func finish(_ value: Result<Data, Error>) { guard let completion = continuation else { return }; continuation = nil; completion.resume(with: value) }
}

// Enrollment and subsequent graph updates must agree on the exact envelope. The
// observation here never authorizes a socket, even when its binding is well formed.
enum RoutedReviewFields {
    static func validate(_ review: [String: Any], mode: RoutedIsolationMode) throws -> [String: Any]? {
        let keys: Set<String> = ["entryOwner", "entries", "backends"]
        let upstream = review["nymTorUpstream"] as? [String: Any]
        if let upstream {
            guard mode == .tor, Set(review.keys) == keys.union(["nymTorUpstream"]),
                  Set(upstream.keys) == ["schema", "pairingID", "publicationID", "lookupNonce", "lookupQuestionSHA256", "listener"],
                  upstream["schema"] as? String == "P05_NYM_TOR_GRAPH_1",
                  ["pairingID", "publicationID", "lookupNonce"].allSatisfy({ UUID(uuidString: upstream[$0] as? String ?? "") != nil }),
                  (upstream["lookupQuestionSHA256"] as? String)?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  let listener = upstream["listener"] as? [String: Any],
                  Set(listener.keys) == ["runID","epoch","providerGeneration","rootAuditTokenSHA256",
                                         "processAuditTokenSHA256","runtimeSHA256","graphRevision","socketGeneration",
                                         "pid","pidVersion","port"] else { throw ProtectionLeaseFailure.bindingMismatch }
        } else if Set(review.keys) != keys { throw ProtectionLeaseFailure.bindingMismatch }
        return upstream
    }
}
