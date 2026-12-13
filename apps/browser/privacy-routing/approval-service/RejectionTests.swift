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
        // Unsigned structures only. Exercise each admissible edge before checking
        // substitutions. These bytes never enter XPC, Keychain or the signed journal.
        let entry = String(repeating: "C",count:44), key = String(repeating:"D",count:44)
        let recipient = key + "." + key + "@" + key
        let profile = "ynx-route-bundled-" + nonce
        let parts = Dictionary(uniqueKeysWithValues:["manifest","nym","probe","successor","proofResponse"].map { ($0,hash) })
        let endpoints: [NymStageDescriptor.Endpoint] = [
            .init(purpose:"directoryHTTPS",scheme:"https",host:"validator.nymtech.net",
                  port:443,addresses:["92.39.63.14"]),
            .init(purpose:"chainRPC",scheme:"https",host:"rpc.nymtech.net",port:443,addresses:[
                 "194.182.169.49","91.92.200.116","2a04:c43:e00:6f28:400:d8ff:fe00:1483","2a04:c46:e00:6f28:4b3:68ff:fe00:460"]),
            .init(purpose:"gatewayWSS",scheme:"wss",host:"gateway.example.org",port:443,addresses:["1.1.1.1"])]
        let now = Date(timeIntervalSince1970:Double(stamp))
        let initOp = "nym-profile-init", list = "nym-gateway-list", add = "nym-gateway-add"
        let change = "nym-gateway-switch", proof = "nym-runtime-proof"
        let arguments = [
            initOp:["init","--id",profile,"--provider",recipient,"--gateway",entry,"--host","127.0.0.1",
                    "--port","19160","--force-tls-gateway","--enabled-credentials-mode","false",
                    "--use-reply-surbs","true","--output","json"],
            list:["list-gateways","--id",profile,"--output","json"],
            add:["add-gateway","--id",profile,"--gateway-id",entry,"--force-tls-gateway","--output","json"],
            change:["switch-gateway","--id",profile,"--gateway-id",entry],
            proof:["run","--ynx-runtime-contract","ynx-protected-numeric-v2","--id",profile,"--provider",recipient,
                   "--host","127.0.0.1","--port","19160","--enabled-credentials-mode","false","--use-anonymous-replies","true"]]
        func stage(_ op:String, _ n:UInt64, peers:[String]? = nil, extra:[String] = [],
                   port:UInt16 = 19160, epoch:UInt64 = 1, expires:Int64 = 300,
                   origin:String = "example.org", target:String? = nil,
                   gateway:NymStageDescriptor.Endpoint? = nil, unchangedID:Bool = false) throws -> NetworkMeasurementScope {
            let addresses = op == list ? [] : Array(endpoints.prefix(2)) + [gateway ?? endpoints[2]]
            let unsigned = NymStageDescriptor(schema:"YNX_NYM_MEASUREMENT_CONTINUATION_1",sequence:n,
                operation:op,operationArguments:(arguments[op] ?? [])+extra,components:parts,endpoints:addresses,
                directoryEpoch:epoch,directorySHA256:[hash,other,Wire.hash(Data("epoch".utf8))],
                entryIdentity:entry,requester:recipient,profileID:profile,
                profileSHA256:op == initOp ? nil:hash,socksPort:port,
                previousRequestSHA256:hash,previousRootClosureSHA256:other,previousResultSHA256:Wire.hash(Data()))
            let id = n == 1 || unchangedID ? nonce : UUID().uuidString.lowercased()
            let value = NetworkMeasurementScope(schema:"P05_MEASUREMENT_NETWORK_SCOPE_1",scopeID:id,mode:"nym",
                buildNumber:"80",deviceBinding:hash,bindingSHA256:hash,parentCodeHash:String(hash.prefix(40)),
                componentSHA256:parts,decisionPublicKeySHA256:hash,reviewPublicKeySHA256:other,host:origin,
                surface:"resources",purpose:op,issuedAt:stamp,expiresAt:stamp+expires,
                peers:peers ?? addresses.flatMap(\.peers).sorted(),responseSHA256:target ?? hash,
                nymStage:n == 1 ? nil : try MeasurementWire.bytes(unsigned))
            let raw = try MeasurementWire.bytes(value)
            precondition(raw.count <= 8192)
            let parsed = try MeasurementWire.decode(NetworkMeasurementScope.self,raw)
            try parsed.validate(now:now)
            return parsed
        }
        let first = try stage("nym-directory-only",1,peers:directoryPeers)
        let second = try stage(initOp,2)
        let third = try stage(list,3)
        for path in [[initOp,list,proof], [initOp,list,change,list,proof],
                     [initOp,list,add,list,proof],[initOp,list,add,list,change,list,proof]] {
            var prior = first
            for (i,op) in path.enumerated() {
                let next = try stage(op,UInt64(i+2))
                try NymPendingReview.validateTransition(previous:prior,next:next)
                prior = next
            }
            reject { try NymPendingReview.validateTransition(previous:prior,next:second) }
        }
        reject { _ = try stage(initOp,2,extra:["--unsafe"]) }
        reject { _ = try stage(initOp,2,port:1023) }
        reject { _ = try stage(list,3,peers:directoryPeers) }
        reject { _ = try stage(list,3,extra:["run"]) }
        reject { _ = try stage(proof,2) }
        reject { _ = try stage(proof,9) }
        reject { _ = try stage(proof,4,peers:[]) }
        reject { _ = try stage(proof,4,target:other) }
        reject { _ = try stage(add,6) }
        reject { _ = try stage(change,4,expires:301) }
        reject { _ = try stage(initOp,2,gateway:.init(purpose:"gatewayWSS",scheme:"ws",host:"gateway.example.org",port:443,addresses:["1.1.1.1"])) }
        reject { _ = try stage(initOp,2,gateway:.init(purpose:"gatewayWSS",scheme:"wss",host:"gateway.example.org",port:53,addresses:["127.0.0.1"])) }
        reject { try NymPendingReview.validateTransition(previous:first,next:third) }
        reject { try NymPendingReview.validateTransition(previous:first,next:stage(initOp,2,unchangedID:true)) }
        reject { try NymPendingReview.validateTransition(previous:first,next:stage(initOp,2,origin:"other.example.org")) }
        reject { try NymPendingReview.validateTransition(previous:first,next:stage(initOp,2,expires:299)) }
        reject { try NymPendingReview.validateTransition(previous:second,next:stage(list,3,epoch:2)) }
        reject { try NymPendingReview.validateTransition(previous:second,next:stage(list,3,port:19161)) }
        reject { try NymPendingReview.validateTransition(previous:third,next:stage(proof,6)) }
        reject { _ = try ReviewQuestion.parse(MeasurementWire.bytes(second)) }
        precondition(count == 84)
        for barrier in ["issuer-transition.json","issuer-paused.json","key-transition.json","nym-scope-transition.json"] {
            try ApprovalSource.checkNoTransitions(fd,networkMode:"nym")
            let mark = directory.appendingPathComponent(barrier)
            try Data().write(to:mark,options:.withoutOverwriting)
            reject { try ApprovalSource.checkNoTransitions(fd,networkMode:"nym") }
            if barrier.hasPrefix("nym-") {
                try ApprovalSource.checkNoTransitions(fd,networkMode:"tor")
                try ApprovalSource.checkNoTransitions(fd,networkMode:nil)
            } else {
                reject { try ApprovalSource.checkNoTransitions(fd,networkMode:nil) }
                reject { try ApprovalSource.checkNoTransitions(fd,networkMode:"tor") }
            }
            try FileManager.default.removeItem(at:mark)
        }
        reject { try ApprovalSource.checkNoTransitions(-1,networkMode:"nym") }
        reject { try ApprovalSource.checkNoTransitions(fd,networkMode:"../") }
        precondition(count == 96)
        print("Managed issuer pause, partial transactions, scope isolation and unreadable markers checked.")
        print("4 unsigned stage sequences checked, 24 Nym scope/transition errors rejected. No signatures, route or keys.")
    }
}
#endif
