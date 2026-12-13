#!/usr/bin/env python3
"""Actual production Tor path callbacks with injected delivery and observed exit DATA.

No NWPathMonitor, backend, socket, qualification or Browser window is started.
"""
import argparse
import hashlib
import json
import platform
from pathlib import Path
from test_worker_ownership import segment
from test_r2_path_sample import run

FIXTURE = r'''
import Foundation
import Darwin
enum RoutedQualificationFailure: Error {
 case signingNotConfigured,wrongMode,invalidSignature,helperNotBound,qualificationIssuerNotSupplied,installationChanged,expired,revoked,closed
}
enum TorTransportFailure: Error {
 case startupTimedOut,processExited,protocolRejected,outputLimit,protectionUnavailable,alreadyRunning,unsafeState,invalidBridgePeer
}
enum ProtectionLeaseFailure: Error { case systemSleep }
enum PrivacyRouteError: Error { case invalidEndpoint,blocked,stale,unsafeTarget }
__FAILURES__
struct BackendProcessExit { let pid:Int32,code:Int32?,signal:Int32?,childReaped:Bool }
@MainActor final class OwnedBackendStartGate {
 var observedExit:BackendProcessExit?
 var cleanupChildPID:Int32?=123
 var isRunning:Bool { observedExit==nil }
}
struct PreparedBackendIdentity { let pid:Int32 }
@MainActor final class ObservedTransport {
 var gate:OwnedBackendStartGate?=OwnedBackendStartGate()
 var identity:PreparedBackendIdentity?=PreparedBackendIdentity(pid:123)
 __PT_OBSERVED_EXIT__
}
struct Path { enum Status { case satisfied,unsatisfied }; let status:Status }
final class NWPathMonitor {
 var pathUpdateHandler:((Path)->Void)?
 private(set) var usesMainQueue=false
 func start(queue:DispatchQueue) { usesMainQueue = queue.label == DispatchQueue.main.label }
 func cancel() {}
 func deliver(_ available:Bool) { pathUpdateHandler?(Path(status:available ? .satisfied:.unsatisfied)) }
}
@MainActor final class NSWorkspace {
 static let shared=NSWorkspace(),willSleepNotification=Notification.Name("inert-will-sleep"),didWakeNotification=Notification.Name("inert-did-wake")
 let notificationCenter=NotificationCenter()
}
@MainActor final class Protection { var closed=0;func close() { closed += 1 } }
struct Startup { var inFlight=true }
@MainActor final class ActualProvider {
 enum Phase { case starting,connected,blocked }
 var generation=UUID(),phase=Phase.starting
 var initialPath=false,pathMonitor:NWPathMonitor?,powerObservers:[NSObjectProtocol]=[]
 var artiGate:OwnedBackendStartGate?=OwnedBackendStartGate()
 let transport=ObservedTransport()
 var firstFailure:TorCoordinatorFailure?,lastFailure:TorCoordinatorFailure?,firstQualificationFailure:RoutedQualificationFailure?
 var protection:Protection?=Protection(),preparation:Protection?=Protection()
 var startupOwnership=Startup(),watchdog:Task<Void,Never>?
 var deliveries=0,stopCalls=0
 func requireMeasurementOwner() throws {} // This fixture exclusively uses the original normal route.
 func stop() async { stopCalls += 1;fenceForStop() }
 func install()->NWPathMonitor { installInterruptions(expected:generation);return pathMonitor! }
 func closeExplicitly() { fenceForStop() }
 func observed(_ failure:TorCoordinatorFailure) { recordFailure(failure) }
 __METHODS__
}
@main struct Probe {
 @MainActor static func settle(_ owner:ActualProvider,delivery:Int) async throws {
  let until=ContinuousClock.now.advanced(by:.seconds(2))
  while owner.deliveries<delivery {
   if ContinuousClock.now>=until { throw NSError(domain:"controlled callback missing",code:1) }
   try await Task.sleep(for:.milliseconds(1))
  }
  for _ in 0..<4 { await Task.yield() }
 }
 @MainActor static func main() async throws {
  var checks:[String:Bool]=[:]
  if CommandLine.arguments.contains("--transport-exit-only") {
   let events:[(String,Bool?,TorCoordinatorFailure)]=[
    ("first-unavailable",false,.networkUnavailable),("later-satisfied",true,.networkPathChanged),
    ("sleep",nil,.systemSleep),("wake",nil,.systemWake)]
   let terminal:[(String,BackendProcessExit,TorCoordinatorFailure)]=[
    ("zero",.init(pid:123,code:0,signal:nil,childReaped:true),.processExited),
    ("nonzero",.init(pid:123,code:7,signal:nil,childReaped:true),.processExited),
    ("signal",.init(pid:123,code:nil,signal:15,childReaped:true),.processExited),
    ("wrong-pid",.init(pid:124,code:0,signal:nil,childReaped:true),.transportProtocolRejected),
    ("unconfirmed-reap",.init(pid:123,code:0,signal:nil,childReaped:false),.transportProtocolRejected)]
   for (event, available, interruption) in events {
    for (label, exit, reason) in terminal {
     let owner=ActualProvider(),monitor=owner.install()
     if available == true {monitor.deliver(true);try await settle(owner,delivery:1)}
     owner.transport.gate!.observedExit=exit
     if let available {monitor.deliver(available)}
     else {NSWorkspace.shared.notificationCenter.post(name:event == "sleep" ? NSWorkspace.willSleepNotification:NSWorkspace.didWakeNotification,object:nil)}
     checks["PTterminal-before-"+event+"-"+label] = owner.firstFailure == reason && owner.phase == .blocked && owner.protection!.closed == 1 && owner.preparation!.closed == 1
     for _ in 0..<4 {await Task.yield()}
     checks["PTcause-survives-cleanup-"+event+"-"+label] = owner.firstFailure == reason && owner.lastFailure == .cancelled && owner.stopCalls == 1
    }
    let first=ActualProvider(),monitor=first.install()
    if available == true {monitor.deliver(true);try await settle(first,delivery:1)}
    if let available {monitor.deliver(available)}
    else {NSWorkspace.shared.notificationCenter.post(name:event == "sleep" ? NSWorkspace.willSleepNotification:NSWorkspace.didWakeNotification,object:nil)}
    first.transport.gate!.observedExit=terminal[0].1
    monitor.deliver(false)
    checks["interruption-before-PT-preserves-first-"+event] = first.firstFailure == interruption
    let stale=ActualProvider(),staleMonitor=stale.install()
    stale.generation=UUID();stale.transport.gate!.observedExit=terminal[0].1
    if let available {staleMonitor.deliver(available)}
    else {NSWorkspace.shared.notificationCenter.post(name:event == "sleep" ? NSWorkspace.willSleepNotification:NSWorkspace.didWakeNotification,object:nil)}
    checks["old-callback-does-not-consume-new-PT-"+event] = stale.firstFailure == nil && stale.protection!.closed == 0
   }
   let cancelled=ActualProvider(),monitor=cancelled.install()
   cancelled.closeExplicitly();cancelled.transport.gate!.observedExit=terminal[0].1;monitor.deliver(false)
   checks["explicit-cancel-before-PT-stays-cancelled"] = cancelled.firstFailure == .cancelled && cancelled.stopCalls == 0
   for missingGate in [false,true] {
    let live=ActualProvider(),monitor=live.install()
    if missingGate {live.transport.gate=nil}
    monitor.deliver(true);try await settle(live,delivery:1)
    checks["live-PT-first-path-only-baseline-"+String(missingGate)] = live.firstFailure == nil
    monitor.deliver(true)
    checks["live-PT-later-path-still-fenced-"+String(missingGate)] = live.firstFailure == .networkPathChanged && live.protection!.closed == 1
   }
   let invalid=ObservedTransport();invalid.identity=PreparedBackendIdentity(pid:999);invalid.gate!.observedExit=terminal[0].1
   do {try invalid.requireNoObservedExit();checks["different-prepared-incarnation-is-not-real-exit"]=false}
   catch TorTransportFailure.protocolRejected {checks["different-prepared-incarnation-is-not-real-exit"]=true}
   let unknown=ObservedTransport();unknown.gate!.observedExit = .init(pid:123,code:0,signal:9,childReaped:true)
   do {try unknown.requireNoObservedExit();checks["conflicting-exit-form-is-not-real-exit"]=false}
   catch TorTransportFailure.protocolRejected {checks["conflicting-exit-form-is-not-real-exit"]=true}
   print(String(decoding:try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]),as:UTF8.self))
   exit(checks.values.allSatisfy{$0} ? 0:1)
  }
  let exits:[(String,BackendProcessExit)]=[
   ("artiExitNonzero",.init(pid:123,code:7,signal:nil,childReaped:true)),
   ("artiTerminatedBySignal",.init(pid:123,code:nil,signal:9,childReaped:true)),
   ("processExited",.init(pid:123,code:0,signal:nil,childReaped:true)),
   ("artiHealthUnconfirmed",.init(pid:124,code:0,signal:nil,childReaped:true))]
  if !CommandLine.arguments.contains("--power-exit-only") {
  for (reason,terminal) in exits {
   let owner=ActualProvider(),monitor=owner.install()
   monitor.deliver(true);try await settle(owner,delivery:1)
   owner.artiGate!.observedExit=terminal
   monitor.deliver(true);try await settle(owner,delivery:2)
   checks["observedExitBeforeLaterSatisfied-"+reason] = owner.firstFailure?.rawValue==reason && owner.phase == .blocked && owner.protection!.closed>0
   checks["asyncStopPreservesFirst-"+reason] = owner.stopCalls==1 && owner.firstFailure?.rawValue==reason && owner.lastFailure == .cancelled
  }
  let first=ActualProvider(),firstMonitor=first.install()
  first.artiGate!.observedExit=exits[0].1
  firstMonitor.deliver(false);try await settle(first,delivery:1)
  checks["knownExitBeforeFirstUnavailableIsNotNetworkFailure"] = first.firstFailure == .artiExitNonzero

  let pathFirst=ActualProvider(),pathMonitor=pathFirst.install()
  pathMonitor.deliver(false);try await settle(pathFirst,delivery:1)
  pathFirst.artiGate!.observedExit=exits[0].1
  pathMonitor.deliver(true);try await settle(pathFirst,delivery:2)
  checks["unavailableBeforeExitKeepsOriginalCause"] = pathFirst.firstFailure == .networkUnavailable && pathFirst.stopCalls==1

  let live=ActualProvider(),liveMonitor=live.install()
  liveMonitor.deliver(true);try await settle(live,delivery:1)
  checks["firstSatisfiedStillOnlyBaseline"] = live.firstFailure==nil && live.phase == .starting
  liveMonitor.deliver(true);try await settle(live,delivery:2)
  checks["everyLaterSatisfiedStillFences"] = live.firstFailure == .networkPathChanged && live.phase == .blocked

  let preparing=ActualProvider();preparing.artiGate=nil
  let preparingMonitor=preparing.install();preparingMonitor.deliver(false);try await settle(preparing,delivery:1)
  checks["noArtiGateStillFencesFirstUnavailable"] = preparing.firstFailure == .networkUnavailable

  for unavailable in [true, false] {
   let owner=ActualProvider(),monitor=owner.install()
   owner.phase = .connected
   let original=owner.generation
   monitor.deliver(true);try await settle(owner,delivery:1)
   monitor.deliver(!unavailable)
   let label=unavailable ? "disconnect" : "path-change"
   checks[label+"-main-delivery"] = monitor.usesMainQueue
   checks[label+"-fenced-before-callback-return"] = owner.phase == .blocked && owner.generation != original &&
       owner.firstFailure == (unavailable ? .networkUnavailable : .networkPathChanged) &&
       owner.protection!.closed == 1 && owner.preparation!.closed == 1
   try await settle(owner,delivery:2)
  }

  let cancelled=ActualProvider(),cancelledMonitor=cancelled.install()
  cancelled.closeExplicitly();cancelled.artiGate!.observedExit=exits[1].1
  cancelledMonitor.deliver(true);try await settle(cancelled,delivery:1)
  checks["explicitCancelBeforeLatePathRemainsCancel"] = cancelled.firstFailure == .cancelled && cancelled.stopCalls==0

  let stale=ActualProvider(),staleMonitor=stale.install()
  stale.generation=UUID();stale.artiGate!.observedExit=exits[0].1
  staleMonitor.deliver(true);try await settle(stale,delivery:1)
  checks["retiredGenerationCannotConsumeCurrentGateExit"] = stale.firstFailure==nil && stale.protection!.closed==0
  for (event, reason) in [(NSWorkspace.willSleepNotification, TorCoordinatorFailure.systemSleep),
                          (NSWorkspace.didWakeNotification, TorCoordinatorFailure.systemWake)] {
   for starting in [true, false] {
    let owner = ActualProvider()
    owner.phase = starting ? .starting : .connected
    _ = owner.install()
    let oldGeneration = owner.generation
    NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
    let label = reason.rawValue + (starting ? "-starting" : "-connected")
    checks[label + "-closed-on-return"] = owner.phase == .blocked && owner.generation != oldGeneration &&
        owner.firstFailure == reason && owner.protection!.closed == 1 && owner.preparation!.closed == 1
    NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
    checks[label + "-second-event-no-effect"] = owner.protection!.closed == 1 && owner.preparation!.closed == 1
    for _ in 0..<4 { await Task.yield() }
   }
  }
  }
  for (event, powerReason) in [(NSWorkspace.willSleepNotification, TorCoordinatorFailure.systemSleep),
                               (NSWorkspace.didWakeNotification, TorCoordinatorFailure.systemWake)] {
   for (exitReason, terminal) in exits {
    let owner = ActualProvider()
    _ = owner.install()
    owner.artiGate!.observedExit = terminal
    let original = owner.generation
    NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
    let label = powerReason.rawValue + "-" + exitReason
    checks["observedExitBeforePower-" + label] = owner.firstFailure?.rawValue == exitReason &&
        owner.phase == .blocked && owner.generation != original && owner.protection!.closed == 1 && owner.preparation!.closed == 1
    for _ in 0..<4 { await Task.yield() }
    checks["powerCleanupPreservesObservedFirst-" + label] = owner.stopCalls == 1 &&
        owner.firstFailure?.rawValue == exitReason && owner.lastFailure == .cancelled
   }
   let powerFirst = ActualProvider()
   _ = powerFirst.install()
   NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
   powerFirst.artiGate!.observedExit = exits[0].1
   NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
   checks["powerBeforeExitKeepsOriginalCause-" + powerReason.rawValue] = powerFirst.firstFailure == powerReason

   let cancelled = ActualProvider()
   _ = cancelled.install(); cancelled.closeExplicitly(); cancelled.artiGate!.observedExit = exits[0].1
   NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
   checks["explicitCancelBeforePowerKeepsOriginalCause-" + powerReason.rawValue] = cancelled.firstFailure == .cancelled && cancelled.stopCalls == 0

   let stale = ActualProvider()
   _ = stale.install(); stale.generation = UUID(); stale.artiGate!.observedExit = exits[0].1
   NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
   checks["stalePowerCannotConsumeNewGenerationExit-" + powerReason.rawValue] = stale.firstFailure == nil && stale.protection!.closed == 0

   let noGate = ActualProvider()
   noGate.artiGate = nil; _ = noGate.install()
   NSWorkspace.shared.notificationCenter.post(name: event, object: nil)
   checks["powerWithoutArtiStillFences-" + powerReason.rawValue] = noGate.firstFailure == powerReason && noGate.phase == .blocked
   for _ in 0..<4 { await Task.yield() }
  }
  print(String(decoding:try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]),as:UTF8.self))
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--provider-source',type=Path)
    parser.add_argument('--expect-red',action='store_true')
    parser.add_argument('--transport-exit-only',action='store_true',help='Only new PT observed-terminal/interruption ordering controls')
    parser.add_argument('--transport-source',type=Path)
    parser.add_argument('--power-exit-only',action='store_true',help='Only newly added power/observed-exit ordering controls')
    args=parser.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    source=args.provider_source or Path(__file__).resolve().parents[3]/'native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift'
    raw=source.read_bytes();text=raw.decode()
    transport_source=args.transport_source or source.with_name('TorExternalTransport.swift')
    transport_raw=transport_source.read_bytes();transport_text=transport_raw.decode()
    pt_method=segment(transport_text,'func requireNoObservedExit(') if 'func requireNoObservedExit(' in transport_text else 'func requireNoObservedExit() throws {}'
    markers=['private func installInterruptions(', 'private func requireArtiHealth(', 'private func fenceObservedStatusFailure(', 'private func fence(', 'private func recordFailure(', 'private func recordObservedFailure(', 'private func fenceForStop(']
    if 'private func receivePathUpdate(' in text:markers.append('private func receivePathUpdate(')
    if 'private func receivePowerUpdate(' in text:markers.append('private func receivePowerUpdate(')
    methods='\n'.join(segment(text,m) for m in markers)
    # Count actor entries, including stale-generation deliveries. Old input snapshots
    # had the generation guard inside the callback itself.
    if 'private func receivePathUpdate(' in methods:
        method_start=methods.index('private func receivePathUpdate(')
        body=methods.index('{', method_start)+1
        methods=methods[:body]+'\n        deliveries += 1\n'+methods[body:]
    else:
        original='Task { @MainActor [weak self] in\n'
        start=methods.index('monitor.pathUpdateHandler =')
        end=methods.index('monitor.start(', start)
        callback=methods[start:end]
        if callback.count(original)!=1:
            raise ValueError('historical SDK path callback extraction changed')
        methods=methods[:start]+callback.replace(original,original+'                self?.deliveries += 1\n')+methods[end:]
    generated=out/'ActualTorPathExit.swift';generated.write_text(FIXTURE.replace('__FAILURES__',segment(text,'enum TorCoordinatorFailure:')).replace('__METHODS__',methods).replace('__PT_OBSERVED_EXIT__',pt_method))
    binary=out/'probe'
    stages={'compile':run(['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-parse-as-library','-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(generated),'-o',str(binary)],out,'compile',30)}
    checks={}
    if stages['compile']['originalWait']==0:
        stages['probe']=run([str(binary)] + (['--transport-exit-only'] if args.transport_exit_only else ['--power-exit-only'] if args.power_exit_only else []),out,'probe',6)
        if (out/'probe.stdout').read_text().strip():checks=json.loads((out/'probe.stdout').read_text())
    clean=all(s['reaped'] and not s['timedOut'] for s in stages.values())
    drift=source.read_bytes()!=raw or transport_source.read_bytes()!=transport_raw
    if args.expect_red:
        first='PTterminal-before-first-unavailable-zero' if args.transport_exit_only else 'observedExitBeforePower-systemSleep-artiExitNonzero' if args.power_exit_only else 'observedExitBeforeLaterSatisfied-artiExitNonzero'
        passed=clean and not drift and 'probe' in stages and stages['probe']['originalWait']==1 and checks.get(first) is False
    else:passed=clean and not drift and len(checks)==(55 if args.transport_exit_only else 24 if args.power_exit_only else 51) and all(checks.values()) and all(s['originalWait']==0 for s in stages.values())
    result={'passed':passed,'outcome':'EXPECTED_RED' if args.expect_red and passed else 'PASS' if passed else 'FAIL','sourceSHA256':hashlib.sha256(raw).hexdigest(),'transportSHA256':hashlib.sha256(transport_raw).hexdigest(),'testSHA256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'stages':stages,'checks':checks,'sourceDrift':drift,'scope':'Actual Tor installInterruptions/path receiver/health/fence/recording bodies; injected callback delivery and observed terminal DATA; no real network or exit claimed','network':'NOT_RUN','backend':'NOT_STARTED','NWPathMonitor':'CONTROLLED_SUBSTITUTE','productionQualification':False}
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(out/'RESULT.json')
    if passed and not args.expect_red and not args.transport_exit_only and not args.power_exit_only:
        import sys
        extra=run([sys.executable,str(Path(__file__).resolve()),str(out/'pt-exit-order'),'--transport-exit-only'],out,'transport-exit-order',45)
        result['transportExitDelta']='pt-exit-order/RESULT.json'
        result['transportExitStage']=extra
        passed=extra['originalWait']==0 and extra['reaped'] and not extra['timedOut']
        result['passed']=passed;result['outcome']='PASS' if passed else 'FAIL'
        (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n')
        return 0 if passed else 1
    return 0 if passed else 1

if __name__=='__main__':raise SystemExit(main())
