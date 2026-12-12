import CryptoKit
import Foundation
import YNXBrowserCore

/// Separate, Nym-owned observation channel. The filter must bind the XPC peer's real
/// audit identity to the independently enrolled Nym Root before acknowledging a listener.
@objc private protocol NymTorListenerRPC {
    func updateNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void)
}

struct NymTorPublishedListener: Encodable {
    let runID, epoch, providerGeneration, rootAuditTokenSHA256, processAuditTokenSHA256, runtimeSHA256: String
    let graphRevision, socketGeneration: UInt64
    let pid, pidVersion: Int32
    let port: UInt16

    init(_ binding: NymTorUpstreamBinding) {
        runID = binding.runID
        epoch = binding.epoch.uuidString
        providerGeneration = binding.providerGeneration
        graphRevision = binding.graphRevision
        rootAuditTokenSHA256 = binding.rootAuditTokenSHA256
        processAuditTokenSHA256 = binding.processAuditTokenSHA256
        runtimeSHA256 = binding.runtimeSHA256
        pid = binding.pid
        pidVersion = binding.pidVersion
        port = binding.endpoint.port
        socketGeneration = binding.socketGeneration
    }
}

struct NymTorPublicationRequest: Encodable {
    let schema = "P05_NYM_TOR_LISTENER_1"
    let operation, pairingID, sessionID, nonce: String
    let sequence: UInt64
    let listener: NymTorPublishedListener
}

struct NymTorPublicationReceipt: Decodable {
    let schema, state, publicationID, pairingID, sessionID, nonce, questionSHA256, providerSHA256: String
    let sequence: UInt64
    let leaseMilliseconds: UInt32

    static func consume(_ data: Data, request: NymTorPublicationRequest, bytes: Data,
                        providerPin: String, previous: String?) throws -> Self {
        guard (1...8192).contains(data.count),
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["schema", "state", "publicationID", "pairingID", "sessionID",
                                   "nonce", "questionSHA256", "providerSHA256", "sequence", "leaseMilliseconds"]
              else { throw PrivacyRouteError.stale }
        let next = try JSONDecoder().decode(Self.self, from: data)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard next.schema == "P05_NYM_TOR_LISTENER_REPLY_1", next.state == "observed",
              let id = UUID(uuidString: next.publicationID), id.uuidString == next.publicationID,
              previous == nil || previous == next.publicationID,
              next.pairingID == request.pairingID, next.sessionID == request.sessionID,
              next.nonce == request.nonce, next.sequence == request.sequence,
              next.providerSHA256 == providerPin, next.questionSHA256 == digest,
              (1...750).contains(next.leaseMilliseconds) else { throw PrivacyRouteError.stale }
        return next
    }
}

/// Mark the channel lost on the XPC callback queue, before scheduling MainActor cleanup.
private final class NymTorPublisherConnection: @unchecked Sendable {
    let xpc: NSXPCConnection
    private let lock = NSLock()
    private var invalid = false
    var closed: Bool { lock.withLock { invalid } }

    init(team: String) {
        let service = "com.ynxweb4.browser.routefilter.provider"
        xpc = NSXPCConnection(machServiceName: team + "." + service, options: .privileged)
        xpc.setCodeSigningRequirement(RoutedIsolationConfiguration.requirement(team: team, identifier: service))
        xpc.remoteObjectInterface = NSXPCInterface(with: NymTorListenerRPC.self)
    }

    func close() {
        let first = lock.withLock { let first = !invalid; invalid = true; return first }
        if first { xpc.invalidate() }
    }

    deinit { close() }
}

/// This object's publication ID identifies a live listener observation for the filter.
/// The Tor process separately needs its own signed composition approval and graph ACK.
@MainActor final class NymTorListenerPublication {
    private let pairingID: UUID
    private let sessionID = UUID()
    private let pin: String
    private var sequence: UInt64 = 0
    private var deadline: ContinuousClock.Instant?
    private var receipt: NymTorPublicationReceipt?
    private var owner: NymTorUpstreamLease?
    private var channel: NymTorPublisherConnection?
    private var proxy: NymTorListenerRPC?
    private var pending: CheckedContinuation<Data, Error>?
    private var timer: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
    private var revoked: (@MainActor () -> Void)?
    private var closed = false

    fileprivate init(pairingID: UUID, providerPin: String, onRevoked: @escaping @MainActor () -> Void) {
        self.pairingID = pairingID
        pin = providerPin
        revoked = onRevoked
    }

    fileprivate func start(_ upstream: NymTorUpstreamLease, team: String) async throws {
        guard !closed, owner == nil else { throw PrivacyRouteError.stale }
        owner = upstream
        _ = try upstream.requireCurrent()
        let channel = NymTorPublisherConnection(team: team)
        self.channel = channel
        let lost: @Sendable () -> Void = { [weak self, weak channel] in
            channel?.close()
            Task { @MainActor in self?.close() }
        }
        channel.xpc.interruptionHandler = lost
        channel.xpc.invalidationHandler = lost
        proxy = channel.xpc.remoteObjectProxyWithErrorHandler { _ in lost() } as? NymTorListenerRPC
        channel.xpc.resume()
        try await refresh()
        heartbeat = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(200))
                    guard let self else { return }
                    try await self.refresh()
                } catch {
                    self?.close()
                    return
                }
            }
        }
    }

    func requireCurrent() throws -> UUID {
        do {
            try requireLiveChannel()
            guard let owner, let receipt, let id = UUID(uuidString: receipt.publicationID),
                  let deadline, .now < deadline else { throw PrivacyRouteError.stale }
            _ = try owner.requireCurrent()
            return id
        } catch {
            close()
            throw error
        }
    }

    func close() {
        guard !closed else { return }
        closed = true
        channel?.close()
        timer?.cancel(); timer = nil
        heartbeat?.cancel(); heartbeat = nil
        expiry?.cancel(); expiry = nil
        let waiter = pending
        pending = nil
        waiter?.resume(throwing: PrivacyRouteError.stale)
        proxy = nil
        channel = nil
        receipt = nil
        deadline = nil
        let upstream = owner
        owner = nil
        upstream?.close()
        let callback = revoked
        revoked = nil
        callback?()
    }

    private func requireLiveChannel() throws {
        guard !closed, channel?.closed == false else { throw PrivacyRouteError.stale }
        if let deadline, .now >= deadline { throw PrivacyRouteError.stale }
    }

    private func refresh() async throws {
        try Task.checkCancellation()
        try requireLiveChannel()
        guard let owner, let proxy, pending == nil, sequence < UInt64.max else { throw PrivacyRouteError.stale }
        let listener = try NymTorPublishedListener(owner.requireCurrent())
        sequence += 1
        let seq = sequence
        let request = NymTorPublicationRequest(operation: receipt == nil ? "publish" : "refresh",
            pairingID: pairingID.uuidString, sessionID: sessionID.uuidString, nonce: UUID().uuidString,
            sequence: seq, listener: listener)
        let bytes = try JSONEncoder().encode(request)
        guard bytes.count <= 8192 else { throw PrivacyRouteError.stale }
        let sent = ContinuousClock.now
        let data = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiter in
                pending = waiter
                timer = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .milliseconds(750)) } catch { return }
                    self?.finish(nil, sequence: seq)
                }
                proxy.updateNymTorListener(bytes) { [weak self] data, error in
                    let valid = error == nil && (1...8192).contains(data?.count ?? 0) ? data : nil
                    Task { @MainActor in self?.finish(valid, sequence: seq) }
                }
            }
        } onCancel: { [weak self] in Task { @MainActor in self?.close() } }
        try Task.checkCancellation()
        try requireLiveChannel()
        _ = try owner.requireCurrent()
        let next = try NymTorPublicationReceipt.consume(data, request: request, bytes: bytes,
            providerPin: pin, previous: receipt?.publicationID)
        let limit = sent.advanced(by: .milliseconds(next.leaseMilliseconds))
        guard .now < limit else { throw PrivacyRouteError.stale }
        receipt = next
        deadline = limit
        expiry?.cancel()
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(until: limit, clock: .continuous) } catch { return }
            guard let self, self.deadline == limit else { return }
            self.close()
        }
    }

    private func finish(_ data: Data?, sequence expected: UInt64) {
        guard sequence == expected, let waiter = pending else { return }
        pending = nil
        timer?.cancel()
        timer = nil
        if let data, !closed, channel?.closed == false { waiter.resume(returning: data) }
        else { waiter.resume(throwing: PrivacyRouteError.stale) }
    }

    deinit {
        channel?.close()
        let upstream = owner
        Task { @MainActor in upstream?.close() }
        expiry?.cancel(); heartbeat?.cancel(); timer?.cancel()
    }
}

@MainActor extension NymProtectedRouteProvider {
    func publishTorUpstream(pairingID: UUID, onRevoked: @escaping @MainActor () -> Void)
        async throws -> NymTorListenerPublication {
        let bundle = Bundle.main
        guard bundle.bundleIdentifier == RoutedIsolationMode.nym.bundleIdentifier,
              let team = bundle.object(forInfoDictionaryKey: "YNXReviewedTeamIdentifier") as? String,
              team.wholeMatch(of: #/^[A-Z0-9]{10}$/#) != nil,
              let pin = bundle.object(forInfoDictionaryKey: "YNXRouteFilterProviderSHA256") as? String,
              pin.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil else { throw PrivacyRouteError.blocked }
        let publication = NymTorListenerPublication(pairingID: pairingID, providerPin: pin, onRevoked: onRevoked)
        do {
            let owner = try await acquireTorUpstream { [weak publication] in publication?.close() }
            try await publication.start(owner, team: team)
            return publication
        } catch {
            publication.close()
            throw error
        }
    }
}
