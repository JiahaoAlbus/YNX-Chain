#if YNX_OFFLINE_EVIDENCE_INTAKE
import CryptoKit
import Darwin
import Foundation
import IOKit
import Security

// The release owner's same public ReleasePins.swift compiles into this separate target.
// The issuer executable, approval session and System Keychain are not linked.
struct ApprovalPins: Sendable {
    let team: String
    let decisionPublicKey: Data
    let reviewPublicKey: Data
}

@main private enum EvidenceIntake {
    private enum Failure: Error { case usage, publicPins, device, artifact, file }
    private struct SignedCode {
        let executable: URL
        let codeHash: Data
        let identifier: String
        let info: [String: Any]
    }

    private static func releaseConfiguration() throws -> ApprovalPins {
        #if YNX_APPROVAL_RELEASE
        let pins = ApprovalPins.releasePins
        guard pins.team.wholeMatch(of: #/^[A-Z0-9]{10}$/#) != nil,
              pins.decisionPublicKey != pins.reviewPublicKey,
              [pins.decisionPublicKey,pins.reviewPublicKey].allSatisfy({ $0.count == 32 && $0.contains { $0 != 0 } })
            else { throw Failure.publicPins }
        return pins
        #else
        throw Failure.publicPins
        #endif
    }

    private static func deviceBinding(_ pins: ApprovalPins) throws -> String {
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
        guard service != IO_OBJECT_NULL else { throw Failure.device }
        defer { IOObjectRelease(service) }
        guard let raw = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString,
              kCFAllocatorDefault, 0)?.takeRetainedValue() as? String, let id = UUID(uuidString: raw),
              id.uuidString != "00000000-0000-0000-0000-000000000000" else { throw Failure.device }
        let input = Data("YNX/P05/route-device/v1\0\(pins.team)\0\(id.uuidString)\0".utf8) + pins.decisionPublicKey
        return hex(SHA256.hash(data: input))
    }

    private static func hex(_ bytes: some Sequence<UInt8>) -> String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    // Stream one regular file and reject replacement, truncation or concurrent mutation.
    private static func read(_ url: URL, limit: Int, consume: (Data) -> Void) throws {
        let resolved = url.standardizedFileURL
        guard resolved.resolvingSymlinksInPath().path == resolved.path else { throw Failure.file }
        let fd = Darwin.open(resolved.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw Failure.file }
        defer { Darwin.close(fd) }
        var before = stat(), after = stat(), atPath = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG,
              before.st_size > 0, before.st_size <= limit else { throw Failure.file }
        var remaining = Int(before.st_size)
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        while remaining > 0 {
            guard let chunk = try handle.read(upToCount: min(65536, remaining)), !chunk.isEmpty else { throw Failure.file }
            consume(chunk)
            remaining -= chunk.count
        }
        func same(_ s: stat) -> Bool {
            s.st_dev == before.st_dev && s.st_ino == before.st_ino && s.st_size == before.st_size &&
            s.st_ctimespec.tv_sec == before.st_ctimespec.tv_sec && s.st_ctimespec.tv_nsec == before.st_ctimespec.tv_nsec
        }
        guard fstat(fd, &after) == 0, lstat(resolved.path, &atPath) == 0,
              same(after), same(atPath) else { throw Failure.file }
    }

    private static func digest(_ url: URL) throws -> String {
        var hash = SHA256()
        try read(url, limit: 268435456) { hash.update(data: $0) }
        return hex(hash.finalize())
    }

    private static func signed(_ url: URL, team: String, identifiers: [String]) throws -> SignedCode {
        let path = url.standardizedFileURL
        guard path.resolvingSymlinksInPath().path == path.path else { throw Failure.artifact }
        let alternatives = identifiers.map { "identifier \"\($0)\"" }.joined(separator: " or ")
        let rule = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and (" + alternatives + ")"
        var ref: SecStaticCode?, requirement: SecRequirement?, attributes: CFDictionary?
        let strict = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures)
        guard SecStaticCodeCreateWithPath(path as CFURL, [], &ref) == errSecSuccess, let ref,
              SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecStaticCodeCheckValidity(ref, strict, requirement) == errSecSuccess,
              SecCodeCopySigningInformation(ref, SecCSFlags(rawValue: kSecCSSigningInformation), &attributes) == errSecSuccess,
              let metadata = attributes as? [String: Any],
              let codeHash = metadata[kSecCodeInfoUnique as String] as? Data, [20, 32].contains(codeHash.count),
              let executable = metadata[kSecCodeInfoMainExecutable as String] as? URL,
              let identifier = metadata[kSecCodeInfoIdentifier as String] as? String, identifiers.contains(identifier),
              metadata[kSecCodeInfoTeamIdentifier as String] as? String == team else { throw Failure.artifact }
        let info = metadata[kSecCodeInfoPList as String] as? [String: Any] ?? [:]
        if path.pathExtension == "app" || path.pathExtension == "systemextension" {
            guard info["CFBundleIdentifier"] as? String == identifier,
                  let name = info["CFBundleExecutable"] as? String, !name.isEmpty, !name.contains("/"),
                  executable.standardizedFileURL.path == path.appendingPathComponent("Contents/MacOS/" + name).path
                else { throw Failure.artifact }
        } else {
            guard executable.standardizedFileURL.path == path.path else { throw Failure.artifact }
        }
        return .init(executable: executable, codeHash: codeHash, identifier: identifier, info: info)
    }

    private static func run(_ args: [String]) throws -> String {
        guard args.count == 3 else { throw Failure.usage }
        let app = URL(fileURLWithPath: args[0]).standardizedFileURL
        let provider = URL(fileURLWithPath: args[1]).standardizedFileURL
        let envelope = URL(fileURLWithPath: args[2]).standardizedFileURL
        guard app.pathExtension == "app", provider.pathExtension == "systemextension" else { throw Failure.usage }
        let pins = try releaseConfiguration()
        var raw = Data()
        try read(envelope, limit: 131072) { raw.append($0) }
        let evidence = try ReviewedEvidence.verify(envelope: raw, publicKey: pins.reviewPublicKey, now: Date())
        let modeIDs = ["com.ynxweb4.browser.route.nym","com.ynxweb4.browser.route.tor"]
        let appCode = try signed(app, team: pins.team, identifiers: modeIDs)
        let helper = app.appendingPathComponent("Contents/Helpers/YNXBackendStartGate")
        let helperCode = try signed(helper, team: pins.team, identifiers: ["com.ynxweb4.browser.route-start-gate"])
        let providerCode = try signed(provider, team: pins.team, identifiers: ["com.ynxweb4.browser.routefilter.provider"])
        let mode = appCode.identifier == modeIDs[0] ? "nym" : "tor"
        let helperHash = try digest(helperCode.executable), providerHash = try digest(providerCode.executable)
        guard appCode.info["YNXReviewedTeamIdentifier"] as? String == pins.team,
              appCode.info["YNXNormalArtifactCaptureRole"] as? String == "normal-artifact-observation-v1",
              appCode.info["YNXBackendStartGateSHA256"] as? String == helperHash,
              appCode.info["YNXRouteFilterProviderSHA256"] as? String == providerHash else { throw Failure.artifact }
        let binding = ["mode":mode,"team":pins.team,"bundleID":appCode.identifier,
                       "browserSHA256":try digest(appCode.executable),"browserCodeHash":hex(appCode.codeHash),
                       "helperSHA256":helperHash,"providerSHA256":providerHash,
                       "osBuild":ProcessInfo.processInfo.operatingSystemVersionString]
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let bytes = try encoder.encode(binding)
        for (path, first) in [(app,appCode),(helper,helperCode),(provider,providerCode)] {
            guard try signed(path, team: pins.team, identifiers: [first.identifier]).codeHash == first.codeHash else {
                throw Failure.artifact
            }
        }
        try evidence.match(bindingJSON: bytes, deviceBinding: deviceBinding(pins))
        return mode
    }

    static func main() {
        do {
            let mode = try run(Array(CommandLine.arguments.dropFirst()))
            print("Signed evidence matches this device and the supplied " + mode + " release artifacts.")
        } catch Failure.usage {
            FileHandle.standardError.write(Data("Usage: evidence-intake MODE.app FILTER.systemextension EVIDENCE.json\n".utf8))
            exit(64)
        } catch {
            let message: String
            switch error {
            case Failure.publicPins: message = "Release owner public pins unavailable or invalid."
            case Failure.device: message = "Local device binding unavailable."
            case Failure.artifact: message = "Signed artifact, team, helper or provider binding mismatch."
            case Failure.file: message = "Input is unreadable, substituted, oversized or changed."
            case ApprovalEvidenceError.wrongDevice: message = "Evidence belongs to a different device or online-key binding."
            case ApprovalEvidenceError.wrongArtifact: message = "Evidence belongs to a different build or mode."
            case ApprovalEvidenceError.untrustedSignature: message = "Offline reviewer signature rejected."
            case ApprovalEvidenceError.expired: message = "Evidence is outside its validity interval."
            default: message = "Evidence or local artifact check rejected."
            }
            FileHandle.standardError.write(Data((message + "\n").utf8))
            exit(1)
        }
    }

}
#endif
