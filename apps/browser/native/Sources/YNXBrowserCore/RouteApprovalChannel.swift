import Foundation
import CryptoKit

// Release-owner channel, separate from filter observation and Root/lease control.
// No approval keys, peer selectors or trust roots are read from request data,
// defaults, Info.plist, filesystem sidecars, environment or QA flags.
private struct ReviewedApprover {
    let team: String
    let identifier: String
    let codeHash: String
    let publicKey: Data

    // The original release owner must review and supply the exact peer and
    // independent approval public key together. No fallback or sample key.
    private static let reviewed: [ReviewedApprover] = []
    static func select(team: String) throws -> Self {
        #if YNX_PRIVACY_ACCEPTANCE
        throw RoutedQualificationFailure.qualificationIssuerNotSupplied
        #else
        let matches = reviewed.filter { $0.team == team }
        guard matches.count == 1, let peer = matches.first,
              peer.identifier.wholeMatch(of: #/^[A-Za-z0-9.-]{1,128}$/#) != nil,
              peer.codeHash.wholeMatch(of: #/^[a-f0-9]{40}$/#) != nil,
              peer.publicKey.count == 32 else { throw RoutedQualificationFailure.qualificationIssuerNotSupplied }
        return peer
        #endif
    }
}

// Measurement never sends a production review selector. The same reviewed peer
// is authenticated, but its wire schema, signature domain and result are distinct.
@objc private protocol YNXRouteMeasurementRPC {
    func proposeNymStage(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
    func nymProposalStatus(_ digest: Data, withReply reply: @escaping (Data?) -> Void)
    func reviewNetworkMeasurement(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
    func reviewMeasurementSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
}

struct RouteMeasurementQuestion: Encodable, Sendable {
    var schema = "P05_MEASUREMENT_REVIEW_1"
    let binding: NormalArtifactBinding
    let audit, providerGeneration, captureID, captureEpoch: String
    let runID, epoch: String
    let sequence: UInt64 = 1
    let challenge: String
    let previousGrant: String? = nil
    let scopeSHA256: String

    static func make(installation: RoutedQualificationInstallation,
                     observation: RoutedNormalArtifactObservation, root: RootDenyReceipt,
                     scopeSHA256: String, token: Data) throws -> Self {
        let mode: RoutedIsolationMode = installation.mode == .tor ? .tor : .nym
        let canonicalUUID: (String) -> Bool = { UUID(uuidString: $0)?.uuidString == $0 }
        guard scopeSHA256.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil,
              observation.schema == "P05_NORMAL_ARTIFACT_OBSERVATION_V1",
              observation.state == "observed", observation.originalApprovalState == "not-supplied",
              observation.sequence >= 2, (1...5000).contains(observation.remainingMilliseconds),
              canonicalUUID(observation.captureID), canonicalUUID(observation.captureEpoch),
              canonicalUUID(observation.providerGeneration),
              observation.browserSHA256 == installation.browserSHA256,
              root.schema == "P05_ROOT_DENY_ACK_V1", root.mode == mode, root.requestSequence == 1,
              UUID(uuidString: root.runID)?.uuidString.lowercased() == root.runID, canonicalUUID(root.epoch),
              canonicalUUID(root.requestNonce),
              root.providerGeneration == observation.providerGeneration,
              root.rootAuditTokenSHA256 == observation.ownerAuditTokenSHA256,
              token.count == 32, ProtectionLease.hash(token) == root.rootAuditTokenSHA256
        else { throw RoutedMeasurementFailure.invalidBinding }
        let binding = NormalArtifactBinding(mode: mode, team: installation.team, bundleID: installation.bundleID,
            browserSHA256: installation.browserSHA256, browserCodeHash: installation.browserCodeHash,
            helperSHA256: installation.helperSHA256, providerSHA256: observation.providerSHA256, osBuild: installation.osBuild)
        try binding.validate()
        return .init(binding: binding, audit: observation.ownerAuditTokenSHA256,
            providerGeneration: observation.providerGeneration, captureID: observation.captureID,
            captureEpoch: observation.captureEpoch, runID: root.runID, epoch: root.epoch,
            challenge: UUID().uuidString, scopeSHA256: scopeSHA256)
    }
}

enum RoutedMeasurementFailure: String, Error {
    case alreadyAttempted, invalidScope, invalidBinding, invalidLease, cleanupUnknown
}

struct RouteMeasurementLease: Codable, Sendable {
    let schema, questionDigest, scopeSHA256, grantID, deviceBinding, purpose: String
    let remainingMilliseconds: UInt32
    func check(question: Data, scope: String) throws {
        guard schema == "P05_MEASUREMENT_LEASE_1", questionDigest == ProtectionLease.hash(question),
              scopeSHA256 == scope, scope.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil, purpose == "observe-deny-only",
              UUID(uuidString: grantID)?.uuidString == grantID,
              deviceBinding.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil,
              (1...750).contains(remainingMilliseconds) else { throw RoutedMeasurementFailure.invalidLease }
    }
}

struct RouteMeasurementReceipt: Sendable {
    let questionSHA256, scopeSHA256, envelopeSHA256, payloadSHA256, signatureSHA256: String
    let remainingMilliseconds: UInt32
    let sentUnixMilliseconds, receivedUnixMilliseconds: Int64
    let sentUptimeNanoseconds, receivedUptimeNanoseconds: UInt64
    let deadline: ContinuousClock.Instant
}

enum RouteMeasurementEnvelopeVerifier {
    static func verify(_ data: Data, question: Data, scope: String, publicKey: Data,
                       sent: ContinuousClock.Instant, now: ContinuousClock.Instant,
                       sentUnixMilliseconds: Int64, receivedUnixMilliseconds: Int64,
                       sentUptimeNanoseconds: UInt64, receivedUptimeNanoseconds: UInt64) throws -> RouteMeasurementReceipt {
        let envelope = try NormalCaptureWire.decode(RouteApprovalEnvelope.self, data)
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: publicKey)
        guard key.isValidSignature(envelope.signature, for: Data("YNX/P05/measurement-lease/v1\0".utf8) + envelope.payload)
        else { throw RoutedQualificationFailure.invalidSignature }
        let lease = try NormalCaptureWire.decode(RouteMeasurementLease.self, envelope.payload)
        try lease.check(question: question, scope: scope)
        // Use the earlier client send time, not receipt time: transport and peer
        // verification can only shorten the service's <=750ms original lifetime.
        let deadline = sent.advanced(by: .milliseconds(lease.remainingMilliseconds))
        guard now >= sent, now < deadline, now < sent.advanced(by: .milliseconds(750))
        else { throw RoutedQualificationFailure.expired }
        return .init(questionSHA256: ProtectionLease.hash(question), scopeSHA256: scope,
            envelopeSHA256: ProtectionLease.hash(data), payloadSHA256: ProtectionLease.hash(envelope.payload),
            signatureSHA256: ProtectionLease.hash(envelope.signature), remainingMilliseconds: lease.remainingMilliseconds,
            sentUnixMilliseconds: sentUnixMilliseconds, receivedUnixMilliseconds: receivedUnixMilliseconds,
            sentUptimeNanoseconds: sentUptimeNanoseconds, receivedUptimeNanoseconds: receivedUptimeNanoseconds,
            deadline: deadline)
    }
}

@MainActor final class RouteMeasurementChannel {
    private let peer: ReviewedApprover
    private let owner: ApprovalConnection
    private var proxy: YNXRouteMeasurementRPC?
    private var pending: CheckedContinuation<Data, Error>?
    private var timeout: Task<Void, Never>?
    private var used = false
    private var maxReplySize = 8192
    private(set) var responseSHA256: String?
    private var invalidated: (@MainActor () -> Void)?
    var isOpen: Bool { used && !owner.closed && proxy != nil }
    func onLost(_ callback: @escaping @MainActor () -> Void) throws {
        guard isOpen, invalidated == nil else { throw RoutedQualificationFailure.revoked }
        invalidated = callback
    }
    init(team: String) throws {
        peer = try ReviewedApprover.select(team: team)
        let connection = NSXPCConnection(machServiceName: team + "." + peer.identifier, options: .privileged)
        let rule = RoutedIsolationConfiguration.requirement(team: team, identifier: peer.identifier)
        connection.setCodeSigningRequirement("(" + rule + ") and cdhash H\"" + peer.codeHash + "\"")
        connection.remoteObjectInterface = NSXPCInterface(with: YNXRouteMeasurementRPC.self)
        owner = ApprovalConnection(connection)
    }
    func review(installation: RoutedQualificationInstallation, observation: RoutedNormalArtifactObservation,
                root: RootDenyReceipt, scopeSHA256: String) async throws -> RouteMeasurementReceipt {
        let reply = try await request(installation:installation,observation:observation,
                                      root:root,scopeSHA256:scopeSHA256,network:false)
        let receipt = try RouteMeasurementEnvelopeVerifier.verify(reply.data, question: reply.bytes, scope: scopeSHA256,
            publicKey: peer.publicKey, sent: reply.sent, now: .now, sentUnixMilliseconds: reply.unix,
            receivedUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), sentUptimeNanoseconds: reply.uptime,
            receivedUptimeNanoseconds: DispatchTime.now().uptimeNanoseconds)
        guard !owner.closed, ContinuousClock.now < receipt.deadline else { throw RoutedQualificationFailure.expired }
        return receipt
    }

    func network(installation: RoutedQualificationInstallation, observation: RoutedNormalArtifactObservation,
                 root: RootDenyReceipt, scopeSHA256: String) async throws -> NetworkMeasurementBinding {
        let reply = try await request(installation:installation,observation:observation,
                                      root:root,scopeSHA256:scopeSHA256,network:true)
        guard isOpen else { throw RoutedQualificationFailure.revoked }
        let binding = try NetworkMeasurementBinding.verify(reply.data,question:reply.bytes,scope:scopeSHA256,
            publicKey:peer.publicKey,sent:reply.sent)
        guard binding.scope.mode == root.mode.rawValue else { throw RoutedMeasurementFailure.invalidBinding }
        return binding
    }

    private func request(installation: RoutedQualificationInstallation, observation: RoutedNormalArtifactObservation,
                         root: RootDenyReceipt, scopeSHA256: String, network: Bool) async throws ->
        (bytes:Data,data:Data,sent:ContinuousClock.Instant,unix:Int64,uptime:UInt64) {
        try Task.checkCancellation()
        guard !used, !owner.closed, pending == nil, installation.team == peer.team
        else { throw RoutedMeasurementFailure.alreadyAttempted }
        used = true
        let token = try RoutedOwnAuditToken.copy()
        var question = try RouteMeasurementQuestion.make(installation: installation, observation: observation,
            root: root, scopeSHA256: scopeSHA256, token: token)
        if network {
            // Nested, separately signed network scope and lease. No change
            // to the ordinary approval or deny-only wire limits.
            question.schema = "P05_MEASUREMENT_NETWORK_REVIEW_1"
            maxReplySize = 32768
        }
        let bytes = try NormalCaptureWire.encode(question)
        let owner = self.owner
        let lost: @Sendable () -> Void = { [weak self, weak owner] in
            owner?.stop()
            Task { @MainActor in self?.close() }
        }
        owner.connection.interruptionHandler = lost; owner.connection.invalidationHandler = lost
        guard let remote = owner.connection.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? YNXRouteMeasurementRPC
        else { close(); throw RouteApprovalRejection.unavailable }
        proxy = remote; owner.connection.resume()
        let sent = ContinuousClock.now, sentUptime = DispatchTime.now().uptimeNanoseconds
        let sentUnix = Int64(Date().timeIntervalSince1970 * 1000)
        let data = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            guard !owner.closed else { throw RoutedQualificationFailure.revoked }
            return try await withCheckedThrowingContinuation { continuation in
                pending = continuation
                timeout = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .milliseconds(network ? 3200 : 750)) } catch { return }
                    self?.close()
                }
                let finish: @Sendable (Data?) -> Void = { [weak self] reply in
                    Task { @MainActor in self?.finish(reply) }
                }
                if network { remote.reviewNetworkMeasurement(bytes,auditToken:token,withReply:finish) }
                else { remote.reviewMeasurementSession(bytes,auditToken:token,withReply:finish) }
            }
        } onCancel: { [weak self] in
            owner.stop() // Physical channel fence before waiting for MainActor.
            Task { @MainActor in self?.close() }
        }
        try Task.checkCancellation()
        responseSHA256 = ProtectionLease.hash(data)
        if data.count <= 32, let denial = String(data: data, encoding: .utf8).flatMap(RouteApprovalRejection.init(rawValue:)) { throw denial }
        guard !owner.closed else { throw RoutedQualificationFailure.revoked }
        return (bytes,data,sent,sentUnix,sentUptime)
    }
    func close() {
        let lost = invalidated
        invalidated = nil
        owner.stop(); proxy = nil; finish(nil)
        lost?()
    }
    private func finish(_ data: Data?) {
        guard let pending else { return }
        self.pending = nil; timeout?.cancel(); timeout = nil
        if let data, (1...maxReplySize).contains(data.count), !owner.closed { pending.resume(returning: data) }
        else { pending.resume(throwing: RouteApprovalRejection.unavailable) }
    }

    // This IPC instance can only request review of one unsigned draft. It
    // never mints a lease and cannot be reused to start a child.
    func submitNymDraft(_ submit: Data, expected: String, before limit: ContinuousClock.Instant) async throws {
        guard !used, !owner.closed, pending == nil, submit.count <= 32768 else {
            throw RoutedMeasurementFailure.alreadyAttempted
        }
        used = true
        maxReplySize = 64
        let token = try RoutedOwnAuditToken.copy()
        let owner = self.owner
        let lost: @Sendable () -> Void = { [weak self, weak owner] in
            owner?.stop()
            Task { @MainActor in self?.close() }
        }
        owner.connection.invalidationHandler = lost
        owner.connection.interruptionHandler = lost
        guard let remote = owner.connection.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? YNXRouteMeasurementRPC
        else { close(); throw RouteApprovalRejection.unavailable }
        proxy = remote
        owner.connection.resume()
        defer { close() }
        let digest = Data(expected.utf8)
        var first = true
        while ContinuousClock.now < limit {
            try Task.checkCancellation()
            guard isOpen else { throw RoutedQualificationFailure.revoked }
            let response = try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    pending = continuation
                    timeout = Task { @MainActor [weak self] in
                        do { try await Task.sleep(until: min(limit, .now.advanced(by:.seconds(3))), clock:.continuous) }
                        catch { return }
                        self?.close()
                    }
                    let finish: @Sendable (Data?) -> Void = { [weak self] bytes in
                        Task { @MainActor in self?.finish(bytes) }
                    }
                    if first { remote.proposeNymStage(submit,auditToken:token,withReply:finish) }
                    else { remote.nymProposalStatus(digest,withReply:finish) }
                }
            } onCancel: { [weak self] in
                owner.stop()
                Task { @MainActor in self?.close() }
            }
            try Task.checkCancellation()
            guard isOpen, ContinuousClock.now < limit else { throw ControlledMeasurementError.deadline }
            if first {
                guard response == digest else { throw RoutedMeasurementFailure.invalidScope }
                first = false
            } else if response == digest {
                // The dedicated network method still needs to authenticate
                // a fresh signed lease, the new Root and the exact digest.
                return
            } else if response != Data("pending".utf8) {
                throw RoutedMeasurementFailure.invalidScope
            }
            try await Task.sleep(for:.milliseconds(500))
        }
        throw ControlledMeasurementError.deadline
    }
}

/// Read-only correlation DATA. Neither this report nor a measurement lease is
/// accepted by RoutedProductionQualification, backend, graph or WebKit APIs.
public struct RoutedMeasurementPreflightObservation: Encodable, Sendable {
    public let schema = "P05_MEASUREMENT_PREFLIGHT_OBSERVATION_1"
    public let mode, scopeSHA256, rootRunID, rootEpoch, captureID, captureEpoch: String
    public let browserSHA256, providerSHA256: String
    public let questionSHA256, leaseEnvelopeSHA256, leasePayloadSHA256, leaseSignatureSHA256: String
    public let remainingMilliseconds: UInt32
    public let requestSentUnixMilliseconds, replyReceivedUnixMilliseconds, cleanupFinishedUnixMilliseconds: Int64
    public let requestSentUptimeNanoseconds, replyReceivedUptimeNanoseconds: UInt64
    public let rootCleanupState, captureCleanupState: String
    public let backendStarted = false
    public let networkPermissionGranted = false
    public let productionQualificationIssued = false
}

public struct RoutedMeasurementPreflightError: Error, Encodable, Sendable {
    public let schema = "P05_MEASUREMENT_PREFLIGHT_FAILURE_1"
    public let scopeSHA256, firstCause, rootCleanupState, captureCleanupState: String
    public let leaseEnvelopeSHA256: String?
    public let cleanupFinishedUnixMilliseconds: Int64
    public let networkPermissionGranted = false
    public static func reason(_ error: Error) -> String {
        if let value = error as? RoutedMeasurementFailure { return value.rawValue }
        if let value = error as? RoutedQualificationFailure { return value.rawValue }
        if let value = error as? RoutedNormalCaptureFailure { return value.rawValue }
        if let value = error as? ProtectionLeaseFailure { return value.rawValue }
        if let value = error as? RouteApprovalRejection { return value.rawValue }
        if let value = error as? RoutedNormalProofFailure { return value.rawValue }
        return error is CancellationError ? "cancelled" : "measurement-preflight-failed"
    }
}

/// A display-only inventory. Never consulted for route admission. Missing metadata
/// can be reported together even when the first signing check forbids any IPC.
public enum RouteApprovalInventory {
    public static var missingPackageInputs: [String] {
        let team = Bundle.main.object(forInfoDictionaryKey: "YNXReviewedTeamIdentifier") as? String ?? ""
        let provider = Bundle.main.object(forInfoDictionaryKey: "YNXRouteFilterProviderSHA256") as? String ?? ""
        var missing: [String] = []
        if team.wholeMatch(of: #/^[A-Z0-9]{10}$/#) == nil { missing.append("开发者团队签名配置") }
        if (try? ReviewedApprover.select(team: team)) == nil { missing.append("批准服务身份和公钥") }
        if provider.wholeMatch(of: #/^[a-f0-9]{64}$/#) == nil { missing.append("过滤扩展版本绑定") }
        return missing
    }
}

/// Only reasons for denial, never an authorization message. Accepted *decisions*
/// must still pass the separate canonical envelope and signature checks.
public enum RouteApprovalRejection: String, Error, Sendable {
    case evidence = "P05_DENY_EVIDENCE"
    case protection = "P05_DENY_FILTER"
    case signer = "P05_DENY_SIGNER"
    case unavailable = "P05_DENY_UNAVAILABLE"
    case capture = "P05_DENY_CAPTURE"
}

@objc private protocol YNXRouteApprovalRPC {
    func reviewRouteSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
}

struct RouteApprovalQuestion: Encodable, Sendable {
    let schema = "P05_ROUTE_REVIEW_1"
    let binding: NormalArtifactBinding
    let audit, providerGeneration, captureID, captureEpoch: String
    let runID, epoch: String
    let sequence: UInt64
    let challenge: String
    let previousGrant: String?
}

// Signed material is canonical, bounded and bound to the *entire* exact request.
// The peer must establish device ownership locally and tie the grant to that device.
struct RouteApprovalAnswer: Codable, Sendable {
    let schema, questionDigest, grantID, deviceBinding, evidenceDigest: String
    let verifiedSurfaces: [String]
    let decision: String
    let remainingMilliseconds: UInt32
    static var required: [String] {
        (PrivacyRouteReadiness.LeakSurface.allCases.map(\.rawValue) +
         ["rootAttribution", "providerLoss", "systemHandoff", "reconnect", "sleepWake", "networkChange"]).sorted()
    }
    func check(questionDigest: String, previous: Self?) throws {
        guard schema == "P05_ROUTE_DECISION_1", self.questionDigest == questionDigest,
              decision == "approved", UUID(uuidString: grantID) != nil,
              deviceBinding.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil,
              evidenceDigest.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil,
              verifiedSurfaces == Self.required,
              (1...300_000).contains(remainingMilliseconds)
        else { throw RoutedQualificationFailure.revoked }
        if let previous {
            guard grantID == previous.grantID, deviceBinding == previous.deviceBinding,
                  evidenceDigest == previous.evidenceDigest else { throw RoutedQualificationFailure.revoked }
        }
    }
}

private struct RouteApprovalEnvelope: Codable { let payload, signature: Data }

// The interruption fence is set on the XPC callback queue, before the MainActor
// gets its turn. A proxy must never reconnect underneath an existing approval.
private final class ApprovalConnection: @unchecked Sendable {
    let connection: NSXPCConnection
    private let lock = NSLock()
    private var stopped = false
    init(_ connection: NSXPCConnection) { self.connection = connection }
    var closed: Bool { lock.withLock { stopped } }
    func stop() {
        let first = lock.withLock { let first = !stopped; stopped = true; return first }
        if first { connection.invalidate() }
    }
    deinit { connection.invalidate() }
}

@MainActor final class RouteApprovalChannel {
    private let peer: ReviewedApprover
    private let owner: ApprovalConnection
    private var proxy: YNXRouteApprovalRPC?
    private var pending: CheckedContinuation<Data, Error>?
    private var timeout: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var binding: NormalArtifactBinding?
    private var receipt: RouteApprovalAnswer?
    private var stamp: RoutedNormalArtifactObservation?
    private let runID = UUID(), epoch = UUID()
    private var sequence: UInt64 = 0
    private var freshUntil: ContinuousClock.Instant?
    private var expires: ContinuousClock.Instant?
    private var onLost: (@MainActor (RoutedQualificationFailure) -> Void)?
    private var failure: RoutedQualificationFailure?

    init(team: String) throws {
        peer = try ReviewedApprover.select(team: team)
        let xpc = NSXPCConnection(machServiceName: team + "." + peer.identifier, options: .privileged)
        let rule = RoutedIsolationConfiguration.requirement(team: team, identifier: peer.identifier)
        xpc.setCodeSigningRequirement("(" + rule + ") and cdhash H\"" + peer.codeHash + "\"")
        xpc.remoteObjectInterface = NSXPCInterface(with: YNXRouteApprovalRPC.self)
        owner = ApprovalConnection(xpc)
    }
    func open(installation: RoutedQualificationInstallation, observation: RoutedNormalArtifactObservation)
        async throws -> RoutedQualificationContinuity {
        try Task.checkCancellation()
        guard stamp == nil, !owner.closed, installation.team == peer.team,
              observation.state == "observed", observation.originalApprovalState == "not-supplied",
              observation.browserSHA256 == installation.browserSHA256 else { throw RoutedQualificationFailure.revoked }
        let artifact = NormalArtifactBinding(mode: installation.mode == .tor ? .tor : .nym,
            team: installation.team, bundleID: installation.bundleID, browserSHA256: installation.browserSHA256,
            browserCodeHash: installation.browserCodeHash, helperSHA256: installation.helperSHA256,
            providerSHA256: observation.providerSHA256, osBuild: installation.osBuild)
        try artifact.validate()
        binding = artifact; stamp = observation
        let lost: @Sendable () -> Void = { [weak self, weak owner] in
            owner?.stop()
            Task { @MainActor in self?.close(.revoked) }
        }
        let xpc = owner.connection
        xpc.interruptionHandler = lost; xpc.invalidationHandler = lost
        proxy = xpc.remoteObjectProxyWithErrorHandler { _ in lost() } as? YNXRouteApprovalRPC
        xpc.resume()
        try await refresh()
        guard let deadline = expires else { throw RoutedQualificationFailure.revoked }
        return .init(installation: installation, runID: runID, epoch: epoch, deadline: deadline)
    }
    func matches(_ observation: RoutedNormalArtifactObservation) -> Bool {
        guard let stamp else { return false }
        return stamp.captureID == observation.captureID && stamp.captureEpoch == observation.captureEpoch &&
            stamp.providerGeneration == observation.providerGeneration && stamp.ownerAuditTokenSHA256 == observation.ownerAuditTokenSHA256 &&
            stamp.providerSHA256 == observation.providerSHA256 && stamp.browserSHA256 == observation.browserSHA256
    }
    func validateRoot(_ root: RootDenyReceipt) throws {
        try check()
        guard root.providerGeneration == stamp?.providerGeneration, root.rootAuditTokenSHA256 == stamp?.ownerAuditTokenSHA256,
              root.mode == binding?.mode, root.runID == runID.uuidString.lowercased(), root.epoch == epoch.uuidString else {
            close(.installationChanged); throw RoutedQualificationFailure.installationChanged
        }
    }
    func check() throws {
        if let failure { throw failure }
        guard !owner.closed, receipt != nil, let freshUntil, let expires else { throw RoutedQualificationFailure.revoked }
        let now = ContinuousClock.now
        guard now < expires, now < freshUntil else { throw RoutedQualificationFailure.expired }
    }
    func monitor(_ lost: @escaping @MainActor (RoutedQualificationFailure) -> Void) throws {
        try check()
        guard heartbeat == nil else { throw RoutedQualificationFailure.revoked }
        onLost = lost
        heartbeat = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(400))
                    guard let self else { return }
                    try await self.refresh()
                } catch {
                    self?.close((error as? RoutedQualificationFailure) ?? .revoked)
                    return
                }
            }
        }
    }
    func close(_ reason: RoutedQualificationFailure) {
        guard failure == nil else { return }
        failure = reason
        owner.stop(); proxy = nil
        heartbeat?.cancel(); heartbeat = nil
        finish(nil, sequence: sequence)
        let callback = onLost; onLost = nil
        callback?(reason)
    }
    private func refresh() async throws {
        try Task.checkCancellation()
        if receipt != nil { try check() }
        guard let binding, let stamp, !owner.closed, let proxy, pending == nil, sequence < UInt64.max
        else { throw RoutedQualificationFailure.revoked }
        sequence += 1
        let seq = sequence
        let q = RouteApprovalQuestion(binding: binding, audit: stamp.ownerAuditTokenSHA256,
            providerGeneration: stamp.providerGeneration, captureID: stamp.captureID, captureEpoch: stamp.captureEpoch,
            runID: runID.uuidString.lowercased(), epoch: epoch.uuidString, sequence: seq,
            challenge: UUID().uuidString, previousGrant: receipt?.grantID)
        // Keep the signed question canonical. The separate kernel token lets the
        // service authenticate the exact calling process rather than trusting a PID.
        let token = try RoutedOwnAuditToken.copy()
        guard ProtectionLease.hash(token) == q.audit else { throw RoutedQualificationFailure.installationChanged }
        let bytes = try NormalCaptureWire.encode(q)
        let sent = ContinuousClock.now
        let reply = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending = continuation
                timeout = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .milliseconds(800)) } catch { return }
                    self?.finish(nil, sequence: seq)
                }
                proxy.reviewRouteSession(bytes, auditToken: token) { [weak self] data in
                    Task { @MainActor in self?.finish(data, sequence: seq) }
                }
            }
        } onCancel: { [weak self] in Task { @MainActor in self?.close(.revoked) } }
        try Task.checkCancellation()
        if reply.count <= 32, let reason = String(data: reply, encoding: .utf8).flatMap(RouteApprovalRejection.init(rawValue:)) {
            throw reason
        }
        let envelope = try NormalCaptureWire.decode(RouteApprovalEnvelope.self, reply)
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: peer.publicKey)
        guard key.isValidSignature(envelope.signature, for: Data("YNX/P05/route-review/v1\0".utf8) + envelope.payload)
        else { throw RoutedQualificationFailure.invalidSignature }
        let next = try NormalCaptureWire.decode(RouteApprovalAnswer.self, envelope.payload)
        try next.check(questionDigest: ProtectionLease.hash(bytes), previous: receipt)
        if receipt != nil { try check() }
        guard !owner.closed, sequence == seq, ContinuousClock.now < sent.advanced(by: .milliseconds(800))
        else { throw RoutedQualificationFailure.expired }
        let limit = sent.advanced(by: .milliseconds(next.remainingMilliseconds))
        expires = min(expires ?? limit, limit)
        freshUntil = sent.advanced(by: .milliseconds(1500))
        receipt = next
        try check()
    }
    private func finish(_ data: Data?, sequence expected: UInt64) {
        guard sequence == expected, let pending else { return }
        self.pending = nil
        timeout?.cancel(); timeout = nil
        if let data, (1...8192).contains(data.count), !owner.closed { pending.resume(returning: data) }
        else { pending.resume(throwing: RouteApprovalRejection.unavailable) }
    }
}


// No production grants, release decisions or unrestricted URLs are present here.
// The signed system service and Provider independently authenticate the review
// envelope. The client requires the exact operator-supplied digest AND the online
// signature binding this one question to that same scope.
struct NetworkMeasurementBinding {
    struct Commit: Codable { let question,scopeEnvelope,leaseEnvelope: Data }
    struct Lease: Codable {
        let schema,purpose,questionDigest,scopeSHA256,grantID,deviceBinding: String
        let remainingMilliseconds: UInt32
    }
    struct Scope: Codable {
        let schema, scopeID, mode, buildNumber, deviceBinding, bindingSHA256, parentCodeHash: String
        let componentSHA256: [String:String]
        let decisionPublicKeySHA256, reviewPublicKeySHA256, host, surface, purpose: String
        let issuedAt, expiresAt: Int64
        let peers:[String]
        let responseSHA256:String
        var nymStage:Data? = nil
        var shapeOK: Bool {
            switch (mode,purpose) {
            case ("tor","single-https-get"):
                return nymStage == nil && !peers.isEmpty
            case ("nym","nym-directory-only"):
                return nymStage == nil && !peers.isEmpty && componentSHA256["proofResponse"] == responseSHA256
            case ("nym","nym-profile-init"), ("nym","nym-gateway-list"),
                 ("nym","nym-gateway-add"), ("nym","nym-gateway-switch"), ("nym","nym-runtime-proof"):
                guard let nymStage else { return false }
                return (1...4096).contains(nymStage.count) && componentSHA256["proofResponse"] == responseSHA256 &&
                    (peers.isEmpty == (purpose == "nym-gateway-list"))
            default: return false
            }
        }
    }
    struct Submission: Encodable {
        let schema = "P05_NYM_STAGE_PROPOSAL_1"
        let previousQuestion, proposal: Data
    }
    let question:Data
    let scopeSHA256:String
    let scope:Scope
    let action:UUID
    let deadline:ContinuousClock.Instant
    let grantID:String
    let questionSHA256,commitSHA256:String
    static func verify(_ data:Data, question:Data, scope hash:String, publicKey:Data,
                       sent:ContinuousClock.Instant) throws -> Self {
        guard (1...32768).contains(data.count) else { throw RoutedMeasurementFailure.invalidLease }
        let commit = try JSONDecoder().decode(Commit.self,from:data)
        guard try NormalCaptureWire.encode(commit) == data, commit.scopeEnvelope.count <= 16384
        else { throw RoutedMeasurementFailure.invalidLease }
        let envelope = try NormalCaptureWire.decode(RouteApprovalEnvelope.self,commit.leaseEnvelope)
        let review = try JSONDecoder().decode(RouteApprovalEnvelope.self,from:commit.scopeEnvelope)
        guard try NormalCaptureWire.encode(review) == commit.scopeEnvelope else { throw RoutedMeasurementFailure.invalidScope }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation:publicKey)
        let signed = Data("YNX/P05/measurement-network-lease/v1\0".utf8) + envelope.payload
        guard commit.question == question, review.signature.count == 64,
              ProtectionLease.hash(review.payload) == hash,
              key.isValidSignature(envelope.signature,for:signed) else { throw RoutedQualificationFailure.invalidSignature }
        let lease = try NormalCaptureWire.decode(Lease.self,envelope.payload)
        let scope = try NormalCaptureWire.decode(Scope.self,review.payload)
        let now = Date().timeIntervalSince1970
        guard scope.schema == "P05_MEASUREMENT_NETWORK_SCOPE_1", scope.surface == "resources",
              scope.shapeOK,
              scope.peers.count <= 32, Set(scope.peers).sorted() == scope.peers,
              let id = UUID(uuidString:scope.scopeID), id.uuidString.lowercased() == scope.scopeID,
              scope.decisionPublicKeySHA256 == ProtectionLease.hash(publicKey),
              scope.reviewPublicKeySHA256 != scope.decisionPublicKeySHA256,
              scope.responseSHA256.wholeMatch(of: #/^[0-9a-f]{64}$/#) != nil,
              scope.issuedAt > 0, scope.expiresAt > scope.issuedAt, scope.expiresAt - scope.issuedAt <= 300,
              Double(scope.issuedAt) <= now, now < Double(scope.expiresAt),
              lease.schema == "P05_MEASUREMENT_NETWORK_LEASE_1", lease.purpose == scope.purpose,
              lease.questionDigest == ProtectionLease.hash(question), lease.scopeSHA256 == hash,
              lease.deviceBinding == scope.deviceBinding,
              UUID(uuidString:lease.grantID)?.uuidString == lease.grantID,
              (1...300000).contains(lease.remainingMilliseconds) else { throw RoutedMeasurementFailure.invalidLease }
        let deadline = sent.advanced(by:.milliseconds(Int64(lease.remainingMilliseconds)))
        guard ContinuousClock.now < deadline else { throw RoutedQualificationFailure.expired }
        return Self(question:question,scopeSHA256:hash,scope:scope,action:id,deadline:deadline,grantID:lease.grantID,
            questionSHA256:lease.questionDigest,commitSHA256:ProtectionLease.hash(data))
    }
}
