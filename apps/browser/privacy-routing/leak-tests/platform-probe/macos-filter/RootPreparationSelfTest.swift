import Foundation

@main struct RootPreparationSelfTest {
    static func main() throws {
        var checks: [String] = []
        func check(_ name: String, _ value: Bool) { precondition(value, name); checks.append(name) }
        let epoch = UUID().uuidString, generation = UUID().uuidString
        let rootHash = String(repeating: "a", count: 64), backend = String(repeating: "b", count: 64)
        func request(_ sequence: UInt64) -> RootPreparationRequest { .init(schema: "P05_ROOT_PREPARATION_V1", runID: "owned-reducer-only", epoch: epoch, mode: .tor, requestNonce: UUID().uuidString, requestSequence: sequence, providerGeneration: generation, browser: .init(auditTokenHex: String(repeating: "0", count: 64), path: "/synthetic-not-a-process", sha256: rootHash)) }
        func ack(_ request: RootPreparationRequest, _ revision: UInt64, hashes: [String]? = nil) -> BackendGraphAcknowledgement { .init(schema: "P05_BACKEND_GRAPH_ACK_V1", runID: request.runID, epoch: request.epoch, mode: request.mode, requestNonce: request.requestNonce, requestSequence: request.requestSequence, providerGeneration: generation, rootAuditTokenSHA256: rootHash, graphRevision: revision, backendAuditTokenSHA256: hashes ?? [backend]) }
        var state = RootGraphAcknowledgementState()
        let r1 = request(1), a1 = ack(r1, 2)
        check("before-ack-no-authority", !state.permits(a1, backendHash: backend))
        try state.begin(r1); try state.accept(a1, generation: generation, rootHash: rootHash)
        check("exact-reviewed-ack", state.permits(a1, backendHash: backend))
        check("token-list-tamper-rejected", !state.permits(ack(r1, 2, hashes: [String(repeating: "c", count: 64)]), backendHash: String(repeating: "c", count: 64)))
        check("unknown-backend-rejected", !state.permits(a1, backendHash: String(repeating: "c", count: 64)))
        let r2 = request(2), a2 = ack(r2, 3)
        try state.begin(r2)
        check("pending-update-revokes-old-ack", !state.permits(a1, backendHash: backend))
        try state.accept(a2, generation: generation, rootHash: rootHash)
        check("latest-graph-only", !state.permits(a1, backendHash: backend) && state.permits(a2, backendHash: backend))
        state.invalidate()
        check("close-revokes-all", !state.valid && !state.permits(a2, backendHash: backend))
        do { try state.accept(a2, generation: generation, rootHash: rootHash); preconditionFailure("Late reply revived closed state") } catch { checks.append("late-reply-after-close-rejected") }
        var failed = RootGraphAcknowledgementState()
        try failed.begin(r1); try failed.accept(a1, generation: generation, rootHash: rootHash)
        try failed.begin(r2)
        do { try failed.accept(a1, generation: generation, rootHash: rootHash); preconditionFailure("Old request reply accepted") } catch { check("failed-update-closes-and-revokes", !failed.valid && !failed.permits(a1, backendHash: backend)) }
        var revision = RootGraphAcknowledgementState()
        try revision.begin(r1); try revision.accept(a1, generation: generation, rootHash: rootHash); try revision.begin(r2)
        do { try revision.accept(ack(r2, 2), generation: generation, rootHash: rootHash); preconditionFailure("Nonmonotonic graph accepted") } catch { checks.append("graph-revision-replay-rejected") }
        var timeout = RootGraphAcknowledgementState()
        try timeout.begin(r1); timeout.invalidate()
        do { try timeout.accept(a1, generation: generation, rootHash: rootHash); preconditionFailure("Late timeout reply accepted") } catch { checks.append("timeout-cannot-recover-old-authority") }
        var concurrent = RootGraphAcknowledgementState()
        try concurrent.begin(r1)
        do { try concurrent.begin(r2); preconditionFailure("Concurrent update accepted") } catch { check("concurrent-request-closes", !concurrent.valid) }
        do { _ = try RoutedIsolationConfiguration(teamIdentifier: "NOT_CONFIGURED", mode: .tor, runID: "no-team", epoch: UUID(), expectedBrowserSHA256: rootHash); preconditionFailure("NoTeam accepted") } catch ProtectionLeaseFailure.signingNotConfigured { checks.append("no-team-before-ipc-and-child") }
        print(String(data: try JSONSerialization.data(withJSONObject: ["schema": "P05_ROOT_PREPARATION_REDUCER_TEST_V1", "checks": checks, "syntheticProtocolOnly": true, "actualSignedXPC": "NOT_RUN", "networkExtensionAcceptance": "NOT_RUN", "productionRouteAdmission": false], options: [.sortedKeys, .prettyPrinted]), encoding: .utf8)!)
    }
}
