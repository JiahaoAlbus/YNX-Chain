#if YNX_PRIVACY_ACCEPTANCE
import Foundation
import CryptoKit
import YNXBrowserCore

/// Standalone probe main is linked with the ACTUAL consumer/protection/page source and real Core.
/// It never enters product main, NSApplication, profile restore, WK, XPC, child or network startup.
@main enum ProtectedAcceptanceProbe {
    @MainActor static func main() throws {
        var checks: [String] = []
        do { try ProtectedAcceptanceConsumer.preflight(); preconditionFailure("Unconfigured probe unexpectedly admitted") }
        catch ProtectionLeaseFailure.signingNotConfigured { checks.append("actual-consumer-no-team-before-input-or-wk") }
        for mode in [PrivacyRouteMode.tor, .nym] {
            do { _ = try BrowserRouteProtection(acceptanceMode: mode, reviewedRunID: "invalid space", onLeaseLost: { _ in }); preconditionFailure("Invalid run accepted") }
            catch ProtectionLeaseFailure.invalidConfiguration { checks.append("invalid-nonce-before-protection-" + mode.rawValue) }
            do { _ = try BrowserRouteProtection(acceptanceMode: mode, reviewedRunID: "p05-acceptance-no-team", onLeaseLost: { _ in }); preconditionFailure("NoTeam accepted") }
            catch ProtectionLeaseFailure.signingNotConfigured { checks.append("actual-protection-no-team-" + mode.rawValue) }
        }
        precondition(!RoutedPlatformIsolationAdmission.current.permitsWebContent)
        guard CommandLine.arguments.count == 2 else { throw ProtectedAcceptanceFailure.malformedInput }
        let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let manifest = directory.appendingPathComponent("manifest.json"), bootstrap = directory.appendingPathComponent("bootstrap.html")
        let runID = "native-input-only", prefix = "/ynx-route-probe/\(runID)/", origins = ["https://p05-a.trycloudflare.com", "https://p05-b.trycloudflare.com"]
        let object: [String: Any] = ["schema": "P05_PUBLIC_NONCE_FIXTURE_V1", "runID": runID, "origins": origins,
            "publicFixture": ["nonce": runID, "origins": origins], "acceptance": ["schema": "P05_INFLIGHT_ACCEPTANCE_FLOWS_V1", "paths": ["streamDownload": prefix + "stream-download", "longWss": prefix + "long-wss", "sameOriginRedirect": prefix + "redirect-same", "crossOriginRedirect": prefix + "redirect-cross", "downgradeRedirect": prefix + "redirect-http"]]]
        let original = try JSONSerialization.data(withJSONObject: object), html = Data("<html>Only generated input validation bytes; never loaded.</html>".utf8)
        try original.write(to: manifest, options: .withoutOverwriting); try html.write(to: bootstrap, options: .withoutOverwriting)
        for path in [manifest, bootstrap] { try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path) }
        func hash(_ value: Data) -> String { SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined() }
        func read(_ manifestHash: String = "", boot: URL? = nil) throws -> ProtectedAcceptanceConsumer.Input {
            try ProtectedAcceptanceConsumer.Input.read(manifestURL: manifest, expectedManifestSHA256: manifestHash.isEmpty ? hash(try Data(contentsOf: manifest)) : manifestHash, bootstrapURL: boot ?? bootstrap, expectedBootstrapSHA256: hash(html))
        }
        let checked = try read(); precondition(checked.runID == runID); checks.append("private-immutable-nonce-input-accepted-no-wk")
        func reject(_ name: String, _ action: () throws -> Void) { do { try action(); preconditionFailure(name) } catch { checks.append(name) } }
        reject("manifest-hash-mismatch-rejected") { _ = try read(String(repeating: "0", count: 64)) }
        let alias = directory.appendingPathComponent("alias.html"); try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: bootstrap)
        reject("bootstrap-symlink-rejected") { _ = try read(boot: alias) }
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: manifest.path)
        reject("nonprivate-input-permissions-rejected") { _ = try read() }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifest.path)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)
        reject("nonprivate-parent-rejected") { _ = try read() }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        var changed = object; changed["origins"] = ["http://p05-a.trycloudflare.com", "https://p05-b.trycloudflare.com"]
        try JSONSerialization.data(withJSONObject: changed).write(to: manifest)
        reject("http-origin-rejected-even-with-matching-hash") { _ = try read() }
        changed = object; changed["runID"] = "different-run"; try JSONSerialization.data(withJSONObject: changed).write(to: manifest)
        reject("run-nonce-path-binding-rejected") { _ = try read() }
        try original.write(to: manifest)
        let receipt: [String: Any] = ["schema": "P05_ACTUAL_ACCEPTANCE_CONSUMER_PREFLIGHT_V1", "checks": checks, "actualConsumerCompiled": true, "WKCreated": false, "XPCStarted": false, "backendStarted": false, "actualSignedRouteExecution": "NOT_RUN", "productionRouteAdmission": false]
        print(String(data: try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys, .prettyPrinted]), encoding: .utf8)!)
    }
}
#endif
