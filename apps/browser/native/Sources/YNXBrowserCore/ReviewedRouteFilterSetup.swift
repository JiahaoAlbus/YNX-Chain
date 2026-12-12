import Foundation
import Security

/// The signed ordinary Browser binds the two executables distributed next to it.
/// Opening their setup UI confers no route or filter admission.
public struct ReviewedRouteFilterSetup: Equatable, Sendable {
    public static let hostIdentifier = FilterBuild.hostIdentifier
    private static let ordinaryIdentifier = "com.ynxweb4.browser.macos"
    let team: String
    let hostSHA256: String
    let providerSHA256: String

    public enum Failure: LocalizedError {
        case notSupplied, wrongBrowser, missingCompanion, rejectedCompanion
        public var errorDescription: String? {
            switch self {
            case .notSupplied: "This Browser build does not include Route Filter Setup."
            case .wrongBrowser: "The installed Browser could not be verified for filter setup."
            case .missingCompanion: "Install YNX Route Filter Host.app from the same release beside YNX Browser.app, then open setup again."
            case .rejectedCompanion: "The route filter host or its system extension does not match this Browser release."
            }
        }
    }

    init?(info: [String: Any]) {
        guard info["CFBundleIdentifier"] as? String == Self.ordinaryIdentifier,
              info["YNXStandardBrowserOnly"] as? Bool != true,
              let team = info["YNXReviewedTeamIdentifier"] as? String, team.utf8.count == 10,
              team.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }),
              let pins = info["YNXRouteFilterSetup"] as? [String: String], pins.count == 2,
              let host = pins["hostSHA256"], let provider = pins["providerSHA256"],
              [host, provider].allSatisfy({ $0.utf8.count == 64 && $0.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } })
        else { return nil }
        self.team = team
        hostSHA256 = host
        providerSHA256 = provider
    }

    public static func isSupplied(in browser: Bundle) -> Bool {
        ReviewedRouteFilterSetup(info: browser.infoDictionary ?? [:]) != nil
    }

    private func requirement(_ identifier: String) -> String {
        "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"\(team)\" and identifier \"\(identifier)\""
    }

    public static func verifiedHostForCurrentBrowser() throws -> URL {
        let browser = Bundle.main
        guard let binding = ReviewedRouteFilterSetup(info: browser.infoDictionary ?? [:]) else { throw Failure.notSupplied }
        let root = browser.bundleURL.standardizedFileURL
        var running: SecCode?, rule: SecRequirement?, disk: SecStaticCode?, info: CFDictionary?
        let requirement = binding.requirement(ordinaryIdentifier)
        guard root.resolvingSymlinksInPath().path == root.path,
              SecCodeCopySelf([], &running) == errSecSuccess, let running,
              SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess, let rule,
              SecCodeCheckValidity(running, [], rule) == errSecSuccess,
              SecCodeCopyStaticCode(running, [], &disk) == errSecSuccess, let disk,
              SecCodeCopySigningInformation(disk, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let signing = info as? [String: Any],
              let securedInfo = signing[kSecCodeInfoPList as String] as? [String: Any],
              ReviewedRouteFilterSetup(info: securedInfo) == binding,
              let runningDigest = signing[kSecCodeInfoUnique as String] as? Data,
              let installedDigest = try? NormalCaptureArtifactReader.codeHash(root),
              installedDigest == runningDigest.map({ String(format: "%02x", $0) }).joined()
        else { throw Failure.wrongBrowser }
        do { try NormalCaptureArtifactReader.seal(root, requirement: requirement) }
        catch { throw Failure.wrongBrowser }
        return try binding.verifiedSibling(beside: root)
    }

    struct SealedMetadata {
        let info: [String: Any]
        let executable: URL
        let codeHash: String
    }

    // Bundle(url:) can keep the previous installation's Info dictionary alive.
    // Read the metadata from the same static code object whose signature was checked.
    static func sealedMetadata(at url: URL, requirement: String) throws -> SealedMetadata {
        var code: SecStaticCode?, rule: SecRequirement?, details: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures)
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess, let rule,
              SecStaticCodeCheckValidity(code, flags, rule) == errSecSuccess,
              SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &details) == errSecSuccess,
              let signing = details as? [String: Any],
              let info = signing[kSecCodeInfoPList as String] as? [String: Any],
              let executable = signing[kSecCodeInfoMainExecutable as String] as? URL,
              let hash = signing[kSecCodeInfoUnique as String] as? Data, !hash.isEmpty
        else { throw Failure.rejectedCompanion }
        return SealedMetadata(info: info, executable: executable, codeHash: hash.map { String(format: "%02x", $0) }.joined())
    }

    func verifiedSibling(beside browser: URL) throws -> URL {
        let host = browser.deletingLastPathComponent().appendingPathComponent("YNX Route Filter Host.app", isDirectory: true)
        let provider = host.appendingPathComponent("Contents/Library/SystemExtensions/\(FilterBuild.providerIdentifier).systemextension", isDirectory: true)
        guard FileManager.default.fileExists(atPath: host.path) else { throw Failure.missingCompanion }
        let components = [(host, Self.hostIdentifier, "YNXFilterHost", hostSHA256),
                          (provider, FilterBuild.providerIdentifier, "YNXPrivacyFilter", providerSHA256)]
        do {
            var verified: [(URL, String)] = []
            for (bundle, identifier, name, pin) in components {
                let sealed = try Self.sealedMetadata(at: bundle, requirement: requirement(identifier))
                let executable = bundle.appendingPathComponent("Contents/MacOS/\(name)")
                guard executable.resolvingSymlinksInPath().path == executable.path,
                      sealed.executable.standardizedFileURL.path == executable.path,
                      sealed.info["CFBundleIdentifier"] as? String == identifier,
                      sealed.info["CFBundleExecutable"] as? String == name,
                      try NormalCaptureArtifactReader.digest(executable) == pin else { throw Failure.rejectedCompanion }
                if bundle == host {
                    guard let version = sealed.info["YNXRouteFilterSetupVersion"] as? NSNumber,
                          CFGetTypeID(version) == CFNumberGetTypeID(), !CFNumberIsFloatType(version), version == 1
                    else { throw Failure.rejectedCompanion }
                }
                verified.append((bundle, sealed.codeHash))
            }
            // A companion update may replace either bundle during verification.
            for (bundle, hash) in verified {
                guard try NormalCaptureArtifactReader.codeHash(bundle) == hash else { throw Failure.rejectedCompanion }
            }
        } catch { throw Failure.rejectedCompanion }
        return host
    }
}
