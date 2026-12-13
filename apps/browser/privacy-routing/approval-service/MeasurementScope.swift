import Foundation
import CryptoKit

// Offline preparation and the privileged verifier use exactly the same wire format.
// This file does not link to the production qualification or networking stacks.
enum MeasurementError: Error { case scope, artifact, expired, replay, protection, signature }

enum MeasurementWire {
    static func bytes<T: Encodable>(_ item: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(item)
    }
    static func decode<T: Codable>(_ type: T.Type, _ bytes: Data) throws -> T {
        guard (1...32768).contains(bytes.count) else { throw MeasurementError.scope }
        let object = try JSONDecoder().decode(T.self, from: bytes)
        guard try self.bytes(object) == bytes else { throw MeasurementError.scope }
        return object
    }
    static func hash(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
    static func validDigest(_ s: String) -> Bool {
        s.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil && !s.allSatisfy { $0 == "0" }
    }
    static let scopeDomain = Data("YNX/P05/measurement-scope/v1\0".utf8)
    static let leaseDomain = Data("YNX/P05/measurement-lease/v1\0".utf8)
}

struct MeasurementScope: Codable {
    let schema, scopeID, mode, buildNumber: String
    let deviceBinding, bindingSHA256, parentCodeHash: String
    let componentSHA256: [String:String]
    let decisionPublicKeySHA256, reviewPublicKeySHA256: String
    let host, surface, purpose: String
    let issuedAt, expiresAt: Int64

    // No operator-supplied URL, path, userinfo, IP literal, wildcard or arbitrary query.
    // This describes a future controlled observation. A scope never opens a socket.
    var target: String { "https://\(host)/.well-known/ynx-measurement/v1/\(scopeID)/\(surface)" }
    static func checkTarget(_ host: String, surface: String) throws {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard (4...253).contains(host.utf8.count), labels.count >= 2,
              labels.allSatisfy({ String($0).wholeMatch(of: #/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/#) != nil }),
              let suffix = labels.last, String(suffix).wholeMatch(of: #/^[a-z]{2,63}$/#) != nil,
              !["arpa","example","internal","invalid","lan","local","localhost","onion","test"].contains(String(suffix)),
              OfflineEvidenceReport.requiredSurfaces.contains(surface) else { throw MeasurementError.scope }
    }

    func validate(now: Date) throws {
        try Self.checkTarget(host, surface: surface)
        let names = mode == "tor" ? ["manifest","arti","lyrebird","bridges"] :
            ["manifest","nym","probe","successor","proofResponse"]
        guard schema == "P05_MEASUREMENT_SCOPE_1", purpose == "observe-deny-only",
              UUID(uuidString: scopeID)?.uuidString.lowercased() == scopeID, ["tor","nym"].contains(mode),
              buildNumber.wholeMatch(of: #/^[1-9][0-9]{0,3}$/#) != nil,
              parentCodeHash.wholeMatch(of: #/^[a-f0-9]{40}$/#) != nil,
              Set(componentSHA256.keys) == Set(names),
              componentSHA256.values.allSatisfy(MeasurementWire.validDigest),
              [deviceBinding,bindingSHA256,decisionPublicKeySHA256,reviewPublicKeySHA256].allSatisfy(MeasurementWire.validDigest),
              decisionPublicKeySHA256 != reviewPublicKeySHA256 else { throw MeasurementError.scope }
        guard issuedAt > 0, expiresAt > issuedAt, expiresAt - issuedAt <= 300,
              now.timeIntervalSince1970 >= Double(issuedAt), now.timeIntervalSince1970 < Double(expiresAt)
        else { throw MeasurementError.expired }
    }
}

struct MeasurementEnvelope: Codable {
    let payload, signature: Data
    func verified(key: Data, now: Date) throws -> MeasurementScope {
        guard signature.count == 64, (1...8192).contains(payload.count),
              key.count == 32, key.contains(where: { $0 != 0 }),
              try Curve25519.Signing.PublicKey(rawRepresentation: key)
                .isValidSignature(signature, for: MeasurementWire.scopeDomain + payload)
        else { throw MeasurementError.signature }
        let scope = try MeasurementWire.decode(MeasurementScope.self, payload)
        try scope.validate(now: now)
        guard scope.reviewPublicKeySHA256 == MeasurementWire.hash(key) else { throw MeasurementError.signature }
        return scope
    }
}

// Both the private request exporter and the authenticated live peer re-read
// these leaves. The ordinary code signature, Team and OS checks still apply.
enum MeasurementComponents {
    static func inspect(mode: String, app: URL, team: String) throws -> [String:String] {
        guard ["tor","nym"].contains(mode), app.pathExtension == "app" else { throw MeasurementError.artifact }
        let contents = app.appendingPathComponent("Contents")
        let root = contents.appendingPathComponent("Resources/" + (mode == "tor" ? "PrivacyBackends/Tor" : "NymRuntime"))
        func read(_ url: URL, limit: Int = 65536) throws -> Data {
            let path = url.standardizedFileURL
            guard path.resolvingSymlinksInPath().path == path.path else { throw MeasurementError.artifact }
            let fd = open(path.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
            guard fd >= 0 else { throw MeasurementError.artifact }
            defer { close(fd) }
            var first = stat(), end = stat(), place = stat()
            guard fstat(fd,&first) == 0, first.st_mode & S_IFMT == S_IFREG, first.st_nlink == 1,
                  first.st_size > 0, first.st_size <= limit else { throw MeasurementError.artifact }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
            guard let raw = try handle.read(upToCount: Int(first.st_size)), raw.count == first.st_size,
                  fstat(fd,&end) == 0, lstat(path.path,&place) == 0,
                  [end,place].allSatisfy({ $0.st_dev == first.st_dev && $0.st_ino == first.st_ino &&
                      $0.st_size == first.st_size && $0.st_ctimespec.tv_sec == first.st_ctimespec.tv_sec &&
                      $0.st_ctimespec.tv_nsec == first.st_ctimespec.tv_nsec }) else { throw MeasurementError.artifact }
            return raw
        }
        let raw = try read(root.appendingPathComponent("manifest.json"))
        guard let m = try JSONSerialization.jsonObject(with: raw) as? [String:Any] else { throw MeasurementError.artifact }
        var values = ["manifest": MeasurementWire.hash(raw)]
        func add(_ name: String, _ file: String, _ pin: String) throws {
            let hash = MeasurementWire.hash(try read(root.appendingPathComponent(file), limit: 64000000))
            guard m[pin] as? String == hash else { throw MeasurementError.artifact }
            values[name] = hash
        }
        if mode == "tor" {
            guard m["schema"] as? String == "ynx-bundled-tor-signed-v2",
                  m["preSignArtiSHA256"] as? String == "fbb7d956875f58b5bf25f329c3066d437d9a223098d450a1c7209970634d8e6a",
                  m["preSignLyrebirdSHA256"] as? String == "7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d"
            else { throw MeasurementError.artifact }
            try add("arti","arti","artiSHA256")
            try add("lyrebird","lyrebird","lyrebirdSHA256")
            try add("bridges","public-bridges.json","publicBridgesSHA256")
        } else {
            guard m["schema"] as? String == "YNX_BUNDLED_NYM_SUPPLY_V2",
                  m["runtimeTeamIdentifier"] as? String == team,
                  m["preSignRuntimeSHA256"] as? String == "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928",
                  m["successorPatchSHA256"] as? String == "bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761"
            else { throw MeasurementError.artifact }
            try add("nym","nym-socks5-client","runtimeSHA256")
            try add("successor","successor.patch","successorPatchSHA256")
            let probe = contents.appendingPathComponent("Helpers/YNX Nym Probe.app/Contents/MacOS/YNXBrowserNative")
            let hash = MeasurementWire.hash(try read(probe, limit: 268435456))
            guard let info = try PropertyListSerialization.propertyList(from: read(contents.appendingPathComponent("Info.plist")),
                format: nil) as? [String:Any], info["YNXNymProofHelperSHA256"] as? String == hash,
                  let response = info["YNXNymProofResponseSHA256"] as? String, MeasurementWire.validDigest(response)
            else { throw MeasurementError.artifact }
            values["probe"] = hash
            values["proofResponse"] = response
        }
        return values
    }
}
