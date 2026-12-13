import CryptoKit
import Darwin
import Foundation
import Security

private enum PeerFailure: Error { case rejected }

/// This object is retained by the accepted connection alone. No PID-indexed cache
/// survives disconnection, and no caller-supplied bytes can create a binding.
private final class AcceptedPeer: NSObject {
    let team: String
    let token: Data
    let identity: PeerIdentity
    let rule: SecRequirement

    init(team: String, token: Data, identity: PeerIdentity, rule: SecRequirement) {
        self.team = team
        self.token = token
        self.identity = identity
        self.rule = rule
    }
}

private struct PeerIdentity: Equatable {
    let mode: String
    let path: String
    let cdhash: Data
    let parentCDHash: Data
    let browserSHA256: String
}

struct RoutePeer {
    let mode: String
    let audit: String
    let browserSHA256: String
    private weak var connection: NSXPCConnection?
    private let binding: AcceptedPeer

    var parentCodeHash: String { Self.hex(binding.identity.parentCDHash) }
    var routeCodeHash: String { Self.hex(binding.identity.cdhash) }
    var applicationURL: URL {
        URL(fileURLWithPath: binding.identity.path).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
    }

    private static func requirement(_ text: String) throws -> SecRequirement {
        var rule: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &rule) == errSecSuccess,
              let rule else { throw PeerFailure.rejected }
        return rule
    }

    private static func developerID(team: String) throws -> String {
        guard team.utf8.count == 10, team.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) })
        else { throw PeerFailure.rejected }
        return "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"\(team)\""
    }

    private static func hex<S: Sequence>(_ bytes: S) -> String where S.Element == UInt8 {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func canonicalPath(_ path: String) throws -> String {
        guard let bytes = realpath(path, nil) else { throw PeerFailure.rejected }
        defer { free(bytes) }
        return FileManager.default.string(withFileSystemRepresentation: bytes, length: strlen(bytes))
    }

    private static func digestExecutable(_ path: String) throws -> String {
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw PeerFailure.rejected }
        defer { close(fd) }
        var before = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG,
              before.st_size > 0 else { throw PeerFailure.rejected }
        var digest = SHA256()
        var buffer = [UInt8](repeating: 0, count: 65536)
        var size: Int64 = 0
        while true {
            let n = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            if n < 0 && errno == EINTR { continue }
            guard n >= 0 else { throw PeerFailure.rejected }
            if n == 0 { break }
            size += Int64(n)
            guard size <= before.st_size else { throw PeerFailure.rejected }
            digest.update(data: buffer.prefix(n))
        }
        var after = stat()
        guard lstat(path, &after) == 0, after.st_dev == before.st_dev, after.st_ino == before.st_ino,
              size == before.st_size, after.st_size == size,
              after.st_ctimespec.tv_sec == before.st_ctimespec.tv_sec,
              after.st_ctimespec.tv_nsec == before.st_ctimespec.tv_nsec else { throw PeerFailure.rejected }
        return hex(digest.finalize())
    }

    private static func signing(_ code: SecStaticCode, team: String) throws -> [String: Any] {
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let result = info as? [String: Any], result[kSecCodeInfoTeamIdentifier as String] as? String == team,
              let flags = result[kSecCodeInfoFlags as String] as? NSNumber,
              SecCodeSignatureFlags(rawValue: flags.uint32Value).contains(.runtime),
              result[kSecCodeInfoTimestamp as String] is Date else { throw PeerFailure.rejected }
        return result
    }

    private static func sealed(_ url: URL, team: String, rule: SecRequirement, initial: Bool) throws -> [String: Any] {
        var code: SecStaticCode?
        // Full resource verification on admission. Renewals validate the signed
        // executable and Info.plist again and require the original CodeDirectory.
        var flags = kSecCSStrictValidate
        if !initial { flags |= kSecCSDoNotValidateResources }
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: flags), rule) == errSecSuccess
        else { throw PeerFailure.rejected }
        return try signing(code, team: team)
    }

    private static func inspect(_ token: Data, team: String, rule: SecRequirement, initial: Bool) throws -> PeerIdentity {
        guard token.count == 32, let kernelPath = YNXApprovalPeerExecutable(token) else { throw PeerFailure.rejected }
        let path = try canonicalPath(kernelPath)
        var live: SecCode?
        var staticLive: SecStaticCode?
        let attrs = [kSecGuestAttributeAudit as String: token] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &live) == errSecSuccess, let live,
              SecCodeCheckValidity(live, [], rule) == errSecSuccess,
              SecCodeCopyStaticCode(live, [], &staticLive) == errSecSuccess, let staticLive else { throw PeerFailure.rejected }
        let signed = try signing(staticLive, team: team)
        guard let identifier = signed[kSecCodeInfoIdentifier as String] as? String,
              let liveHash = signed[kSecCodeInfoUnique as String] as? Data, liveHash.count == 20,
              let executable = signed[kSecCodeInfoMainExecutable as String] as? URL,
              try canonicalPath(executable.path) == path else { throw PeerFailure.rejected }

        let mode: String
        let helperName: String
        switch identifier {
        case "com.ynxweb4.browser.route.tor": (mode, helperName) = ("tor", "YNX Tor Route.app")
        case "com.ynxweb4.browser.route.nym": (mode, helperName) = ("nym", "YNX Nym Route.app")
        default: throw PeerFailure.rejected
        }
        let helper = URL(fileURLWithPath: path).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let parent = helper.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard parent.pathExtension == "app",
              parent.appendingPathComponent("Contents/Helpers/\(helperName)/Contents/MacOS/YNXBrowserNative").path == path
        else { throw PeerFailure.rejected }

        let helperInfo = try sealed(helper, team: team, rule: rule, initial: initial)
        let parentRule = try requirement(developerID(team: team) + " and identifier \"com.ynxweb4.browser.macos\"")
        let parentInfo = try sealed(parent, team: team, rule: parentRule, initial: initial)
        guard helperInfo[kSecCodeInfoUnique as String] as? Data == liveHash,
              let hp = helperInfo[kSecCodeInfoPList as String] as? [String: Any],
              hp["CFBundleIdentifier"] as? String == identifier, hp["YNXPrivacyRouteMode"] as? String == mode,
              hp["CFBundleExecutable"] as? String == "YNXBrowserNative", hp["YNXReviewedTeamIdentifier"] as? String == team,
              let parentHash = parentInfo[kSecCodeInfoUnique as String] as? Data, parentHash.count == 20,
              let pp = parentInfo[kSecCodeInfoPList as String] as? [String: Any],
              pp["YNXReviewedTeamIdentifier"] as? String == team, pp["CFBundleIdentifier"] as? String == "com.ynxweb4.browser.macos",
              let pins = pp["YNXRoutedExecutableSHA256"] as? [String: String] else { throw PeerFailure.rejected }
        let hash = try digestExecutable(path)
        guard pins[mode] == hash, let currentPath = YNXApprovalPeerExecutable(token), try canonicalPath(currentPath) == path,
              SecCodeCheckValidity(live, [], rule) == errSecSuccess else { throw PeerFailure.rejected }
        return PeerIdentity(mode: mode, path: path, cdhash: liveHash, parentCDHash: parentHash, browserSHA256: hash)
    }

    /// Called exactly once by the listener before exporting/resuming the connection.
    static func prepare(connection: NSXPCConnection, team: String) throws {
        let anchor = try developerID(team: team)
        guard let token = YNXApprovalPeerToken(connection) else { throw PeerFailure.rejected }
        let both = "(identifier \"com.ynxweb4.browser.route.tor\" or identifier \"com.ynxweb4.browser.route.nym\")"
        let identity = try inspect(token, team: team, rule: requirement(anchor + " and " + both), initial: true)
        // The XPC runtime enforces this same exact executable requirement on messages.
        let text = anchor + " and identifier \"com.ynxweb4.browser.route.\(identity.mode)\" and cdhash H\"\(hex(identity.cdhash))\""
        let rule = try requirement(text)
        let bound = AcceptedPeer(team: team, token: token, identity: identity, rule: rule)
        guard YNXApprovalPeerToken(connection) == token, YNXApprovalInstallPeer(connection, text, bound)
        else { throw PeerFailure.rejected }
    }

    static func authenticate(connection: NSXPCConnection, team: String, auditToken: Data) throws -> RoutePeer {
        guard auditToken.count == 32, let bound = YNXApprovalPeerBinding(connection) as? AcceptedPeer,
              bound.team == team, bound.token == auditToken else { throw PeerFailure.rejected }
        let peer = RoutePeer(mode: bound.identity.mode, audit: hex(SHA256.hash(data: bound.token)),
                             browserSHA256: bound.identity.browserSHA256, connection: connection, binding: bound)
        try peer.validate()
        return peer
    }

    func validate() throws {
        guard let connection, YNXApprovalPeerBinding(connection) === binding,
              YNXApprovalPeerToken(connection) == binding.token,
              try Self.inspect(binding.token, team: binding.team, rule: binding.rule, initial: false) == binding.identity,
              YNXApprovalPeerToken(connection) == binding.token else { throw PeerFailure.rejected }
    }
}
