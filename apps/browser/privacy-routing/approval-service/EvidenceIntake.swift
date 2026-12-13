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

    // The request cannot be decoded as an evidence envelope. It records no
    // verdict, and never invokes a signer or starts an unqualified route.
    private struct ReviewRequest: Encodable {
        let schema = "P05_INDEPENDENT_REVIEW_REQUEST_1"
        let binding: [String:String]
        let bindingSHA256, deviceBinding, buildNumber: String
        let reviewPublicKeySHA256, decisionPublicKeySHA256: String
        let requiredSurfaces = OfflineEvidenceReport.requiredSurfaces
    }

    private static func export(_ data: Data, to file: URL, measurementMode: String? = nil, network: Bool = false) throws {
        let directory = file.deletingLastPathComponent()
        let accepted = measurementMode.map { file.lastPathComponent == $0 + (network ? ".network-measurement.json" : ".measurement.json") }
            ?? file.lastPathComponent.hasSuffix(".request.json")
        guard directory.resolvingSymlinksInPath().path == directory.path,
              accepted else { throw Failure.file }
        let parent = Darwin.open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard parent >= 0 else { throw Failure.file }
        defer { Darwin.close(parent) }
        var metadata = stat()
        guard fstat(parent, &metadata) == 0, metadata.st_uid == geteuid(),
              metadata.st_mode & 0o077 == 0 else { throw Failure.file }
        let temp = ".review-" + UUID().uuidString
        let fd = openat(parent, temp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw Failure.file }
        defer { Darwin.close(fd) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        do {
            try handle.write(contentsOf: data)
            try handle.synchronize()
            guard renameatx_np(parent, temp, parent, file.lastPathComponent, UInt32(RENAME_EXCL)) == 0
                else { throw Failure.file }
        } catch {
            _ = unlinkat(parent, temp, 0)
            throw Failure.file
        }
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

    private static func run(_ args: [String], requesting: Bool, measurement: (String,String)?, networkDigest: String? = nil) throws -> String {
        guard args.count == 3 else { throw Failure.usage }
        let app = URL(fileURLWithPath: args[0]).standardizedFileURL
        let provider = URL(fileURLWithPath: args[1]).standardizedFileURL
        let envelope = URL(fileURLWithPath: args[2]).standardizedFileURL
        guard app.pathExtension == "app", provider.pathExtension == "systemextension" else { throw Failure.usage }
        let pins = try releaseConfiguration()
        let modeIDs = ["com.ynxweb4.browser.route.nym","com.ynxweb4.browser.route.tor"]
        let appCode = try signed(app, team: pins.team, identifiers: modeIDs)
        let helper = app.appendingPathComponent("Contents/Helpers/YNXBackendStartGate")
        let helperCode = try signed(helper, team: pins.team, identifiers: ["com.ynxweb4.browser.route-start-gate"])
        let providerCode = try signed(provider, team: pins.team, identifiers: ["com.ynxweb4.browser.routefilter.provider"])
        let mode = appCode.identifier == modeIDs[0] ? "nym" : "tor"
        let helperHash = try digest(helperCode.executable), providerHash = try digest(providerCode.executable)
        guard appCode.info["YNXReviewedTeamIdentifier"] as? String == pins.team,
              appCode.info["YNXPrivacyRouteMode"] as? String == mode,
              providerCode.info["YNXReviewedTeamIdentifier"] as? String == pins.team,
              let version = appCode.info["CFBundleVersion"] as? String,
              version.wholeMatch(of: #/^[1-9][0-9]{0,3}$/#) != nil,
              providerCode.info["CFBundleVersion"] as? String == version,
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
        #if YNX_APPROVAL_RELEASE
        guard version == ApprovalPins.releaseBuildNumber else { throw Failure.artifact }
        #endif
        let device = try deviceBinding(pins)
        if let (host, surface) = measurement {
            try MeasurementScope.checkTarget(host, surface: surface)
            let parent = app.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            let mainID = ["com.ynxweb4.browser.macos"]
            let installed = try signed(parent, team: pins.team, identifiers: mainID)
            let leafName = mode == "tor" ? "YNX Tor Route.app" : "YNX Nym Route.app"
            guard parent.pathExtension == "app", parent.deletingLastPathComponent().path == "/Applications",
                  parent.appendingPathComponent("Contents/Helpers/" + leafName).path == app.path,
                  installed.info["CFBundleVersion"] as? String == version,
                  installed.info["YNXReviewedTeamIdentifier"] as? String == pins.team,
                  let routes = installed.info["YNXRoutedExecutableSHA256"] as? [String:String],
                  routes[mode] == binding["browserSHA256"] else { throw Failure.artifact }
            let components = try MeasurementComponents.inspect(mode: mode, app: app, team: pins.team)
            guard try signed(parent, team: pins.team, identifiers: mainID).codeHash == installed.codeHash,
                  try signed(app, team: pins.team, identifiers: modeIDs).codeHash == appCode.codeHash,
                  try signed(provider, team: pins.team, identifiers: ["com.ynxweb4.browser.routefilter.provider"])
                      .codeHash == providerCode.codeHash else { throw Failure.artifact }
            let now = Int64(Date().timeIntervalSince1970)
            let scope = MeasurementScope(schema: "P05_MEASUREMENT_SCOPE_1",
                scopeID: UUID().uuidString.lowercased(), mode: mode, buildNumber: version, deviceBinding: device,
                bindingSHA256: MeasurementWire.hash(bytes), parentCodeHash: hex(installed.codeHash),
                componentSHA256: components, decisionPublicKeySHA256: MeasurementWire.hash(pins.decisionPublicKey),
                reviewPublicKeySHA256: MeasurementWire.hash(pins.reviewPublicKey), host: host, surface: surface,
                purpose: "observe-deny-only", issuedAt: now, expiresAt: now + 300)
            try scope.validate(now: Date())
            if let response = networkDigest {
                guard surface == "resources" else { throw MeasurementError.protection }
                let peers: [String]
                if mode == "tor" {
                    var bridges = Data()
                    try read(app.appendingPathComponent("Contents/Resources/PrivacyBackends/Tor/public-bridges.json"),
                             limit:65536) { bridges.append($0) }
                    peers = try NetworkMeasurementScope.bridgeEndpoints(bridges,expectedSHA256:components["bridges"])
                } else {
                    guard appCode.info["YNXNymProofOrigin"] as? String == "https://" + host,
                          components["proofResponse"] == response else { throw MeasurementError.artifact }
                    peers = NetworkMeasurementScope.directoryPeers
                }
                let net = NetworkMeasurementScope(schema:"P05_MEASUREMENT_NETWORK_SCOPE_1", scopeID:scope.scopeID,
                    mode:mode, buildNumber:version, deviceBinding:device, bindingSHA256:scope.bindingSHA256,
                    parentCodeHash:scope.parentCodeHash, componentSHA256:components,
                    decisionPublicKeySHA256:scope.decisionPublicKeySHA256, reviewPublicKeySHA256:scope.reviewPublicKeySHA256,
                    host:host, surface:surface, purpose:mode == "tor" ? "single-https-get" : "nym-directory-only", issuedAt:now, expiresAt:scope.expiresAt,
                    peers:peers, responseSHA256:response)
                try net.validate(now:Date())
                let draft = try MeasurementWire.bytes(net)
                try export(draft, to:envelope)
                print("Unsigned " + net.purpose + " scope SHA256 " + MeasurementWire.hash(draft))
                return mode
            }
            let draft = try MeasurementWire.bytes(scope)
            try export(draft, to: envelope)
            print("Unsigned observation scope SHA256 " + MeasurementWire.hash(draft))
        } else if requesting {
            let request = ReviewRequest(binding: binding, bindingSHA256: hex(SHA256.hash(data: bytes)),
                deviceBinding: device, buildNumber: version,
                reviewPublicKeySHA256: hex(SHA256.hash(data: pins.reviewPublicKey)),
                decisionPublicKeySHA256: hex(SHA256.hash(data: pins.decisionPublicKey)))
            try export(encoder.encode(request), to: envelope)
        } else {
            var raw = Data()
            try read(envelope, limit: 131072) { raw.append($0) }
            let evidence = try ReviewedEvidence.verify(envelope: raw, publicKey: pins.reviewPublicKey, now: Date())
            try evidence.match(bindingJSON: bytes, deviceBinding: device)
        }
        return mode
    }

    // Attach an independently supplied, detached signature. No signing keys
    // enter the tool. The daemon authenticates everything again on consumption.
    private static func attach(_ args: [String]) throws {
        guard args.count == 4 else { throw Failure.usage }
        let pins = try releaseConfiguration()
        var raw = Data(), signature = Data()
        try read(URL(fileURLWithPath: args[1]), limit: 8192) { raw.append($0) }
        try read(URL(fileURLWithPath: args[2]), limit: 64) { signature.append($0) }
        let wrapper = MeasurementEnvelope(payload: raw, signature: signature)
        if args.first == "--attach-network-measurement" {
            let scope = try NetworkMeasurementScope.verify(wrapper, key: pins.reviewPublicKey, now: Date())
            guard scope.decisionPublicKeySHA256 == MeasurementWire.hash(pins.decisionPublicKey),
                  try deviceBinding(pins) == scope.deviceBinding else { throw ApprovalEvidenceError.wrongDevice }
            #if YNX_APPROVAL_RELEASE
            guard scope.buildNumber == ApprovalPins.releaseBuildNumber else { throw Failure.artifact }
            #endif
            try export(MeasurementWire.bytes(wrapper), to: URL(fileURLWithPath:args[3]).standardizedFileURL,
                       measurementMode:scope.mode, network:true)
            print("Verified " + scope.purpose + " scope. No deployment or production grant.")
            return
        }
        let scope = try wrapper.verified(key: pins.reviewPublicKey, now: Date())
        guard scope.decisionPublicKeySHA256 == MeasurementWire.hash(pins.decisionPublicKey),
              try deviceBinding(pins) == scope.deviceBinding else { throw ApprovalEvidenceError.wrongDevice }
        #if YNX_APPROVAL_RELEASE
        guard scope.buildNumber == ApprovalPins.releaseBuildNumber else { throw Failure.artifact }
        #endif
        try export(MeasurementWire.bytes(wrapper), to: URL(fileURLWithPath: args[3]).standardizedFileURL,
                   measurementMode: scope.mode)
        print("Independent deny-only scope checked. Not deployed. No network or production grant.")
    }

    static func main() {
        do {
            var args = Array(CommandLine.arguments.dropFirst())
            if args.first == "--attach-measurement" || args.first == "--attach-network-measurement" {
                try attach(args); return
            }
            if args.first == "--network-measurement-request" {
                guard args.count == 6, MeasurementWire.validDigest(args[2]) else { throw Failure.usage }
                _ = try run(Array(args.dropFirst(3)), requesting:false, measurement:(args[1],"resources"),
                            networkDigest:args[2])
                return
            }
            let requesting = args.first == "--request"
            if requesting { args.removeFirst() }
            var measurement: (String,String)?
            if args.first == "--measurement-request" {
                guard !requesting, args.count == 6 else { throw Failure.usage }
                measurement = (args[1],args[2])
                args.removeFirst(3)
            }
            let mode = try run(args, requesting: requesting, measurement: measurement)
            if measurement != nil {
                print("Draft for " + mode + " deny-only inspection. No connection, decision or qualification.")
            } else if requesting {
                print("Created private " + mode + " review request. All tests remain pending. No grant issued.")
            } else {
                print("Signed evidence matches this device and the supplied " + mode + " release artifacts.")
            }
        } catch Failure.usage {
            FileHandle.standardError.write(Data("Usage: evidence-intake --network-measurement-request HOST BODY_SHA256 MODE.app FILTER.systemextension FILE.request.json\n       evidence-intake --attach-network-measurement FILE.request.json SIGNATURE MODE.network-measurement.json\n       evidence-intake [--request | --measurement-request HOST SURFACE] MODE.app FILTER.systemextension FILE.json\n       evidence-intake --attach-measurement FILE.request.json SIGNATURE MODE.measurement.json\n".utf8))
            exit(64)
        } catch {
            let message: String
            switch error {
            case Failure.publicPins: message = "Release owner public pins unavailable or invalid."
            case Failure.device: message = "Local device binding unavailable."
            case Failure.artifact, MeasurementError.artifact: message = "Signed artifact, team, backend, helper or provider binding mismatch."
            case MeasurementError.protection: message = "Independent bootstrap stages require additional root and proof authorization."
            case MeasurementError.scope: message = "Invalid measurement target or scope."
            case MeasurementError.expired: message = "Stale or overlong measurement scope."
            case MeasurementError.signature: message = "Independent measurement signature rejected."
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
