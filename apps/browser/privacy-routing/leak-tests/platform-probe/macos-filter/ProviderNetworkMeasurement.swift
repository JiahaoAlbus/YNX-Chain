#if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
import Foundation
import CryptoKit
import Darwin

// This file is linked only to the normal filter provider. No public client
// protocol, production qualification or prior observation is a network ticket.
enum NetworkMeasurementError: Error { case rejected }

struct NetworkMeasurementPins {
    let review, decision: Data
    let service: String

    static func installed(_ bundle: Bundle = .main) -> Self? {
        guard bundle.bundleIdentifier == FilterBuild.providerIdentifier,
              let info = bundle.infoDictionary, let synthetic = info["YNXSyntheticAcceptanceCompiled"] as? NSNumber,
              CFGetTypeID(synthetic) == CFBooleanGetTypeID(), !synthetic.boolValue,
              info["YNXSyntheticProviderSelfFaultTesting"] == nil,
              let map = info["YNXNetworkMeasurementPins"] as? [String:Any], map.count == 3,
              let review = map["review"] as? Data, let decision = map["decision"] as? Data,
              let service = map["service"] as? String else { return nil }
        return Self(review: review, decision: decision, service: service)
    }
    var valid: Bool {
        review != decision && NetworkMeasurementWire.hex(service, length: 40) &&
            [review, decision].allSatisfy { $0.count == 32 && $0.contains(where: { $0 != 0 }) }
    }
}

enum NetworkMeasurementWire {
    struct Commit: Codable {
        let question, scopeEnvelope, leaseEnvelope: Data
    }
    struct Envelope: Codable {
        let payload, signature: Data
        func verify(_ key: Data, domain: String) throws {
            guard signature.count == 64, (1...16384).contains(payload.count),
                  try Curve25519.Signing.PublicKey(rawRepresentation: key)
                    .isValidSignature(signature, for: Data((domain + "\0").utf8) + payload)
            else { throw NetworkMeasurementError.rejected }
        }
    }
    struct Scope: Codable {
        let schema, scopeID, mode, buildNumber, deviceBinding, bindingSHA256, parentCodeHash: String
        let componentSHA256: [String:String]
        let decisionPublicKeySHA256, reviewPublicKeySHA256, host, surface, purpose: String
        let issuedAt, expiresAt: Int64
        let peers: [String]
        let responseSHA256: String

        // Independently pinned from the numeric v2 bootstrap policy. Neither
        // a signed challenge nor a later graph may add a gateway or a proof.
        static let directoryPeers = [
            "92.39.63.14:443", "194.182.169.49:443", "91.92.200.116:443",
            "[2a04:c43:e00:6f28:400:d8ff:fe00:1483]:443",
            "[2a04:c46:e00:6f28:4b3:68ff:fe00:460]:443"
        ].sorted()
        static let successorSHA256 = "bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761"
        var permittedOperation: Bool {
            guard surface == "resources" else { return false }
            switch (mode, purpose) {
            case ("tor", "single-https-get"):
                return Set(componentSHA256.keys) == ["arti","lyrebird","bridges","manifest"]
            case ("nym", "nym-directory-only"):
                return Set(componentSHA256.keys) == ["manifest","nym","probe","successor","proofResponse"] &&
                    componentSHA256["successor"] == Self.successorSHA256 &&
                    componentSHA256["proofResponse"] == responseSHA256 && peers == Self.directoryPeers
            default: return false
            }
        }
    }
    struct Lease: Codable {
        let schema, purpose, questionDigest, scopeSHA256, grantID, deviceBinding: String
        let remainingMilliseconds: UInt32
    }
    struct Refresh: Codable {
        let schema, questionDigest, grantID: String
        let sequence: UInt64
        let challenge: String
    }
    static func decode<T: Codable>(_ type: T.Type, _ bytes: Data) throws -> T {
        guard (1...49152).contains(bytes.count) else { throw NetworkMeasurementError.rejected }
        let result = try JSONDecoder().decode(T.self, from: bytes)
        guard try NormalCaptureWire.encode(result) == bytes else { throw NetworkMeasurementError.rejected }
        return result
    }
    static func hex(_ s: String, length: Int = 64) -> Bool {
        s.utf8.count == length && s.utf8.contains { $0 != 48 } &&
            s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    static func validHost(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard (4...253).contains(host.utf8.count), parts.count > 1, let suffix = parts.last,
              suffix.count >= 2, suffix.utf8.allSatisfy({ (97...122).contains($0) }),
              !["local","lan","internal","localhost","example","invalid","test","onion","arpa"].contains(suffix)
        else { return false }
        return parts.allSatisfy { part in
            (1...63).contains(part.utf8.count) && part.first != "-" && part.last != "-" &&
                part.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }
    }
    // Parse the actual backend graph, never a domain or resolver alias. Use an
    // exact canonical numeric address and TCP port for the signed peer set.
    static func validPeer(_ value: String) throws -> Bool {
        guard value.utf8.count <= 54, let split = value.lastIndex(of: ":"),
              let port = UInt16(value[value.index(after: split)...]) else { return false }
        var host = value[..<split]
        if host.first == "[", host.last == "]" { host = host.dropFirst().dropLast() }
        return try peer(.init(host: String(host), port: port, transport: 6)) == value
    }
    static func peer(_ endpoint: FilterEndpoint) throws -> String {
        try endpoint.validate()
        guard endpoint.transport == 6, ![53, 853].contains(endpoint.port) else { throw NetworkMeasurementError.rejected }
        var v4 = in_addr(), v6 = in6_addr()
        var ascii = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
        let host = endpoint.host
        if host.withCString({ inet_pton(AF_INET, $0, &v4) == 1 }) {
            let ip = withUnsafeBytes(of: &v4) { Array($0) }
            guard (1...223).contains(ip[0]), ![10, 127].contains(ip[0]),
                  !(ip[0] == 100 && (64...127).contains(ip[1])),
                  !(ip[0] == 169 && ip[1] == 254), !(ip[0] == 172 && (16...31).contains(ip[1])),
                  !(ip[0] == 192 && (ip[1] == 168 || ip[1] == 0 || ip[1] == 88 && ip[2] == 99)),
                  !(ip[0] == 198 && ([18,19].contains(ip[1]) || ip[1] == 51 && ip[2] == 100)),
                  !(ip[0] == 203 && ip[1] == 0 && ip[2] == 113),
                  inet_ntop(AF_INET, &v4, &ascii, socklen_t(INET6_ADDRSTRLEN)) != nil,
                  String(cString: ascii) == host else { throw NetworkMeasurementError.rejected }
            return "\(host):\(endpoint.port)"
        }
        guard host.withCString({ inet_pton(AF_INET6, $0, &v6) == 1 }) else { throw NetworkMeasurementError.rejected }
        let ip = withUnsafeBytes(of: &v6) { Array($0) }
        guard ip[0] & 0xe0 == 0x20, !ip.starts(with: [0x20, 2]),
              !ip.starts(with: [0x20, 1, 0x0d, 0xb8]), !(ip.starts(with: [0x20,1]) && ip[2] < 2),
              !(ip[0] == 0x3f && ip[1] & 0xf0 == 0xf0),
              inet_ntop(AF_INET6, &v6, &ascii, socklen_t(INET6_ADDRSTRLEN)) != nil,
              String(cString: ascii) == host else { throw NetworkMeasurementError.rejected }
        return "[\(host)]:\(endpoint.port)"
    }
}

// Monotonic renewal plus independent wall limits. A service message cannot
// increase the hard deadline, change the scope, or restart a closed channel.
struct ProviderNetworkLease {
    let scope: NetworkMeasurementWire.Scope
    let grantID, questionDigest: String
    let start: UInt64, startWall: Double, duration: UInt64
    private(set) var sequence: UInt64 = 1
    private var challenges: Set<String>
    private var last: UInt64
    private var lastWall: Double
    private(set) var active = true
    private(set) var captureRetired = false

    init(commit: Data, expectedQuestion: String, expectedScope: String, initialChallenge: String,
         binding: NormalArtifactBinding, build: String, pins: NetworkMeasurementPins,
         started: UInt64, wall: Double) throws {
        let message = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Commit.self, commit)
        let offline = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Envelope.self, message.scopeEnvelope)
        let online = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Envelope.self, message.leaseEnvelope)
        guard pins.valid, ProtectionLease.hash(message.question) == expectedQuestion,
              ProtectionLease.hash(offline.payload) == expectedScope else { throw NetworkMeasurementError.rejected }
        try offline.verify(pins.review, domain: "YNX/P05/measurement-network-scope/v1")
        try online.verify(pins.decision, domain: "YNX/P05/measurement-network-lease/v1")
        let s = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Scope.self, offline.payload)
        let lease = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Lease.self, online.payload)
        guard s.mode == binding.mode.rawValue, s.permittedOperation,
              s.schema == "P05_MEASUREMENT_NETWORK_SCOPE_1",
              NetworkMeasurementWire.validHost(s.host), s.buildNumber == build,
              UUID(uuidString: s.scopeID)?.uuidString.lowercased() == s.scopeID,
              s.bindingSHA256 == ProtectionLease.hash(try NormalCaptureWire.encode(binding)),
              s.reviewPublicKeySHA256 == ProtectionLease.hash(pins.review),
              s.decisionPublicKeySHA256 == ProtectionLease.hash(pins.decision),
              NetworkMeasurementWire.hex(s.deviceBinding), NetworkMeasurementWire.hex(s.parentCodeHash, length: 40),
              NetworkMeasurementWire.hex(s.responseSHA256),
              s.componentSHA256.values.allSatisfy({ NetworkMeasurementWire.hex($0) }),
              (1...32).contains(s.peers.count), Array(Set(s.peers)).sorted() == s.peers,
              try s.peers.allSatisfy(NetworkMeasurementWire.validPeer),
              s.issuedAt > 0, s.expiresAt > s.issuedAt, s.expiresAt - s.issuedAt <= 300,
              wall >= Double(s.issuedAt), wall < Double(s.expiresAt),
              lease.schema == "P05_MEASUREMENT_NETWORK_LEASE_1", lease.purpose == s.purpose,
              lease.deviceBinding == s.deviceBinding, lease.questionDigest == expectedQuestion,
              lease.scopeSHA256 == expectedScope, UUID(uuidString: lease.grantID)?.uuidString == lease.grantID,
              (1...300000).contains(lease.remainingMilliseconds) else { throw NetworkMeasurementError.rejected }
        scope = s; questionDigest = expectedQuestion; grantID = lease.grantID
        start = started; last = started; startWall = wall; lastWall = wall
        duration = UInt64(lease.remainingMilliseconds) * 1_000_000
        challenges = [initialChallenge]
    }
    func current(_ now: UInt64, wall: Double) -> Bool {
        active && now >= last && now - last < 750_000_000 && now - start < duration &&
            wall >= lastWall && wall - lastWall < 0.750 &&
            wall - startWall < Double(duration) / 1e9 && wall < Double(scope.expiresAt)
    }
    func remaining(_ now: UInt64, wall: Double) -> Int? {
        guard current(now, wall: wall) else { return nil }
        let byClock = min(750_000_000 - (now - last), duration - (now - start))
        let byWall = min(0.750 - (wall - lastWall), Double(duration) / 1e9 - (wall - startWall),
                         Double(scope.expiresAt) - wall)
        return byWall > 0 ? min(Int(byClock), Int(byWall * 1e9)) : nil
    }
    mutating func refresh(_ bytes: Data, now: UInt64, wall: Double) -> Bool {
        guard current(now, wall: wall),
              let r = try? NormalCaptureWire.decode(NetworkMeasurementWire.Refresh.self, bytes),
              r.schema == "P05_MEASUREMENT_NETWORK_REFRESH_1", r.questionDigest == questionDigest,
              r.grantID == grantID, sequence < 4096, r.sequence == sequence + 1,
              UUID(uuidString:r.challenge)?.uuidString == r.challenge,
              challenges.insert(r.challenge).inserted else { active = false; return false }
        sequence = r.sequence; last = now; lastWall = wall
        return true
    }
    mutating func close() { active = false }
    // Called only after NormalCaptureLedger verified the exact signed client's
    // authenticated retire operation. A lost channel is never a substitute.
    mutating func finishCapture(observed: String, expected: String, deadline: UInt64,
                                now: UInt64, wall: Double) -> Bool {
        guard !captureRetired, observed == expected, now < deadline, current(now, wall: wall) else {
            active = false; return false
        }
        captureRetired = true
        return true
    }
}

// A single dedicated process speaks no-auth SOCKS5 over its sole loopback TCP
// connection. Never parse unrelated traffic. A valid CONNECT proves only the
// proxy destination. The signed fixed-request client owns TLS, method, path,
// redirect refusal, response size/digest and the single GET.
struct NetworkMeasurementSOCKS {
    private let prefix: [UInt8]
    private var cursor = 0
    private var received = 0
    private var replyLength: Int?
    private var sentHello = false
    private(set) var failed = false
    init(host: String) throws {
        guard NetworkMeasurementWire.validHost(host) else { throw NetworkMeasurementError.rejected }
        prefix = [5,1,0, 5,1,0,3,UInt8(host.utf8.count)] + Array(host.utf8) + [1,187]
    }
    mutating func consume(_ data: Data, offset: Int, inbound: Bool) -> Bool {
        guard !failed, !data.isEmpty else { failed = true; return false }
        if sentHello { return true }
        failed = true
        guard offset == (inbound ? received : cursor) else { return false }
        if inbound {
            guard cursor == 3 || cursor == prefix.count else { return false }
            for byte in data {
                switch received {
                case 0: guard byte == 5 else { return false }
                case 1: guard byte == 0 else { return false }
                case 2: guard cursor == prefix.count, byte == 5 else { return false }
                case 3,4: guard byte == 0 else { return false }
                case 5:
                    guard [1,3,4].contains(byte) else { return false }
                    if byte != 3 { replyLength = byte == 1 ? 12 : 24 }
                case 6 where replyLength == nil:
                    // Ignore the bounded BND.ADDR domain, never resolve it.
                    guard byte > 0 else { return false }
                    replyLength = 9 + Int(byte)
                default: guard let replyLength, received < replyLength else { return false }
                }
                received += 1
            }
        } else if cursor == prefix.count {
            guard received == replyLength, data.first == 0x16 else { return false }
            sentHello = true
        } else {
            let limit = cursor < 3 ? 3 : prefix.count
            guard (cursor < 3 ? received == 0 : received == 2),
                  data.count <= limit - cursor, data.elementsEqual(prefix[cursor..<(cursor + data.count)]) else { return false }
            cursor += data.count
        }
        failed = false
        return true
    }
}

struct NetworkMeasurementGraph {
    private var tor: TorMeasurementGraph?
    private var directory: NymDirectoryGraph?
    init(_ review: ReviewedFilterRun, scope: NetworkMeasurementWire.Scope) throws {
        guard scope.permittedOperation else { throw NetworkMeasurementError.rejected }
        switch scope.mode {
        case "tor": tor = try .init(review, scope: scope)
        case "nym": directory = try .init(review, scope: scope)
        default: throw NetworkMeasurementError.rejected
        }
    }
    func verifyInstalled(team: String) throws {
        if let tor {
            try Self.verifyInstalled(root: tor.root, children: [tor.arti, tor.transport], team: team)
        } else if let directory {
            try Self.verifyInstalled(root: directory.root, children: [directory.vendor], team: team)
            try directory.verifySupply(team: team)
        } else { throw NetworkMeasurementError.rejected }
    }
    private static func verifyInstalled(root: ProcessPin, children: [ProcessPin], team: String) throws {
        let requirement = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        let browser = try root.verifyLive()
        for pin in children {
            let url = URL(fileURLWithPath: pin.path)
            guard url.resolvingSymlinksInPath().path == pin.path else { throw NetworkMeasurementError.rejected }
            let actual = try PublicIdentity.inspectCode(token: pin.token, requirement: requirement)
            let hash = withUnsafePointer(to: actual.codeDirectoryHash) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            guard browser.euid != 0, browser.euid == actual.euid, browser.auditSession == actual.auditSession,
                  pin.pid == actual.pid, pin.pidVersion == actual.pidVersion,
                  try NormalCaptureArtifactReader.codeHash(url) == hash else { throw NetworkMeasurementError.rejected }
        }
    }
    mutating func link(_ proposed: RoutedBackendReview, generation: (ProcessPin,FilterEndpoint) -> UInt64?) throws {
        if tor != nil { try tor?.link(proposed, generation: generation) }
        else if directory != nil { try directory?.acknowledge(proposed) }
        else { throw NetworkMeasurementError.rejected }
    }
    mutating func connect(generation: (ProcessPin,FilterEndpoint) -> UInt64?) throws {
        guard tor != nil else { throw NetworkMeasurementError.rejected }
        try tor?.connect(generation: generation)
    }
    func current(live: (ProcessPin) -> Bool, generation: (ProcessPin,FilterEndpoint) -> UInt64?,
                 listenerFree: (ProcessPin) -> Bool = NymListenerObservation.noListener) -> Bool {
        if let tor { return tor.current(live: live, generation: generation) }
        guard let directory else { return false }
        // The enrollment entry is a placeholder. Check every TCP descriptor
        // of this exact live child and revalidate its incarnation after the read.
        return live(directory.vendor) && listenerFree(directory.vendor) && live(directory.vendor)
    }
    mutating func open(id: UUID, source: Data?, app: Data?, remote: FilterEndpoint?, local: FilterEndpoint?,
                       outbound: Bool) -> Bool {
        if let allowed = tor?.open(id: id, source: source, app: app, remote: remote, local: local, outbound: outbound) {
            return allowed
        }
        return directory?.open(id: id, source: source, app: app, remote: remote, outbound: outbound) == true
    }
    mutating func closed(id: UUID) {
        tor?.closed(id: id)
        directory?.closed(id: id)
    }
    mutating func data(id: UUID, source: Data?, inbound: Bool, offset: Int, bytes: Data) -> Bool {
        if let allowed = tor?.data(id: id, source: source, inbound: inbound, offset: offset, bytes: bytes) {
            return allowed
        }
        return directory?.allowsData(id: id, source: source) == true
    }
}

// An absent generation at one address cannot prove an absence of listeners.
// Query only the verified child's descriptor metadata. Any inaccessible or
// truncated observation fails closed. This snapshot supplements the independent
// rejection of every new inbound flow, including between observations.
enum NymListenerObservation {
    static func descriptorCount(bytes: Int, capacity: Int) -> Int? {
        let stride = MemoryLayout<proc_fdinfo>.stride
        guard bytes > 0, bytes % stride == 0, bytes / stride < capacity,
              bytes / stride <= 4096 else { return nil }
        return bytes / stride
    }
    static func permits(_ socket: socket_info) -> Bool {
        guard socket.soi_family == AF_INET || socket.soi_family == AF_INET6 else { return true }
        return socket.soi_protocol == IPPROTO_TCP && socket.soi_kind == SOCKINFO_TCP &&
            socket.soi_proto.pri_tcp.tcpsi_state != TSI_S_LISTEN
    }
    static func noListener(_ pin: ProcessPin) -> Bool {
        let stride = MemoryLayout<proc_fdinfo>.stride
        let expected = Int(proc_pidinfo(pin.pid, PROC_PIDLISTFDS, 0, nil, 0))
        guard expected > 0, expected <= stride * 4096 else { return false }
        let capacity = min(expected / stride + 32, 4097)
        var descriptors = [proc_fdinfo](repeating: proc_fdinfo(), count: capacity)
        let bytes = descriptors.withUnsafeMutableBytes {
            proc_pidinfo(pin.pid, PROC_PIDLISTFDS, 0, $0.baseAddress, Int32($0.count))
        }
        guard let count = descriptorCount(bytes: Int(bytes), capacity: capacity) else { return false }
        let size = Int32(MemoryLayout<socket_fdinfo>.size)
        for entry in descriptors.prefix(count) where entry.proc_fdtype == PROX_FDTYPE_SOCKET {
            var socket = socket_fdinfo()
            guard proc_pidfdinfo(pin.pid, entry.proc_fd, PROC_PIDFDSOCKETINFO, &socket, size) == size,
                  permits(socket.psi) else { return false }
        }
        return true
    }
}

// One suspended ynx-reviewed-directory child. The signed client and start
// gate own argv and the hashed policy. NE can attest the resulting process,
// bundle and sockets, not the command line or the contents of encrypted TCP.
private struct NymDirectoryGraph {
    let root, vendor: ProcessPin
    let placeholder: FilterEndpoint
    private let destinations: [FilterEndpoint]
    private let scope: NetworkMeasurementWire.Scope
    private var acknowledged = false
    private var flows = Set<UUID>()

    init(_ review: ReviewedFilterRun, scope: NetworkMeasurementWire.Scope) throws {
        try review.validate()
        guard review.runID != scope.scopeID, UUID(uuidString: review.runID)?.uuidString.lowercased() == review.runID,
              review.entries.count == 1, let placeholder = review.entries.first, placeholder.host == "127.0.0.1",
              review.backends.count == 1, let child = review.backends.first, child.role == "nym",
              child.process == review.entryOwner, child.process.pid != review.browser.pid,
              child.process.sha256 == scope.componentSHA256["nym"], child.listeningEntries == [],
              child.responsibleAppTokens == [review.browser.auditTokenHex, child.process.auditTokenHex],
              try child.destinations.map(NetworkMeasurementWire.peer).sorted() == scope.peers
        else { throw NetworkMeasurementError.rejected }
        let binary = URL(fileURLWithPath: review.browser.path)
        let contents = binary.deletingLastPathComponent().deletingLastPathComponent()
        guard binary.path == contents.appendingPathComponent("MacOS/YNXBrowserNative").path,
              child.process.path == contents.appendingPathComponent("Resources/NymRuntime/nym-socks5-client").path
        else { throw NetworkMeasurementError.rejected }
        root = review.browser; vendor = child.process; self.placeholder = placeholder
        destinations = child.destinations; self.scope = scope
    }

    // Repeat the critical installed-payload comparisons at enrollment. Use
    // bounded, nonblocking regular-file reads even for signed metadata.
    private func metadata(_ file: URL) throws -> Data {
        guard file.resolvingSymlinksInPath().path == file.path else { throw NetworkMeasurementError.rejected }
        let fd = Darwin.open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw NetworkMeasurementError.rejected }
        defer { Darwin.close(fd) }
        var first = stat(), last = stat(), path = stat()
        guard fstat(fd, &first) == 0, first.st_mode & S_IFMT == S_IFREG, first.st_nlink == 1,
              (1...65536).contains(first.st_size) else { throw NetworkMeasurementError.rejected }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        guard let data = try handle.read(upToCount: Int(first.st_size)), data.count == first.st_size,
              fstat(fd, &last) == 0, lstat(file.path, &path) == 0,
              [last, path].allSatisfy({ $0.st_dev == first.st_dev && $0.st_ino == first.st_ino &&
                  $0.st_size == first.st_size && $0.st_ctimespec.tv_sec == first.st_ctimespec.tv_sec &&
                  $0.st_ctimespec.tv_nsec == first.st_ctimespec.tv_nsec })
        else { throw NetworkMeasurementError.rejected }
        return data
    }
    func verifySupply(team: String) throws {
        let file = URL(fileURLWithPath: vendor.path)
        let folder = file.deletingLastPathComponent()
        let contents = folder.deletingLastPathComponent().deletingLastPathComponent()
        let manifest = try metadata(folder.appendingPathComponent("manifest.json"))
        let plist = try metadata(contents.appendingPathComponent("Info.plist"))
        let probe = contents.appendingPathComponent("Helpers/YNX Nym Probe.app/Contents/MacOS/YNXBrowserNative")
        let patch = folder.appendingPathComponent("successor.patch")
        guard ProtectionLease.hash(manifest) == scope.componentSHA256["manifest"],
              let m = try JSONSerialization.jsonObject(with: manifest) as? [String: Any],
              m["schema"] as? String == "YNX_BUNDLED_NYM_SUPPLY_V2",
              m["runtimeContract"] as? String == "ynx-protected-numeric-v2",
              m["runtimeTeamIdentifier"] as? String == team,
              m["runtimeSHA256"] as? String == vendor.sha256,
              m["preSignRuntimeSHA256"] as? String == "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928",
              m["runtimeCDHash"] as? String == (try NormalCaptureArtifactReader.codeHash(file)),
              m["successorPatchSHA256"] as? String == scope.componentSHA256["successor"],
              let info = try PropertyListSerialization.propertyList(from: plist, format: nil) as? [String: Any],
              info["YNXNymProofOrigin"] as? String == "https://" + scope.host,
              info["YNXNymProofHelperSHA256"] as? String == scope.componentSHA256["probe"],
              info["YNXNymProofResponseSHA256"] as? String == scope.responseSHA256,
              [patch, probe].allSatisfy({ $0.resolvingSymlinksInPath().path == $0.path }),
              try NormalCaptureArtifactReader.digest(patch) == scope.componentSHA256["successor"],
              try NormalCaptureArtifactReader.digest(probe) == scope.componentSHA256["probe"]
        else { throw NetworkMeasurementError.rejected }
    }
    mutating func acknowledge(_ proposed: RoutedBackendReview) throws {
        // enrollBootstrapGraph performs enrollment followed by an ACK of the
        // same graph. No mutation, listener, or second ACK may ever follow.
        guard !acknowledged, proposed.entryOwner == vendor, proposed.entries == [placeholder],
              proposed.backends.count == 1, let child = proposed.backends.first,
              child.process == vendor, child.role == "nym", child.listeningEntries == [],
              child.responsibleAppTokens == [root.auditTokenHex, vendor.auditTokenHex],
              child.destinations == destinations else { throw NetworkMeasurementError.rejected }
        acknowledged = true
    }
    mutating func open(id: UUID, source: Data?, app: Data?, remote: FilterEndpoint?, outbound: Bool) -> Bool {
        guard acknowledged, outbound, source == vendor.token, app == vendor.token || app == root.token,
              let remote, destinations.contains(remote), flows.count < 256 else { return false }
        return flows.insert(id).inserted
    }
    mutating func closed(id: UUID) { flows.remove(id) }
    func allowsData(id: UUID, source: Data?) -> Bool {
        // Inbound *data* is the reply on an already attributed outbound TCP
        // socket. A new inbound connection is always rejected by open().
        source == vendor.token && flows.contains(id)
    }
}

private struct TorMeasurementGraph {
    let root, arti, transport: ProcessPin
    let entry: FilterEndpoint
    let peers: Set<FilterEndpoint>
    private var prepared = false
    private(set) var bridge: FilterEndpoint?
    private var bridgeGeneration: UInt64?
    private var entryGeneration: UInt64?
    private var requestSocket: UUID?
    private var requestPort: UInt16?
    private var requestAccepted = false
    private var pendingBridgeConnections: [UInt16: UUID] = [:]
    private var socks: NetworkMeasurementSOCKS

    init(_ review: ReviewedFilterRun, scope: NetworkMeasurementWire.Scope) throws {
        try review.validate()
        guard scope.mode == "tor", review.entries.count == 1, let entry = review.entries.first,
              entry.host == "127.0.0.1", review.backends.count == 2,
              let a = review.backends.first(where: { $0.role == "arti" }), a.process == review.entryOwner,
              let t = review.backends.first(where: { $0.role == "obfs4" }),
              a.destinations.isEmpty, a.listeningEntries == [], t.listeningEntries == [],
              Set([review.browser.pid, a.process.pid, t.process.pid]).count == 3,
              review.backends.allSatisfy({ $0.responsibleAppTokens == [review.browser.auditTokenHex, $0.process.auditTokenHex] }),
              a.process.sha256 == scope.componentSHA256["arti"], t.process.sha256 == scope.componentSHA256["lyrebird"],
              !t.destinations.isEmpty, try t.destinations.map(NetworkMeasurementWire.peer).sorted() == scope.peers
        else { throw NetworkMeasurementError.rejected }
        let binary = URL(fileURLWithPath: review.browser.path)
        let contents = binary.deletingLastPathComponent().deletingLastPathComponent()
        let base = contents.appendingPathComponent("Resources/PrivacyBackends/Tor")
        guard binary.path == contents.appendingPathComponent("MacOS/YNXBrowserNative").path,
              a.process.path == base.appendingPathComponent("arti").path,
              t.process.path == base.appendingPathComponent("lyrebird").path else { throw NetworkMeasurementError.rejected }
        root = review.browser; arti = a.process; transport = t.process
        self.entry = entry; peers = Set(t.destinations); socks = try .init(host:scope.host)
    }
    mutating func link(_ proposed: RoutedBackendReview, generation: (ProcessPin,FilterEndpoint) -> UInt64?) throws {
        guard bridge == nil, proposed.entryOwner == arti, proposed.entries == [entry], proposed.backends.count == 2,
              let a = proposed.backends.first(where: { $0.process == arti && $0.role == "arti" }),
              let t = proposed.backends.first(where: { $0.process == transport && $0.role == "obfs4" }),
              a.listeningEntries == [], Set(t.destinations) == peers, t.destinations.count == peers.count
        else { throw NetworkMeasurementError.rejected }
        // First acknowledge the two suspended, unlinked processes. Only then
        // may the PT start and report an independently verifiable listener.
        if !prepared {
            guard a.destinations.isEmpty, t.listeningEntries == [] else { throw NetworkMeasurementError.rejected }
            prepared = true
            return
        }
        guard a.destinations.count == 1, let edge = a.destinations.first,
              edge.host == "127.0.0.1", edge.port != entry.port, t.listeningEntries == [edge],
              let stamp = generation(transport,edge), stamp != 0 else { throw NetworkMeasurementError.rejected }
        try edge.validate(loopbackEntry: true)
        bridge = edge; bridgeGeneration = stamp
    }
    mutating func connect(generation: (ProcessPin,FilterEndpoint) -> UInt64?) throws {
        guard let bridge, generation(transport,bridge) == bridgeGeneration, entryGeneration == nil,
              let stamp = generation(arti,entry), stamp != 0 else { throw NetworkMeasurementError.rejected }
        entryGeneration = stamp
    }
    func current(live: (ProcessPin) -> Bool, generation: (ProcessPin,FilterEndpoint) -> UInt64?) -> Bool {
        guard live(arti), live(transport) else { return false }
        if let bridge, generation(transport,bridge) != bridgeGeneration { return false }
        if let entryGeneration, generation(arti,entry) != entryGeneration { return false }
        return true
    }
    // Called only in addition to the existing graph's responsible-app, code,
    // listener and signed endpoint checks. The Browser's connection must have
    // a provable reverse tuple at the Arti listener, and cannot be reopened.
    mutating func open(id: UUID, source: Data?, app: Data?, remote: FilterEndpoint?, local: FilterEndpoint?,
                       outbound: Bool) -> Bool {
        guard prepared, let source, let remote, remote.transport == 6 else { return false }
        if source == transport.token {
            if outbound { return peers.contains(remote) }
            guard bridge != nil, local == bridge, remote.host == "127.0.0.1" else { return false }
            return pendingBridgeConnections.removeValue(forKey: remote.port) != nil
        }
        if source == arti.token {
            if outbound {
                guard bridge == remote, let local, local.host == "127.0.0.1", local.port >= 1024,
                      local.transport == 6, local != entry, local != bridge,
                      pendingBridgeConnections.count < 256, pendingBridgeConnections[local.port] == nil else { return false }
                pendingBridgeConnections[local.port] = id
                return true
            }
            guard entryGeneration != nil, local == entry, remote.host == "127.0.0.1",
                  requestPort == remote.port, !requestAccepted else { return false }
            requestAccepted = true
            return true
        }
        guard source == root.token, app == root.token, outbound, entryGeneration != nil, remote == entry,
              requestSocket == nil, let local, local.host == "127.0.0.1", local.transport == 6,
              local.port >= 1024, local != entry, local != bridge else { return false }
        requestSocket = id; requestPort = local.port
        return true
    }
    mutating func closed(id: UUID) {
        if requestSocket == id { requestPort = nil } // Never reopen the one-shot socket.
        pendingBridgeConnections = pendingBridgeConnections.filter { $0.value != id }
    }
    mutating func data(id: UUID, source: Data?, inbound: Bool, offset: Int, bytes: Data) -> Bool {
        if source == root.token {
            return requestSocket == id && socks.consume(bytes, offset: offset, inbound: inbound)
        }
        return source == arti.token || source == transport.token
    }
}
#endif
