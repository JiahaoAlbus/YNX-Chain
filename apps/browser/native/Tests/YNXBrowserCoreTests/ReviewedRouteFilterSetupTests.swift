import CryptoKit
import Foundation
import Testing
@testable import YNXBrowserCore

@Suite struct ReviewedRouteFilterSetupTests {
    private let pin = String(repeating: "a", count: 64)
    private var plainBrowser: [String: Any] {
        ["CFBundleIdentifier": "com.ynxweb4.browser.macos", "YNXReviewedTeamIdentifier": "EXAMPLE123",
         "YNXRouteFilterSetup": ["hostSHA256": pin, "providerSHA256": pin]]
    }

    @Test func bindingBelongsToOrdinaryDistribution() {
        #expect(ReviewedRouteFilterSetup(info: plainBrowser) != nil)
        for (key, value): (String, Any) in [
            ("CFBundleIdentifier", "com.ynxweb4.browser.route.tor"), ("CFBundleIdentifier", "com.ynxweb4.browser.route.nym"),
            ("YNXStandardBrowserOnly", true), ("YNXReviewedTeamIdentifier", "NOT_CONFIGURED"),
            ("YNXRouteFilterSetup", ["hostSHA256": pin]),
            ("YNXRouteFilterSetup", ["hostSHA256": pin, "providerSHA256": pin.uppercased()]),
            ("YNXRouteFilterSetup", ["hostSHA256": pin, "providerSHA256": pin + "\n"]),
            ("YNXRouteFilterSetup", ["hostSHA256": pin, "providerSHA256": pin, "path": "/tmp/other.app"])
        ] {
            var invalid = plainBrowser
            invalid[key] = value
            #expect(ReviewedRouteFilterSetup(info: invalid) == nil)
        }
        var noCompanion = plainBrowser
        noCompanion.removeValue(forKey: "YNXRouteFilterSetup")
        #expect(ReviewedRouteFilterSetup(info: noCompanion) == nil)
    }

    @Test func matchingBytesWithoutReleaseSignatureCannotOpenSetup() throws {
        let fm = FileManager.default
        let directory = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: directory) }
        let browser = directory.appendingPathComponent("YNX Browser.app")
        let host = directory.appendingPathComponent("YNX Route Filter Host.app")
        let contents = host.appendingPathComponent("Contents")
        let bytes = Data("unsigned setup probe".utf8)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        var info = plainBrowser
        info["YNXRouteFilterSetup"] = ["hostSHA256": digest, "providerSHA256": digest]
        let binding = try #require(ReviewedRouteFilterSetup(info: info))
        #expect(throws: ReviewedRouteFilterSetup.Failure.missingCompanion) { try binding.verifiedSibling(beside: browser) }
        try fm.createDirectory(at: contents.appendingPathComponent("MacOS"), withIntermediateDirectories: true)
        let plist: [String: Any] = ["CFBundleIdentifier": ReviewedRouteFilterSetup.hostIdentifier,
            "CFBundlePackageType": "APPL", "CFBundleExecutable": "YNXFilterHost", "YNXRouteFilterSetupVersion": 1]
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            .write(to: contents.appendingPathComponent("Info.plist"))
        try bytes.write(to: contents.appendingPathComponent("MacOS/YNXFilterHost"))
        #expect(throws: ReviewedRouteFilterSetup.Failure.rejectedCompanion) { try binding.verifiedSibling(beside: browser) }
        #expect(throws: ReviewedRouteFilterSetup.Failure.notSupplied) { try ReviewedRouteFilterSetup.verifiedHostForCurrentBrowser() }
    }

    @Test func readsIdentifiersAndExecutablePathsFromVerifiedInstalledCode() throws {
        let applications = URL(fileURLWithPath: "/System/Library/CoreServices/Applications", isDirectory: true)
        let items = [("Archive Utility", "com.apple.archiveutility"), ("Directory Utility", "com.apple.DirectoryUtility")]
        var hashes = Set<String>()
        for (name, identifier) in items {
            let installed = applications.appendingPathComponent("\(name).app")
            let checked = try ReviewedRouteFilterSetup.sealedMetadata(at: installed, requirement: "anchor apple and identifier \"\(identifier)\"")
            #expect(checked.info["CFBundleIdentifier"] as? String == identifier)
            #expect(checked.info["CFBundleExecutable"] as? String == name)
            #expect(checked.executable.standardizedFileURL.path == installed.appendingPathComponent("Contents/MacOS/\(name)").path)
            #expect(checked.codeHash == (try NormalCaptureArtifactReader.codeHash(installed)))
            hashes.insert(checked.codeHash)
        }
        #expect(hashes.count == items.count)
    }
}
