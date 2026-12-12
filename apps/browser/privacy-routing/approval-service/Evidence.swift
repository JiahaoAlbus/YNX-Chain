import CryptoKit
import Foundation

enum ApprovalEvidenceError: Error, Equatable {
    case malformed, untrustedSignature, wrongArtifact, wrongDevice, expired, unqualified
}

private enum EvidenceWire {
    static func canonical<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }

    static func sha256(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    static func isHex(_ value: String, length: Int = 64) -> Bool {
        value.utf8.count == length && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

// Same fields, spelling and executable identifiers as the client's NormalArtifactBinding.
// Exact request comparison below uses canonical bytes, including the original OS-build UTF-8.
private struct EvidenceArtifact: Codable {
    let mode, team, bundleID, browserSHA256, browserCodeHash, helperSHA256, providerSHA256, osBuild: String

    func validate() throws {
        guard ["tor", "nym"].contains(mode),
              bundleID == "com.ynxweb4.browser.route." + mode,
              team.utf8.count == 10,
              team.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }),
              !osBuild.isEmpty, osBuild.utf8.count <= 256,
              EvidenceWire.isHex(browserSHA256), EvidenceWire.isHex(helperSHA256),
              EvidenceWire.isHex(providerSHA256),
              EvidenceWire.isHex(browserCodeHash, length: 40) || EvidenceWire.isHex(browserCodeHash)
              else { throw ApprovalEvidenceError.wrongArtifact }
    }
}

// This is untrusted report data until ReviewedEvidence.verify authenticates the original bytes.
struct OfflineEvidenceReport: Codable {
    private struct FirstCause: Codable {
        let state: String
        let recordSHA256, resolutionSHA256: String?

        func validate() throws {
            switch state {
            case "none":
                guard recordSHA256 == nil && resolutionSHA256 == nil else { throw ApprovalEvidenceError.unqualified }
            case "resolved":
                guard let recordSHA256, let resolutionSHA256,
                      EvidenceWire.isHex(recordSHA256), EvidenceWire.isHex(resolutionSHA256),
                      recordSHA256 != resolutionSHA256 else { throw ApprovalEvidenceError.unqualified }
            default:
                throw ApprovalEvidenceError.unqualified
            }
        }
    }

    private struct Check: Codable {
        let surface, result, source, deviceBinding, bindingSHA256, observationSHA256: String
        let observedAt: Int64
        let firstCause: FirstCause
    }

    static let requiredSurfaces = [
        "dns", "webRTCIPv4", "webRTCIPv6", "webSocket", "downloads", "ipv6", "routeLoss", "quic",
        "resources", "rootAttribution", "providerLoss", "systemHandoff", "reconnect", "sleepWake", "networkChange"
    ].sorted()

    private let schema, source: String
    let deviceBinding: String
    private let binding: EvidenceArtifact
    let issuedAt, expiresAt: Int64
    private let checks: [Check]

    func artifactBytes() throws -> Data { try EvidenceWire.canonical(binding) }

    func validate(payload: Data, now: Date) throws {
        guard try EvidenceWire.canonical(self) == payload else { throw ApprovalEvidenceError.malformed }
        guard schema == "P05_ROUTE_EVIDENCE_1", source == "installed-production" else {
            throw ApprovalEvidenceError.unqualified
        }
        try binding.validate()
        guard EvidenceWire.isHex(deviceBinding) else { throw ApprovalEvidenceError.wrongDevice }
        let instant = now.timeIntervalSince1970
        guard instant.isFinite, issuedAt > 0, issuedAt < expiresAt,
              Int64(exactly: Double(issuedAt)) == issuedAt, Int64(exactly: Double(expiresAt)) == expiresAt,
              Double(issuedAt) <= instant, instant < Double(expiresAt) else { throw ApprovalEvidenceError.expired }
        guard checks.count == Self.requiredSurfaces.count,
              checks.map(\.surface).sorted() == Self.requiredSurfaces else { throw ApprovalEvidenceError.unqualified }
        let bindingDigest = EvidenceWire.sha256(try artifactBytes())
        for check in checks {
            guard check.result == "PASS", check.source == source,
                  check.observedAt > 0, check.observedAt <= issuedAt,
                  check.deviceBinding == deviceBinding, check.bindingSHA256 == bindingDigest,
                  EvidenceWire.isHex(check.observationSHA256) else { throw ApprovalEvidenceError.unqualified }
            try check.firstCause.validate()
        }
    }
}

struct ReviewedEvidence: Decodable {
    let deviceBinding: String
    let evidenceDigest: String
    let verifiedSurfaces: [String]
    let expiresAt: Date
    private let validFrom: Date
    private let artifactBytes: Data

    private struct Envelope: Codable {
        let schema: String
        let payload, signature: Data
    }
    private struct Authenticated: Sendable {
        let bytes: Data
        let now: Date
    }
    private static let checked = CodingUserInfoKey(rawValue: "YNX.P05.authenticatedOfflineReport")!
    private static let domain = Data("YNX/P05/offline-route-evidence/v1\0".utf8)

    // publicKey is the independently provisioned offline reviewer's raw Ed25519 key.
    // A key identifier, certificate or key supplied in the document is never authority.
    static func verify(envelope: Data, publicKey: Data, now: Date) throws -> Self {
        guard (1...131072).contains(envelope.count) else { throw ApprovalEvidenceError.malformed }
        guard publicKey.count == 32, publicKey.contains(where: { $0 != 0 }) else { throw ApprovalEvidenceError.untrustedSignature }
        let decoder = JSONDecoder()
        let wrapped = try decoder.decode(Envelope.self, from: envelope)
        // Round-trip checks reject duplicate/unknown keys, alternate encodings and nulls
        // before any decoded report can be used. Signers use the client's canonical JSON.
        guard wrapped.schema == "P05_ROUTE_EVIDENCE_ENVELOPE_1",
              (1...65536).contains(wrapped.payload.count),
              wrapped.signature.count == 64,
              try EvidenceWire.canonical(wrapped) == envelope else { throw ApprovalEvidenceError.malformed }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: publicKey)
        guard key.isValidSignature(wrapped.signature, for: domain + wrapped.payload) else {
            throw ApprovalEvidenceError.untrustedSignature
        }
        decoder.userInfo[checked] = Authenticated(bytes: wrapped.payload, now: now)
        return try decoder.decode(Self.self, from: wrapped.payload)
    }

    init(from decoder: Decoder) throws {
        guard let authenticated = decoder.userInfo[Self.checked] as? Authenticated else {
            throw ApprovalEvidenceError.untrustedSignature
        }
        let report = try OfflineEvidenceReport(from: decoder)
        try report.validate(payload: authenticated.bytes, now: authenticated.now)
        artifactBytes = try report.artifactBytes()
        evidenceDigest = EvidenceWire.sha256(authenticated.bytes)
        deviceBinding = report.deviceBinding
        validFrom = Date(timeIntervalSince1970: Double(report.issuedAt))
        expiresAt = Date(timeIntervalSince1970: Double(report.expiresAt))
        verifiedSurfaces = OfflineEvidenceReport.requiredSurfaces
    }

    func match(bindingJSON: Data, deviceBinding: String) throws {
        let now = Date().timeIntervalSince1970
        guard validFrom.timeIntervalSince1970 <= now, now < expiresAt.timeIntervalSince1970 else { throw ApprovalEvidenceError.expired }
        guard self.deviceBinding.utf8.elementsEqual(deviceBinding.utf8) else { throw ApprovalEvidenceError.wrongDevice }
        guard bindingJSON == artifactBytes else { throw ApprovalEvidenceError.wrongArtifact }
    }
}
