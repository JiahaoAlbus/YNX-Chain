#!/usr/bin/env python3
"""Actual Tor measurement dispatch and fresh-profile methods, no XPC/backend/network."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import time
from test_worker_ownership import segment

FIXTURE = r'''
import Foundation
import Darwin
enum PrivacyRouteMode { case tor, nym }
enum TorCoordinatorFailure: Error { case signingNotConfigured,wrongApplication,invalidEndpoint,helperPinMissing,platformDenied,cancelled;static func classify(_ e:Error)->Self{.platformDenied} }
enum TorTransportFailure: Error { case invalidBridgePeer }
enum RoutedIsolationMode { case tor;var bundleIdentifier:String {"com.ynxweb4.browser.route.tor"} }
enum TorRouteSelection { case tor,nymThenTor(pairingID:UUID) }
struct FixtureBundle {
 var team="ABCDEFGHIJ",bundleIdentifier:String?="com.ynxweb4.browser.route.tor"
 func object(forInfoDictionaryKey key:String)->Any? {team}
}
enum Failure: Error { case denied }
@MainActor final class RoutedRootPreparation {}
@MainActor final class BrowserRouteProtection {
 var allowed=false,checks=0,normalChecks=0,peers:[[String]]=[]
 var begins=0,normalBegins=0,connects=0,normalConnects=0
 let root=RoutedRootPreparation()
 static var constructions=0
 init() {}
 init(mode:PrivacyRouteMode,onLeaseLost:@escaping @MainActor (Error)->Void)throws {Self.constructions+=1;throw Failure.denied}
 func requireMeasurementBackendStartup(mode:PrivacyRouteMode)throws {checks+=1;guard allowed,mode == .tor else {throw Failure.denied}}
 func requireBackendStartupQualification(mode:PrivacyRouteMode)throws {normalChecks+=1;guard allowed else {throw Failure.denied}}
 func requireMeasurementPeers(_ p:[String])throws {try requireMeasurementBackendStartup(mode:.tor);guard p==["192.0.2.1:443","[2001:db8::1]:8443"] else{throw Failure.denied};peers.append(p)}
 func beginMeasurementBackendPreparation(onAcknowledged:(RoutedRootPreparation)->Void)async throws->RoutedRootPreparation {try requireMeasurementBackendStartup(mode:.tor);begins+=1;onAcknowledged(root);return root}
 func beginBackendPreparation(onAcknowledged:(RoutedRootPreparation)->Void)async throws->RoutedRootPreparation {try requireBackendStartupQualification(mode:.tor);normalBegins+=1;onAcknowledged(root);return root}
 func connectMeasurementReadyBackend(provider:ActualProvider,explicitUserAction:UUID)async throws {try requireMeasurementBackendStartup(mode:.tor);connects+=1}
 func connectReadyBackend(provider:ActualProvider,explicitUserAction:UUID)async throws {try requireBackendStartupQualification(mode:.tor);normalConnects+=1}
}
@MainActor enum BundledTorBackend {
 enum BridgeSource {case bundledPublic,privateProfileFile}
 struct PreparedBackend {let kind:String}
 struct VerifiedSupply {
  func prepareProfile(applicationSupport:URL?,bridgeSource:BridgeSource)throws->PreparedBackend {.init(kind:"normal")}
  func prepareProfile(applicationSupport:URL?,bridgeSource:BridgeSource,components:[String],requireFreshLeaf:Bool)throws->PreparedBackend {
   guard case .bundledPublic=bridgeSource,components.count==3,components[0]=="YNX Browser Measurements",components[1]=="Tor",UUID(uuidString:components[2])?.uuidString.lowercased()==components[2],requireFreshLeaf else{throw Failure.denied}
   return .init(kind:"measurement")
  }
  __SUPPLY_METHOD__
 }
}
__PEER__
@MainActor final class ActualProvider {
 enum Phase {case starting,backendReady,connected,blocked}
 var measurementMode=false,bundle=FixtureBundle(),entryPort:UInt16=19150
 var route=TorRouteSelection.tor,bridgeSource=BundledTorBackend.BridgeSource.bundledPublic
 var protection:BrowserRouteProtection?,preparation:RoutedRootPreparation?
 var phase=Phase.starting,generation=UUID(),userAction=UUID()
 var applicationSupport:URL?
 init(_ owner:BrowserRouteProtection?,measurement:Bool){protection=owner;measurementMode=measurement}
 func fence(_ f:TorCoordinatorFailure){}
 func authorize()throws {try authorizeStartup(helperSHA256:String(repeating:"a",count:64))}
 func validate(_ expected:UUID)throws {try requireGeneration(expected)}
 func authorizePeers(_ peers:[TorBridgeEntryPeer])throws {try authorizeMeasurementPeers(peers)}
 func prepare(_ supply:BundledTorBackend.VerifiedSupply)throws->BundledTorBackend.PreparedBackend {try prepareProfile(supply:supply)}
 func root()async throws->RoutedRootPreparation {try await beginPreparation(protection:protection!)}
 func ready()async throws {try await connectReady(protection:protection!)}
 __METHODS__
}
enum ActualProfile {
 __FAILURE__
 static func prepare(_ root:URL,_ parts:[String],fresh:Bool)throws->URL {try profileDirectory(applicationSupport:root,components:parts,requireFreshLeaf:fresh)}
 __DIRECTORY__
 __OPEN__
}
@main enum Probe {
 @MainActor static func main()async throws {
  var checks:[String:Bool]=[:]
  func denied(_ op:()throws->Void)->Bool {do{try op();return false}catch{return true}}
  let o=BrowserRouteProtection(),m=ActualProvider(o,measurement:true),s=BundledTorBackend.VerifiedSupply()
  checks["deny-only-or-missing-online-owner-refuses-start"]=denied{try m.authorize()} && o.checks==1 && o.normalChecks==0
  o.allowed=true;try m.authorize();try m.validate(m.generation)
  checks["measurement-owner-not-production"]=o.checks==3 && o.normalChecks==0 && BrowserRouteProtection.constructions==0
  checks["measurement-fresh-namespace"]=try m.prepare(s).kind=="measurement"
  let ids=String(repeating:"a",count:40),p=try TorBridgeEntryPeer.parse(["obfs4 [2001:0db8:0:0::1]:8443 "+ids+" cert=DATA iat-mode=0","obfs4 192.0.2.1:443 "+ids+" cert=DATA iat-mode=0"])
  try m.authorizePeers(p)
  checks["only-canonical-sorted-numeric-tcp-destinations"]=o.peers==[["192.0.2.1:443","[2001:db8::1]:8443"]]
  checks["scope-mismatch-refuses"]=denied{try m.authorizePeers([.init(address:"192.0.2.2",port:443)])}
  checks["empty-peer-set-refuses"]=denied{try m.authorizePeers([])}
  let root=try await m.root();try await m.ready()
  checks["same-root-adopted-before-return"]=m.preparation === root && root === o.root && o.begins==1 && o.normalBegins==0
  checks["only-measurement-ready-dispatch"]=o.connects==1 && o.normalConnects==0
  o.allowed=false
  checks["revocation-rechecked-between-awaits"]=denied{try m.validate(m.generation)}
  let previous=o.checks;m.bundle.team=""
  checks["no-team-before-owner"]=denied{try m.authorize()} && o.checks==previous
  m.bundle.team="ABCDEFGHIJ";m.bundle.bundleIdentifier="wrong"
  checks["wrong-role-before-owner"]=denied{try m.authorize()} && o.checks==previous
  m.bundle.bundleIdentifier="com.ynxweb4.browser.route.tor";m.route = .nymThenTor(pairingID:UUID())
  checks["no-measurement-nym-composition"]=denied{try m.authorize()} && o.checks==previous
  m.route = .tor;m.bridgeSource = .privateProfileFile
  checks["no-private-bridge-profile"]=denied{try m.authorize()} && o.checks==previous
  let nilOwner=ActualProvider(nil,measurement:true)
  checks["missing-owner-never-production-fallback"]=denied{try nilOwner.authorize()} && BrowserRouteProtection.constructions==0
  let n=BrowserRouteProtection();n.allowed=true;let normal=ActualProvider(n,measurement:false)
  try normal.authorize();try normal.authorizePeers([]);_=try await normal.root();try await normal.ready()
  let originalProfile=try normal.prepare(s)
  checks["original-production-dispatch-unchanged"]=n.normalChecks==3 && n.checks==0 && n.normalBegins==1 && n.normalConnects==1 && n.peers.isEmpty && originalProfile.kind=="normal"
  let files=URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
  try FileManager.default.createDirectory(at:files,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  let attempt=UUID().uuidString.lowercased(),parts=["Measurements","Tor",attempt]
  let actual=try ActualProfile.prepare(files,parts,fresh:true)
  checks["actual-fresh-leaf-replay-refused"]=denied{_=try ActualProfile.prepare(files,parts,fresh:true)}
  let second=try ActualProfile.prepare(files,["Measurements","Tor",UUID().uuidString.lowercased()],fresh:true)
  checks["actual-independent-state-directory"]=second != actual
  let standard=try ActualProfile.prepare(files,["Normal","Tor"],fresh:false)
  checks["actual-normal-state-reuse-preserved"]=(try ActualProfile.prepare(files,["Normal","Tor"],fresh:false))==standard
  var st=stat();_ = lstat(actual.path,&st)
  checks["actual-owner-only-state"] = st.st_mode & 0o777 == 0o700 && st.st_uid==getuid()
  print(String(data:try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]),encoding:.utf8)!)
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('output',type=Path);args=ap.parse_args()
    out=args.output.resolve();out.mkdir(parents=True,exist_ok=False,mode=0o700)
    browser=Path(__file__).resolve().parents[3];native=browser/'native/Sources/YNXBrowserNative'
    paths=[native/'TorProtectedRouteProvider.swift',native/'BundledTorBackend.swift',native/'TorExternalTransport.swift',Path(__file__),Path(__file__).with_name('test_worker_ownership.py')]
    inputs={p:p.read_bytes() for p in paths};p,b,t=[inputs[x].decode() for x in paths[:3]]
    start=segment(p,'private func performStart(')
    ordered=['BundledTorBackend.load(bundle: bundle)','Self.verifyCode(supply.pin.executable','TorBridgeEntryPeer.parse(backend.bridge.lines)','authorizeMeasurementPeers(peers)','Self.acquireProfile(backend.directory)','beginPreparation(protection: protection)','transport.prepare(backend: backend']
    assert [start.index(x) for x in ordered]==sorted(start.index(x) for x in ordered)
    assert 'requireMeasurementOwner()' in segment(p,'func status() async -> PrivacyRouteStatus')
    constructor=segment(p,'convenience init(measurementProtection:')
    assert constructor.index('verifyLaunchIdentity') < constructor.index('requireMeasurementBackendStartup') < constructor.index('self.init(')
    methods=['private static func verifyLaunchIdentity(','private func authorizeStartup(','private func requireGeneration(','private func requireMeasurementOwner(','private func authorizeMeasurementPeers(','private func prepareProfile(','private func beginPreparation(','private func connectReady(']
    source=FIXTURE.replace('__METHODS__','\n'.join(segment(p,x) for x in methods)).replace('__PEER__',segment(t,'struct TorBridgeEntryPeer:')).replace('__SUPPLY_METHOD__',segment(b,'func prepareMeasurementProfile(')).replace('__FAILURE__',segment(b,'enum Failure:')).replace('__DIRECTORY__',segment(b,'private static func profileDirectory(')).replace('__OPEN__',segment(b,'private static func openDirectory('))
    actual=out/'ActualMeasurementAdapter.swift';actual.write_text(source)
    for path,data in inputs.items():(out/path.name).write_bytes(data)
    sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True).strip();binary=out/'probe';rows=[]
    stages=[('compile',['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(actual),'-o',str(binary)],35),('actual',[str(binary),str(out/'owned-files')],6)]
    for name,argv,limit in stages:
        with (out/(name+'.stdout')).open('wb') as stdout,(out/(name+'.stderr')).open('wb') as stderr:
            now=time.monotonic();child=subprocess.Popen(argv,stdout=stdout,stderr=stderr,env={**os.environ,'TMPDIR':'/tmp'})
            try:code=child.wait(timeout=limit);expired=False
            except subprocess.TimeoutExpired:child.kill();code=child.wait(timeout=3);expired=True
        rows.append(dict(stage=name,argv=argv,pid=child.pid,originalWait=code,reaped=True,timeout=expired,seconds=time.monotonic()-now))
        if code or expired:break
    checks=json.loads((out/'actual.stdout').read_text()) if (out/'actual.stdout').exists() and (out/'actual.stdout').stat().st_size else {}
    drift=[str(path) for path,data in inputs.items() if path.read_bytes()!=data]
    result=dict(status='PASS' if len(rows)==2 and checks and all(checks.values()) and not drift and all(r['originalWait']==0 and not r['timeout'] for r in rows) else 'FAIL',checks=checks,stages=rows,sourceDrift=drift,inputs={str(path.relative_to(browser)):hashlib.sha256(data).hexdigest() for path,data in inputs.items()},scope='Actual Tor dispatcher/generation/peer/fresh-directory methods. Measurement authority, Root, supplies are controlled non-authorizing doubles; actual owner-only POSIX directories. No XPC/vendor/network/GUI/safety admission.')
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2));raise SystemExit(result['status']!='PASS')
if __name__=='__main__':main()
