#!/usr/bin/env python3
"""Actual NE flow dispatcher/rules with recorded synthetic audit-token metadata.

No extension, task identity, socket or network is created. Kernel ownership/code
verification and endpoint delivery are controlled inputs, never installation proof.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform
from test_r2_path_sample import run
from test_worker_ownership import segment

FIXTURE=r'''
import Foundation
import Darwin
enum FilterFailure: Error { case rejected(String) }
enum RoutedIsolationMode { case tor,nym }
extension Data { var hex: String { map{String(format:"%02x",$0)}.joined() } }
struct ProcessPin: Equatable,Hashable {
    let token: Data
    func verifyLive() throws {}
}
struct BackendPin {
    let role: String,process: ProcessPin,responsibleAppTokens: [String],destinations: [FilterEndpoint]
    let listeningEntries: [FilterEndpoint]?
}
struct ReviewedFilterRun {
    let expiresAt=Date().timeIntervalSince1970+600
    let browser: ProcessPin,entryOwner: ProcessPin,entries: [FilterEndpoint],backends: [BackendPin]
}
enum PublicIdentity {
    static let accepted=Data(repeating:2,count:32)
    static let successor=Data(repeating:5,count:32)
    static func trustedWebKit(_ token: Data)->Bool { token==accepted || token==successor }
    static func ownsListener(_ pin: ProcessPin,_ endpoint: FilterEndpoint)->Bool { true }
    static func listenerGeneration(_ pin: ProcessPin,_ endpoint: FilterEndpoint)->UInt64? { 42 }
}
__TYPES__
enum Network { struct NWEndpoint { let value: FilterEndpoint } }
class NEFilterFlow {
    let sourceAppAuditToken: Data?,sourceProcessAuditToken: Data?
    init(app: Data?,process: Data?) { sourceAppAuditToken=app;sourceProcessAuditToken=process }
}
final class NEFilterSocketFlow: NEFilterFlow {
    enum Direction { case inbound,outbound }
    let identifier=UUID(),direction=Direction.outbound
    let socketProtocol: Int32
    let localFlowEndpoint: Network.NWEndpoint?=nil
    let remoteFlowEndpoint: Network.NWEndpoint?
    init(app: Data?,process: Data?,host: String,port: UInt16,transport: Int32) {
        socketProtocol=transport;remoteFlowEndpoint = .init(value:.init(host:host,port:port,transport:transport))
        super.init(app:app,process:process)
    }
}
final class NEFilterNewFlowVerdict: Equatable {
    let allowedFlow: Bool
    let filtersBothDirections: Bool
    var shouldReport = false
    init(_ allowed: Bool, filtersBothDirections: Bool = false) {
        allowedFlow = allowed; self.filtersBothDirections = filtersBothDirections
    }
    static func ==(lhs: NEFilterNewFlowVerdict, rhs: NEFilterNewFlowVerdict) -> Bool { lhs.allowedFlow == rhs.allowedFlow }
    static var allowed: NEFilterNewFlowVerdict { .init(true) }
    static var dropped: NEFilterNewFlowVerdict { .init(false) }
    static func allow()->NEFilterNewFlowVerdict { .allowed }
    static func drop()->NEFilterNewFlowVerdict { .dropped }
    static func filterDataVerdict(withFilterInbound inbound: Bool, peekInboundBytes: Int,
                                  filterOutbound outbound: Bool, peekOutboundBytes: Int)->NEFilterNewFlowVerdict {
        .init(true, filtersBothDirections: inbound && outbound && peekInboundBytes == 1 && peekOutboundBytes == 1)
    }
}
enum NEFilterDataVerdict { case dropped; static func drop()->Self { .dropped } }
enum TrafficDirection { case any }
// Controlled delivery boundary: no system queue or Network Extension is started.
final class VerdictQueue {
    var pending: [DispatchWorkItem] = []
    func async(execute item: DispatchWorkItem) { pending.append(item) }
    func drain() { let items=pending;pending.removeAll();for item in items { item.perform() } }
}
final class Cache {
    func isCurrent(_ pin: ProcessPin)->Bool { true }
    func ownsListener(_ pin: ProcessPin,_ endpoint: FilterEndpoint)->Bool { true }
    func listenerGeneration(_ pin: ProcessPin,_ endpoint: FilterEndpoint)->UInt64? { 42 }
}
final class Context {
    let root=ProcessPin(token:Data(repeating:1,count:32))
    let epoch=UUID().uuidString
    let webKitSession = UUID()
    let cache=Cache()
    var rules: ScopedRunRules?
    var graphAuthorityValid=true
    var ownerSession: UUID?=UUID(),preparationSession: UUID?=UUID()
    var counts: [String:UInt64]=[:],webKitTokens: Set<String>=[]
    var retained=RetainedRouteFlows<NEFilterSocketFlow>()
    init() throws {
        let backend=ProcessPin(token:Data(repeating:3,count:32)),entry=FilterEndpoint(host:"127.0.0.1",port:50123,transport:6)
        let review=ReviewedFilterRun(browser:root,entryOwner:backend,entries:[entry],backends:[BackendPin(role:"arti",process:backend,responsibleAppTokens:[root.token.hex],destinations:[],listeningEntries:nil)])
        var value=ScopedRunRules(review:review,mode:.tor)
        try value.setConnected(sequence:1,userActionReference:UUID().uuidString,live:{_ in true},listenerGeneration:{_,_ in 42})
        rules=value
    }
}
typealias FilterRunContext = Context
final class ActualFlowProvider {
    let lock=NSRecursiveLock()
    var contexts: [Data:Context]=[:],backendOwners: [Data:Data]=[:]
    var backendDenies=KnownBackendDenyLedger()
    var webKitResponsibility=KnownWebKitResponsibility()
    var endpointReads=0,blocks=0
    var updates: [UUID]=[],updatesOutsideCallback=true
    let flowVerdictQueue=VerdictQueue()
__RETAINED_STATE__
    init() throws { let c=try Context();contexts[c.root.token]=c }
    var current: Context { contexts.values.first! }
    func ownerLeaseCurrent(_ c: Context)->Bool { c.graphAuthorityValid && c.ownerSession != nil && c.preparationSession != nil }
    func proofFlowAuthorized(_ child: ProcessPin,entry: FilterEndpoint,in c: Context)->Bool { false }
    func endpoint(_ value: Network.NWEndpoint?,_ transport: Int32)->FilterEndpoint? { endpointReads += 1;return value?.value }
    func revokeRouteProofs(_ c: Context) { blocks += 1 }
    func update(_ flow: NEFilterSocketFlow,using verdict: NEFilterDataVerdict,for direction: TrafficDirection) {
        updatesOutsideCallback = updatesOutsideCallback && flowCallbackDepth == 0
        updates.append(flow.identifier)
    }
__HANDLE__
__REVOKE__
}
@main struct Probe {
    static func main() throws {
        var checks: [String:Bool]=[:]
        let root=Data(repeating:1,count:32),wk=PublicIdentity.accepted,ordinary=Data(repeating:4,count:32)
        func socket(_ app: Data?,_ process: Data?,_ transport: Int32=17,_ port: UInt16=3478)->NEFilterSocketFlow {
            .init(app:app,process:process,host:transport==6 ? "127.0.0.1":"203.0.113.1",port:port,transport:transport)
        }
        let provider=try ActualFlowProvider()
        let originalSocket=socket(root,wk,6,50123)
        let originalVerdict=provider.handleNewFlow(originalSocket)
        checks["actualConnectedRulesAllowOnlyOwnedProxyTCP"] = originalVerdict == .allowed
        checks["acceptedProxyRetainsBothDataFiltersAndReport"] = originalVerdict.filtersBothDirections && originalVerdict.shouldReport
        let readBefore=provider.endpointReads
        checks["sameWKMissingResponsibilityDropsBeforeEndpointAccess"] = provider.handleNewFlow(socket(nil,wk)) == .dropped && provider.endpointReads==readBefore
        checks["responsibilityLossWithdrawsPriorFlowBeforeUpdate"] = provider.current.retained.isEmpty && provider.updates.isEmpty && provider.flowVerdictQueue.pending.count == 1
        provider.flowVerdictQueue.drain()
        checks["priorFlowDropIsDeliveredOutsideCallback"] = provider.updates == [originalSocket.identifier] && provider.updatesOutsideCallback
        checks["sameWKChangedResponsibilityCannotBecomeUnrelated"] = provider.handleNewFlow(socket(ordinary,wk)) == .dropped
        checks["sameWKMissingResponsibilityDNSAlsoDropped"] = provider.handleNewFlow(socket(nil,wk,17,53)) == .dropped
        checks["sameWKMissingResponsibilityUnknownFlowAlsoDropped"] = provider.handleNewFlow(NEFilterFlow(app:nil,process:wk)) == .dropped
        checks["knownWKAsResponsibleAppWithoutProcessDropsDNS"] = provider.handleNewFlow(socket(wk,nil,17,53)) == .dropped
        checks["knownWKAsResponsibleAppWithChangedProcessDropsSTUN"] = provider.handleNewFlow(socket(wk,ordinary)) == .dropped
        checks["originalResponsibilityStillEnforcesUDPDefaultDeny"] = provider.handleNewFlow(socket(root,wk)) == .dropped
        checks["originalResponsibilityStillEnforcesDNSDefaultDeny"] = provider.handleNewFlow(socket(root,wk,17,53)) == .dropped
        let oldContext=provider.current
        provider.contexts.removeAll();let successor=try Context();provider.contexts[root]=successor
        checks["epochContextReplacementDoesNotEraseKnownIncarnation"] = provider.handleNewFlow(socket(nil,wk)) == .dropped
        let beforeReplacementAttempt = provider.endpointReads
        checks["previousWebKitCannotUseSameRootNewEntry"] = provider.handleNewFlow(socket(root,wk,6,50123)) == .dropped
        checks["previousWebKitDropsBeforeEndpointInspection"] = beforeReplacementAttempt == provider.endpointReads
        checks["oldFlowCannotRetireHealthyNewSession"] = provider.current.graphAuthorityValid && provider.blocks == 0
        checks["newWebKitCanUseNewSessionProxy"] = provider.handleNewFlow(socket(root,PublicIdentity.successor,6,50123)) == .allowed
        checks["newWebKitStillCannotSendDirectDNS"] = provider.handleNewFlow(socket(root,PublicIdentity.successor,17,53)) == .dropped
        _=oldContext
        var reusedPID=wk;reusedPID[31] ^= 1 // Different full audit token, not a PID assertion.
        checks["differentAuditIncarnationIsNotGloballyClaimed"] = provider.handleNewFlow(socket(ordinary,reusedPID)) == .allowed
        checks["unseenOtherAppAndUnseenWKRemainUnrelated"] = provider.handleNewFlow(socket(ordinary,Data(repeating:9,count:32))) == .allowed
        checks["unseenAppleLikeProcessIsNotAttributedByName"] = provider.handleNewFlow(socket(nil,Data(repeating:8,count:32))) == .allowed
        let preparing = try ActualFlowProvider()
        preparing.current.rules = nil
        checks["preEnrollmentDoesNotAllowWebKit"] = preparing.handleNewFlow(NEFilterFlow(app:root,process:wk)) == .dropped
        checks["preEnrollmentKeepsVerifiedChildInScope"] = preparing.handleNewFlow(socket(nil,wk)) == .dropped && preparing.endpointReads == 0
        checks["preEnrollmentDoesNotCountAsConnectedTraffic"] = preparing.current.webKitTokens.isEmpty
        let stopped = try ActualFlowProvider()
        stopped.current.rules?.block()
        checks["blockedFirstObservationDrops"] = stopped.handleNewFlow(socket(root,wk)) == .dropped
        let readsAtStop = stopped.endpointReads
        checks["blockedFirstObservationSurvivesChangedResponsibility"] = stopped.handleNewFlow(socket(ordinary,wk)) == .dropped && stopped.endpointReads == readsAtStop
        let revoked = try ActualFlowProvider()
        revoked.current.ownerSession = nil
        checks["expiredOwnerFirstObservationDrops"] = revoked.handleNewFlow(socket(root,wk)) == .dropped
        checks["expiredOwnerKeepsFirstChildInScope"] = revoked.handleNewFlow(socket(wk,nil)) == .dropped
        checks["preEnrollmentDoesNotClaimOtherAppsWebKit"] = preparing.handleNewFlow(socket(ordinary,PublicIdentity.successor)) == .allowed
        let quota=try ActualFlowProvider();quota.webKitResponsibility=KnownWebKitResponsibility(capacity:0)
        checks["ledgerExhaustionCannotAdmitNewProxyFlow"] = quota.handleNewFlow(socket(root,wk,6,50123)) == .dropped && !quota.current.graphAuthorityValid && quota.blocks==1
        var ledger=KnownWebKitResponsibility(capacity:1)
        let session = UUID()
        let first=ledger.remember(wk,root:root,session:session)
        checks["sameExactTokenCannotBeReassignedToAnotherRoot"] = first && !ledger.remember(wk,root:ordinary,session:session) && ledger.denies(sourceApp:ordinary,sourceProcess:wk,session:session)
        checks["sameExactTokenCannotBeReassignedToAnotherSession"] = !ledger.remember(wk,root:root,session:UUID())
        checks["capacityFailureDoesNotEvictPreviousIdentity"] = !ledger.remember(reusedPID,root:root,session:session) && ledger.denies(sourceApp:nil,sourceProcess:wk,session:nil)
        checks["malformedAuditTokensCannotEnterLedger"] = !ledger.remember(Data([1]),root:root,session:session) && !ledger.remember(root,root:root,session:session)
        let fresh=try ActualFlowProvider()
        checks["unverifiedRootChildIsNotGrantedProxyAccess"] = fresh.handleNewFlow(socket(root,Data(repeating:7,count:32),6,50123)) == .dropped
        for key in checks.keys.sorted() { print("\(key)=\(checks[key]!)") }
        exit(checks.values.allSatisfy{$0} ? 0:1)
    }
}
'''

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('output',type=Path);parser.add_argument('--baseline-provider',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    here=Path(__file__).resolve().parents[2]/'leak-tests/platform-probe/macos-filter'
    provider=args.baseline_provider or here/'Provider.swift'
    inputs={p:p.read_bytes() for p in [provider,here/'RunPolicy.swift',here/'EpochProtectionPolicy.swift']}
    text=inputs[here/'RunPolicy.swift'].decode();epoch=inputs[here/'EpochProtectionPolicy.swift'].decode()
    types='\n'.join(segment(text,s) for s in ['struct FilterEndpoint:','struct ScopedRunRules {','struct RetainedRouteFlows<'])
    types+='\n'+'\n'.join(segment(epoch,s) for s in ['struct KnownBackendDenyLedger {','enum EpochProtectionFailure:','struct KnownWebKitResponsibility {'])
    source=inputs[provider].decode()
    handle=segment(source,'override func handleNewFlow(').replace('override func handleNewFlow(','func handleNewFlow(')
    retained=segment(source,'private struct RetainedFlowOwner')
    for prefix in ('private var retainedFlowOwners:', 'private var callbackSocket:',
                   'private var flowCallbackDepth ', 'private var deferredFlowDrops:', 'private var dropFlushScheduled '):
        retained+='\n'+next(line for line in source.splitlines() if line.strip().startswith(prefix))
    revoke='\n'.join(segment(source,marker) for marker in ('private func drop(', 'private func flushDeferredFlowDrops(', 'private func block('))
    swift=out/'ActualFlowDispatcher.swift';swift.write_text(FIXTURE.replace('__TYPES__',types).replace('__HANDLE__',handle).replace('__RETAINED_STATE__',retained).replace('__REVOKE__',revoke))
    binary=out/'webkit-responsibility'
    stages={'compile':run(['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-parse-as-library','-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(swift),'-o',str(binary)],out,'compile',30)}
    if stages['compile']['originalWait']==0:stages['probe']=run([str(binary)],out,'probe',5)
    drift=[str(p) for p,b in inputs.items() if p.read_bytes()!=b]
    passed=not drift and 'probe' in stages and all(s['originalWait']==0 and s['reaped'] for s in stages.values())
    (out/'RESULT.json').write_text(json.dumps(dict(passed=passed,stages=stages,sourceSHA256={str(p):hashlib.sha256(b).hexdigest() for p,b in inputs.items()},sourceDrift=drift,
        scope='Actual flow dispatcher+ScopedRunRules; controlled full-token/code/endpoint metadata',network='NOT_RUN',NEInstalled='NOT_RUN',kernelAttribution='NOT_OBSERVED',wholeWindowQualification='NOT_GRANTED'),indent=2)+'\n')
    return 0 if passed else 1

if __name__=='__main__':raise SystemExit(main())
