import Foundation
import CryptoKit
import Testing
import YNXBrowserCore

@Suite struct NymProtectedReuseTests {
    @Test func reservedProofFlagsCannotBecomeOrdinaryOrRoutedStartup() {
        #expect(throws: BrowserProcessRoleError.self) { try BrowserProcessRole.resolve(arguments: ["browser"], bundleMode: nil, bundleProofRole: true) }
        for marker in ["--ynx-nym-proof-v1", "--ynx-nym-proof-invalid"] {
            #expect(throws: BrowserProcessRoleError.self) { try BrowserProcessRole.resolve(arguments: ["browser", marker], bundleMode: nil) }
            #expect(throws: BrowserProcessRoleError.self) { try BrowserProcessRole.resolve(arguments: ["browser", marker], bundleMode: "nym") }
        }
    }
    @Test func protectedTransportReusesExactReviewedBodyContract() throws {
        let bytes = Data("public synthetic protected proof".utf8)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let proof = try NymControlledProbe(url: URL(string: "https://probe.example.org/ynx-route-probe/reuse-check/proof")!, responseSHA256: digest, runID: "reuse-check", reviewedOrigin: URL(string: "https://probe.example.org")!)
        try proof.validateResponse(bytes)
        #expect(throws: NymRouteAdapterError.probeFailed) { try proof.validateResponse(bytes + Data([0])) }
        #expect(throws: NymRouteAdapterError.probeFailed) { try proof.validateResponse(Data(repeating: 1, count: 4097)) }
    }
    @Test func profileLeaseRejectsPoisonedLockWithoutReadingProfileData() throws {
        let base = ProcessInfo.processInfo.environment["YNX_NATIVE_TEST_ROOT"].map { URL(fileURLWithPath: $0) } ?? FileManager.default.temporaryDirectory
        let root = base.appendingPathComponent("nym-lock-fixture-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        let item = root.appendingPathComponent("lock"), alias = root.appendingPathComponent("alias")
        try Data("synthetic lock only".utf8).write(to: item)
        try FileManager.default.setAttributes([.posixPermissions: 0o666], ofItemAtPath: item.path)
        #expect(throws: NymRouteAdapterError.profileInUse) { try NymProfileLease(url: item) }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: item.path)
        try FileManager.default.linkItem(at: item, to: alias)
        #expect(throws: NymRouteAdapterError.profileInUse) { try NymProfileLease(url: item) }
        try FileManager.default.removeItem(at: alias)
        let first = try NymProfileLease(url: item)
        #expect(throws: NymRouteAdapterError.profileInUse) { try NymProfileLease(url: item) }
        first.release()
        let next = try NymProfileLease(url: item); next.release()
    }
}
