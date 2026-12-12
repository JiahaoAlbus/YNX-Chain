import Foundation
import Darwin

@main enum BundledTorBackendProbe {
    @MainActor static func main() async throws {
        let fm = FileManager.default
        // macOS Foundation retains the /var compatibility alias even after resolvingSymlinks;
        // use its physical /private/tmp directory so ancestor no-follow checks remain meaningful.
        let scratch = URL(fileURLWithPath: "/private/tmp", isDirectory: true).appendingPathComponent("ynx-bundled-tor-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: scratch) }
        let fixture = scratch.appendingPathComponent("resources", isDirectory: true)
        try fm.createDirectory(at: fixture, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var checks = 0
        func expect(_ failure: BundledTorBackend.Failure, _ body: () throws -> Void) throws {
            do { try body(); preconditionFailure("expected fail-closed \(failure)") }
            catch let error as BundledTorBackend.Failure { precondition(error == failure, "check \(checks + 1): unexpected failure category \(error), expected \(failure)"); checks += 1 }
        }
        func manifest(_ fields: [String: String]? = nil) throws {
            try JSONSerialization.data(withJSONObject: fields ?? BundledTorBackend.manifestFields, options: [.sortedKeys]).write(to: fixture.appendingPathComponent("manifest.json"))
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fixture.appendingPathComponent("manifest.json").path)
        }
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        var modified = BundledTorBackend.manifestFields
        modified["privateBridges"] = "DO_NOT_DISCLOSE_TEST_SENTINEL"
        try manifest(modified)
        try expect(.manifestRejected) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        modified = BundledTorBackend.manifestFields; modified["artiExecutable"] = "../../escape"
        try manifest(modified)
        try expect(.manifestRejected) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        try manifest()
        for name in ["arti", "lyrebird", "public-bridges.json"] {
            try Data("deliberately unverified synthetic bytes".utf8).write(to: fixture.appendingPathComponent(name))
            try fm.setAttributes([.posixPermissions: name.hasSuffix("json") ? 0o600 : 0o700], ofItemAtPath: fixture.appendingPathComponent(name).path)
        }
        try expect(.digestMismatch) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        let executable = fixture.appendingPathComponent("arti"), saved = fixture.appendingPathComponent("saved-arti")
        try fm.moveItem(at: executable, to: saved)
        try fm.createSymbolicLink(at: executable, withDestinationURL: saved)
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        try fm.removeItem(at: executable); try fm.linkItem(at: saved, to: executable)
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        try fm.removeItem(at: executable); try fm.moveItem(at: saved, to: executable)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: executable.path)
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        try fm.setAttributes([.posixPermissions: 0o620], ofItemAtPath: fixture.appendingPathComponent("manifest.json").path)
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: fixture) }
        let alias = scratch.appendingPathComponent("alias", isDirectory: true)
        try fm.createSymbolicLink(at: alias, withDestinationURL: fixture)
        try expect(.unsafeFile) { _ = try BundledTorBackend.load(resourceDirectory: alias) }

        if CommandLine.arguments.count == 2 {
            let supply = try BundledTorBackend.load(resourceDirectory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
            precondition(supply.pin.binarySHA256 == BundledTorBackend.artiSHA256 && supply.pin.version == "2.7.0"); checks += 1
            precondition(supply.publicBridge.lines.count == 7); checks += 1
            let support = scratch.appendingPathComponent("support", isDirectory: true)
            try fm.createDirectory(at: support, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            let prepared = try supply.prepareProfile(applicationSupport: support)
            let attributes = try fm.attributesOfItem(atPath: prepared.directory.path)
            precondition((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o700); checks += 1
            let marker = prepared.directory.appendingPathComponent("existing-state-marker")
            try Data("preserve original bytes".utf8).write(to: marker)
            let reused = try supply.prepareProfile(applicationSupport: support)
            let preservedMarker = try Data(contentsOf: marker)
            precondition(reused.directory == prepared.directory && preservedMarker == Data("preserve original bytes".utf8)); checks += 1
            let provider = prepared.makeProvider()
            do { _ = try await provider.start(); preconditionFailure("production admission must remain false") } catch { checks += 1 }
            await provider.stop()
            try expect(.bridgesMissing) { _ = try supply.prepareProfile(applicationSupport: support, bridgeSource: .privateProfileFile) }
            let privateFile = prepared.directory.appendingPathComponent("bridges.json")
            let privateBytes = try JSONSerialization.data(withJSONObject: ["schema": "ynx-private-tor-bridges-v1", "obfs4": supply.publicBridge.lines])
            try privateBytes.write(to: privateFile); try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: privateFile.path)
            let privatePrepared = try supply.prepareProfile(applicationSupport: support, bridgeSource: .privateProfileFile)
            precondition(privatePrepared.bridge.lines == supply.publicBridge.lines); checks += 1
            try fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: privateFile.path)
            try expect(.bridgesRejected) { _ = try supply.prepareProfile(applicationSupport: support, bridgeSource: .privateProfileFile) }
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: prepared.directory.path)
            try expect(.unsafeProfile) { _ = try supply.prepareProfile(applicationSupport: support) }
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: prepared.directory.path)
            let otherSupport = scratch.appendingPathComponent("symlink-support", isDirectory: true)
            try fm.createDirectory(at: otherSupport, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            try fm.createSymbolicLink(at: otherSupport.appendingPathComponent("YNX Browser Route State"), withDestinationURL: support.appendingPathComponent("YNX Browser Route State"))
            try expect(.unsafeProfile) { _ = try supply.prepareProfile(applicationSupport: otherSupport) }
        } else { precondition(CommandLine.arguments.count == 1) }
        print("PASS \(checks) bundled Tor supply/profile checks; \(CommandLine.arguments.count == 2 ? "real fixed bundle intake" : "synthetic negative CI cases only"); no backend subprocess/network/WebKit")
    }
}
