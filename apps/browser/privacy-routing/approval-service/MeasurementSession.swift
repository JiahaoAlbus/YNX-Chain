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
    static func parse(_ bytes: Data) throws -> Self {
        guard bytes.count <= 8192 else { throw MeasurementError.scope }
        let q = try MeasurementWire.decode(Self.self, bytes)
        guard q.schema == "P05_MEASUREMENT_REVIEW_1", q.sequence == 1,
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
