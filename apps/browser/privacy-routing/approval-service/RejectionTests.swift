#if YNX_DENIAL_TESTS
import Foundation
import Darwin

@main enum RejectionTests {
    static func main() throws {
        precondition(ApprovalPins.installed == nil)
        var count = 0
        func reject(_ block: () throws -> Void) {
            do { try block(); fatalError("invalid request passed validation") }
            catch { count += 1 }
        }
        for mode in ["tor", "nym"] {
            var session = ApprovalSession()
            let hash = Wire.hash(Data("structural test only".utf8))
            let binding = ReviewQuestion.Binding(mode:mode, team:"TEST000000", bundleID:"com.ynxweb4.browser.route." + mode,
                browserSHA256:hash, browserCodeHash:String(hash.prefix(40)), helperSHA256:hash, providerSHA256:hash,
                osBuild:ProcessInfo.processInfo.operatingSystemVersionString)
            func question(_ n: UInt64, previous: String? = nil) -> ReviewQuestion {
                ReviewQuestion(schema:"P05_ROUTE_REVIEW_1", binding:binding, audit:hash,
                    providerGeneration:UUID().uuidString, captureID:UUID().uuidString, captureEpoch:UUID().uuidString,
                    runID:UUID().uuidString.lowercased(), epoch:UUID().uuidString, sequence:n,
                    challenge:UUID().uuidString, previousGrant:previous)
            }
            let q = question(1)
            // No key or XPC. Only a denial is representable, for either route.
            var observations = 0
            let missing = ApprovalSession.enrollmentDenial(for: q, live: { true }) { observations += 1 }
            precondition(missing == .evidence && observations == 1)
            precondition(ApprovalSession.enrollmentDenial(for: q, live: { true }) {
                throw ApprovalFailure.rejected
            } == .protection)
            var alive = true
            let lost = ApprovalSession.enrollmentDenial(for: q, live: { alive }) { alive = false }
            precondition(lost == .protection)
            precondition(ApprovalSession.enrollmentDenial(for: q, live: { false }) {
                fatalError("stopped observer called")
            } == .protection)
            for renewal in [question(2), question(1, previous: UUID().uuidString)] {
                precondition(ApprovalSession.enrollmentDenial(for: renewal, live: { true }) {
                    fatalError("renewal must revoke immediately")
                } == .evidence)
            }
            let bytes = try Wire.encode(q)
            let measurement = MeasurementQuestion(schema: "P05_MEASUREMENT_REVIEW_1",
                binding: binding, audit: q.audit, providerGeneration: q.providerGeneration,
                captureID: q.captureID, captureEpoch: q.captureEpoch, runID: q.runID, epoch: q.epoch,
                sequence: 1, challenge: q.challenge, scopeSHA256: hash)
            let wire = try Wire.encode(measurement)
            _ = try MeasurementQuestion.parse(wire)
            reject { _ = try MeasurementQuestion.parse(bytes) }
            reject { _ = try ReviewQuestion.parse(wire) }
            reject { _ = try MeasurementQuestion.parse(Data(#"{"previousGrant":null,"#.utf8) + wire.dropFirst()) }
            reject { _ = try MeasurementQuestion.parse(Data(#"{"sequence":1,"#.utf8) + wire.dropFirst()) }
            reject { _ = try MeasurementQuestion.parse(Data(String(decoding: wire, as: UTF8.self)
                .replacingOccurrences(of: #""sequence":1"#, with: #""sequence":2"#).utf8)) }
            reject { _ = try MeasurementQuestion.parse(wire + Data([10])) }
            let decoded = try ReviewQuestion.parse(bytes)
            try session.validateSequence(decoded, now:.now)
            reject { _ = try ReviewQuestion.parse(try Wire.encode(question(0))) }
            reject { try session.validateSequence(question(0), now:.now) }
            reject { try session.validateSequence(question(2), now:.now) }
            reject { try session.validateSequence(question(1, previous:UUID().uuidString), now:.now) }
            reject { _ = try ReviewQuestion.parse(bytes + Data([10])) }
            reject { _ = try ReviewQuestion.parse(Data(#"{"sequence":1,"#.utf8) + bytes.dropFirst()) }
            reject { _ = try ReviewQuestion.parse(Data(#"{"extra":true,"#.utf8) + bytes.dropFirst()) }
            reject { _ = try ReviewQuestion.parse(Data(repeating:0,count:8193)) }
        }
        precondition(count == 28)
        for bad in ["127.0.0.1", "::1", "localhost", "a.onion", "a.local", "*.org",
                    "a.org:443", "a.org/path", "a.org.", "a.org@b.org", "example.org\n"] {
            reject { try MeasurementScope.checkTarget(bad, surface: "dns") }
        }
        try MeasurementScope.checkTarget("example.org", surface: "dns")
        reject { try MeasurementScope.checkTarget("example.org", surface: "../") }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: directory) }
        let fd = open(directory.path, O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW)
        precondition(fd >= 0)
        defer { close(fd) }
        let nonce = UUID().uuidString.lowercased(), initial = Data("untrusted observation".utf8)
        try MeasurementConsumption.persist(directory: fd, scopeID: nonce, request: initial)
        reject { try MeasurementConsumption.persist(directory: fd, scopeID: nonce, request: Data()) }
        reject { try MeasurementConsumption.persist(directory: fd, scopeID: "../", request: Data()) }
        let retained = try Data(contentsOf: directory.appendingPathComponent(nonce))
        precondition(retained == Data(Wire.hash(initial).utf8))
        precondition(count == 42)
        print("42 invalid requests rejected, including cross-channel reuse and replay. No approval, key access or route.")
        let stamp = Int64(Date().timeIntervalSince1970)
        let hash = Wire.hash(initial)
        let other = Wire.hash(Data("no-authority".utf8))
        let directoryPeers = NetworkMeasurementScope.directoryPeers
        precondition(directoryPeers.count == 5 && directoryPeers.allSatisfy(NetworkMeasurementScope.endpoint))
        for mode in ["tor","nym"] {
            let tor = mode == "tor"
            let purpose = tor ? "single-https-get":"nym-directory-only"
            let allowed = tor ? [directoryPeers[0]]:directoryPeers
            let names = tor ? ["manifest","arti","lyrebird","bridges"]:["manifest","nym","probe","successor","proofResponse"]
            func draft(_ op:String, _ list:[String]) -> NetworkMeasurementScope {
                NetworkMeasurementScope(schema:"P05_MEASUREMENT_NETWORK_SCOPE_1",scopeID:nonce,mode:mode,
                    buildNumber:"79",deviceBinding:hash,bindingSHA256:hash,parentCodeHash:String(hash.prefix(40)),
                    componentSHA256:Dictionary(uniqueKeysWithValues:names.map { ($0,hash) }),
                    decisionPublicKeySHA256:hash,reviewPublicKeySHA256:other,host:"example.org",surface:"resources",
                    purpose:op,issuedAt:stamp,expiresAt:stamp+60,peers:list,responseSHA256:hash)
            }
            let now = Date(timeIntervalSince1970:Double(stamp))
            try draft(purpose,allowed).validate(now:now)
            reject { try draft(purpose,[]).validate(now:now) }
            reject { try draft(purpose,allowed + [allowed[0]]).validate(now:now) }
            reject { try draft(purpose,["127.0.0.1:443"]).validate(now:now) }
            reject { try draft(purpose,["[::1]:443"]).validate(now:now) }
            reject { try draft(purpose,["8.8.8.8:53"]).validate(now:now) }
            reject { try draft(tor ? "nym-directory-only":"single-https-get",allowed).validate(now:now) }
            reject { try draft("observe-deny-only",allowed).validate(now:now) }
            reject { try draft(purpose,allowed).validate(now:now.addingTimeInterval(60)) }
            reject { _ = try MeasurementWire.decode(MeasurementScope.self,MeasurementWire.bytes(draft(purpose,allowed))) }
        }
        precondition(count == 60)
        print("18 more scope substitutions, prohibited peers and expired grants rejected. No real traffic.")
    }
}
#endif
