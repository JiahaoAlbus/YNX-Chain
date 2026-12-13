import Foundation
import CryptoKit
import Darwin
import os
import YNXBrowserCore

enum TorTransportFailure: String, Error { case invalidBridgePeer, protocolRejected, outputLimit, unsafeState, alreadyRunning, protectionUnavailable, processExited, startupTimedOut }

/// The pairing identifier correlates two explicitly requested routes. It grants no traffic.
enum TorRouteSelection {
    case tor
    case nymThenTor(pairingID: UUID)
}

struct TorNymListenerRecord: Codable, Equatable {
    let runID: String, epoch: String, providerGeneration: String
    let graphRevision: UInt64, rootAuditTokenSHA256: String, processAuditTokenSHA256: String
    let runtimeSHA256: String, pid: Int32, pidVersion: Int32, port: UInt16, socketGeneration: UInt64

    func validate(tor: RootDenyReceipt) throws {
        func digest(_ s: String) -> Bool { s.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
        guard runID.range(of: "^[a-z0-9-]{1,40}$", options: .regularExpression) != nil, UUID(uuidString: epoch)?.uuidString == epoch,
              epoch != tor.epoch, providerGeneration == tor.providerGeneration, graphRevision > 0,
              digest(rootAuditTokenSHA256), rootAuditTokenSHA256 != tor.rootAuditTokenSHA256,
              digest(processAuditTokenSHA256), processAuditTokenSHA256 != rootAuditTokenSHA256,
              processAuditTokenSHA256 != tor.rootAuditTokenSHA256, digest(runtimeSHA256), runtimeSHA256 == BundledNymSupply.runtimeSHA256,
              pid > 1, pidVersion > 0, port >= 1024, socketGeneration > 0 else { throw ProtectionLeaseFailure.bindingMismatch }
    }
}

struct TorNymGraphReference: Codable {
    let schema: String, pairingID: String, publicationID: String
    let lookupNonce: String, lookupQuestionSHA256: String, listener: TorNymListenerRecord

    static func hash(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }
}

@objc private protocol TorNymListenerLookupControl {
    func lookupNymTorListener(_ request: Data, withReply reply: @escaping (Data?, String?) -> Void)
}

/// This read-only lease authenticates and follows a listener observation. Only a separate
/// combined graph ACK can release a backend. Plain socket addresses cannot construct a lease.
@MainActor final class TorNymListenerLease {
    private struct Question: Encodable {
        let schema = "P05_NYM_TOR_LOOKUP_1"
        let pairingID: String, nonce: String, runID: String, epoch: String, providerGeneration: String, rootAuditTokenSHA256: String
    }
    private struct Reply: Decodable {
        let schema: String, pairingID: String, nonce: String, questionSHA256: String, publicationID: String, providerSHA256: String
        let listener: TorNymListenerRecord
    }
    private let root: RoutedRootPreparation
    private let pairingID: String
    private let providerPin: String
    private let ipcLost = OSAllocatedUnfairLock(initialState: false)
    private let connection: NSXPCConnection
    private var proxy: TorNymListenerLookupControl?
    private var observation: TorNymGraphReference?
    private var expires = ContinuousClock.now
    private var refresh: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var pending: (UUID, CheckedContinuation<Data, Error>)?
    private var onLoss: (@MainActor () -> Void)?
    private var closed = false

    private init(root: RoutedRootPreparation, pairingID: UUID, providerPin: String, onLoss: @escaping @MainActor () -> Void) {
        self.root = root; self.pairingID = pairingID.uuidString; self.providerPin = providerPin; self.onLoss = onLoss
        connection = NSXPCConnection(machServiceName: root.configuration.providerService, options: .privileged)
        connection.setCodeSigningRequirement(root.configuration.providerRequirement)
        connection.remoteObjectInterface = NSXPCInterface(with: TorNymListenerLookupControl.self)
    }

    static func open(pairingID: UUID, root: RoutedRootPreparation, onLoss: @escaping @MainActor () -> Void) async throws -> TorNymListenerLease {
        try root.requireValidPreparation()
        guard root.configuration.mode == .tor, let receipt = root.receipt, receipt.mode == .tor,
              let providerPin = Bundle.main.object(forInfoDictionaryKey: "YNXRouteFilterProviderSHA256") as? String,
              providerPin.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              receipt.rootAuditTokenSHA256 == TorNymGraphReference.hash(try RoutedOwnAuditToken.copy()) else {
            throw ProtectionLeaseFailure.bindingMismatch
        }
        let lease = TorNymListenerLease(root: root, pairingID: pairingID, providerPin: providerPin, onLoss: onLoss)
        let ipcLost = lease.ipcLost
        let lost: @Sendable () -> Void = { [weak lease] in
            // Publish the XPC loss before the main actor schedules teardown.
            ipcLost.withLock { $0 = true }
            Task { @MainActor in lease?.close(notify: true) }
        }
        lease.connection.interruptionHandler = lost; lease.connection.invalidationHandler = lost
        do {
            guard let remote = lease.connection.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? TorNymListenerLookupControl
            else { throw ProtectionLeaseFailure.transportLost }
            lease.proxy = remote
            lease.connection.resume()
            try await lease.read()
            try Task.checkCancellation()
            lease.refresh = Task { @MainActor [weak lease] in
                do {
                    while !Task.isCancelled {
                        try await Task.sleep(for: .milliseconds(150))
                        guard let lease else { return }
                        _ = try lease.current()
                        try await lease.read()
                    }
                } catch { lease?.close(notify: true) }
            }
            return lease
        } catch { lease.close(notify: false); throw error }
    }

    func current() throws -> TorNymGraphReference {
        do {
            try root.requireValidPreparation()
            guard !closed, !ipcLost.withLock({ $0 }), let observation, ContinuousClock.now < expires else { throw ProtectionLeaseFailure.heartbeatExpired }
            return observation
        } catch { close(notify: true); throw error }
    }

    private func read() async throws {
        try root.requireValidPreparation()
        guard !closed, !ipcLost.withLock({ $0 }), pending == nil, let receipt = root.receipt, let proxy else { throw ProtectionLeaseFailure.closed }
        let nonce = UUID(), sent = ContinuousClock.now
        let q = Question(pairingID: pairingID, nonce: nonce.uuidString, runID: receipt.runID, epoch: receipt.epoch,
                         providerGeneration: receipt.providerGeneration, rootAuditTokenSHA256: receipt.rootAuditTokenSHA256)
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        let question = try encoder.encode(q)
        let data: Data = try await withCheckedThrowingContinuation { continuation in
            pending = (nonce, continuation)
            timer = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                self?.finish(nonce, .failure(ProtectionLeaseFailure.replyTimeout))
            }
            let ipcLost = self.ipcLost
            proxy.lookupNymTorListener(question) { [weak self] bytes, error in
                let accepted = error == nil && (1...8192).contains(bytes?.count ?? 0)
                if !accepted { ipcLost.withLock { $0 = true } }
                Task { @MainActor in
                    if accepted, let bytes { self?.finish(nonce, .success(bytes)) }
                    else { self?.finish(nonce, .failure(ProtectionLeaseFailure.providerBlocked)) }
                }
            }
        }
        try root.requireValidPreparation()
        let reference = try Self.validate(data, question: question, request: q, tor: receipt, providerPin: providerPin)
        let now = ContinuousClock.now
        guard !closed, !ipcLost.withLock({ $0 }), now < sent.advanced(by: .milliseconds(450)) else { throw ProtectionLeaseFailure.staleReply }
        if let original = observation {
            guard now < expires, original.publicationID == reference.publicationID,
                  original.listener == reference.listener else { throw ProtectionLeaseFailure.bindingMismatch }
        }
        observation = reference
        expires = sent.advanced(by: .milliseconds(450))
    }

    private static func validate(_ data: Data, question: Data, request: Question, tor: RootDenyReceipt, providerPin: String) throws -> TorNymGraphReference {
        guard (1...8192).contains(data.count), let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["schema", "pairingID", "nonce", "questionSHA256", "publicationID", "providerSHA256", "listener"],
              let listener = object["listener"] as? [String: Any], Set(listener.keys) == ["runID", "epoch", "providerGeneration",
                "graphRevision", "rootAuditTokenSHA256", "processAuditTokenSHA256", "runtimeSHA256", "pid", "pidVersion", "port", "socketGeneration"] else {
            throw ProtectionLeaseFailure.malformedReply
        }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        guard reply.providerSHA256 == providerPin, reply.schema == "P05_NYM_TOR_LOOKUP_REPLY_1", reply.pairingID == request.pairingID,
              reply.nonce == request.nonce, reply.questionSHA256 == TorNymGraphReference.hash(question),
              UUID(uuidString: reply.publicationID)?.uuidString == reply.publicationID else {
            throw ProtectionLeaseFailure.bindingMismatch
        }
        try reply.listener.validate(tor: tor)
        return .init(schema: "P05_NYM_TOR_GRAPH_1", pairingID: reply.pairingID, publicationID: reply.publicationID,
                     lookupNonce: reply.nonce, lookupQuestionSHA256: reply.questionSHA256, listener: reply.listener)
    }

    private func finish(_ nonce: UUID, _ result: Result<Data, Error>) {
        guard let (current, continuation) = pending, current == nonce else { return }
        pending = nil; timer?.cancel(); timer = nil
        continuation.resume(with: result)
    }

    func close(notify: Bool) {
        guard !closed else { return }
        closed = true; ipcLost.withLock { $0 = true }
        let callback = onLoss; onLoss = nil
        observation = nil; refresh?.cancel(); refresh = nil
        if let (nonce, _) = pending { finish(nonce, .failure(ProtectionLeaseFailure.closed)) }
        connection.invalidate(); proxy = nil
        if notify { callback?() }
    }
}

enum TorTransportUpstream {
    case bridgePeers
    case protectedNym(TorNymListenerLease)

    @MainActor func reference() throws -> TorNymGraphReference? {
        switch self {
        case .bridgePeers: return nil
        case .protectedNym(let lease): return try lease.current()
        }
    }

    @MainActor func bind(to environment: inout [String: String]) throws {
        guard environment["TOR_PT_PROXY"] == nil else { throw TorTransportFailure.unsafeState }
        if let upstream = try reference() {
            environment["TOR_PT_PROXY"] = "socks5://127.0.0.1:\(upstream.listener.port)"
        }
    }

    @MainActor func requireApproval(_ acknowledgement: BackendGraphAcknowledgement, for review: Data) throws {
        guard let current = try reference() else {
            guard acknowledgement.nymTorApproval == nil else { throw TorTransportFailure.protectionUnavailable }
            return
        }
        // The ordinary graph ACK deliberately has no combined authority, even if the
        // PT reported PROXY DONE. Bind the signed channel's explicit approval to this
        // precise listener publication and the canonical bytes of this graph revision.
        guard let approval = acknowledgement.nymTorApproval, approval.schema == "P05_NYM_TOR_GRAPH_ACK_1",
              approval.pairingID == current.pairingID, approval.publicationID == current.publicationID,
              approval.reviewSHA256 == TorNymGraphReference.hash(review) else { throw TorTransportFailure.protectionUnavailable }
    }
    @MainActor func close() {
        if case .protectedNym(let lease) = self { lease.close(notify: false) }
    }
}

/// Official PT startup protocol only. A listener/partial CMETHOD is never a Tor circuit-ready signal.
struct TorTransportProtocolParser {
    private enum Phase { case version, proxy, method, done, complete, failed }
    private var phase: Phase = .version
    private var pending = Data()
    private var total = 0
    private var endpointPort: UInt16?
    private(set) var completionMarkerSHA256: String?
    private let requiresProxyAcknowledgement: Bool

    init(requiresProxyAcknowledgement: Bool = false) {
        self.requiresProxyAcknowledgement = requiresProxyAcknowledgement
    }

    mutating func consume(_ bytes: Data) throws {
        guard phase != .failed else { throw TorTransportFailure.protocolRejected }
        total += bytes.count
        guard total <= 1_048_576, pending.count + bytes.count <= 65_536 else { phase = .failed; throw TorTransportFailure.outputLimit }
        pending.append(bytes)
        while let end = pending.firstIndex(of: 10) {
            var line = Data(pending[..<end]); pending.removeSubrange(...end)
            if line.last == 13 { line.removeLast() }
            guard line.count <= 4096, line.allSatisfy({ (32...126).contains($0) }) else { phase = .failed; throw TorTransportFailure.protocolRejected }
            let text = String(decoding: line, as: UTF8.self)
            if text.hasPrefix("LOG ") || text.hasPrefix("STATUS ") { continue }
            let fields = text.split(separator: " ", omittingEmptySubsequences: false)
            switch phase {
            case .version:
                guard text == "VERSION 1" else { phase = .failed; throw TorTransportFailure.protocolRejected }
                phase = requiresProxyAcknowledgement ? .proxy : .method
            case .proxy:
                guard text == "PROXY DONE" else { phase = .failed; throw TorTransportFailure.protocolRejected }
                phase = .method
            case .method:
                guard fields.count == 4, fields[0] == "CMETHOD", fields[1] == "obfs4", fields[2] == "socks5", fields[3].hasPrefix("127.0.0.1:"),
                      fields[3].dropFirst("127.0.0.1:".count).allSatisfy({ $0.isASCII && $0.isNumber }),
                      let port = UInt16(fields[3].dropFirst("127.0.0.1:".count)), port > 0 else { phase = .failed; throw TorTransportFailure.protocolRejected }
                endpointPort = port; phase = .done
            case .done:
                guard text == "CMETHODS DONE" else { phase = .failed; endpointPort = nil; throw TorTransportFailure.protocolRejected }
                // Exact complete raw line, excluding LF and its optional single preceding CR.
                completionMarkerSHA256 = SHA256.hash(data: line).map { String(format: "%02x", $0) }.joined()
                phase = .complete
            case .complete, .failed:
                phase = .failed; endpointPort = nil; throw TorTransportFailure.protocolRejected
            }
        }
        guard pending.count <= 4096 else { phase = .failed; endpointPort = nil; throw TorTransportFailure.outputLimit }
    }
    var completedPort: UInt16? { phase == .complete && pending.isEmpty ? endpointPort : nil }
}

/// Exact numeric entry peers for the trusted protection owner, never a hostname/DNS approximation.
struct TorBridgeEntryPeer: Equatable, Hashable {
    let address: String
    let port: UInt16
    static func parse(_ lines: [String]) throws -> [Self] {
        guard !lines.isEmpty, lines.count <= 32 else { throw TorTransportFailure.invalidBridgePeer }
        var seen = Set<Self>(), result: [Self] = []
        for line in lines {
            guard line.utf8.count <= 4096, line.unicodeScalars.allSatisfy({ (32...126).contains($0.value) }) else { throw TorTransportFailure.invalidBridgePeer }
            let fields = line.split(separator: " ", omittingEmptySubsequences: true)
            guard fields.count >= 4, fields[0] == "obfs4" else { throw TorTransportFailure.invalidBridgePeer }
            let identity = fields[2]
            let fingerprint = identity.hasPrefix("$") ? identity.dropFirst() : identity
            guard fingerprint.count == 40, fingerprint.allSatisfy({ $0.isHexDigit }) else {
                throw TorTransportFailure.invalidBridgePeer
            }
            let endpoint = String(fields[1]), host: String, portText: String
            if endpoint.hasPrefix("["), let end = endpoint.firstIndex(of: "]"), endpoint.index(after: end) < endpoint.endIndex, endpoint[endpoint.index(after: end)] == ":" {
                host = String(endpoint[endpoint.index(after: endpoint.startIndex)..<end]); portText = String(endpoint[endpoint.index(end, offsetBy: 2)...])
            } else {
                let parts = endpoint.split(separator: ":", omittingEmptySubsequences: false)
                guard parts.count == 2 else { throw TorTransportFailure.invalidBridgePeer }
                host = String(parts[0]); portText = String(parts[1])
            }
            guard !portText.isEmpty, portText.allSatisfy({ $0.isASCII && $0.isNumber }), let port = UInt16(portText), port > 0 else { throw TorTransportFailure.invalidBridgePeer }
            var ipv4 = in_addr(), ipv6 = in6_addr(), normalized = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            if inet_pton(AF_INET, host, &ipv4) == 1 { guard inet_ntop(AF_INET, &ipv4, &normalized, socklen_t(normalized.count)) != nil else { throw TorTransportFailure.invalidBridgePeer } }
            else if inet_pton(AF_INET6, host, &ipv6) == 1 { guard inet_ntop(AF_INET6, &ipv6, &normalized, socklen_t(normalized.count)) != nil else { throw TorTransportFailure.invalidBridgePeer } }
            else { throw TorTransportFailure.invalidBridgePeer }
            let peer = Self(address: String(decoding: normalized.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self), port: port)
            if seen.insert(peer).inserted { result.append(peer) }
        }
        return result
    }
}

/// Native owns this PT separately from Arti. Protocol availability is never Tor route readiness.
/// The security gate owns the real suspended process and enforces the Root/epoch/graph ACK.
@MainActor final class TorExternalTransport {
    // Match fixed tor-ptmgr0.47.0 ipc.rs PT_START_TIMEOUT. This bounds only the
    // PT VERSION/CMETHOD/CMETHODS DONE handshake, not bridge/circuit bootstrap.
    static let protocolStartupTimeout: Duration = .seconds(30)
    enum State: Equatable { case stopped, suspended, starting, protocolAvailable(UInt16), stopping, failed }
    enum CleanupStatus { case notStarted, reaped, unconfirmed }
    private(set) var state: State = .stopped
    private(set) var cleanupStatus: CleanupStatus = .notStarted
    private(set) var entryPeers: [TorBridgeEntryPeer] = []
    private(set) var outputDiscardAcknowledgement: BackendOutputDiscardAcknowledgement?
    private var bootstrapMarkerSHA256: String?
    private var gate: OwnedBackendStartGate?
    private var identity: PreparedBackendIdentity?
    private var sourceBridge: (configuration: ArtiProcessAdapter.BridgeConfiguration, upstream: TorTransportUpstream)?
    private var generation = UUID()
    private var ownershipFD: Int32 = -1
    private var freshControlLease: (@MainActor () throws -> ProtectionLeaseView)?

    /// Must follow actual Root deny preparation. Returns this independently suspended incarnation
    /// for the parent's complete initial backend graph; it never registers Arti implicitly.
    func prepare(backend: BundledTorBackend.PreparedBackend, upstream: TorTransportUpstream, preparation: RoutedRootPreparation,
                 helperExecutable: URL, helperSHA256: String, codeRequirement: String,
                 onGateCreated: @MainActor (OwnedBackendStartGate) -> Void) async throws -> PreparedBackendIdentity {
        try Task.checkCancellation()
        guard gate == nil, state == .stopped else { throw TorTransportFailure.alreadyRunning }
        guard preparation.receipt != nil else { throw TorTransportFailure.protectionUnavailable }
        try backend.bridge.validateExecutable()
        let peers = try TorBridgeEntryPeer.parse(backend.bridge.lines)
        let directory = try privateTransportDirectory(backend.directory)
        // PT state persists; the gate requires a new per-launch private spool/control directory.
        let gateDirectory = directory.appendingPathComponent("gate-" + UUID().uuidString.lowercased(), isDirectory: true)
        let owned: OwnedBackendStartGate
        do { owned = try OwnedBackendStartGate(helperExecutable: helperExecutable, helperSHA256: helperSHA256, preparation: preparation, directory: gateDirectory) }
        catch { releaseOwnership(); state = .failed; throw error }
        gate = owned; generation = UUID(); let expected = generation
        // Parent tracks the exact gate before any helper/child launch, so synchronous Native
        // content/lease invalidation can close preparation and then stop every owned backend.
        onGateCreated(owned)
        do {
            cleanupStatus = .unconfirmed
            var environment = Self.environment(directory: directory)
            try upstream.bind(to: &environment)
            let specification = BackendStartSpecification(executable: backend.bridge.transport, executableSHA256: backend.bridge.transportSHA256,
                codeRequirement: codeRequirement, arguments: [], environment: environment, keepStandardInputOpen: true, output: .standardOutput, outputPolicy: .discardAfterBootstrap)
            let prepared = try await owned.prepare(specification: specification)
            guard generation == expected, gate === owned else { throw TorTransportFailure.processExited }
            identity = prepared; sourceBridge = (backend.bridge, upstream); entryPeers = peers; state = .suspended
            return prepared
        } catch {
            if gate === owned { await stop(); if gate == nil && state == .stopped { state = .failed } }
            else { await owned.stop() }
            throw error
        }
    }

    /// Parent must first enroll the complete Arti+Lyrebird graph in blocked state. The typed
    /// ACK is checked by the gate against this PT's actual audit token before it can resume.
    /// The returned configuration still needs a second graph ACK before Arti may resume.
    func resume(after acknowledgement: BackendGraphAcknowledgement, review: Data, lease: @escaping @MainActor () throws -> ProtectionLeaseView) async throws -> ArtiProcessAdapter.BridgeConfiguration {
        guard state == .suspended, let gate, identity != nil, let sourceBridge else { throw TorTransportFailure.protectionUnavailable }
        let expected = generation
        do {
            // A snapshot has no deadline. Fetch through the parent's live client at actual use.
            try sourceBridge.upstream.requireApproval(acknowledgement, for: review)
            let upstreamPort = try sourceBridge.upstream.reference()?.listener.port
            try await gate.resume(after: acknowledgement, lease: try lease())
            try Task.checkCancellation()
            guard generation == expected, self.gate === gate, state == .suspended else { throw TorTransportFailure.processExited }
            let checkedLease: @MainActor () throws -> ProtectionLeaseView = {
                _ = try sourceBridge.upstream.reference()
                return try lease()
            }
            freshControlLease = checkedLease
            state = .starting
            var parser = TorTransportProtocolParser(requiresProxyAcknowledgement: upstreamPort != nil)
            let output = gate.backendOutput
            let descriptor = output.fileDescriptor
            let flags = fcntl(descriptor, F_GETFL)
            guard flags >= 0, fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) == 0 else { throw TorTransportFailure.protocolRejected }
            let deadline = ContinuousClock.now.advanced(by: Self.protocolStartupTimeout)
            while ContinuousClock.now < deadline {
                try Task.checkCancellation()
                guard generation == expected else { throw TorTransportFailure.processExited }
                guard try checkedLease().phase == .blocked else { throw TorTransportFailure.protectionUnavailable }
                if try await gate.poll() != nil { throw TorTransportFailure.processExited }
                // poll() suspends; stop can invalidate and close output in the meantime.
                try Task.checkCancellation()
                guard generation == expected, self.gate === gate, state == .starting else { throw TorTransportFailure.processExited }
                guard try checkedLease().phase == .blocked else { throw TorTransportFailure.protectionUnavailable }
                var buffer = [UInt8](repeating: 0, count: 4096)
                let count = read(descriptor, &buffer, buffer.count)
                if count > 0 { try parser.consume(Data(buffer.prefix(count))) }
                else if count < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR { throw TorTransportFailure.protocolRejected }
                if let port = parser.completedPort, let marker = parser.completionMarkerSHA256 {
                    guard port != upstreamPort else { throw TorTransportFailure.protocolRejected }
                    bootstrapMarkerSHA256 = marker
                    state = .protocolAvailable(port)
                    var external = sourceBridge.configuration; external.externalProxyPort = port
                    return external
                }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw TorTransportFailure.startupTimedOut
        } catch {
            if generation == expected { await stop(); if self.gate == nil && state == .stopped { state = .failed } }
            else { await gate.stop() }
            throw error
        }
    }

    /// Full official PT protocol has completed. The final graph ACK must still be BLOCKED;
    /// only the helper's actual marker-bound ACK makes the long-lived output policy usable.
    func discardOutput(after acknowledgement: BackendGraphAcknowledgement, review: Data,
                       lease: @MainActor () throws -> ProtectionLeaseView) async throws {
        guard case .protocolAvailable = state, let gate, let identity, let sourceBridge,
              let marker = bootstrapMarkerSHA256, outputDiscardAcknowledgement == nil else { throw TorTransportFailure.protectionUnavailable }
        let expected = generation
        do {
            try sourceBridge.upstream.requireApproval(acknowledgement, for: review)
            let receipt = try await gate.discardOutput(afterBootstrapMarkerSHA256: marker, acknowledgement: acknowledgement, lease: try lease())
            guard generation == expected, self.gate === gate, receipt.pid == identity.pid,
                  receipt.markerSHA256 == marker else { throw TorTransportFailure.processExited }
            outputDiscardAcknowledgement = receipt
            // Gate closed backendOutput after its real ACK. No later read of that FD occurs.
        } catch { if generation == expected { await stop() }; throw error }
    }

    func stop() async {
        generation = UUID(); state = .stopping
        sourceBridge?.upstream.close()
        freshControlLease = nil // Withdraw the old callback before the first suspension.
        let stopping = gate
        if let stopping { await stopping.stop() }
        // A second stop waiter may resume after a newly prepared generation; never clear it.
        guard gate === stopping else { return }
        freshControlLease = nil
        if let stopping {
            let exit = try? await stopping.poll()
            guard gate === stopping else { return }
            guard stopping.cleanupConfirmed, stopping.confirmedNeverStarted ||
                  (exit?.childReaped == true && exit?.pid == stopping.cleanupChildPID) else {
                // Helper disappearance/stop return alone cannot prove the vendor child was reaped.
                // A child receipt alone also does not prove capture/control pipes are closed.
                // Preserve the original gate and profile lease; no replacement is allowed.
                cleanupStatus = .unconfirmed; state = .failed; return
            }
            // No-child closure is not a child-reaping receipt.
            cleanupStatus = stopping.confirmedNeverStarted ? .notStarted : .reaped
        }
        gate = nil; identity = nil; sourceBridge = nil; entryPeers = []; freshControlLease = nil
        bootstrapMarkerSHA256 = nil; outputDiscardAcknowledgement = nil; releaseOwnership(); state = .stopped
    }

    /// Consume only a final receipt already received for the current owned PT.
    /// During startup no liveness subscriber is attached yet. A later path/power
    /// callback must not replace this known terminal with a network diagnosis.
    /// This performs no wait or process probe and grants no cleanup/readiness.
    func requireNoObservedExit() throws {
        guard let gate, let exit = gate.observedExit else { return }
        guard exit.childReaped, exit.pid > 0, exit.pid == gate.cleanupChildPID,
              identity == nil || identity?.pid == exit.pid else { throw TorTransportFailure.protocolRejected }
        switch (exit.code, exit.signal) {
        case (let code?, nil) where (0...255).contains(code): break
        case (nil, let signal?) where (1...127).contains(signal): break
        default: throw TorTransportFailure.protocolRejected
        }
        throw TorTransportFailure.processExited
    }

    func observeLivenessLoss(_ observer: @escaping @MainActor (OwnedBackendLivenessLoss) -> Void) throws {
        guard case .protocolAvailable = state, let gate else { throw TorTransportFailure.processExited }
        gate.observeLivenessLoss(observer)
    }

    /// The protection owner also fences lease/path loss; this observes this original PT's waitpid.
    func poll(onFailure: @MainActor (Error) -> Void) async throws -> State {
        guard let gate else { return state }
        let expected = generation
        do {
            if state != .suspended, let freshControlLease { _ = try freshControlLease() }
            if try await gate.poll() != nil { throw TorTransportFailure.processExited }
            // An old STATUS waiter must not report a replacement generation's
            // protocolAvailable state, nor reuse a lease that expired during await.
            guard generation == expected, self.gate === gate else { throw TorTransportFailure.processExited }
            if state != .suspended, let freshControlLease { _ = try freshControlLease() }
            return state
        } catch {
            // Tell the exact current route owner before waiting for process cleanup.
            // The callback only fences synchronously; it must not join this poll.
            if generation == expected, self.gate === gate { onFailure(error) }
            if self.gate === gate { await stop(); if self.gate == nil && state == .stopped { state = .failed } }
            else { await gate.stop() }
            throw error
        }
    }

    static func environment(directory: URL) -> [String: String] {
        ["PATH": "/usr/bin:/bin", "TOR_PT_MANAGED_TRANSPORT_VER": "1",
         "TOR_PT_STATE_LOCATION": directory.path, "TOR_PT_CLIENT_TRANSPORTS": "obfs4", "TOR_PT_EXIT_ON_STDIN_CLOSE": "1"]
    }

    private func privateTransportDirectory(_ profile: URL) throws -> URL {
        guard profile.isFileURL else { throw TorTransportFailure.unsafeState }
        let root = open(profile.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard root >= 0 else { throw TorTransportFailure.unsafeState }
        defer { close(root) }
        var info = stat()
        guard fstat(root, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o7777 == 0o700 else { throw TorTransportFailure.unsafeState }
        if mkdirat(root, "lyrebird-external", 0o700) != 0 && errno != EEXIST { throw TorTransportFailure.unsafeState }
        let directory = openat(root, "lyrebird-external", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard directory >= 0 else { throw TorTransportFailure.unsafeState }
        defer { close(directory) }
        guard fstat(directory, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o7777 == 0o700 else { throw TorTransportFailure.unsafeState }
        let descriptor = openat(directory, ".ynx-pt-owner.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw TorTransportFailure.unsafeState }
        guard fstat(descriptor, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
              info.st_mode & 0o077 == 0, flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { close(descriptor); throw TorTransportFailure.alreadyRunning }
        ownershipFD = descriptor
        return profile.appendingPathComponent("lyrebird-external", isDirectory: true)
    }
    private func releaseOwnership() {
        if ownershipFD >= 0 { _ = flock(ownershipFD, LOCK_UN); close(ownershipFD); ownershipFD = -1 }
    }
}
