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
    static func main() throws {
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
        var identityReads = 0
        check(directoryRoute.current(live:{ $0 == nym },generation:{_,_ in nil},listenerFree:{ $0 == nym }) &&
              !directoryRoute.current(live:{_ in false},generation:{_,_ in nil},listenerFree:{_ in fatalError()}) &&
              !directoryRoute.current(live:{_ in true},generation:{_,_ in nil},listenerFree:{_ in false}) &&
              !directoryRoute.current(live:{_ in identityReads += 1; return identityReads == 1},
                                      generation:{_,_ in nil},listenerFree:{_ in true}),"Nym process and forbidden listener")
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
    paths += [Path(__file__).resolve(), CLIENT, NYM, SERVICE / "MeasurementScope.swift", SERVICE / "Evidence.swift",
              SERVICE / "ApprovalSession.swift", SERVICE / "MeasurementSession.swift"]
    src = {p.name:p.read_text() for p in paths}
    contracts = [
        """enum NymReviewedNetworkPolicy {
            struct Endpoint { let purpose, scheme, host:String; let port:UInt16; let addresses:[String] }
        }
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
