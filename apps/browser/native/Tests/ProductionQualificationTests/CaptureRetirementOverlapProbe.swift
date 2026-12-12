// The runner appends this test to a private copy of the production source so
// the public application gains no constructor, injected peer or test switch.
import Foundation
import CryptoKit

private enum ProbeError: Error { case failed(String) }

@MainActor private func expect(_ condition: Bool, _ message: String) throws {
    if !condition { throw ProbeError.failed(message) }
}

private final class ObservationPeer: NSObject, ScopedNormalCaptureControl {
    enum Outcome { case accepted, denied, changedGeneration, timeout }
    let outcome: Outcome
    let generation = UUID().uuidString
    let token = Data(repeating: 17, count: 32)
    var sequences: [UInt64] = []
    var currentReply: ((Data?, String?) -> Void)?
    var currentBytes: Data?

    init(_ outcome: Outcome) { self.outcome = outcome }

    private func response(_ data: Data, retire: Bool) -> Data? {
        guard let q = try? NormalCaptureWire.decode(NormalArtifactRequest.self, data) else { return nil }
        sequences.append(q.sequence)
        let reply = RoutedNormalArtifactObservation(
            schema: "P05_NORMAL_ARTIFACT_OBSERVATION_V1", captureID: q.captureID,
            captureEpoch: q.captureEpoch, nonce: q.nonce, sequence: q.sequence,
            providerGeneration: retire && outcome == .changedGeneration ? UUID().uuidString : generation,
            ownerAuditTokenSHA256: ProtectionLease.hash(token),
            browserSHA256: q.binding.browserSHA256, providerSHA256: q.binding.providerSHA256,
            state: retire ? "retired" : "observed", originalApprovalState: "not-supplied",
            remainingMilliseconds: retire ? 0 : 200)
        return try? NormalCaptureWire.encode(reply)
    }

    func captureNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        reply(nil, "invalidRequest")
    }
    func currentNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        currentBytes = response(data, retire: false)
        currentReply = reply
    }
    func retireNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        let bytes = response(data, retire: true)
        if outcome == .denied { reply(nil, "notCurrent") } else { reply(bytes, nil) }
    }
}

@MainActor private extension NormalCaptureTransport {
    func attachObservationPeer(_ peer: ObservationPeer) {
        proxy = peer
        isOpen = true
    }
}

@MainActor private extension RoutedNormalArtifactCapture {
    static func pendingRead(_ peer: ObservationPeer, mode: PrivacyRouteMode,
                            whenWithdrawn: @escaping @MainActor () -> Void) throws -> RoutedNormalArtifactCapture {
        let route: RoutedIsolationMode = mode == .tor ? .tor : .nym
        let pin = String(repeating: "a", count: 64)
        let installation = RoutedQualificationInstallation(mode: mode, team: "PUBLIC0001", bundleID: route.bundleIdentifier,
            browserSHA256: pin, browserCodeHash: String(repeating: "b", count: 40), helperSHA256: pin, osBuild: "test")
        let binding = NormalArtifactBinding(mode: route, team: installation.team, bundleID: installation.bundleID,
            browserSHA256: pin, browserCodeHash: installation.browserCodeHash, helperSHA256: pin, providerSHA256: pin, osBuild: "test")
        let capture = RoutedNormalArtifactCapture(mode: mode, installation: installation, binding: binding, token: peer.token)
        capture.transport.attachObservationPeer(peer)
        try capture.providerGeneration.accept(peer.generation)
        capture.callbacks.append(whenWithdrawn)
        capture.sequence = 2
        // Begin at the outstanding call, after peer admission. Use the real
        // bounded reply/cancellation transport, retirement and response decoder.
        let request = capture.makeRequest("current")
        capture.refresh = Task { @MainActor in
            let bytes = try await capture.transport.call(request)
            try capture.requireLocalCurrent(installation: installation)
            return try capture.consume(bytes, request: request, retiring: false)
        }
        return capture
    }
}

@main private struct CaptureRetirementOverlapProbe {
    @MainActor static func run(_ mode: PrivacyRouteMode, _ outcome: ObservationPeer.Outcome) async throws {
        let peer = ObservationPeer(outcome)
        var withdrawals = 0
        let capture = try RoutedNormalArtifactCapture.pendingRead(peer, mode: mode) { withdrawals += 1 }
        while peer.currentReply == nil { await Task.yield() }
        let first = Task { @MainActor in await capture.retire() }
        while withdrawals == 0 { await Task.yield() }
        try expect(capture.firstFailure == .retired && capture.observation == nil, "local withdrawal")
        let second = Task { @MainActor in await capture.retire() }
        if outcome != .timeout {
            for _ in 0..<3 { await Task.yield() }
            peer.currentReply?(peer.currentBytes, nil)
        }
        let one = await first.value, two = await second.value
        let expected: RoutedNormalCaptureRetirement = outcome == .accepted ? .observedRetired : .unknown
        try expect(one == expected && two == expected, "shared result: \(one), \(two); peer received \(peer.sequences)")
        try expect(peer.sequences == (outcome == .timeout ? [2] : [2, 3]), "single retirement on the original channel")
        try expect(withdrawals == 1 && capture.localChannelDisposed && capture.observation == nil, "teardown")
        if outcome == .timeout { peer.currentReply?(peer.currentBytes, nil); await Task.yield() }
        try expect(await capture.retire() == expected && withdrawals == 1, "no second dispatch")
        do { _ = try await capture.requireCurrent(); throw ProbeError.failed("retired read") }
        catch RoutedNormalCaptureFailure.retired {}
    }
    @MainActor static func runAll() async throws {
        for mode in [PrivacyRouteMode.tor, .nym] {
            for outcome in [ObservationPeer.Outcome.accepted, .denied, .changedGeneration, .timeout] {
                try await run(mode, outcome)
                print("\(mode.rawValue) \(outcome) passed")
            }
        }
    }
    @MainActor static func main() async {
        do { try await runAll() }
        catch {
            print("FAILED: \(error)")
            exit(1)
        }
    }
}
