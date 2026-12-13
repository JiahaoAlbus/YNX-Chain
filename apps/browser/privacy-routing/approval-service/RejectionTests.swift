#if YNX_DENIAL_TESTS
import Foundation

@main enum RejectionTests {
    static func main() throws {
        precondition(ApprovalPins.installed == nil)
        var count = 0
        func reject(_ block: () throws -> Void) {
            do { try block(); fatalError("invalid request passed validation") }
            catch { count += 1 }
        }
        for mode in ["tor", "nym"] {
            var session = ApprovalSession()
            let hash = Wire.hash(Data("structural test only".utf8))
            let binding = ReviewQuestion.Binding(mode:mode, team:"TEST000000", bundleID:"com.ynxweb4.browser.route." + mode,
                browserSHA256:hash, browserCodeHash:String(hash.prefix(40)), helperSHA256:hash, providerSHA256:hash,
                osBuild:ProcessInfo.processInfo.operatingSystemVersionString)
            func question(_ n: UInt64, previous: String? = nil) -> ReviewQuestion {
                ReviewQuestion(schema:"P05_ROUTE_REVIEW_1", binding:binding, audit:hash,
                    providerGeneration:UUID().uuidString, captureID:UUID().uuidString, captureEpoch:UUID().uuidString,
                    runID:UUID().uuidString.lowercased(), epoch:UUID().uuidString, sequence:n,
                    challenge:UUID().uuidString, previousGrant:previous)
            }
            let q = question(1)
            // No key or XPC. Only a denial is representable, for either route.
            var observations = 0
            let missing = ApprovalSession.enrollmentDenial(for: q, live: { true }) { observations += 1 }
            precondition(missing == .evidence && observations == 1)
            precondition(ApprovalSession.enrollmentDenial(for: q, live: { true }) {
                throw ApprovalFailure.rejected
            } == .protection)
            var alive = true
            let lost = ApprovalSession.enrollmentDenial(for: q, live: { alive }) { alive = false }
            precondition(lost == .protection)
            precondition(ApprovalSession.enrollmentDenial(for: q, live: { false }) {
                fatalError("stopped observer called")
            } == .protection)
            for renewal in [question(2), question(1, previous: UUID().uuidString)] {
                precondition(ApprovalSession.enrollmentDenial(for: renewal, live: { true }) {
                    fatalError("renewal must revoke immediately")
                } == .evidence)
            }
            let bytes = try Wire.encode(q)
            let decoded = try ReviewQuestion.parse(bytes)
            try session.validateSequence(decoded, now:.now)
            reject { _ = try ReviewQuestion.parse(try Wire.encode(question(0))) }
            reject { try session.validateSequence(question(0), now:.now) }
            reject { try session.validateSequence(question(2), now:.now) }
            reject { try session.validateSequence(question(1, previous:UUID().uuidString), now:.now) }
            reject { _ = try ReviewQuestion.parse(bytes + Data([10])) }
            reject { _ = try ReviewQuestion.parse(Data(#"{"sequence":1,"#.utf8) + bytes.dropFirst()) }
            reject { _ = try ReviewQuestion.parse(Data(#"{"extra":true,"#.utf8) + bytes.dropFirst()) }
            reject { _ = try ReviewQuestion.parse(Data(repeating:0,count:8193)) }
        }
        precondition(count == 16)
        print("16 invalid requests rejected. No approval, key access or route.")
    }
}
#endif
