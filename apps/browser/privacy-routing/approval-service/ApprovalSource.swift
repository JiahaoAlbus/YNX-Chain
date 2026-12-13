import Foundation
import CryptoKit
import Security
import IOKit
import Darwin

// Public pins are generated at compile time by the release owner, before signing
// this service and pinning its exact signed CDHash in the Browser client.
struct ApprovalPins: Sendable {
    let team: String
    let decisionPublicKey: Data
    let reviewPublicKey: Data
    static var installed: Self? {
        #if YNX_APPROVAL_RELEASE
        return releasePins
        #else
        return nil
        #endif
    }
}

struct ApprovalSource: Sendable {
    static let identifier = "com.ynxweb4.browser.routeapproval"
    static let executable = "/Library/PrivilegedHelperTools/" + identifier
    static let directory = "/Library/Application Support/YNX/RouteApproval"
    private let pins: ApprovalPins
    var team: String { pins.team }
    let device: String

    init(pins: ApprovalPins) throws {
        guard pins.team.wholeMatch(of: #/^[A-Z0-9]{10}$/#) != nil,
              pins.decisionPublicKey != pins.reviewPublicKey,
              [pins.decisionPublicKey, pins.reviewPublicKey].allSatisfy({ $0.count == 32 && $0.contains { $0 != 0 } })
            else { throw ApprovalFailure.rejected }
        self.pins = pins
        // A per-device online key, scoped to one team and the local machine.
        // Only the digest is ever returned. This is not remote hardware attestation.
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
        guard service != IO_OBJECT_NULL else { throw ApprovalFailure.rejected }
        defer { IOObjectRelease(service) }
        guard let raw = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString,
              kCFAllocatorDefault, 0)?.takeRetainedValue() as? String, let id = UUID(uuidString: raw),
              id.uuidString != "00000000-0000-0000-0000-000000000000" else { throw ApprovalFailure.rejected }
        device = Wire.hash(Data("YNX/P05/route-device/v1\0\(pins.team)\0\(id.uuidString)\0".utf8) + pins.decisionPublicKey)
    }

    static func checkInstallation(team: String) throws {
        guard geteuid() == 0, Bundle.main.executableURL?.path == executable else { throw ApprovalFailure.rejected }
        var own: SecCode?, rule: SecRequirement?
        let req = "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
              SecRequirementCreateWithString(req as CFString, [], &rule) == errSecSuccess, let rule,
              SecCodeCheckValidity(own, [], rule) == errSecSuccess else { throw ApprovalFailure.rejected }
    }

    enum ManagedTransition: Error { case publishingNetworkScope }
    // Check both before and after reading each lease input. A paused job can
    // still be resident, so stopping launchd alone is not a revocation check.
    static func checkNoTransitions(_ dir:Int32, networkMode:String?) throws {
        func absent(_ name:String) throws -> Bool {
            var st = stat()
            if fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW) == 0 { return false }
            guard errno == ENOENT else { throw ApprovalFailure.rejected }
            return true
        }
        for name in ["issuer-transition.json","issuer-paused.json","key-transition.json"] {
            guard try absent(name) else { throw ApprovalFailure.rejected }
        }
        if let mode = networkMode {
            guard ["tor","nym"].contains(mode) else { throw ApprovalFailure.rejected }
            if try !absent(mode + "-scope-transition.json") { throw ManagedTransition.publishingNetworkScope }
        }
    }

    private static func checkManaged(_ parent:Int32, networkMode:String?) throws {
        let fd = openat(parent,"managed",O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw ApprovalFailure.rejected }
        defer { close(fd) }
        var st = stat(), place = stat()
        guard fstat(fd,&st) == 0, st.st_uid == 0, st.st_gid == 0, st.st_mode & 0o7777 == 0o700
        else { throw ApprovalFailure.rejected }
        try checkNoTransitions(fd,networkMode:networkMode)
        guard fstatat(parent,"managed",&place,AT_SYMLINK_NOFOLLOW) == 0, st.st_dev == place.st_dev,
              st.st_ino == place.st_ino, st.st_mode == place.st_mode, st.st_uid == place.st_uid,
              st.st_gid == place.st_gid else { throw ApprovalFailure.rejected }
    }

    // Root-owned, regular, bounded policy inputs. Use openat all the way from /
    // and re-check inode/metadata after reading so a partial update fails closed.
    private static func readEvidence(_ mode: String, measuring: Bool = false, network: Bool = false) throws -> Data {
        guard ["tor","nym"].contains(mode) else { throw ApprovalFailure.rejected }
        var parent = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard parent >= 0 else { throw ApprovalFailure.rejected }
        defer { close(parent) }
        for name in directory.split(separator: "/") {
            let next = openat(parent, String(name), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_DIRECTORY)
            guard next >= 0 else { throw ApprovalFailure.rejected }
            close(parent)
            parent = next
            var s = stat()
            guard fstat(next, &s) == 0, s.st_uid == 0, (s.st_mode & 0o002) == 0,
                  (s.st_mode & 0o020) == 0 || (s.st_gid == 80 && (name == "Application Support" || name == "Library"))
                else { throw ApprovalFailure.rejected }
        }
        try checkManaged(parent,networkMode:network ? mode:nil)
        let name = mode + (network ? ".network-measurement.json" : measuring ? ".measurement.json" : ".evidence.json")
        let fd = openat(parent, name, O_CLOEXEC | O_NONBLOCK | O_RDONLY | O_NOFOLLOW)
        guard fd >= 0 else { throw ApprovalFailure.rejected }
        defer { close(fd) }
        var s = stat(), after = stat()
        guard fstat(fd, &s) == 0, (s.st_mode & S_IFMT) == S_IFREG,
              s.st_uid == 0, (s.st_mode & 0o022) == 0, s.st_nlink == 1,
              (1...131072).contains(s.st_size) else { throw ApprovalFailure.rejected }
        var bytes = Data(count: Int(s.st_size))
        let n = bytes.withUnsafeMutableBytes { read(fd, $0.baseAddress!, $0.count) }
        guard n == bytes.count, fstatat(parent, name, &after, AT_SYMLINK_NOFOLLOW) == 0,
              after.st_dev == s.st_dev, after.st_ino == s.st_ino, after.st_size == s.st_size,
              after.st_ctimespec.tv_sec == s.st_ctimespec.tv_sec, after.st_ctimespec.tv_nsec == s.st_ctimespec.tv_nsec
            else { throw ApprovalFailure.rejected }
        try checkManaged(parent,networkMode:network ? mode:nil)
        return bytes
    }
    func current(mode: String) throws -> ReviewedEvidence {
        try ReviewedEvidence.verify(envelope: Self.readEvidence(mode), publicKey: pins.reviewPublicKey, now: Date())
    }

    func measurement(mode: String, digest: String) throws -> MeasurementScope {
        #if YNX_APPROVAL_RELEASE
        let wrap = try MeasurementWire.decode(MeasurementEnvelope.self, Self.readEvidence(mode, measuring: true))
        let scope = try wrap.verified(key: pins.reviewPublicKey, now: Date())
        guard MeasurementWire.hash(wrap.payload) == digest, scope.mode == mode, scope.deviceBinding == device,
              scope.buildNumber == ApprovalPins.releaseBuildNumber,
              scope.decisionPublicKeySHA256 == MeasurementWire.hash(pins.decisionPublicKey) else {
            throw MeasurementError.scope
        }
        return scope
        #else
        throw MeasurementError.scope
        #endif
    }

    // launchd system domain uses the System file-based keychain. No interaction,
    // export files, process arguments, environment credentials, key generation or fallback.
    func signDecision(_ payload: Data) throws -> Data {
        try sign(payload, domain: Data("YNX/P05/route-review/v1\0".utf8))
    }

    func reviewedNetworkDigest(mode: String) throws -> String {
        let wrap = try MeasurementWire.decode(MeasurementEnvelope.self, Self.readEvidence(mode,network:true))
        let digest = MeasurementWire.hash(wrap.payload)
        guard try networkScope(mode:mode,digest:digest).1 == MeasurementWire.bytes(wrap)
        else { throw MeasurementError.scope }
        return digest
    }
    func networkScope(mode: String, digest: String) throws -> (NetworkMeasurementScope,Data) {
        #if YNX_APPROVAL_RELEASE
        guard ["tor","nym"].contains(mode) else { throw MeasurementError.protection }
        let bytes = try Self.readEvidence(mode, network:true)
        let wrap = try MeasurementWire.decode(MeasurementEnvelope.self,bytes)
        let scope = try NetworkMeasurementScope.verify(wrap,key:pins.reviewPublicKey,now:Date())
        guard scope.mode == mode, scope.buildNumber == ApprovalPins.releaseBuildNumber,
              scope.deviceBinding == device, MeasurementWire.hash(wrap.payload) == digest,
              scope.decisionPublicKeySHA256 == MeasurementWire.hash(pins.decisionPublicKey)
        else { throw MeasurementError.artifact }
        return (scope,bytes)
        #else
        throw MeasurementError.protection
        #endif
    }
    func signNetwork(_ lease: NetworkMeasurementLease) throws -> Data {
        try sign(MeasurementWire.bytes(lease),domain:NetworkMeasurementScope.leaseDomain)
    }
    func signObservation(_ lease: MeasurementLease) throws -> Data {
        try sign(MeasurementWire.bytes(lease), domain: MeasurementWire.leaseDomain)
    }

    private func sign(_ payload: Data, domain: Data) throws -> Data {
        var keychain: SecKeychain?
        guard SecKeychainOpen("/Library/Keychains/System.keychain", &keychain) == errSecSuccess,
              let keychain else { throw ApprovalFailure.rejected }
        let query: [CFString: Any] = [
            kSecClass:kSecClassGenericPassword, kSecAttrService: Self.identifier,
            kSecAttrAccount: "decision-v1." + team, kSecMatchSearchList:[keychain],
            kSecMatchLimit:kSecMatchLimitOne, kSecReturnData:true,
            kSecUseAuthenticationUI:kSecUseAuthenticationUIFail
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, var bytes = item as? Data
            else { throw ApprovalFailure.rejected }
        item = nil
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        guard bytes.count == 32 else { throw ApprovalFailure.rejected }
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: bytes)
        guard key.publicKey.rawRepresentation == pins.decisionPublicKey else { throw ApprovalFailure.rejected }
        return try key.signature(for: domain + payload)
    }
}
