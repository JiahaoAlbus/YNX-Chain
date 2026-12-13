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
        try withJournal { try persist(directory:$0, scopeID:scopeID, request:request) }
    }
    static func withJournal(_ body: (Int32) throws -> Void) throws {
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
        try body(parent)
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
            // networkScope validates the operation AND its exact numeric set,
            // including a gateway-list operation with no allowed network peers.
            if scope.nymStage != nil {
                try NymPendingReview.requireStaged(scope:scope,question:q)
            }
            guard let info = try PropertyListSerialization.propertyList(from:Data(contentsOf:file),format:nil) as? [String:Any],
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

// Authenticated, unprivileged requests for independent review. Never passes
// an envelope, private key or approval decision back to the proposing process.
// A single immutable draft is permitted per consumed question. A new signed
// scope and normal measurement acquisition are still required afterwards.
struct NymPendingReview {
    struct Submission: Codable {
        let schema: String
        let previousQuestion, proposal: Data
    }
    struct Index: Codable {
        let schema, digest, ownerAudit, priorScopeID, providerGeneration: String
        let priorQuestionSHA256, priorRunID, priorEpoch: String
    }
    let peer: RoutePeer
    let requested: String
    let previous: String
    let deadline: ContinuousClock.Instant
    let expiresAt: Int64

    private static func read(_ dir: Int32, _ name: String) throws -> Data {
        let fd = openat(dir, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw MeasurementError.replay }
        defer { close(fd) }
        var meta = stat(), after = stat()
        guard fstat(fd,&meta) == 0, meta.st_uid == 0, meta.st_nlink == 1,
              meta.st_mode & S_IFMT == S_IFREG, meta.st_mode & 0o077 == 0,
              (1...8192).contains(meta.st_size) else { throw MeasurementError.replay }
        let handle = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
        guard let bytes = try handle.read(upToCount:Int(meta.st_size)), bytes.count == meta.st_size,
              fstatat(dir,name,&after,AT_SYMLINK_NOFOLLOW) == 0, meta.st_ino == after.st_ino,
              meta.st_dev == after.st_dev, meta.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec,
              meta.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec else { throw MeasurementError.replay }
        return bytes
    }

    private static func write(_ dir: Int32, _ name:String, _ data:Data) throws {
        let scratch = ".pending-" + UUID().uuidString
        let fd = openat(dir,scratch,O_WRONLY | O_NOFOLLOW | O_CREAT | O_EXCL | O_CLOEXEC,0o600)
        guard fd >= 0 else { throw MeasurementError.replay }
        defer { close(fd); unlinkat(dir,scratch,0) }
        let file = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
        try file.write(contentsOf:data)
        try file.synchronize()
        guard renameatx_np(dir,scratch,dir,name,UInt32(RENAME_EXCL)) == 0,
              fsync(dir) == 0 else { throw MeasurementError.replay }
    }

    static func validateTransition(previous:NetworkMeasurementScope, next:NetworkMeasurementScope) throws {
        guard previous.mode == "nym", next.mode == previous.mode, next.scopeID != previous.scopeID,
              previous.buildNumber == next.buildNumber, previous.deviceBinding == next.deviceBinding,
              previous.bindingSHA256 == next.bindingSHA256, previous.parentCodeHash == next.parentCodeHash,
              previous.componentSHA256 == next.componentSHA256,
              previous.decisionPublicKeySHA256 == next.decisionPublicKeySHA256,
              previous.reviewPublicKeySHA256 == next.reviewPublicKeySHA256,
              previous.host == next.host, previous.responseSHA256 == next.responseSHA256,
              previous.issuedAt == next.issuedAt, previous.expiresAt == next.expiresAt,
              let bytes = next.nymStage else { throw MeasurementError.scope }
        let stage = try MeasurementWire.decode(NymStageDescriptor.self,bytes)
        try stage.follow(previous)
    }

    static func create(_ bytes:Data, peer:RoutePeer, source:ApprovalSource) throws -> Self {
        let entered = ContinuousClock.now
        let submission = try MeasurementWire.decode(Submission.self,bytes)
        let q = try MeasurementQuestion.parse(submission.previousQuestion, network:true)
        guard submission.schema == "P05_NYM_STAGE_PROPOSAL_1", peer.mode == "nym", q.binding.mode == "nym",
              q.audit == peer.audit, q.binding.team == source.team, q.binding.browserSHA256 == peer.browserSHA256,
              q.binding.browserCodeHash == peer.routeCodeHash, submission.proposal.count <= 8192
        else { throw MeasurementError.scope }
        let (old,_) = try source.networkScope(mode:peer.mode,digest:q.scopeSHA256)
        let next = try MeasurementWire.decode(NetworkMeasurementScope.self,submission.proposal)
        try next.validate(now:Date())
        try validateTransition(previous:old,next:next)
        guard old.parentCodeHash == peer.parentCodeHash,
              try MeasurementWire.hash(MeasurementWire.bytes(q.binding)) == old.bindingSHA256,
              try MeasurementComponents.inspect(mode:peer.mode,app:peer.applicationURL,team:source.team) == old.componentSHA256
        else { throw MeasurementError.artifact }
        let digest = MeasurementWire.hash(submission.proposal)
        let questionHash = MeasurementWire.hash(submission.previousQuestion)
        let index = Index(schema:"P05_NYM_STAGE_JOURNAL_1",digest:digest,ownerAudit:q.audit,
            priorScopeID:old.scopeID,providerGeneration:q.providerGeneration,priorQuestionSHA256:questionHash,
            priorRunID:q.runID,priorEpoch:q.epoch)
        try peer.validate()
        try MeasurementConsumption.withJournal { dir in
            guard try read(dir,old.scopeID) == Data(questionHash.utf8) else { throw MeasurementError.replay }
            // Reserve the parent before publishing. A partial write never
            // creates permission to retry the same request or reuse the Root.
            try write(dir,old.scopeID + ".next",Data(digest.utf8))
            try write(dir,next.scopeID + ".index",MeasurementWire.bytes(index))
            try write(dir,next.scopeID + ".request.json",submission.proposal)
        }
        let ms = Int64((Double(old.expiresAt) - Date().timeIntervalSince1970)*1000)
        guard (1...300000).contains(ms) else { throw MeasurementError.expired }
        return Self(peer:peer,requested:digest,previous:q.scopeSHA256,
                    deadline:entered.advanced(by:.milliseconds(ms)), expiresAt:old.expiresAt)
    }

    static func requireStaged(scope:NetworkMeasurementScope,question q:MeasurementQuestion) throws {
        try MeasurementConsumption.withJournal { dir in
            let index = try MeasurementWire.decode(Index.self,read(dir,scope.scopeID + ".index"))
            guard index.schema == "P05_NYM_STAGE_JOURNAL_1",
                  UUID(uuidString:index.priorScopeID)?.uuidString.lowercased() == index.priorScopeID,
                  index.ownerAudit == q.audit, index.providerGeneration == q.providerGeneration,
                  index.priorRunID != q.runID, index.priorEpoch != q.epoch,
                  index.digest == q.scopeSHA256,
                  try read(dir,index.priorScopeID) == Data(index.priorQuestionSHA256.utf8),
                  try read(dir,index.priorScopeID + ".next") == Data(index.digest.utf8),
                  try read(dir,scope.scopeID + ".request.json") == MeasurementWire.bytes(scope)
            else { throw MeasurementError.replay }
        }
    }
    func poll(_ source:ApprovalSource) throws -> Data {
        guard ContinuousClock.now < deadline, Date().timeIntervalSince1970 < Double(expiresAt)
        else { throw MeasurementError.expired }
        try peer.validate()
        let current: String
        do { current = try source.reviewedNetworkDigest(mode:"nym") }
        catch ApprovalSource.ManagedTransition.publishingNetworkScope {
            // The previous root is already closed, and this read-only poll
            // has no grant. Wait for atomic publication within the same
            // deadline. An active lease renewal has no such exception.
            return Data("pending".utf8)
        }
        if current == previous { return Data("pending".utf8) }
        guard current == requested else { throw MeasurementError.scope }
        return Data(requested.utf8)
    }
}
