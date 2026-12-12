import Foundation
import Testing
@testable import YNXBrowserCore

@Suite @MainActor struct ProtectionLeaseIntegrationTests {
    private func fixture() throws -> RoutedIsolationConfiguration {
        // Reducer/client preflight fixture only; never enrolls with a system service.
        try .init(teamIdentifier: "FIXTURE001", mode: .tor, runID: "native-consumer", epoch: UUID(), expectedBrowserSHA256: String(repeating: "a", count: 64))
    }
    @Test func unsignedInstallCannotConstructControlConfiguration() {
        #expect(throws: ProtectionLeaseFailure.signingNotConfigured) {
            try RoutedIsolationConfiguration(teamIdentifier: "NOT_CONFIGURED", mode: .tor, runID: "native-consumer", epoch: UUID(), expectedBrowserSHA256: String(repeating: "a", count: 64))
        }
    }
    @Test func lateReplyCannotRenewOrConnectAfterLeaseExpiry() throws {
        let configuration = try fixture()
        let provider = UUID().uuidString
        let root = Data(repeating: 1, count: 32)
        func message(_ sequence: UInt64, connected: Bool) -> (ProtectionLeaseRequest, ProtectionLeaseSnapshot) {
            let request = ProtectionLeaseRequest(runID: configuration.runID, epoch: configuration.epoch.uuidString,
                mode: configuration.mode, requestNonce: UUID().uuidString, requestSequence: sequence,
                providerGeneration: sequence == 1 ? nil : provider)
            let reply = ProtectionLeaseSnapshot(schema: "P05_PROTECTION_LEASE_V2", runID: request.runID,
                epoch: request.epoch, mode: request.mode, requestNonce: request.requestNonce, requestSequence: sequence,
                providerGeneration: provider, rootAuditTokenSHA256: ProtectionLease.hash(root),
                routeSequence: connected ? 1 : 0, state: connected ? "connected" : "blocked", leaseMilliseconds: 750,
                kernelSourceAppMatches: 0, verifiedWebKitProcessCount: 0)
            return (request, reply)
        }
        var lease = ProtectionLease(configuration: configuration)
        try lease.begin(rootToken: root)
        let generation = lease.generation
        let (first, initial) = message(1, connected: false)
        try lease.accept(initial, request: first, generation: generation, now: 100)
        for sequence: UInt64 in [2, 3] {
            let original = lease
            let (request, reply) = message(sequence, connected: true)
            let transition: UInt64? = sequence == 2 ? 1 : nil
            for arrival in [original.deadline, original.deadline + 1] {
                var expired = original
                #expect(throws: ProtectionLeaseFailure.heartbeatExpired) {
                    try expired.accept(reply, request: request, generation: generation,
                                       now: arrival, expectedRouteSequence: transition)
                }
                #expect(expired.deadline == original.deadline)
                #expect(!expired.isLive(now: arrival))
            }
            try lease.accept(reply, request: request, generation: generation,
                             now: original.deadline - 1, expectedRouteSequence: transition)
            #expect(lease.phase == .routeEntryConnected)
        }
    }

    @Test func ordinaryProcessCannotEnrollRouteControl() async throws {
        let client = RoutedIsolationClient(configuration: try fixture(), onLeaseLost: { _ in Issue.record("Preflight must reject before a lease starts") })
        await #expect(throws: ProtectionLeaseFailure.wrongApplicationInstance) {
            try await client.enroll(backendReviewJSON: Data("{}".utf8))
        }
        #expect(client.current.phase == .idle)
    }
    @Test func sleepInvalidationRunsConsumerOnceAndCannotReconnect() async throws {
        var failures: [ProtectionLeaseFailure] = []
        let client = RoutedIsolationClient(configuration: try fixture(), onLeaseLost: { failures.append($0) })
        client.invalidateForSystemSleep()
        #expect(client.current.phase == .lost)
        #expect(failures == [.systemSleep])
        await #expect(throws: ProtectionLeaseFailure.heartbeatExpired) { try await client.connect(userActionID: UUID()) }
        #expect(failures == [.systemSleep])
        #expect(throws: ProtectionLeaseFailure.heartbeatExpired) { try client.requireLiveControlLease() }
        #expect(!RoutedPlatformIsolationAdmission.current.permitsWebContent)
    }
    @Test func closingConsumerBeforeEnrollmentCannotCreateLease() throws {
        var failures: [ProtectionLeaseFailure] = []
        let client = RoutedIsolationClient(configuration: try fixture(), onLeaseLost: { failures.append($0) })
        client.close(); client.close()
        #expect(client.current.phase == .closed)
        #expect(failures == [.closed])
        #expect(throws: ProtectionLeaseFailure.heartbeatExpired) { try client.requireLiveControlLease() }
        #expect(client.current.phase == .closed)
    }
}
