import Foundation
import CryptoKit

enum ApprovalFailure: Error { case rejected }
enum ApprovalDenial: String, Error {
    case evidence = "P05_DENY_EVIDENCE"
    case protection = "P05_DENY_FILTER"
    case signer = "P05_DENY_SIGNER"
}
enum Wire {
    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }

    static func hash(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    static func validHash(_ text: String) -> Bool {
        text.utf8.count == 64 && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

struct ReviewQuestion: Codable {
    struct Binding: Codable, Equatable {
        let mode, team, bundleID, browserSHA256, browserCodeHash: String
        let helperSHA256, providerSHA256, osBuild: String
    }
    let schema: String
    let binding: Binding
    let audit, providerGeneration, captureID, captureEpoch, runID, epoch: String
    let sequence: UInt64
    let challenge: String
    let previousGrant: String?

    static func parse(_ bytes: Data) throws -> Self {
        guard (1...8192).contains(bytes.count) else { throw ApprovalFailure.rejected }
        let q = try JSONDecoder().decode(Self.self, from: bytes)
        guard try Wire.encode(q) == bytes, q.schema == "P05_ROUTE_REVIEW_1",
              ["tor", "nym"].contains(q.binding.mode),
              q.binding.bundleID == "com.ynxweb4.browser.route." + q.binding.mode,
              [q.binding.browserSHA256,q.binding.helperSHA256,q.binding.providerSHA256,q.audit].allSatisfy(Wire.validHash),
              q.binding.browserCodeHash.wholeMatch(of: #/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/#) != nil,
              UUID(uuidString:q.runID)?.uuidString.lowercased() == q.runID,
              [q.providerGeneration,q.captureID,q.captureEpoch,q.epoch,q.challenge].allSatisfy({ UUID(uuidString:$0)?.uuidString == $0 }),
              q.binding.osBuild.utf8.elementsEqual(ProcessInfo.processInfo.operatingSystemVersionString.utf8),
              q.sequence > 0 else { throw ApprovalFailure.rejected }
        return q
    }
}

private struct Decision: Encodable {
    let schema = "P05_ROUTE_DECISION_1"
    let questionDigest, grantID, deviceBinding, evidenceDigest: String
    let verifiedSurfaces: [String]
    let decision = "approved"
    let remainingMilliseconds: UInt32
}
private struct Envelope: Encodable { let payload, signature: Data }

// One instance per authenticated connection. Used only on that connection's
// serialized request path. Matching an artifact never grants socket permission.
struct ApprovalSession {
    private let id = UUID().uuidString
    private var first: ReviewQuestion?
    private var previousSequence: UInt64 = 0
    private var challenges = Set<String>()
    private var evidenceDigest: String?
    private var expires: ContinuousClock.Instant?
    private var freshUntil: ContinuousClock.Instant?
    private var invalidated = false

    mutating func validateSequence(_ q: ReviewQuestion, now: ContinuousClock.Instant) throws {
        guard !invalidated, q.sequence > 0, challenges.count < 1024, !challenges.contains(q.challenge),
              q.sequence - 1 == previousSequence else { throw ApprovalFailure.rejected }
        if let old = first {
            guard let expires, let freshUntil, now < expires, now < freshUntil,
                  q.previousGrant == id, old.binding == q.binding, old.audit == q.audit,
                  old.captureID == q.captureID, old.captureEpoch == q.captureEpoch,
                  old.providerGeneration == q.providerGeneration, old.runID == q.runID, old.epoch == q.epoch
                else { throw ApprovalFailure.rejected }
        } else if q.previousGrant != nil || q.sequence != 1 { throw ApprovalFailure.rejected }
    }

    // Enrollment must be diagnosable before the first evidence envelope exists.
    // This one-shot observation can only select a denial. Never call the signer,
    // allocate a grant or wait for the filter during a failed renewal.
    static func enrollmentDenial(for q: ReviewQuestion, live: () -> Bool,
                                  observe: () throws -> Void) -> ApprovalDenial {
        guard q.sequence == 1, q.previousGrant == nil else { return .evidence }
        guard live() else { return .protection }
        do { try observe() } catch { return .protection }
        return live() ? .evidence : .protection
    }

    mutating func sign(_ bytes: Data, question q: ReviewQuestion, peer: RoutePeer, source: ApprovalSource,
                       observer: ApprovalObservation, live: () -> Bool) throws -> Data {
        let start = ContinuousClock.now
        try validateSequence(q, now: start)
        invalidated = true
        guard live(), q.binding.team == source.team, peer.audit == q.audit, q.binding.mode == peer.mode,
              peer.browserSHA256 == q.binding.browserSHA256, try Wire.encode(q) == bytes else {
            throw ApprovalFailure.rejected
        }
        let binding = try Wire.encode(q.binding)
        let evidence: ReviewedEvidence
        do {
            evidence = try source.current(mode: q.binding.mode)
            try evidence.match(bindingJSON: binding, deviceBinding: source.device)
            guard evidenceDigest == nil || evidenceDigest == evidence.evidenceDigest else { throw ApprovalDenial.evidence }
        } catch {
            throw Self.enrollmentDenial(for: q, live: live) {
                try observer.confirm(bytes, provider: q.binding.providerSHA256)
                try peer.validate()
            }
        }
        do { try observer.confirm(bytes, provider: q.binding.providerSHA256) }
        catch { throw ApprovalDenial.protection }
        try peer.validate()
        // A renewal never extends the grant or changes the approved evidence.
        let deadline = expires ?? start.advanced(by: .seconds(300))
        let elapsed = ContinuousClock.now
        let timeLeft = elapsed.duration(to: deadline).components
        let remaining = evidence.expiresAt.timeIntervalSinceNow
        guard remaining.isFinite, remaining > 0 else { throw ApprovalFailure.rejected }
        let ms = min(Int64(min(remaining, 300) * 1000),
                     timeLeft.seconds * 1000 + timeLeft.attoseconds / 1_000_000_000_000_000)
        guard ms > 0, ms <= 300000, live(), elapsed < start.advanced(by: .milliseconds(750)),
              freshUntil.map({ elapsed < $0 }) ?? true else { throw ApprovalFailure.rejected }
        let payload = try Wire.encode(Decision(questionDigest: Wire.hash(bytes), grantID: id, deviceBinding: source.device,
            evidenceDigest: evidence.evidenceDigest, verifiedSurfaces: evidence.verifiedSurfaces,
            remainingMilliseconds: UInt32(ms)))
        let signature: Data
        do { signature = try source.signDecision(payload) } catch { throw ApprovalDenial.signer }
        let result = try Wire.encode(Envelope(payload: payload, signature: signature))
        guard try source.current(mode: q.binding.mode).evidenceDigest == evidence.evidenceDigest,
              live(), ContinuousClock.now < deadline, evidence.expiresAt > Date(),
              ContinuousClock.now < start.advanced(by: .milliseconds(750)),
              freshUntil.map({ ContinuousClock.now < $0 }) ?? true else {
            throw ApprovalFailure.rejected
        }
        first = first ?? q
        previousSequence = q.sequence
        challenges.insert(q.challenge)
        evidenceDigest = evidence.evidenceDigest
        freshUntil = start.advanced(by: .milliseconds(1500))
        expires = deadline
        invalidated = false
        return result
    }
}
