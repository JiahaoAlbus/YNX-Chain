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

    func verifiedSibling(beside browser: URL) throws -> URL {
        let host = browser.deletingLastPathComponent().appendingPathComponent("YNX Route Filter Host.app", isDirectory: true)
        let provider = host.appendingPathComponent("Contents/Library/SystemExtensions/\(FilterBuild.providerIdentifier).systemextension", isDirectory: true)
        guard FileManager.default.fileExists(atPath: host.path) else { throw Failure.missingCompanion }
        guard let version = Bundle(url: host)?.infoDictionary?["YNXRouteFilterSetupVersion"] as? NSNumber,
              CFGetTypeID(version) == CFNumberGetTypeID(), !CFNumberIsFloatType(version), version == 1
        else { throw Failure.rejectedCompanion }
        let components = [(host, Self.hostIdentifier, "YNXFilterHost", hostSHA256),
                          (provider, FilterBuild.providerIdentifier, "YNXPrivacyFilter", providerSHA256)]
        do {
            for (bundle, identifier, name, pin) in components {
                let executable = bundle.appendingPathComponent("Contents/MacOS/\(name)")
                guard executable.resolvingSymlinksInPath().path == executable.path,
                      Bundle(url: bundle)?.executableURL?.standardizedFileURL.path == executable.path,
                      try NormalCaptureArtifactReader.digest(executable) == pin else { throw Failure.rejectedCompanion }
                try NormalCaptureArtifactReader.seal(bundle, requirement: requirement(identifier))
            }
        } catch { throw Failure.rejectedCompanion }
        return host
    }
}
