import Foundation
import Testing
@testable import YNXBrowserCore

@Suite @MainActor struct RouteApprovalTests {
    @Test func missingTeamRefusesBeforeOpeningAnyRoute() async {
        for mode in PrivacyRouteMode.allCases {
            do {
                _ = try await RoutedProductionQualification.acquireForWindow(mode: mode)
                Issue.record("unqualified test runner must never acquire a route")
            } catch {
                #expect(error as? RoutedQualificationFailure == .signingNotConfigured)
            }
        }
    }

    @Test func anUnreviewedTeamCannotOpenTheApprovalChannel() {
        #expect(throws: RoutedQualificationFailure.qualificationIssuerNotSupplied) {
            _ = try RouteApprovalChannel(team: "")
        }
    }

    @Test func terminatedAttemptCannotStartANewApproval() async {
        let work = Task { @MainActor in
            _ = try await RoutedProductionQualification.acquireForWindow(mode: .nym)
        }
        work.cancel()
        do {
            try await work.value
            Issue.record("cancelled acquisition succeeded")
        } catch { #expect(error is CancellationError) }
    }

    @Test func incompleteOrReplayedEvidenceIsRejected() {
        // Structural checks only. These values cannot be passed to the factory,
        // supply signatures, create an authority or exercise a positive grant.
        let digest = String(repeating: "a", count: 64)
        let grant = UUID().uuidString
        let required = RouteApprovalAnswer.required
        let missing = required.map { surface in required.filter { $0 != surface } }
        let previous = RouteApprovalAnswer(schema: "P05_ROUTE_DECISION_1", questionDigest: digest,
            grantID: grant, deviceBinding: digest, evidenceDigest: digest, verifiedSurfaces: [],
            decision: "rejected", remainingMilliseconds: 0)
        func reject(question: String = digest, device: String = digest, evidence: String = digest,
                    id: String = grant, surfaces: [String] = required, remaining: UInt32 = 1000,
                    decision: String = "approved") {
            let answer = RouteApprovalAnswer(schema: "P05_ROUTE_DECISION_1", questionDigest: question,
                grantID: id, deviceBinding: device, evidenceDigest: evidence,
                verifiedSurfaces: surfaces, decision: decision, remainingMilliseconds: remaining)
            #expect(throws: RoutedQualificationFailure.revoked) {
                try answer.check(questionDigest: digest, previous: previous)
            }
        }
        for incomplete in missing { reject(surfaces: incomplete) }
        reject(surfaces: required + ["dns"])
        reject(surfaces: required + ["unreviewed"])
        reject(remaining: 0); reject(remaining: 300001)
        reject(question: String(repeating: "b", count: 64))
        reject(device: String(repeating: "b", count: 64))
        reject(evidence: String(repeating: "b", count: 64))
        reject(id: UUID().uuidString)
        reject(decision: "revoked")
        #expect(Set(PrivacyRouteReadiness.LeakSurface.allCases.map(\.rawValue)).isSubset(of: Set(required)))
        #expect(!required.contains("searchAvailable"))
    }

    @Test func localSearchNeverBecomesARoutedTarget() throws {
        for mode in PrivacyRouteMode.allCases {
            for host in ["127.0.0.1", "[::1]", "[::ffff:7f00:1]", "localhost", "127.1", "2130706433", "0x7f000001"] {
                let raw = "https://\(host):4318/?q=sqlite3"
                let url = try #require(URL(string: raw))
                #expect(!PrivacyRouteWebTarget.allows(url, mode: mode))
                #expect(!PrivacyRouteWebTarget.allowsDownloadRedirect(from: URL(string: "https://example.org/"), to: url, mode: mode))
                #expect(throws: (any Error).self) { try PrivacyRouteWebTarget.resolveAddressInput(raw, mode: mode) }
            }
            let query = try PrivacyRouteWebTarget.resolveAddressInput("privacy routing", mode: mode)
            #expect(query.host == (mode == .tor ? BrowserSearchProvider.duckOnionHost : "duckduckgo.com"))
        }
    }
}
