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
