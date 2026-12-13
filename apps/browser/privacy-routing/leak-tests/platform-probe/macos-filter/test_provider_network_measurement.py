#!/usr/bin/env python3
"""Offline cross-contract checks. No network, extension startup or installed keys."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
from types import SimpleNamespace

sys.dont_write_bytecode = True
from test_provider_start_stop_generation import declaration
from build import network_measurement_pins

HERE = Path(__file__).resolve().parent
SERVICE = HERE.parents[2] / "approval-service"
CLIENT = HERE.parents[3] / "native/Sources/YNXBrowserNative/MeasuredHTTPS.swift"
NYM = CLIENT.with_name("NymProtectedRouteProvider.swift")
ADAPTER = CLIENT.parent.parent / "YNXBrowserCore/NymRouteAdapter.swift"

PROBE = r'''
import Foundation
import CryptoKit
import Darwin
__WIRE__

@main enum Probe {
    static var count = 0
    static func check(_ ok:Bool, _ name:String) {
        guard ok else { fatalError("failed \(name)") }; count += 1
    }
    static func reject<T>(_ name:String, _ operation:() throws -> T) {
        do { _ = try operation(); fatalError("accepted \(name)") } catch { count += 1 }
    }
    static func checkExitObservation() throws {
        // A real, short-lived, network-free child. An exit event is never a
        // claim about the signed gate's status, EOF or the validity of output.
        let child = Process(), pipe = Pipe()
        child.executableURL = URL(fileURLWithPath:"/bin/cat")
        child.environment = [:]
        child.standardInput = pipe; child.standardOutput = FileHandle.nullDevice
        try child.run()
        var joined = false
        defer { if !joined { pipe.fileHandleForWriting.closeFile(); child.waitUntilExit() } }
        let pid = child.processIdentifier
        let watch = try NymExitWatch(pid:pid)
        check(watch.poll() == .running,"kernel observer armed")
        pipe.fileHandleForWriting.closeFile()
        child.waitUntilExit()
        joined = true
        check(child.terminationReason == .exit && child.terminationStatus == 0,"original child reaped")
        check(watch.poll() == .exited && watch.poll() == .exited,"kernel event is terminal")

        var event = kevent64_s()
        event.ident = UInt64(pid); event.filter = Int16(EVFILT_PROC)
        event.fflags = NOTE_EXIT
        check(NymExitWatch.classify(event,count:1,pid:pid) == .exited,"matching EXIT")
        check(NymExitWatch.classify(event,count:1,pid:pid+1) == .lost,"foreign PID")
        check(NymExitWatch.classify(event,count:-1,pid:pid) == .lost,"missing kernel result")
        event.flags = UInt16(EV_ERROR)
        check(NymExitWatch.classify(event,count:1,pid:pid) == .lost,"kernel error")
        event.flags = 0
        for other in [UInt32(NOTE_EXEC),UInt32(NOTE_FORK)] {
            for flags in [other,NOTE_EXIT | other] {
                event.fflags = flags
                check(NymExitWatch.classify(event,count:1,pid:pid) == .lost,"fork/exec never closes cleanly")
            }
        }
        let yes = { true }, no = { false }
        check(NymExitWatch.observe(poll:{ .exited },live:no,listenerFree:no,canFinish:false) == .lost,
              "unacknowledged or no response")
        check(NymExitWatch.observe(poll:{ .exited },live:no,listenerFree:no,canFinish:true) == .exited,
              "no lookup after positive kernel exit")
        check(NymExitWatch.observe(poll:{ .lost },live:yes,listenerFree:yes,canFinish:true) == .lost,
              "kernel loss wins")
        var sequence: [NymExitWatch.State] = [.running,.exited]
        check(NymExitWatch.observe(poll:{sequence.removeFirst()},live:yes,listenerFree:no,canFinish:true) == .lost,
              "positive listener never hidden by later exit")
        let owner = UUID(), closing = NymDirectoryClosing(owner:owner,graphExpiry:105,started:10,wallStarted:100)
        check(closing.current(owner:owner,now:11,wall:100.5),"finite close window")
        check(!closing.current(owner:nil,now:11,wall:100.5) && !closing.current(owner:UUID(),now:11,wall:100.5),
              "owner lost/replaced")
        check(!closing.current(owner:owner,now:3_000_000_010,wall:100.5) && !closing.current(owner:owner,now:11,wall:103),
              "both clocks independently bounded")
        check(!closing.current(owner:owner,now:9,wall:100) && !closing.current(owner:owner,now:11,wall:99.5),
              "backwards clocks")
        check(!NymDirectoryClosing(owner:owner,graphExpiry:100.1,started:10,wallStarted:100)
              .current(owner:owner,now:11,wall:100.1),"shorter original graph deadline")
    }
    static func checkNymStages(_ first:ProviderNetworkLease, run:String, q:MeasurementQuestion,
                               now:Date, start:UInt64, nym:ProcessPin, root:ProcessPin) throws {
        let directory = first.scope
        let profile = "ynx-route-bundled-" + directory.scopeID
        let entry = String(repeating:"A",count:43), key = String(repeating:"B",count:43)
        let recipient = key + "." + key + "@" + key
        func hash(_ name:String) -> String { MeasurementWire.hash(Data(name.utf8)) }
        let values = ["basic","described","epoch"].map(hash)
        let wall = now.timeIntervalSince1970
        let bootstrap = NymMeasurementStageRequest.measurementBootstrapEndpoints
        let initial = NymMeasurementStageRequest(schema:"YNX_NYM_MEASUREMENT_STAGE_REQUEST_1",scopeID:directory.scopeID,
            stageNonce:run,sequence:1,stage:.directory,operationArguments:["ynx-reviewed-directory"],
            components:directory.componentSHA256,endpoints:bootstrap,bootstrapSourceSHA256:NymMeasurementStageRequest.bootstrapSourceSHA256,
            directoryEpoch:nil,directorySHA256:nil,previousRequestSHA256:nil,previousRootClosureSHA256:nil)
        func begin(_ scope:NetworkMeasurementWire.Scope, _ run:String, _ epoch:String, prior:NymStageChain?,
                   generation:String? = nil, audit:String? = nil, clock:UInt64? = nil) throws -> NymStageChain {
            try .init(scope:scope,generation:generation ?? q.providerGeneration,audit:audit ?? q.audit,
                      runID:run,epoch:epoch,now:clock ?? start,wall:wall,prior:prior)
        }
        var chain = try begin(directory,run,q.epoch,prior:nil)
        check(!chain.current(now:start,wall:Double(directory.expiresAt)),"original signed wall deadline")
        check(chain.requestSHA256 == MeasurementWire.hash(try initial.encoded()),"initial stage digest matches client")
        let gateway = NymReviewedNetworkPolicy.Endpoint(purpose:"gatewayWSS",scheme:"wss",host:"route.example.org",
            port:443,addresses:["93.184.216.34"])
        let initArgs = NymBackendOperationArguments.initialize(profileID:profile,requester:recipient,gateway:entry,port:19160)
        let listArgs = NymBackendOperationArguments.listGateways(profileID:profile)
        let stages: [(NymMeasurementStageRequest.Stage,[String])] = [
            (.initializeProfile, initArgs),(.listGateways,listArgs),
            (.addGateway,NymBackendOperationArguments.addGateway(profileID:profile,gateway:entry)),
            (.listGateways,listArgs),
            (.switchGateway,NymBackendOperationArguments.switchGateway(profileID:profile,gateway:entry)),
            (.listGateways,listArgs)]
        for (i,pair) in stages.enumerated() {
            let (stage,arguments) = pair
            let original = chain
            let receipt = RootControlClosureReceipt(schema:"P05_OBSERVED_CONTROL_CLOSURE_V1",
                runID:chain.runID,epoch:chain.epoch,mode:.nym,providerGeneration:q.providerGeneration,
                rootAuditTokenSHA256:q.audit,ownerControlClosed:true,preparationControlClosed:true,state:.closedDenyOnly)
            reject("pending flow drops") {
                try chain.confirm(.init(schema:receipt.schema,runID:chain.runID,epoch:chain.epoch,mode:.nym,
                    providerGeneration:q.providerGeneration,rootAuditTokenSHA256:q.audit,ownerControlClosed:true,
                    preparationControlClosed:true,state:.flowDropsPending))
            }
            try chain.confirm(receipt)
            let closure = MeasurementWire.hash(try MeasurementWire.bytes(receipt))
            check(chain.closedDigest == closure,"full root closure receipt")
            let scopeID = UUID().uuidString.lowercased(), nonce = UUID().uuidString.lowercased(), epoch = UUID().uuidString
            let local = stage == .listGateways
            let request = NymMeasurementStageRequest(schema:initial.schema,scopeID:scopeID,stageNonce:nonce,
                sequence:UInt64(i+2),stage:stage,operationArguments:arguments,components:directory.componentSHA256,
                endpoints:local ? [] : bootstrap+[gateway],bootstrapSourceSHA256:nil,directoryEpoch:45,
                directorySHA256:values,previousRequestSHA256:chain.requestSHA256,previousRootClosureSHA256:closure,
                previousResultSHA256:hash("prior result \(i)"),profileID:profile,profileSHA256:i == 0 ? nil : hash("profile"),
                entryIdentity:entry,requester:recipient,socksPort:19160)
            let binding = try request.continuationBinding()
            var signedShape = NetworkMeasurementScope(schema:directory.schema,scopeID:scopeID,mode:"nym",buildNumber:directory.buildNumber,
                deviceBinding:directory.deviceBinding,bindingSHA256:directory.bindingSHA256,parentCodeHash:directory.parentCodeHash,
                componentSHA256:directory.componentSHA256,decisionPublicKeySHA256:directory.decisionPublicKeySHA256,
                reviewPublicKeySHA256:directory.reviewPublicKeySHA256,host:directory.host,surface:"resources",purpose:request.measurementPurpose,
                issuedAt:directory.issuedAt,expiresAt:directory.expiresAt,peers:request.numericPeers,responseSHA256:directory.responseSHA256)
            signedShape.nymStage = binding
            try signedShape.validate(now:now)
            let priorShape = try MeasurementWire.decode(NetworkMeasurementScope.self,MeasurementWire.bytes(chain.scope))
            try MeasurementWire.decode(NymStageDescriptor.self,binding).follow(priorShape)
            let scope = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Scope.self,MeasurementWire.bytes(signedShape))
            check(scope.permittedOperation,"client and service finite stage")
            reject("unclosed previous Root") { try begin(scope,nonce,epoch,prior:original) }
            reject("missing predecessor") { try begin(scope,nonce,epoch,prior:nil) }
            reject("replayed run") { try begin(scope,run,epoch,prior:chain) }
            reject("replayed epoch") { try begin(scope,nonce,q.epoch,prior:chain) }
            reject("different owner") { try begin(scope,nonce,epoch,prior:chain,audit:hash("other")) }
            reject("provider changed") { try begin(scope,nonce,epoch,prior:chain,generation:UUID().uuidString) }
            reject("chain expired") { try begin(scope,nonce,epoch,prior:chain,clock:start+300_000_000_000) }
            for field in ["issuedAt","expiresAt"] {
                var changed = try JSONSerialization.jsonObject(with:MeasurementWire.bytes(scope)) as! [String:Any]
                changed[field] = field == "issuedAt" ? scope.issuedAt - 1 : scope.expiresAt + 1
                let bytes = try JSONSerialization.data(withJSONObject:changed,options:[.sortedKeys,.withoutEscapingSlashes])
                let shifted = try NetworkMeasurementWire.decode(NetworkMeasurementWire.Scope.self,bytes)
                reject("changing inherited time window") { try begin(shifted,nonce,epoch,prior:chain) }
            }
            var missing = scope
            missing.nymStage = nil
            check(!missing.permittedOperation,"missing continuation")
            for field in ["previousRootClosureSHA256","previousRequestSHA256","operationArguments","directoryEpoch"] {
                var obj = try JSONSerialization.jsonObject(with:binding) as! [String:Any]
                if field == "operationArguments" { obj[field] = arguments + ["extra"] }
                else if field == "directoryEpoch" { obj[field] = 0 }
                else { obj[field] = hash("other") }
                var bad = scope
                bad.nymStage = try JSONSerialization.data(withJSONObject:obj,options:[.sortedKeys,.withoutEscapingSlashes])
                reject("tampered \(field)") { try begin(bad,nonce,epoch,prior:chain) }
            }
            chain = try begin(scope,nonce,epoch,prior:chain)
            check(chain.requestSHA256 == MeasurementWire.hash(try request.encoded()),"full stage digest parity")
            if local {
                let entry = FilterEndpoint(host:"127.0.0.1",port:19160,transport:6)
                let backend = BackendPin(role:"nym",process:nym,responsibleAppTokens:[root.auditTokenHex,nym.auditTokenHex],
                                         destinations:[],listeningEntries:[])
                var graph = try NetworkMeasurementGraph(.init(schema:"P05_REVIEWED_FILTER_RUN_V1",runID:nonce,epoch:epoch,
                    expiresAt:wall+90,browser:root,entryOwner:nym,entries:[entry],backends:[backend]),scope:scope)
                check(graph.localListOwner == nil,"no early ACK")
                try graph.link(.init(entryOwner:nym,entries:[entry],backends:[backend]),generation:{_,_ in nil})
                check(graph.localListOwner == nym,"empty-list identity ACK")
                for endpoint in [entry,FilterEndpoint(host:"92.39.63.14",port:443,transport:6)] {
                    check(!graph.open(id:UUID(),source:nym.token,app:root.token,remote:endpoint,local:nil,outbound:true),
                          "no list socket")
                }
            }
        }
        try chain.confirm(.init(schema:"P05_OBSERVED_CONTROL_CLOSURE_V1",runID:chain.runID,epoch:chain.epoch,mode:.nym,
            providerGeneration:q.providerGeneration,rootAuditTokenSHA256:q.audit,ownerControlClosed:true,
            preparationControlClosed:true,state:.closedDenyOnly))
        try checkRuntime(after:chain,root:root,nym:nym,now:start,wall:wall)
    }
    static func checkRuntime(after prior:NymStageChain,root:ProcessPin,nym:ProcessPin,now:UInt64,wall:Double) throws {
        let base = prior.scope, prev = base.continuation!
        func hash(_ value:String) -> String { ProtectionLease.hash(Data(value.utf8)) }
        let binding = NymStageBinding(schema:prev.schema,sequence:8,operation:"nym-runtime-proof",operationArguments:[
            "run","--ynx-runtime-contract","ynx-protected-numeric-v2","--id",prev.profileID,"--provider",prev.requester,
            "--host","127.0.0.1","--port",String(prev.socksPort),"--enabled-credentials-mode","false",
            "--use-anonymous-replies","true"],components:prev.components,endpoints:NymStageBinding.bootstrap+[
                .init(purpose:"gatewayWSS",scheme:"wss",host:"route.example.org",port:443,addresses:["93.184.216.34"])],
            directoryEpoch:prev.directoryEpoch,directorySHA256:prev.directorySHA256,entryIdentity:prev.entryIdentity,
            requester:prev.requester,profileID:prev.profileID,profileSHA256:prev.profileSHA256,socksPort:prev.socksPort,
            previousRequestSHA256:prior.requestSHA256,previousRootClosureSHA256:prior.closedDigest!,previousResultSHA256:hash("list"))
        let peers = binding.endpoints.flatMap { endpoint in endpoint.addresses.map { FilterEndpoint(host:$0,port:endpoint.port,transport:6) } }
        let signed = try NetworkMeasurementWire.Scope(schema:base.schema,scopeID:UUID().uuidString.lowercased(),mode:"nym",
            buildNumber:base.buildNumber,deviceBinding:base.deviceBinding,bindingSHA256:base.bindingSHA256,
            parentCodeHash:base.parentCodeHash,componentSHA256:base.componentSHA256,
            decisionPublicKeySHA256:base.decisionPublicKeySHA256,reviewPublicKeySHA256:base.reviewPublicKeySHA256,
            host:base.host,surface:"resources",purpose:binding.operation,issuedAt:base.issuedAt,expiresAt:base.expiresAt,
            peers:peers.map(NetworkMeasurementWire.peer).sorted(),responseSHA256:base.responseSHA256,
            nymStage:NormalCaptureWire.encode(binding))
        let chain = try NymStageChain(scope:signed,generation:prior.generation,audit:prior.audit,
            runID:UUID().uuidString.lowercased(),epoch:UUID().uuidString,now:now,wall:wall,prior:prior)
        let service = try MeasurementWire.decode(NetworkMeasurementScope.self,NormalCaptureWire.encode(signed))
        try service.validate(now:Date(timeIntervalSince1970:wall))
        let previous = try MeasurementWire.decode(NetworkMeasurementScope.self,NormalCaptureWire.encode(prior.scope))
        try MeasurementWire.decode(NymStageDescriptor.self,service.nymStage!).follow(previous)
        let requestStage = NymMeasurementStageRequest(schema:"YNX_NYM_MEASUREMENT_STAGE_REQUEST_1",
            scopeID:signed.scopeID,stageNonce:chain.runID,sequence:binding.sequence,stage:.runtime,
            operationArguments:binding.operationArguments,components:binding.components,
            endpoints:binding.endpoints.map {
                .init(purpose:$0.purpose,scheme:$0.scheme,host:$0.host,port:$0.port,addresses:$0.addresses)
            },bootstrapSourceSHA256:nil,directoryEpoch:binding.directoryEpoch,directorySHA256:binding.directorySHA256,
            previousRequestSHA256:binding.previousRequestSHA256,previousRootClosureSHA256:binding.previousRootClosureSHA256,
            previousResultSHA256:binding.previousResultSHA256,profileID:binding.profileID,profileSHA256:binding.profileSHA256,
            entryIdentity:binding.entryIdentity,requester:binding.requester,socksPort:binding.socksPort)
        check(try requestStage.continuationBinding() == signed.nymStage,"runtime binding matches native request")
        check(try MeasurementWire.hash(requestStage.encoded()) == chain.requestSHA256,"runtime full stage digest parity")
        check(requestStage.numericPeers == signed.peers,"runtime network peers match native request")
        let helper = ProcessPin(auditTokenHex:hash("helper-token"),pid:105,pidVersion:1,
            path:"/isolated/Browser.app/Contents/Helpers/YNX Nym Probe.app/Contents/MacOS/YNXBrowserNative",
            sha256:hash("probe"),requirement:"isolated")
        let entry = FilterEndpoint(host:"127.0.0.1",port:binding.socksPort,transport:6)
        let from = FilterEndpoint(host:"127.0.0.1",port:52001,transport:6)
        func review(_ linked:Bool) -> RoutedBackendReview {
            .init(entryOwner:nym,entries:[entry],backends:[
                .init(role:"nym",process:nym,responsibleAppTokens:[root.auditTokenHex,nym.auditTokenHex],
                      destinations:peers,listeningEntries:linked ? [entry] : []),
                .init(role:"nym-helper",process:helper,responsibleAppTokens:[root.auditTokenHex,helper.auditTokenHex],
                      destinations:linked ? [entry] : [],listeningEntries:[])])
        }
        func create(_ linked:Bool) throws -> NetworkMeasurementGraph {
            try .init(.init(schema:"P05_REVIEWED_FILTER_RUN_V1",runID:chain.runID,epoch:chain.epoch,expiresAt:wall+90,
                browser:root,entryOwner:nym,entries:[entry],backends:review(linked).backends),scope:signed)
        }
        reject("premature proof edge") { try create(true) }
        var graph = try create(false)
        check(!graph.open(id:UUID(),source:nym.token,app:root.token,remote:peers[0],local:nil,outbound:true),"runtime before ACK")
        try graph.link(review(false),generation:{_,_ in nil})
        check(graph.open(id:UUID(),source:nym.token,app:nym.token,remote:peers[0],local:nil,outbound:true),"exact runtime TCP")
        check(!graph.open(id:UUID(),source:helper.token,app:root.token,remote:entry,local:from,outbound:true,proofAuthorized:true),
              "helper cannot begin before listener")
        reject("listener generation missing") { try graph.link(review(true),generation:{_,_ in nil}) }
        try graph.link(review(true),generation:{_,_ in 7})
        reject("runtime update forbidden") { try graph.link(review(true),generation:{_,_ in 7}) }
        reject("runtime not a WebView grant") { try graph.connect(generation:{_,_ in 7}) }
        check(graph.current(live:{ _ in true },generation:{_,_ in 7}) &&
              !graph.current(live:{ $0 != helper },generation:{_,_ in 7}) &&
              !graph.current(live:{ _ in true },generation:{_,_ in 8}),"live runtime listener and helper")
        check(!graph.open(id:UUID(),source:helper.token,app:helper.token,remote:entry,local:from,outbound:true),
              "listener alone does not authorize")
        let b = try RoutedMeasurementProofBinding(purpose:signed.purpose,rootRunID:chain.runID,epoch:chain.epoch,
            providerGeneration:chain.generation,rootAuditTokenSHA256:chain.audit,scopeID:signed.scopeID,
            scopeSHA256:ProtectionLease.hash(NormalCaptureWire.encode(signed)),stageSHA256:chain.requestSHA256)
        let target = RoutedMeasurementProofTarget(proofURL:URL(string:"https://"+signed.host+"/ynx-route-probe/"+b.scopeID+"/proof")!,
            reviewedOrigin:URL(string:"https://"+signed.host)!,responseSHA256:signed.responseSHA256)
        let parent = UUID(), child = UUID()
        func request(_ operation:String, _ seq:UInt64, url:URL? = nil, method:String? = nil) -> RoutedMeasurementProofRequest {
            .init(schema:"P05_MEASUREMENT_PROOF_REQUEST_V1",operation:operation,nonce:UUID().uuidString,sequence:seq,binding:b,
                  ownAuditToken:["register","parent-status"].contains(operation) ? root.token : helper.token,
                  helperAuditTokenSHA256:ProtectionLease.hash(helper.token),
                  readyBackendAuditTokenSHA256:operation == "register" ? ProtectionLease.hash(nym.token) : nil,
                  readyMarkerSHA256:operation == "register" ? hash("marker") : nil,
                  scope:operation == "register" ? target : nil,requestURL:url,requestMethod:method)
        }
        let first = request("register",1)
        reject("measurement cannot deserialize as normal") {
            try NormalCaptureWire.decode(RoutedNormalProofRequest.self,NormalCaptureWire.encode(first))
        }
        var grant = try ProviderMeasurementProof(first,parent:parent,helper:helper,ready:nym,port:entry.port,signed:signed,now:now)
        try grant.accept(request("begin",1),parent:false,session:child,now:now)
        check(!grant.authorized && grant.current(now),"binding alone grants no flow")
        reject("foreign session") { try grant.accept(request("heartbeat",2),parent:false,session:UUID(),now:now) }
        reject("wrong URL") { try grant.accept(request("authorize",2,url:target.reviewedOrigin,method:"GET"),parent:false,session:child,now:now) }
        reject("wrong method") { try grant.accept(request("authorize",2,url:target.proofURL,method:"POST"),parent:false,session:child,now:now) }
        let get = request("authorize",2,url:target.proofURL,method:"GET")
        try grant.accept(get,parent:false,session:child,now:now)
        reject("proof replay") { try grant.accept(get,parent:false,session:child,now:now) }
        reject("second request") { try grant.accept(request("authorize",3,url:target.proofURL,method:"GET"),parent:false,session:child,now:now) }
        var parentLost = grant, childLost = grant
        try parentLost.accept(request("heartbeat",3),parent:false,session:child,now:now+500_000_000)
        try childLost.accept(request("parent-status",2),parent:true,session:parent,now:now+500_000_000)
        check(!parentLost.current(now+750_000_000) && !childLost.current(now+750_000_000),"independent parent and child deadlines")
        let socket = UUID()
        check(!graph.open(id:UUID(),source:root.token,app:root.token,remote:entry,local:from,outbound:true,proofAuthorized:true),
              "browser root cannot replace the probe")
        check(graph.open(id:socket,source:helper.token,app:helper.token,remote:entry,local:from,outbound:true,proofAuthorized:grant.authorized),
              "one approved loopback")
        check(graph.open(id:UUID(),source:nym.token,app:root.token,remote:from,local:entry,outbound:false,proofAuthorized:true),
              "correlated listener")
        check(!graph.open(id:UUID(),source:helper.token,app:helper.token,remote:entry,local:from,outbound:true,proofAuthorized:true),
              "no second loopback")
        check(graph.data(id:socket,source:helper.token,inbound:false,offset:0,bytes:Data([5,1,0])) &&
              graph.data(id:socket,source:helper.token,inbound:true,offset:0,bytes:Data([5,0])),"probe socks greeting")
        var bad = graph
        check(!bad.data(id:socket,source:helper.token,inbound:false,offset:3,bytes:Data([5,1,0,1,127,0,0,1,1,187])),
              "probe cannot substitute IP")
        let client = try MeasuredHTTPSRequest(port:entry.port,host:signed.host,scopeID:UUID(uuidString:signed.scopeID)!,
                                              responseSHA256:signed.responseSHA256)
        check(graph.data(id:socket,source:helper.token,inbound:false,offset:3,bytes:client.socksConnect),
              "exact host CONNECT")
        graph.closed(id:socket)
        check(!graph.data(id:socket,source:helper.token,inbound:false,offset:0,bytes:Data([5,1,0])),"closure fences queued bytes")
    }
    static func main() throws {
        try checkExitObservation()
        // Ephemeral in-memory only. No access to any production signer or profile.
        let a = Curve25519.Signing.PrivateKey(), b = Curve25519.Signing.PrivateKey()
        let keys = NetworkMeasurementPins(review:a.publicKey.rawRepresentation,decision:b.publicKey.rawRepresentation,
                                          service:String(repeating:"a",count:40))
        check(keys.valid && NetworkMeasurementPins.installed() == nil,"unconfigured bundle")
        let now = Date(), wall = now.timeIntervalSince1970, t:UInt64 = 1_000_000_000
        func hash(_ s:String) -> String { MeasurementWire.hash(Data(s.utf8)) }
        let binding = NormalArtifactBinding(mode:.tor,team:"ABCDEFGHIJ",bundleID:RoutedIsolationMode.tor.bundleIdentifier,
            browserSHA256:hash("browser"),browserCodeHash:keys.service,helperSHA256:hash("start"),providerSHA256:hash("provider"),
            osBuild:ProcessInfo.processInfo.operatingSystemVersionString)
        let os = try MeasurementWire.bytes(binding)
        let scope = NetworkMeasurementScope(schema:"P05_MEASUREMENT_NETWORK_SCOPE_1",scopeID:UUID().uuidString.lowercased(),
            mode:"tor",buildNumber:"78",deviceBinding:hash("unit-device"),bindingSHA256:MeasurementWire.hash(os),
            parentCodeHash:keys.service,componentSHA256:["manifest":hash("manifest"),"bridges":hash("bridges"),
                "arti":hash("arti"),"lyrebird":hash("lyrebird")],
            decisionPublicKeySHA256:MeasurementWire.hash(keys.decision),reviewPublicKeySHA256:MeasurementWire.hash(keys.review),
            host:"probe.example.org",surface:"resources",purpose:"single-https-get",
            issuedAt:Int64(wall)-1,expiresAt:Int64(wall)+100,peers:["93.184.216.34:443"],responseSHA256:hash("response"))
        try scope.validate(now:now)
        let scopeData = try MeasurementWire.bytes(scope), digest = MeasurementWire.hash(scopeData)
        let q = MeasurementQuestion(schema:"P05_MEASUREMENT_NETWORK_REVIEW_1",
            binding:try MeasurementWire.decode(ReviewQuestion.Binding.self,os),audit:hash("token"),
            providerGeneration:UUID().uuidString,captureID:UUID().uuidString,captureEpoch:UUID().uuidString,
            runID:UUID().uuidString.lowercased(),epoch:UUID().uuidString,sequence:1,challenge:UUID().uuidString,scopeSHA256:digest)
        let bytes = try MeasurementWire.bytes(q), question = MeasurementWire.hash(bytes)
        _ = try MeasurementQuestion.parse(bytes,network:true)
        check(MeasurementObservationQuestion.parse(bytes,network:true) != nil &&
              MeasurementObservationQuestion.parse(bytes) == nil, "network question domain")
        let grant = UUID().uuidString
        let signed = try MeasurementWire.bytes(NetworkMeasurementLease(purpose:scope.purpose,questionDigest:question,scopeSHA256:digest,
            grantID:grant,deviceBinding:scope.deviceBinding,remainingMilliseconds:1300))
        func envelope(_ key:Curve25519.Signing.PrivateKey,_ domain:Data,_ payload:Data) throws -> Data {
            try MeasurementWire.bytes(MeasurementEnvelope(payload:payload,signature:key.signature(for:domain+payload)))
        }
        let off = try envelope(a,NetworkMeasurementScope.domain,scopeData)
        let on = try envelope(b,NetworkMeasurementScope.leaseDomain,signed)
        func create(_ offline:Data,_ online:Data,_ build:String = "78",_ pin:NetworkMeasurementPins? = nil) throws -> ProviderNetworkLease {
            let commit = NetworkMeasurementCommit(question:bytes,scopeEnvelope:offline,leaseEnvelope:online)
            return try ProviderNetworkLease(commit:MeasurementWire.bytes(commit),expectedQuestion:question,expectedScope:digest,
                initialChallenge:q.challenge,binding:binding,build:build,pins:pin ?? keys,started:t,wall:wall)
        }
        var lease = try create(off,on)
        var late = lease, unrelated = lease
        check(!late.finishCapture(observed:q.captureID,expected:q.captureID,deadline:t,now:t,wall:wall) &&
              !late.active && !late.captureRetired, "late capture")
        check(!unrelated.finishCapture(observed:UUID().uuidString,expected:q.captureID,
              deadline:t+1,now:t,wall:wall) && !unrelated.active, "foreign capture")
        check(lease.finishCapture(observed:q.captureID,expected:q.captureID,deadline:t+1,now:t,wall:wall)
              && lease.captureRetired && lease.active,"on-time capture handoff")
        var repeated = lease
        check(!repeated.finishCapture(observed:q.captureID,expected:q.captureID,deadline:t+1,
              now:t,wall:wall) && !repeated.active,"repeated capture")
        reject("wrong build") { try create(off,on,"77") }
        reject("domain swap") { try create(on,off) }
        reject("deny scope") { try create(envelope(a,MeasurementWire.scopeDomain,scopeData),on) }
        reject("deny lease") { try create(off,envelope(b,MeasurementWire.leaseDomain,signed)) }
        reject("other key") { try create(off,envelope(a,NetworkMeasurementScope.leaseDomain,signed)) }
        reject("same key") { try create(off,on,"78",.init(review:keys.review,decision:keys.review,service:keys.service)) }
        reject("noncanonical envelope") { try create(off+Data([32]),on) }
        check(lease.current(t,wall:wall) && !lease.current(t+750_000_000,wall:wall) &&
              !lease.current(t,wall:wall-1) && !lease.current(t,wall:wall+1),"dual clocks")
        func tick(_ n:UInt64) throws ->Data {
            try MeasurementWire.bytes(NetworkMeasurementRefresh(questionDigest:question,grantID:grant,sequence:n))
        }
        let second = try tick(2)
        var stale = lease
        check(!stale.refresh(second,now:t+750_000_000,wall:wall+0.750) && !stale.active,"timeout sticky")
        check(lease.refresh(second,now:t+600_000_000,wall:wall+0.6),"first renewal")
        var replay = lease
        check(!replay.refresh(second,now:t+610_000_000,wall:wall+0.61) && !replay.active,"sequence replay")
        let third = try tick(3)
        check(lease.refresh(third,now:t+1_100_000_000,wall:wall+1.1) &&
              !lease.current(t+1_300_000_000,wall:wall+1.3),"absolute lease")
        lease.close(); check(!lease.current(t+1_100_000_000,wall:wall+1.1),"closed")
        for invalid in ["127.0.0.1:8080","127.0.0.2:8000","[::1]:80","[::ffff:127.0.0.1]:443","[fe80::1]:443",
                        "[2001:db8::1]:443","[2002::1]:443","0.0.0.0:80","10.0.0.4:443","169.254.1.1:80",
                        "192.168.0.1:443","93.184.216.34:53","93.184.216.34:853","93.184.216.34:0443","x.net:443"] {
            check((try? NetworkMeasurementWire.validPeer(invalid)) != true,"literal peer")
        }
        for invalid in ["localhost","a.example","a.onion","1.1.1.1","x.net/","*.net","X.net","x..net","x.net:443"] {
            check(!NetworkMeasurementWire.validHost(invalid),"DNS target")
        }
        let rootPath = "/isolated/Browser.app/Contents/"
        func process(_ id: Int32, _ component:String, _ leaf:String) -> ProcessPin {
            .init(auditTokenHex: hash(String(id)), pid:id,pidVersion:1,path:rootPath+leaf,sha256:hash(component),requirement:"isolated")
        }
        let root = process(101,"browser","MacOS/YNXBrowserNative")
        let arti = process(102,"arti","Resources/PrivacyBackends/Tor/arti")
        let pt = process(103,"lyrebird","Resources/PrivacyBackends/Tor/lyrebird")
        func local(_ port: UInt16) -> FilterEndpoint { .init(host:"127.0.0.1",port:port,transport:6) }
        let entry = local(17001), bridge = local(17002), fromRoot = local(20001), fromArti = local(20002)
        let peer = FilterEndpoint(host:"93.184.216.34",port:443,transport:6)
        func graph(_ linked:Bool,_ dest:FilterEndpoint) -> RoutedBackendReview {
            .init(entryOwner:arti,entries:[entry],backends:[
                .init(role:"arti",process:arti,responsibleAppTokens:[root.auditTokenHex,arti.auditTokenHex],
                      destinations:linked ? [bridge] : [],listeningEntries:[]),
                .init(role:"obfs4",process:pt,responsibleAppTokens:[root.auditTokenHex,pt.auditTokenHex],
                      destinations:[dest],listeningEntries:linked ? [bridge] : [])])
        }
        func build(_ source:RoutedBackendReview) throws -> NetworkMeasurementGraph {
            try .init(.init(schema:"P05_REVIEWED_FILTER_RUN_V1",runID:q.runID,epoch:q.epoch,expiresAt:wall+40,
                browser:root,entryOwner:arti,entries:[entry],backends:source.backends),scope:lease.scope)
        }
        let prepared = graph(false,peer), linked = graph(true,peer)
        var route = try build(prepared)
        reject("premature edge") { try build(linked) }
        reject("foreign endpoint") { try build(graph(false,local(12345))) }
        reject("missing first ACK") { try route.link(linked,generation:{_,_ in 1}) }
        check(!route.open(id:UUID(),source:pt.token,app:pt.token,remote:peer,local:nil,outbound:true),"pre-ACK denied")
        try route.link(prepared,generation:{_,_ in nil})
        check(route.open(id:UUID(),source:pt.token,app:pt.token,remote:peer,local:nil,outbound:true),"exact PT peer")
        reject("listener absent") { try route.link(linked,generation:{_,_ in nil}) }
        try route.link(linked,generation:{_,_ in 1})
        reject("port change") { try route.connect(generation:{_,_ in 2}) }
        check(!route.open(id:UUID(),source:pt.token,app:pt.token,remote:fromArti,local:bridge,outbound:false),"unsolicited local")
        check(route.open(id:UUID(),source:arti.token,app:arti.token,remote:bridge,local:fromArti,outbound:true),"Arti to PT")
        check(route.open(id:UUID(),source:pt.token,app:pt.token,remote:fromArti,local:bridge,outbound:false),"paired PT")
        check(!route.open(id:UUID(),source:root.token,app:root.token,remote:entry,local:fromRoot,outbound:true),"disconnected")
        try route.connect(generation:{_,_ in 1})
        check(route.current(live:{_ in true},generation:{_,_ in 1}) &&
              !route.current(live:{_ in true},generation:{_,_ in 2}) &&
              !route.current(live:{_ in false},generation:{_,_ in 1}),"listener and process replacement")
        let socket = UUID()
        check(!route.open(id:socket,source:root.token,app:root.token,remote:entry,local:nil,outbound:true),"no local endpoint")
        check(!route.open(id:socket,source:Data(),app:root.token,remote:entry,local:fromRoot,outbound:true),"foreign/WebKit child")
        check(route.open(id:socket,source:root.token,app:root.token,remote:entry,local:fromRoot,outbound:true),"single socket")
        check(route.open(id:UUID(),source:arti.token,app:arti.token,remote:fromRoot,local:entry,outbound:false),"paired Arti")
        check(!route.open(id:UUID(),source:root.token,app:root.token,remote:entry,local:fromRoot,outbound:true),"no second socket")
        let request = try MeasuredHTTPSRequest(port:entry.port,host:scope.host,scopeID:UUID(uuidString:scope.scopeID)!,
                                              responseSHA256:scope.responseSHA256)
        check(String(decoding:request.http,as:UTF8.self).hasPrefix("GET /ynx-route-probe/\(scope.scopeID)/proof HTTP/1.1\r\n"),"fixed GET")
        func pass(_ data:Data,_ inbound:Bool,_ offset:Int) -> Bool {
            route.data(id:socket,source:root.token,inbound:inbound,offset:offset,bytes:data)
        }
        check(pass(Data([5]),false,0) && pass(Data([1,0]),false,1) && pass(Data([5,0]),true,0),"fragmented greeting")
        for malformed in [Data([5,1,0,1,127,0,0,1,1,187]),request.socksConnect + Data([0]),request.socksConnect.dropLast() + Data([80])] {
            var copy = route
            check(!copy.data(id:socket,source:root.token,inbound:false,offset:3,bytes:malformed),"SOCKS destination rejection")
        }
        check(pass(request.socksConnect,false,3),"exact client domain")
        check(pass(Data([5,0,0,1,0,0,0,0,0,0]),true,2),"success response")
        check(pass(Data([0x16,3,1]),false,request.socksConnect.count+3),"TLS start")
        route.closed(id:socket)
        check(!route.open(id:UUID(),source:root.token,app:root.token,remote:entry,local:fromRoot,outbound:true),"socket not recycled")

        // Directory-only is a different signed purpose on the same service
        // protocol. Derive the addresses from the actual client declaration.
        let nymBinding = NormalArtifactBinding(mode:.nym,team:binding.team,bundleID:RoutedIsolationMode.nym.bundleIdentifier,
            browserSHA256:binding.browserSHA256,browserCodeHash:binding.browserCodeHash,
            helperSHA256:binding.helperSHA256,providerSHA256:binding.providerSHA256,osBuild:binding.osBuild)
        let nymBytes = try MeasurementWire.bytes(nymBinding)
        let nymPeers = Bootstrap(endpoints:Bootstrap.measurementBootstrapEndpoints).numericPeers
        let endpoints = Bootstrap.measurementBootstrapEndpoints.flatMap { ep in
            ep.addresses.map { FilterEndpoint(host:$0,port:ep.port,transport:6) } }
        check(nymPeers.count == 5 && nymPeers == NetworkMeasurementScope.directoryPeers &&
              nymPeers == NetworkMeasurementWire.Scope.directoryPeers, "directory address parity")
        let response = hash("future proof")
        let components = ["manifest":hash("manifest"), "nym":hash("nym"), "probe":hash("probe"),
                          "successor":NetworkMeasurementWire.Scope.successorSHA256,"proofResponse":response]
        let nymID = UUID().uuidString.lowercased(), run = UUID().uuidString.lowercased()
        func directoryLease(checkService:Bool = false, peers:[String]? = nil, parts:[String:String]? = nil, expectedResponse:String? = nil,
                            purpose:String = "nym-directory-only", leasePurpose:String? = nil,
                            mismatchedScope:Bool = false, mismatchedQuestion:Bool = false) throws -> ProviderNetworkLease {
            let s = NetworkMeasurementScope(schema:scope.schema,scopeID:nymID,mode:"nym",buildNumber:"78",
                deviceBinding:scope.deviceBinding,bindingSHA256:MeasurementWire.hash(nymBytes),parentCodeHash:keys.service,
                componentSHA256:parts ?? components,decisionPublicKeySHA256:scope.decisionPublicKeySHA256,
                reviewPublicKeySHA256:scope.reviewPublicKeySHA256,host:scope.host,surface:"resources",purpose:purpose,
                issuedAt:scope.issuedAt,expiresAt:scope.expiresAt,peers:peers ?? nymPeers,responseSHA256:expectedResponse ?? response)
            let raw = try MeasurementWire.bytes(s), sd = MeasurementWire.hash(raw)
            let input = MeasurementQuestion(schema:q.schema,binding:try MeasurementWire.decode(ReviewQuestion.Binding.self,nymBytes),
                audit:q.audit,providerGeneration:q.providerGeneration,captureID:q.captureID,captureEpoch:q.captureEpoch,
                runID:run,epoch:q.epoch,sequence:1,challenge:q.challenge,scopeSHA256:sd)
            let wire = try MeasurementWire.bytes(input), qd = MeasurementWire.hash(wire)
            let ticket = NetworkMeasurementLease(purpose:leasePurpose ?? purpose,questionDigest:qd,scopeSHA256:sd,
                grantID:UUID().uuidString,deviceBinding:s.deviceBinding,remainingMilliseconds:1300)
            let message = try NetworkMeasurementCommit(question:wire,scopeEnvelope:envelope(a,NetworkMeasurementScope.domain,raw),
                leaseEnvelope:envelope(b,NetworkMeasurementScope.leaseDomain,MeasurementWire.bytes(ticket)))
            let value = try ProviderNetworkLease(commit:MeasurementWire.bytes(message),
                expectedQuestion:mismatchedQuestion ? question : qd,expectedScope:mismatchedScope ? digest : sd,
                initialChallenge:input.challenge,binding:nymBinding,build:"78",pins:keys,started:t,wall:wall)
            // A service rejection must not mask a provider acceptance.
            if checkService {
                try s.validate(now:now)
                _ = try MeasurementQuestion.parse(wire,network:true)
                check(MeasurementObservationQuestion.parse(wire,network:true)?.runID == run,"Nym question")
            }
            return value
        }
        var directory = try directoryLease(checkService:true)
        reject("wrong purpose") { try directoryLease(purpose:"single-https-get") }
        reject("swapped lease") { try directoryLease(leasePurpose:"single-https-get") }
        reject("swapped scope") { try directoryLease(mismatchedScope:true) }
        reject("swapped question") { try directoryLease(mismatchedQuestion:true) }
        reject("unbound proof") { try directoryLease(expectedResponse:hash("other")) }
        reject("helper component") { try directoryLease(parts:components.merging(["helper":hash("other")]) { a,_ in a }) }
        reject("old successor") { try directoryLease(parts:components.merging(["successor":hash("old")]) { _,b in b }) }
        reject("missing peer") { try directoryLease(peers:Array(nymPeers.dropLast())) }
        reject("additional peer") { try directoryLease(peers:(nymPeers+scope.peers).sorted()) }
        reject("redirected peer") { try directoryLease(peers:(Array(nymPeers.dropLast())+scope.peers).sorted()) }
        check(directory.current(t,wall:wall) && !directory.current(t+750000000,wall:wall),"Nym deadline")
        directory.close()
        check(!directory.current(t,wall:wall),"Nym cancellation")

        let nym = process(104,"nym","Resources/NymRuntime/nym-socks5-client")
        try checkNymStages(directory,run:run,q:q,now:now,start:t,nym:nym,root:root)
        func nymReview(_ child:ProcessPin? = nil, peers:[FilterEndpoint]? = nil, extra:Bool = false,
                       listeners:[FilterEndpoint]? = [], role:String = "nym") -> RoutedBackendReview {
            let pin = child ?? nym
            let backend = BackendPin(role:role,process:pin,responsibleAppTokens:[root.auditTokenHex,pin.auditTokenHex],
                                     destinations:peers ?? endpoints,listeningEntries:listeners)
            let helper = BackendPin(role:"nym-helper",process:pt,responsibleAppTokens:[root.auditTokenHex,pt.auditTokenHex],
                                    destinations:[entry],listeningEntries:[])
            return .init(entryOwner:pin,entries:[entry],backends:extra ? [backend,helper] : [backend])
        }
        func directoryGraph(_ proposed:RoutedBackendReview, id:String? = nil) throws -> NetworkMeasurementGraph {
            try .init(.init(schema:"P05_REVIEWED_FILTER_RUN_V1",runID:id ?? run,epoch:q.epoch,expiresAt:wall+40,
                browser:root,entryOwner:proposed.entryOwner,entries:proposed.entries,backends:proposed.backends),
                scope:directory.scope)
        }
        let initial = nymReview(), udp = FilterEndpoint(host:endpoints[0].host,port:443,transport:17)
        reject("scope as run") { try directoryGraph(initial,id:nymID) }
        reject("wrong role") { try directoryGraph(nymReview(role:"nym-helper")) }
        reject("alternate binary") { try directoryGraph(nymReview(process(104,"nym","Resources/alternate"))) }
        reject("substituted pin") { try directoryGraph(nymReview(process(104,"other","Resources/NymRuntime/nym-socks5-client"))) }
        reject("proof helper") { try directoryGraph(nymReview(extra:true)) }
        reject("listener") { try directoryGraph(nymReview(listeners:[entry])) }
        reject("undeclared listener state") { try directoryGraph(nymReview(listeners:nil)) }
        for replacement in [entry,peer,udp,endpoints.last!] {
            reject("substituted address") { try directoryGraph(nymReview(peers:[replacement]+Array(endpoints.dropFirst()))) }
        }
        var directoryRoute = try directoryGraph(initial)
        check(!directoryRoute.open(id:UUID(),source:nym.token,app:root.token,remote:endpoints[0],local:nil,outbound:true),
              "Nym pre-ACK")
        reject("changed first ACK") { try directoryRoute.link(nymReview(peers:endpoints.reversed()),generation:{_,_ in nil}) }
        try directoryRoute.link(initial,generation:{_,_ in nil})
        reject("graph update") { try directoryRoute.link(initial,generation:{_,_ in nil}) }
        reject("no connect") { try directoryRoute.connect(generation:{_,_ in 1}) }
        check(!directoryRoute.current(live:{_ in true},generation:{_,_ in nil}),"missing kernel watch fails closed")
        var identityReads = 0
        check(NymExitWatch.observe(poll:{.running},live:{true},listenerFree:{true},canFinish:false) == .running &&
              NymExitWatch.observe(poll:{.running},live:{false},listenerFree:{fatalError()},canFinish:true) == .lost &&
              NymExitWatch.observe(poll:{.running},live:{true},listenerFree:{false},canFinish:true) == .lost &&
              NymExitWatch.observe(poll:{.running},live:{identityReads += 1;return identityReads == 1},
                                   listenerFree:{true},canFinish:true) == .lost,"Nym process and forbidden listener")
        let stride = MemoryLayout<proc_fdinfo>.stride
        for bad in [-1,0,stride-1,stride+1,3*stride,4*stride] {
            check(NymListenerObservation.descriptorCount(bytes:bad,capacity:3) == nil,"failed/truncated descriptor list")
        }
        check(NymListenerObservation.descriptorCount(bytes:stride*2,capacity:3) == 2,"complete descriptor list")
        for family in [AF_INET,AF_INET6] {
            var socket = socket_info()
            socket.soi_protocol = IPPROTO_TCP; socket.soi_kind = Int32(SOCKINFO_TCP); socket.soi_family = family
            socket.soi_proto.pri_tcp.tcpsi_state = TSI_S_LISTEN
            check(!NymListenerObservation.permits(socket),"TCP listener")
            socket.soi_proto.pri_tcp.tcpsi_state = TSI_S_ESTABLISHED
            check(NymListenerObservation.permits(socket),"active TCP socket")
            socket.soi_protocol = IPPROTO_UDP
            check(!NymListenerObservation.permits(socket),"UDP socket")
        }
        for endpoint in endpoints {
            let flow = UUID()
            check(directoryRoute.open(id:flow,source:nym.token,app:root.token,remote:endpoint,local:nil,outbound:true),
                  "exact TCP peer")
            check(!directoryRoute.open(id:flow,source:nym.token,app:nym.token,remote:endpoint,local:nil,outbound:true),
                  "duplicate Nym socket")
            check(directoryRoute.data(id:flow,source:nym.token,inbound:true,offset:0,bytes:Data([1])) &&
                  !directoryRoute.data(id:flow,source:pt.token,inbound:true,offset:0,bytes:Data([1])),"response ownership")
            directoryRoute.closed(id:flow)
            check(!directoryRoute.data(id:flow,source:nym.token,inbound:false,offset:0,bytes:Data([1])),"closed socket")
        }
        check(!directoryRoute.hasDirectoryResponse,"one-way bytes insufficient")
        let directoryRequest = UUID(), other = UUID()
        for flow in [directoryRequest,other] {
            check(directoryRoute.open(id:flow,source:nym.token,app:nym.token,remote:endpoints[0],local:nil,outbound:true),
                  "new authenticated directory socket")
        }
        check(directoryRoute.data(id:directoryRequest,source:nym.token,inbound:false,offset:0,bytes:Data([1])) &&
              directoryRoute.data(id:other,source:nym.token,inbound:true,offset:0,bytes:Data([2])) &&
              !directoryRoute.hasDirectoryResponse,"unrelated inbound bytes insufficient")
        check(directoryRoute.data(id:directoryRequest,source:nym.token,inbound:true,offset:0,bytes:Data([2])) &&
              directoryRoute.hasDirectoryResponse,"request and reply on same socket")
        directoryRoute.closed(id:directoryRequest)
        check(directoryRoute.hasDirectoryResponse,"response evidence survives normal socket close")
        for other in [entry,peer,udp,FilterEndpoint(host:endpoints[0].host,port:53,transport:6)] {
            check(!directoryRoute.open(id:UUID(),source:nym.token,app:nym.token,remote:other,local:nil,outbound:true),
                  "no loopback, web, UDP or DNS")
        }
        check(!directoryRoute.open(id:UUID(),source:nym.token,app:nym.token,remote:endpoints[0],local:entry,outbound:false),
              "no inbound")
        check(!directoryRoute.open(id:UUID(),source:nym.token,app:pt.token,remote:endpoints[0],local:nil,outbound:true),
              "foreign responsible app")
        for denied in [root.token,arti.token,pt.token,Data()] {
            check(!directoryRoute.open(id:UUID(),source:denied,app:root.token,remote:endpoints[0],local:nil,outbound:true),
                  "no root, helper or other process")
        }
        print("controlled assertions \(count)")
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    out = parser.parse_args().output
    if not out.is_absolute() or out.exists():
        parser.error("fresh absolute output required")
    out.mkdir(mode=0o700)
    for leaf in ("cache", "tmp"):
        (out / leaf).mkdir(mode=0o700)
    args = SimpleNamespace(team_id="ABCDEFGHIJ", synthetic_acceptance=False, network_review_public_key=None,
                           network_decision_public_key=None, network_approval_code_hash=None)
    assert network_measurement_pins(parser,args) is None
    class Reject:
        @staticmethod
        def error(message):
            raise ValueError(message)
    args.network_review_public_key = "ab"*32
    for changes in ({}, {"network_decision_public_key":"ab"*32, "network_approval_code_hash":"ff"*20},
                    {"network_decision_public_key":"cd"*32, "synthetic_acceptance":True}):
        vars(args).update(changes)
        try:
            network_measurement_pins(Reject(),args)
        except ValueError:
            continue
        raise AssertionError("ambiguous signing input accepted")
    args.synthetic_acceptance = False
    assert network_measurement_pins(parser,args)["service"] == "ff"*20
    local = ["RunPolicy.swift", "RoutedEnrollment.swift", "BootstrapGraphPolicy.swift", "EpochProtectionPolicy.swift",
             "ControlProtocol.swift","ProtectionLease.swift","RoutedIsolationClient.swift","OwnedBackendAuditReader.swift",
             "RootPreparationClient.swift","OwnedBackendStartGate.swift","RootClosureObserver.swift","RoutedNormalProofProtocol.swift",
             "NormalCaptureProtocol.swift","RootPreparationModel.swift","ProviderNetworkMeasurement.swift","Provider.swift"]
    paths = [HERE / name for name in local + ["IdentityBridge.c","IdentityBridge.h","build.py"]]
    paths += [Path(__file__).resolve(), CLIENT, NYM, ADAPTER, SERVICE / "MeasurementScope.swift", SERVICE / "Evidence.swift",
              SERVICE / "ApprovalSession.swift", SERVICE / "MeasurementSession.swift"]
    src = {p.name:p.read_text() for p in paths}
    contracts = [
        "enum NymReviewedNetworkPolicy {" + declaration(src[NYM.name].split("struct NymReviewedNetworkPolicy:")[1], "struct Endpoint:") + "}",
        declaration(src[ADAPTER.name],"public struct NymDirectoryGatewayEndpoint:"),
        declaration(src[NYM.name],"enum NymBackendOperationArguments "),
        declaration(src[NYM.name],"struct NymMeasurementStageRequest:"),
        """struct NymRouteLaunchPlan { let runArguments:[String] }
        enum NymProtectedFailure:Error { case unsupportedRuntime, identityRejected, controlLeaseLost }
        struct Bootstrap { let endpoints: [NymReviewedNetworkPolicy.Endpoint]
        """ + declaration(src[NYM.name], "static var measurementBootstrapEndpoints:") + "\n" +
        declaration(src[NYM.name], "var numericPeers:") + "\n}",
        "struct ReviewQuestion { " + declaration(src["ApprovalSession.swift"], "struct Binding:") + " }",
        *[declaration(src["MeasurementSession.swift"], "struct "+name+":")
          for name in ["MeasurementQuestion","NetworkMeasurementLease","NetworkMeasurementCommit","NetworkMeasurementRefresh"]],
        declaration(src["Provider.swift"], "private struct MeasurementObservationQuestion:"),
        declaration(src[CLIENT.name],"enum MeasuredHTTPSFailure:"), declaration(src[CLIENT.name],"struct MeasuredHTTPSRequest:")]
    (out / "Probe.swift").write_text(PROBE.replace("__WIRE__", "\n".join(contracts)))
    env = dict(os.environ, TMPDIR=str(out/"tmp"), CLANG_MODULE_CACHE_PATH=str(out/"cache"))
    report = {"sha256":{name:hashlib.sha256(raw.encode()).hexdigest() for name,raw in src.items()},
              "stages":[],"network":"NOT_RUN","activation":"NOT_RUN","admission":False,
              "trust":"isolated in-memory test keys only"}
    for name, command in [
        ("bridge",["xcrun","clang","-mmacosx-version-min=15.0","-Wno-deprecated-declarations","-c",
                   str(HERE/"IdentityBridge.c"),"-o","identity.o"]),
        ("compile",["xcrun","swiftc","-j1","-parse-as-library","-swift-version","5","-target",platform.machine()+"-apple-macosx15.0",
                    "-module-cache-path",str(out/"cache"),"-import-objc-header",str(HERE/"IdentityBridge.h"),"-lbsm",
                    "-D","YNX_NETWORK_MEASUREMENT",*[str(HERE/name) for name in local], "identity.o",
                    str(SERVICE/"MeasurementScope.swift"),str(SERVICE/"Evidence.swift"),"Probe.swift","-o","probe"]),
        ("probe",["./probe"])]:
        with (out/(name+".log")).open("wb") as log:
            result = subprocess.run(command, cwd=out, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=120)
        report["stages"].append({"name":name,"code":result.returncode})
        if result.returncode:
            break
    report["sourceDrift"] = [p.name for p in paths if p.read_text()!=src[p.name]]
    (out/"result.json").write_text(json.dumps(report,indent=2)+"\n")
    return int(bool(result.returncode or report["sourceDrift"]))


if __name__ == "__main__":
    sys.exit(main())
