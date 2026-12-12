import Foundation
import Darwin

/// New coordinator boundaries only; no vendor/control helper process, XPC, URL or WebKit.
@main enum ProtectedRouteCoordinatorProbe {
    @MainActor static func main() async throws {
        var checks = 0
        func refused(_ expected: TorCoordinatorFailure, _ action: () throws -> Void) throws {
            do { try action(); preconditionFailure("expected coordinator rejection") }
            catch let actual as TorCoordinatorFailure { precondition(actual == expected); checks += 1 }
        }
        let hash = String(repeating: "a", count: 64)
        try refused(.signingNotConfigured) { try TorProtectedRouteProvider.preflight(team: "", identifier: "Standard", helperSHA256: nil, port: 0) }
        try refused(.wrongApplication) { try TorProtectedRouteProvider.preflight(team: "FIXTURE001", identifier: "com.ynxweb4.browser.route.nym", helperSHA256: hash, port: 19150) }
        try refused(.invalidEndpoint) { try TorProtectedRouteProvider.preflight(team: "FIXTURE001", identifier: RoutedIsolationMode.tor.bundleIdentifier, helperSHA256: hash, port: 80) }
        try refused(.helperPinMissing) { try TorProtectedRouteProvider.preflight(team: "FIXTURE001", identifier: RoutedIsolationMode.tor.bundleIdentifier, helperSHA256: "unreviewed", port: 19150) }
        try refused(.platformDenied) { try TorProtectedRouteProvider.preflight(team: "FIXTURE001", identifier: RoutedIsolationMode.tor.bundleIdentifier, helperSHA256: hash, port: 19150) }

        // Actual constructor/start on this unsigned CLI must fail before even a missing profile
        // parent can be created or the missing bundled artifact/helper can be considered.
        let missing = URL(fileURLWithPath: "/private/tmp/ynx-no-team-no-create-" + UUID().uuidString, isDirectory: true)
        let provider = TorProtectedRouteProvider(helperSHA256: "deliberately invalid", explicitUserAction: UUID(), applicationSupport: missing)
        do { _ = try await provider.start(); preconditionFailure("NoTeam started a route") }
        catch TorCoordinatorFailure.signingNotConfigured { checks += 1 }
        precondition(!FileManager.default.fileExists(atPath: missing.path) && provider.cleanupStatus == .notStarted); checks += 1
        let status = await provider.status()
        if case .blocked = status { checks += 1 } else { preconditionFailure("blocked startup reported connected") }
        do { _ = try await provider.start(); preconditionFailure("same coordinator replayed startup") }
        catch TorCoordinatorFailure.ownershipConflict { checks += 1 }
        await provider.stop()
        precondition(provider.firstFailure == .signingNotConfigured); checks += 1
        let unused = TorProtectedRouteProvider(helperSHA256: hash, explicitUserAction: UUID())
        precondition(unused.cleanupConfirmed); checks += 1
        async let firstStop: Void = unused.stop()
        async let secondStop: Void = unused.stop()
        _ = await (firstStop, secondStop)
        let cleanup = await unused.awaitCleanupConfirmation()
        precondition(cleanup && unused.cleanupStatus == .notStarted); checks += 1

        let root = String(repeating: "c", count: 64), artiToken = String(repeating: "a", count: 64), ptToken = String(repeating: "b", count: 64)
        func encodedPin(token: String, pid: Int32, path: String, sha: String, requirement: String) throws -> Data {
            try JSONSerialization.data(withJSONObject: ["auditTokenHex": token, "pid": pid, "pidVersion": 7, "path": path, "sha256": sha, "requirement": requirement])
        }
        let artiPath = URL(fileURLWithPath: "/synthetic-pinned/arti"), ptPath = URL(fileURLWithPath: "/synthetic-pinned/lyrebird")
        let aBytes = try encodedPin(token: artiToken, pid: 4101, path: artiPath.path, sha: BundledTorBackend.artiSHA256, requirement: TorProtectedRouteProvider.artiRequirement)
        let pBytes = try encodedPin(token: ptToken, pid: 4102, path: ptPath.path, sha: BundledTorBackend.lyrebirdSHA256, requirement: TorProtectedRouteProvider.transportRequirement)
        let arti = try TorProtectedBackendGraph.Pin.decode(aBytes, executable: artiPath, sha256: BundledTorBackend.artiSHA256, requirement: TorProtectedRouteProvider.artiRequirement)
        let pt = try TorProtectedBackendGraph.Pin.decode(pBytes, executable: ptPath, sha256: BundledTorBackend.lyrebirdSHA256, requirement: TorProtectedRouteProvider.transportRequirement)
        try refused(.identityRejected) { _ = try TorProtectedBackendGraph.Pin.decode(aBytes, executable: ptPath, sha256: BundledTorBackend.artiSHA256, requirement: TorProtectedRouteProvider.artiRequirement) }
        try refused(.identityRejected) { _ = try TorProtectedBackendGraph.Pin.decode(aBytes, executable: artiPath, sha256: BundledTorBackend.artiSHA256, requirement: "true") }
        var extra = try JSONSerialization.jsonObject(with: aBytes) as! [String: Any]; extra["responsibleAppTokens"] = ["Standard"]
        let extraBytes = try JSONSerialization.data(withJSONObject: extra)
        try refused(.identityRejected) { _ = try TorProtectedBackendGraph.Pin.decode(extraBytes, executable: artiPath, sha256: BundledTorBackend.artiSHA256, requirement: TorProtectedRouteProvider.artiRequirement) }
        let peer = TorBridgeEntryPeer(address: "203.0.113.7", port: 443)
        let graph = try TorProtectedBackendGraph(rootToken: root, arti: arti, transport: pt, entryPort: 19150, peers: [peer])
        let initial = try JSONSerialization.jsonObject(with: graph.encoded()) as! [String: Any]
        let updated = try JSONSerialization.jsonObject(with: graph.encoded(externalPort: 23456)) as! [String: Any]
        let first = initial["backends"] as! [[String: Any]], second = updated["backends"] as! [[String: Any]]
        precondition(Set(initial.keys) == ["entryOwner", "entries", "backends"] && first.count == 2); checks += 1
        precondition((first[0]["destinations"] as! [[String: Any]]).isEmpty && (first[1]["listeningEntries"] as! [[String: Any]]).isEmpty); checks += 1
        precondition(first[0]["responsibleAppTokens"] as! [String] == [root, artiToken] && first[1]["responsibleAppTokens"] as! [String] == [root, ptToken]); checks += 1
        let oldPeers = first[1]["destinations"] as! NSArray, newPeers = second[1]["destinations"] as! NSArray
        precondition(oldPeers == newPeers && oldPeers.count == 1); checks += 1
        let edge = (second[0]["destinations"] as! [[String: Any]])[0]
        precondition(edge["host"] as? String == "127.0.0.1" && (edge["port"] as? NSNumber)?.intValue == 23456 && (edge["transport"] as? NSNumber)?.intValue == 6); checks += 1
        precondition(NSDictionary(dictionary: initial["entryOwner"] as! [String: Any]) == NSDictionary(dictionary: updated["entryOwner"] as! [String: Any]) && (initial["entries"] as! NSArray) == (updated["entries"] as! NSArray)); checks += 1
        try refused(.invalidEndpoint) { _ = try graph.encoded(externalPort: 1) }
        try refused(.identityRejected) { _ = try TorProtectedBackendGraph(rootToken: artiToken, arti: arti, transport: pt, entryPort: 19150, peers: [peer]) }
        try refused(.identityRejected) { _ = try TorProtectedBackendGraph(rootToken: root, arti: arti, transport: arti, entryPort: 19150, peers: [peer]) }
        try refused(.invalidEndpoint) { _ = try TorProtectedBackendGraph(rootToken: root, arti: arti, transport: pt, entryPort: 19150, peers: [.init(address: "unresolved.test", port: 443)]) }

        let fm = FileManager.default, scratch = URL(fileURLWithPath: "/private/tmp/ynx-protected-coordinator-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]); defer { try? fm.removeItem(at: scratch) }
        let marker = scratch.appendingPathComponent("original-state-marker"), old = Data("preserved original state".utf8)
        try old.write(to: marker)
        let lease = try TorProtectedRouteProvider.acquireProfile(scratch)
        try refused(.ownershipConflict) { let duplicate = try TorProtectedRouteProvider.acquireProfile(scratch); close(duplicate) }
        precondition(fm.fileExists(atPath: scratch.appendingPathComponent(".ynx-native-route.lock").path)); checks += 1
        _ = flock(lease, LOCK_UN); close(lease)
        let config = scratch.appendingPathComponent("fresh.toml")
        try TorProtectedRouteProvider.writeFreshConfiguration("synthetic private config", to: config)
        try refused(.configurationWriteFailed) { try TorProtectedRouteProvider.writeFreshConfiguration("overwritten", to: config) }
        let readback = try String(contentsOf: config, encoding: .utf8), markerBytes = try Data(contentsOf: marker)
        precondition(readback == "synthetic private config" && markerBytes == old); checks += 1
        let configurationAttributes = try fm.attributesOfItem(atPath: config.path)
        precondition((configurationAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o600); checks += 1
        print("PASS \(checks) new coordinator NoTeam/order/pin/graph/original-lease/fresh-config checks; synthetic authority only; no child/XPC/network/WebKit")
    }
}
