import Foundation
import CryptoKit
import Security
import Darwin

public enum BundledNymSupplyError: Error, Equatable {
    case invalidManifest, invalidProvenance, invalidSignature, packageIdentityMismatch, inactivePresign
    case unsafePath, unexpectedResource, missingResource, runtimeMismatch
    case invalidProfile, missingProfile, unsafeProfilePermissions, staleDirectory
}

/// Must come from the caller's trusted package receipt/verified process dispatch, never this
/// bundle's supply manifest. An ad-hoc identity is local QA identity, not publisher authority.
public struct NymCodeSignatureIdentity: Sendable, Equatable {
    public let identifier: String
    public let codeDirectoryHash: String
    public let teamIdentifier: String?
    public init(identifier: String, codeDirectoryHash: String, teamIdentifier: String?) throws {
        guard !identifier.isEmpty, identifier.utf8.count <= 200,
              codeDirectoryHash.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
              teamIdentifier == nil || teamIdentifier!.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else { throw BundledNymSupplyError.invalidSignature }
        self.identifier = identifier; self.codeDirectoryHash = codeDirectoryHash; self.teamIdentifier = teamIdentifier
    }
}

public struct NymDedicatedProfile: Sendable {
    public let id: String
    public let configSHA256: String
    public init(id: String, configSHA256: String) throws {
        guard id.range(of: "^ynx-route-bundled-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$", options: .regularExpression) != nil,
              configSHA256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw BundledNymSupplyError.invalidProfile }
        self.id = id; self.configSHA256 = configSHA256
    }
}

/// In-memory results of the caller's latest normal-TLS directory/epoch retrieval. Not a bundle
/// resource or a cached readiness grant. The factory additionally applies the existing selector.
public struct NymLatestDirectoryInput: Sendable {
    public let basic: Data
    public let described: Data
    public let epoch: Data
    public let receivedAt: Date
    public init(basic: Data, described: Data, epoch: Data, receivedAt: Date) {
        self.basic = basic; self.described = described; self.epoch = epoch; self.receivedAt = receivedAt
    }
}

/// Offline supply and plan factory only. It never creates/copies keys, initializes, executes a
/// client, opens a socket, changes platform admission, or replaces the existing route lifecycle.
public struct BundledNymSupply: Sendable {
    public static let runtimeSHA256 = BundledNymBuildPins.runtimeSHA256
    public static let runtimeBytes = BundledNymBuildPins.runtimeBytes
    public static let runtimeRequirement: String = {
        let identity = "identifier \"\(BundledNymBuildPins.identifier)\" and cdhash H\"\(BundledNymBuildPins.cdHash)\""
        guard let team = BundledNymBuildPins.team else { return identity }
        return "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"\(team)\" and " + identity
    }()
    public static let resourcePath = "Contents/Resources/NymRuntime"
    private static let provenance: [String: String] = {
        var files = ["recovery-overlay-pin.json": BundledNymBuildPins.overlayPinSHA256,
                     "resume-unconfigured.patch": BundledNymBuildPins.overlayPatchSHA256,
                     "build-receipt.json": BundledNymBuildPins.buildReceiptSHA256,
                     "LICENSE.Apache-2.0.txt": BundledNymBuildPins.licenseSHA256]
        files["successor.patch"] = BundledNymBuildPins.successorPatchSHA256
        return files
    }()
    public static let resourceNames = Set(provenance.keys).union(["manifest.json", "nym-socks5-client"])
    static let manifestSHA256 = BundledNymBuildPins.manifestSHA256
    static let overlayPinSHA256 = BundledNymBuildPins.overlayPinSHA256
    static let patchSHA256 = BundledNymBuildPins.overlayPatchSHA256
    static let receiptSHA256 = BundledNymBuildPins.buildReceiptSHA256
    static let licenseSHA256 = BundledNymBuildPins.licenseSHA256
    static let archiveSHA256 = BundledNymBuildPins.sourceArchiveSHA256
    static let lockSHA256 = BundledNymBuildPins.cargoLockSHA256
    static let sourceTreeSHA256 = BundledNymBuildPins.sourceTreeSHA256
    public let executable: URL
    public let packageIdentity: NymCodeSignatureIdentity
    public let artifactClass = "YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL"
    private let application: URL
    private init(application: URL, executable: URL, identity: NymCodeSignatureIdentity) {
        self.application = application; self.executable = executable; self.packageIdentity = identity
    }

    public static func load(bundle: Bundle = .main, expectedPackageIdentity: NymCodeSignatureIdentity) throws -> Self {
        try load(application: bundle.bundleURL, expectedPackageIdentity: expectedPackageIdentity)
    }
    public static func load(application: URL, expectedPackageIdentity: NymCodeSignatureIdentity) throws -> Self {
        // A pre-sign inventory can be inspected but cannot issue a process handle,
        // including to the initial-directory or helper paths which precede makePlan.
        guard !isInactivePresign else { throw BundledNymSupplyError.inactivePresign }
        return try verifiedSupply(application: application, expectedPackageIdentity: expectedPackageIdentity)
    }

    static var isInactivePresign: Bool {
        BundledNymBuildPins.team == nil && BundledNymBuildPins.preSignRuntimeSHA256 != nil
    }

    static func auditInstalledResources(application: URL, expectedPackageIdentity: NymCodeSignatureIdentity) throws {
        _ = try verifiedSupply(application: application, expectedPackageIdentity: expectedPackageIdentity)
    }

    private static func verifiedSupply(application: URL, expectedPackageIdentity: NymCodeSignatureIdentity) throws -> Self {
        try canonical(application)
        let actual = try signatureIdentity(at: application)
        guard actual == expectedPackageIdentity else { throw BundledNymSupplyError.packageIdentityMismatch }
        let root = application.appendingPathComponent(resourcePath, isDirectory: true)
        try validateLayout(root)
        try validateManifest(read(root.appendingPathComponent("manifest.json"), limit: 32_768))
        for (name, expected) in provenance {
            guard digest(try read(root.appendingPathComponent(name), limit: 1_048_576)) == expected else { throw BundledNymSupplyError.invalidProvenance }
        }
        let pin = try JSONSerialization.jsonObject(with: read(root.appendingPathComponent("recovery-overlay-pin.json"), limit: 65_536)) as? [String: Any]
        let progress = BundledNymBuildPins.successorPatchSHA256 != nil
        guard let files = pin?["files"] as? [String: Any], files.count == (progress ? 3 : 33),
              pin?["baseCommit"] as? String == NymRouteDependency.sourceCommit,
              pin?["schema"] as? String == (progress ? "YNX_NYM_DIRECTORY_PROGRESS_SOURCE_V1" : "YNX_NYM_PROTECTED_NUMERIC_SOURCE_V1"),
              pin?["sourceFiles"] as? Int == BundledNymBuildPins.sourceFileCount,
              pin?["preSignRuntimeSHA256"] as? String == BundledNymBuildPins.preSignRuntimeSHA256,
              pin?["sourceTreeSHA256"] as? String == Self.sourceTreeSHA256,
              pin?["successorLockSHA256"] as? String == Self.lockSHA256 else { throw BundledNymSupplyError.invalidProvenance }
        let executable = root.appendingPathComponent("nym-socks5-client")
        let bytes = try read(executable, limit: runtimeBytes)
        guard bytes.count == runtimeBytes, digest(bytes) == runtimeSHA256,
              Array(bytes.prefix(8)) == [0xcf,0xfa,0xed,0xfe,0x0c,0,0,1],
              FileManager.default.isExecutableFile(atPath: executable.path) else { throw BundledNymSupplyError.runtimeMismatch }
        let runtimeIdentity = try signatureIdentity(at: executable, requirement: runtimeRequirement)
        guard runtimeIdentity.identifier == BundledNymBuildPins.identifier,
              runtimeIdentity.codeDirectoryHash == BundledNymBuildPins.cdHash,
              runtimeIdentity.teamIdentifier == BundledNymBuildPins.team,
              BundledNymBuildPins.team == nil || actual.teamIdentifier == BundledNymBuildPins.team
        else { throw BundledNymSupplyError.invalidSignature }
        return Self(application: application, executable: executable, identity: actual)
    }

    public func makePlan(profile: NymDedicatedProfile, latestDirectory: NymLatestDirectoryInput,
                         port: UInt16, now: Date = Date()) throws -> NymRouteLaunchPlan {
        guard (-5...120).contains(now.timeIntervalSince(latestDirectory.receivedAt)) else { throw BundledNymSupplyError.staleDirectory }
        let supply = try Self.load(application: application, expectedPackageIdentity: packageIdentity)
        let selection = try NymActiveDirectorySelector.select(basic: latestDirectory.basic, described: latestDirectory.described, epoch: latestDirectory.epoch, now: now)
        let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".nym/socks5-clients", isDirectory: true)
        try Self.validateProfile(profile, profilesRoot: root)
        return try NymRouteLaunchPlan(executable: supply.executable, executableSHA256: Self.runtimeSHA256,
                                     profileID: profile.id, profileSHA256: profile.configSHA256,
                                     provider: selection.requester, port: port, directorySelection: selection)
    }

    /// Read-only component comparison for the independently signed measurement scope.
    /// This returns DATA, never a qualification, Root, control lease or execution permit.
    /// The compiled supply still decides which signed runtime this application can load.
    public func measurementComponentSHA256(probeSHA256: String, proofResponseSHA256: String) throws -> [String: String] {
        _ = try Self.load(application: application, expectedPackageIdentity: packageIdentity)
        var components = ["manifest": Self.manifestSHA256, "nym": Self.runtimeSHA256,
                          "probe": probeSHA256, "proofResponse": proofResponseSHA256]
        components["successor"] = BundledNymBuildPins.successorPatchSHA256
        return try Self.checkedMeasurementComponents(components,
            preSignRuntimeSHA256: BundledNymBuildPins.preSignRuntimeSHA256,
            runtimeTeam: BundledNymBuildPins.team, packageTeam: packageIdentity.teamIdentifier)
    }

    // Pure contract checking only. Positive DATA controls do not verify a signature.
    static func checkedMeasurementComponents(_ components: [String: String], preSignRuntimeSHA256: String?,
                                            runtimeTeam: String?, packageTeam: String?) throws -> [String: String] {
        guard Set(components.keys) == ["manifest", "nym", "probe", "successor", "proofResponse"],
              components.values.allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
                  && $0 != String(repeating: "0", count: 64) }),
              let runtimeTeam, runtimeTeam.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil,
              runtimeTeam == packageTeam,
              preSignRuntimeSHA256 == "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928",
              components["successor"] == "bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761"
        else { throw BundledNymSupplyError.invalidProvenance }
        return components
    }

    // Internal seams test read-only validation against public synthetic files, never real keys.
    static func validateManifest(_ data: Data) throws {
        guard digest(data) == manifestSHA256 else { throw BundledNymSupplyError.invalidManifest }
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw BundledNymSupplyError.invalidManifest }
        var strings = ["schema":"YNX_BUNDLED_NYM_SUPPLY_V2", "runtimeContract":"ynx-protected-numeric-v2", "artifactClass":"YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL",
                       "sourceCommit":NymRouteDependency.sourceCommit, "clientVersion":NymRouteDependency.clientVersion,
                       "sourceArchiveSHA256":archiveSHA256, "cargoLockSHA256":lockSHA256,
                       "sourceTreeSHA256":sourceTreeSHA256, "overlayPinSHA256":overlayPinSHA256,
                       "overlayPatchSHA256":patchSHA256, "buildReceiptSHA256":receiptSHA256,
                       "licenseSHA256":licenseSHA256, "license":"Apache-2.0", "runtimeFile":"nym-socks5-client", "runtimeSHA256":runtimeSHA256]
        if BundledNymBuildPins.team != nil || isInactivePresign {
            strings["runtimeIdentifier"] = BundledNymBuildPins.identifier
            strings["runtimeCDHash"] = BundledNymBuildPins.cdHash
            if isInactivePresign {
                guard manifestSHA256 == "b1378f980624e779d06ba4fc421603237885fc9a88b1c346f984c2bc49e8497e",
                      BundledNymBuildPins.preSignRuntimeSHA256 == runtimeSHA256 else {
                    throw BundledNymSupplyError.invalidManifest
                }
                strings["distribution"] = "presign-inactive"
            } else {
                strings["runtimeTeamIdentifier"] = BundledNymBuildPins.team
            }
            strings["preSignRuntimeSHA256"] = BundledNymBuildPins.preSignRuntimeSHA256
            strings["successorPatchSHA256"] = BundledNymBuildPins.successorPatchSHA256
        }
        let keys = Set(strings.keys).union(["runtimeBytes", "sourceFileCount"])
        guard Set(object.keys) == keys, strings.allSatisfy({ object[$0.key] as? String == $0.value }),
              object["runtimeBytes"] as? Int == runtimeBytes, object["sourceFileCount"] as? Int == BundledNymBuildPins.sourceFileCount else { throw BundledNymSupplyError.invalidManifest }
    }
    static func validateLayout(_ root: URL) throws {
        try canonical(root)
        _ = try metadata(root, directory: true, restricted: false)
        let names = try FileManager.default.contentsOfDirectory(atPath: root.path)
        guard Set(names) == resourceNames else { throw BundledNymSupplyError.unexpectedResource }
        for name in names { try canonical(root.appendingPathComponent(name)); _ = try metadata(root.appendingPathComponent(name), directory: false, restricted: false) }
    }
    static func validateProfile(_ profile: NymDedicatedProfile, profilesRoot: URL) throws {
        let root = profilesRoot.appendingPathComponent(profile.id, isDirectory: true)
        for url in [root, root.appendingPathComponent("config"), root.appendingPathComponent("data")] {
            try canonical(url); _ = try metadata(url, directory: true, restricted: true)
        }
        let config = root.appendingPathComponent("config/config.toml")
        _ = try metadata(config, directory: false, restricted: true)
        let bytes = try read(config, limit: 131_072)
        guard digest(bytes) == profile.configSHA256, let text = String(data: bytes, encoding: .utf8),
              !text.contains("'''"), !text.contains("\"\"\"") else { throw BundledNymSupplyError.invalidProfile }
        let paths = ["keys.private_identity_key_file":"private_identity.pem", "keys.public_identity_key_file":"public_identity.pem",
                     "keys.private_encryption_key_file":"private_encryption.pem", "keys.public_encryption_key_file":"public_encryption.pem",
                     "keys.ack_key_file":"ack_key.pem", "credentials_database":"credentials_database.db",
                     "credential_requests_database":"credential_requests.db", "reply_surb_database":"persistent_reply_store.sqlite",
                     "gateway_registrations":"gateways_registrations.sqlite"]
        var section = "", found: Set<String> = [], identity = false
        for raw in text.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            if line.hasPrefix("[") {
                if line.contains("storage_paths"), line != "[storage_paths]" { throw BundledNymSupplyError.invalidProfile }
                section = line; continue
            }
            if section == "[storage_paths]" {
                guard let split = line.firstIndex(of: "=") else { throw BundledNymSupplyError.invalidProfile }
                let key = line[..<split].trimmingCharacters(in: .whitespaces)
                guard let name = paths[key], found.insert(key).inserted,
                      try literal(String(line[line.index(after: split)...])) == root.appendingPathComponent("data/\(name)").path else { throw BundledNymSupplyError.invalidProfile }
            } else if section == "[core.client]", line.hasPrefix("id ") || line.hasPrefix("id=") {
                guard !identity, let split = line.firstIndex(of: "="), try literal(String(line[line.index(after: split)...])) == profile.id else { throw BundledNymSupplyError.invalidProfile }
                identity = true
            }
        }
        guard found == Set(paths.keys), identity else { throw BundledNymSupplyError.invalidProfile }
        for name in paths.values {
            let url = root.appendingPathComponent("data/\(name)")
            var existing = stat()
            if lstat(url.path, &existing) == 0 {
                // fileExists follows symlinks: a dangling link must not masquerade as an
                // optional absent database that the client would later create outside scope.
                try canonical(url); _ = try metadata(url, directory: false, restricted: true)
            } else if errno != ENOENT || name.hasSuffix(".pem") || name == "gateways_registrations.sqlite" {
                throw BundledNymSupplyError.missingProfile
            }
        }
    }
    private static func literal(_ value: String) throws -> String {
        let value = value.trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("'"), value.hasSuffix("'"), value.count >= 2 { return String(value.dropFirst().dropLast()) }
        if value.hasPrefix("\""), let data = value.data(using: .utf8), let decoded = try? JSONDecoder().decode(String.self, from: data) { return decoded }
        throw BundledNymSupplyError.invalidProfile
    }
    static func signatureIdentity(at url: URL, requirement text: String? = nil) throws -> NymCodeSignatureIdentity {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(url as CFURL, SecCSFlags(), &code) == errSecSuccess, let code else { throw BundledNymSupplyError.invalidSignature }
        var requirement: SecRequirement?
        if let text, SecRequirementCreateWithString(text as CFString, SecCSFlags(), &requirement) != errSecSuccess { throw BundledNymSupplyError.invalidSignature }
        guard SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess else { throw BundledNymSupplyError.invalidSignature }
        var data: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &data) == errSecSuccess,
              let info = data as? [String: Any], let identifier = info[kSecCodeInfoIdentifier as String] as? String,
              let hash = info[kSecCodeInfoUnique as String] as? Data else { throw BundledNymSupplyError.invalidSignature }
        return try NymCodeSignatureIdentity(identifier: identifier, codeDirectoryHash: hash.map { String(format:"%02x",$0) }.joined(), teamIdentifier: info[kSecCodeInfoTeamIdentifier as String] as? String)
    }
    private static func canonical(_ url: URL) throws {
        guard url.isFileURL, url.standardizedFileURL.path == url.resolvingSymlinksInPath().path else { throw BundledNymSupplyError.unsafePath }
    }
    @discardableResult private static func metadata(_ url: URL, directory: Bool, restricted: Bool) throws -> stat {
        var value = stat()
        guard lstat(url.path, &value) == 0 else { throw BundledNymSupplyError.missingResource }
        guard value.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG), value.st_mode & 0o022 == 0,
              !restricted || (value.st_uid == geteuid() && value.st_mode & 0o077 == 0) else { throw BundledNymSupplyError.unsafeProfilePermissions }
        return value
    }
    private static func read(_ url: URL, limit: Int) throws -> Data {
        try canonical(url)
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw BundledNymSupplyError.missingResource }; defer { close(fd) }
        var before = stat(), after = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_size >= 0, before.st_size <= limit else { throw BundledNymSupplyError.missingResource }
        let data = try FileHandle(fileDescriptor: fd, closeOnDealloc: false).read(upToCount: limit + 1) ?? Data()
        guard data.count == before.st_size, data.count <= limit, fstat(fd, &after) == 0, before.st_ino == after.st_ino, before.st_size == after.st_size,
              before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec, before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec else { throw BundledNymSupplyError.unsafePath }
        return data
    }
    private static func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format:"%02x",$0) }.joined() }
}
