import Darwin
import Foundation

// Intentionally has no "approved" decision, production grant ID or verified surfaces.
// The control channel confirms a DENIED root. No network privilege is encoded here.
struct MeasurementLease: Encodable {
    let schema = "P05_MEASUREMENT_LEASE_1"
    let purpose = "observe-deny-only"
    let questionDigest, scopeSHA256, grantID, deviceBinding: String
    let remainingMilliseconds: UInt32
}

struct MeasurementQuestion: Codable {
    let schema: String
    let binding: ReviewQuestion.Binding
    let audit, providerGeneration, captureID, captureEpoch, runID, epoch: String
    let sequence: UInt64
    let challenge, scopeSHA256: String
    static func parse(_ bytes: Data, network: Bool = false) throws -> Self {
        guard bytes.count <= 8192 else { throw MeasurementError.scope }
        let q = try MeasurementWire.decode(Self.self, bytes)
        guard q.schema == (network ? "P05_MEASUREMENT_NETWORK_REVIEW_1" : "P05_MEASUREMENT_REVIEW_1"), q.sequence == 1,
              ["tor","nym"].contains(q.binding.mode),
              q.binding.bundleID == "com.ynxweb4.browser.route." + q.binding.mode,
              q.binding.osBuild.utf8.elementsEqual(ProcessInfo.processInfo.operatingSystemVersionString.utf8),
              [q.binding.browserSHA256,q.binding.helperSHA256,q.binding.providerSHA256,
               q.audit,q.scopeSHA256].allSatisfy(MeasurementWire.validDigest),
              q.binding.browserCodeHash.wholeMatch(of: #/^[a-f0-9]{40}$/#) != nil,
              UUID(uuidString:q.runID)?.uuidString.lowercased() == q.runID,
              [q.providerGeneration,q.captureID,q.captureEpoch,q.epoch,q.challenge]
                .allSatisfy({ UUID(uuidString:$0)?.uuidString == $0 }) else { throw MeasurementError.scope }
        return q
    }
}

enum MeasurementConsumption {
    // Preserve an exclusive tombstone even for a partial write or failed signing.
    // The reviewed operator pre-provisions this private root-owned directory.
    static func consume(scopeID: String, request: Data) throws {
        guard geteuid() == 0 else { throw MeasurementError.replay }
        var parent = open("/", O_RDONLY | O_CLOEXEC | O_DIRECTORY)
        guard parent >= 0 else { throw MeasurementError.replay }
        defer { close(parent) }
        for part in (ApprovalSource.directory + "/consumed").split(separator: "/") {
            let next = openat(parent, String(part), O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW)
            guard next >= 0 else { throw MeasurementError.replay }
            close(parent)
            parent = next
            var st = stat()
            guard fstat(parent, &st) == 0, st.st_uid == 0, st.st_mode & 0o002 == 0,
                  st.st_mode & 0o020 == 0 || (st.st_gid == 80 && ["Library","Application Support"].contains(String(part))),
                  part != "consumed" || st.st_mode & 0o077 == 0 else { throw MeasurementError.replay }
        }
        try persist(directory: parent, scopeID: scopeID, request: request)
    }

    static func persist(directory: Int32, scopeID: String, request: Data) throws {
        guard UUID(uuidString:scopeID)?.uuidString.lowercased() == scopeID else { throw MeasurementError.scope }
        let fd = openat(directory, scopeID, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw MeasurementError.replay }
        defer { close(fd) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        try handle.write(contentsOf: Data(MeasurementWire.hash(request).utf8))
        try handle.synchronize()
        guard fsync(directory) == 0 else { throw MeasurementError.replay }
    }
}

enum MeasurementSession {
    static func observe(_ bytes: Data, peer: RoutePeer, source: ApprovalSource,
                        observer: ApprovalObservation) throws -> Data {
        let start = ContinuousClock.now
        let question = try MeasurementQuestion.parse(bytes)
        let binding = question.binding
        guard peer.mode == binding.mode, source.team == binding.team, peer.audit == question.audit,
              peer.browserSHA256 == binding.browserSHA256, peer.routeCodeHash == binding.browserCodeHash
        else { throw MeasurementError.artifact }
        let scope = try source.measurement(mode: peer.mode, digest: question.scopeSHA256)
        guard scope.parentCodeHash == peer.parentCodeHash,
              try MeasurementWire.hash(MeasurementWire.bytes(binding)) == scope.bindingSHA256,
              try MeasurementComponents.inspect(mode: peer.mode, app: peer.applicationURL, team: source.team) == scope.componentSHA256
        else { throw MeasurementError.artifact }
        try peer.validate()
        try observer.confirmMeasurement(bytes)
        try peer.validate()
        try MeasurementConsumption.consume(scopeID: scope.scopeID, request: bytes)
        let deadline = start.advanced(by: .milliseconds(750))
        func requireLive() throws {
            guard observer.alive, ContinuousClock.now < deadline,
                  try source.measurement(mode: peer.mode, digest: question.scopeSHA256).scopeID == scope.scopeID
            else { throw MeasurementError.protection }
        }
        try requireLive()
        let duration = ContinuousClock.now.duration(to: deadline).components
        let remaining = min(Int64((Double(scope.expiresAt) - Date().timeIntervalSince1970) * 1000),
                            duration.seconds * 1000 + duration.attoseconds / 1_000_000_000_000_000)
        guard (1...750).contains(remaining) else { throw MeasurementError.expired }
        let observation = MeasurementLease(questionDigest: Wire.hash(bytes), scopeSHA256: question.scopeSHA256,
            grantID: UUID().uuidString, deviceBinding: source.device, remainingMilliseconds: UInt32(remaining))
        let out = MeasurementEnvelope(payload: try MeasurementWire.bytes(observation),
                                      signature: try source.signObservation(observation))
        // Losing the signed plan or XPC peer before dispatch cannot expose the signature.
        try peer.validate()
        try requireLive()
        return try MeasurementWire.bytes(out)
    }
}


struct NetworkMeasurementLease: Encodable {
    let schema = "P05_MEASUREMENT_NETWORK_LEASE_1"
    let purpose: String
    let questionDigest, scopeSHA256, grantID, deviceBinding: String
    let remainingMilliseconds: UInt32
}
struct NetworkMeasurementCommit: Encodable {
    let question, scopeEnvelope, leaseEnvelope: Data
}
struct NetworkMeasurementRefresh: Encodable {
    let schema = "P05_MEASUREMENT_NETWORK_REFRESH_1"
    let questionDigest, grantID: String
    let sequence: UInt64
    let challenge = UUID().uuidString
}

// Owned only by a single authenticated XPC client. The extension separately
// checks every binding and expires its grant if these renewals cease.
struct NetworkMeasurementSession {
    let peer: RoutePeer
    let question: MeasurementQuestion
    let lease: NetworkMeasurementLease
    let deadline: ContinuousClock.Instant
    let scopeEnvelope: Data
    var sequence: UInt64 = 1

    static func acquire(_ bytes: Data, peer: RoutePeer, source: ApprovalSource, observer: ApprovalObservation)
        throws -> (Self, Data) {
        let started = ContinuousClock.now
        let q = try MeasurementQuestion.parse(bytes,network:true)
        let (scope, envelope) = try source.networkScope(mode:peer.mode,digest:q.scopeSHA256)
        guard q.binding.mode == peer.mode, scope.mode == peer.mode, source.team == q.binding.team,
              q.audit == peer.audit, scope.parentCodeHash == peer.parentCodeHash,
              peer.browserSHA256 == q.binding.browserSHA256, peer.routeCodeHash == q.binding.browserCodeHash,
              try MeasurementWire.hash(MeasurementWire.bytes(q.binding)) == scope.bindingSHA256,
              try MeasurementComponents.inspect(mode:peer.mode,app:peer.applicationURL,team:source.team) == scope.componentSHA256
        else { throw MeasurementError.artifact }
        if peer.mode == "tor" {
            let file = peer.applicationURL.appendingPathComponent("Contents/Resources/PrivacyBackends/Tor/public-bridges.json")
            guard try NetworkMeasurementScope.bridgeEndpoints(Data(contentsOf:file),
                      expectedSHA256:scope.componentSHA256["bridges"]) == scope.peers else { throw MeasurementError.artifact }
        } else {
            let file = peer.applicationURL.appendingPathComponent("Contents/Info.plist")
            guard scope.purpose == "nym-directory-only", scope.peers == NetworkMeasurementScope.directoryPeers,
                  let info = try PropertyListSerialization.propertyList(from:Data(contentsOf:file),format:nil) as? [String:Any],
                  info["YNXNymProofOrigin"] as? String == "https://" + scope.host else { throw MeasurementError.artifact }
        }
        try peer.validate()
        try observer.network(.observe, bytes)
        try peer.validate()
        try MeasurementConsumption.consume(scopeID:scope.scopeID,request:bytes)
        let remaining = Int64((Double(scope.expiresAt) - Date().timeIntervalSince1970)*1000)
        guard (1...300000).contains(remaining), try source.networkScope(mode:peer.mode,digest:q.scopeSHA256).1 == envelope
        else { throw MeasurementError.expired }
        let lease = NetworkMeasurementLease(purpose:scope.purpose,questionDigest:Wire.hash(bytes),scopeSHA256:q.scopeSHA256,
            grantID:UUID().uuidString,deviceBinding:source.device,remainingMilliseconds:UInt32(remaining))
        let proof = MeasurementEnvelope(payload:try MeasurementWire.bytes(lease),signature:try source.signNetwork(lease))
        let commit = NetworkMeasurementCommit(question:bytes,scopeEnvelope:envelope,leaseEnvelope:try MeasurementWire.bytes(proof))
        let output = try MeasurementWire.bytes(commit)
        let session = Self(peer:peer,question:q,lease:lease,deadline:started.advanced(by:.milliseconds(remaining)),scopeEnvelope:envelope)
        try session.check(source)
        try observer.network(.commit,output)
        try session.check(source)
        return (session,output)
    }
    func check(_ source: ApprovalSource) throws {
        guard ContinuousClock.now < deadline,
              try source.networkScope(mode:peer.mode,digest:question.scopeSHA256).1 == scopeEnvelope
        else { throw MeasurementError.expired }
        try peer.validate()
    }
    mutating func tick(_ source: ApprovalSource, observer: ApprovalObservation) throws {
        try check(source)
        guard sequence < UInt64.max else { throw MeasurementError.replay }
        sequence += 1
        let q = NetworkMeasurementRefresh(questionDigest:lease.questionDigest,grantID:lease.grantID,sequence:sequence)
        try observer.network(.refresh,MeasurementWire.bytes(q))
        try check(source)
    }
}
