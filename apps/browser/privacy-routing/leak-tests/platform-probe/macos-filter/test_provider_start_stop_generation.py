#!/usr/bin/env python3
"""Actual start/stop bodies with an injected delayed apply callback; no NE/network."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def declaration(source, marker):
    start = source.index(marker)
    pos = source.index('{', start)
    depth = 1
    end = pos + 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}')
        end += 1
    return source[start:end]


FIXTURE = r'''
import Foundation
import Darwin
enum FilterFailure: Error { case rejected(String) }
enum FilterBuild { static var configured=true; static let service="inert" }
enum Network {
 enum NWEndpoint {
  struct Host { init(_ value:String) {} }; enum Port { case any }
  case hostPort(host:Host,port:Port)
 }
}
struct NENetworkRule {
 enum ProtocolValue { case any }; enum Direction { case any }
 init(remoteNetworkEndpoint:Network.NWEndpoint,remotePrefix:Int,localNetworkEndpoint:Network.NWEndpoint?,localPrefix:Int,protocol:ProtocolValue,direction:Direction) {}
}
enum FilterAction { case filterData }
struct NEFilterRule { init(networkRule:NENetworkRule,action:FilterAction) {} }
struct NEFilterSettings { init(rules:[NEFilterRule],defaultAction:FilterAction) {} }
enum NEProviderStopReason { case userInitiated }
class Base {
 var pending:[(Error?)->Void]=[]
 func apply(_ settings:NEFilterSettings,completionHandler:@escaping(Error?)->Void) { pending.append(completionHandler) }
 func startFilter(completionHandler:@escaping(Error?)->Void) {}
 func stopFilter(with reason:NEProviderStopReason,completionHandler:@escaping()->Void) {}
 func sleep(completionHandler:@escaping()->Void) {}
 func wake() {}
}
final class NSXPCConnection {}
final class NSXPCListener {
 static var created=0
 weak var delegate:AnyObject?
 var resumed=false,invalidated=false
 init(machServiceName:String) { Self.created += 1 }
 func resume() { resumed=true }
 func invalidate() { invalidated=true }
}
final class Timer {
 static var created=0
 var cancelled=false
 init() { Self.created += 1 }
 func schedule(deadline:DispatchTime,repeating:DispatchTimeInterval) {}
 func setEventHandler(handler:@escaping()->Void) {}
 func resume() {}
 func cancel() { cancelled=true }
}
enum DispatchSource { static func makeTimerSource(queue:DispatchQueue)->Timer { Timer() } }
struct Capture { mutating func closeAll() {} }
final class Context { var graphAuthorityValid=true }
final class ActualProvider: Base {
 let lock=NSRecursiveLock()
 var listener:NSXPCListener?,watchdog:Timer?
 var normalProofFilterActive=false,canaryFilterActive=false
 var canaries:[Int:Int]=[:],contexts=[1:Context()]
 var normalCaptureLedger=Capture(),normalCaptureSessions=Capture()
 __FIELDS__
 func invalidateNormalProofs(disable:Bool = false) { if disable { normalProofFilterActive=false } }
 func blockEveryBrowser() { for c in contexts.values { c.graphAuthorityValid=false } }
 func invalidateCanaryObservation() { canaryFilterActive=false }
 func block(_ c:Context,all:Bool) {}
 func checkLiveness() {}
 __METHODS__
 func admits(_ listener:NSXPCListener,_ connection:NSXPCConnection)->Bool {
 __ADMISSION__
 return true
 }
}
@main struct Probe {
 static func main() {
  var checks:[String:Bool]=[:]
  let stopped=ActualProvider();var oldReplies:[Bool]=[];var stopReplies=0
  stopped.startFilter { oldReplies.append($0 != nil) }
  stopped.stopFilter(with:.userInitiated) { stopReplies += 1 }
  let creationsBefore=NSXPCListener.created,timersBefore=Timer.created
  stopped.pending[0](nil)
  checks["stopThenLateApplyCompletesOwnRequestWithFailure"] = oldReplies == [true] && stopReplies==1
  checks["lateApplyCannotCreateListenerOrTimer"] = NSXPCListener.created==creationsBefore && Timer.created==timersBefore && stopped.listener==nil && stopped.watchdog==nil
  checks["lateApplyCannotRestoreProofs"] = !stopped.normalProofFilterActive && !stopped.canaryFilterActive

  let replacement=ActualProvider();var first:[Bool]=[],second:[Bool]=[]
  replacement.startFilter { first.append($0 != nil) }
  replacement.stopFilter(with:.userInitiated) {}
  replacement.startFilter { second.append($0 == nil) }
  replacement.pending[1](nil)
  let currentListener=replacement.listener,currentTimer=replacement.watchdog
  let activeCreates=NSXPCListener.created
  replacement.pending[0](nil)
  checks["oldCompletionDoesNotCompleteNewStart"] = first == [true] && second == [true]
  checks["oldCompletionDoesNotReplaceNewListenerOrTimer"] = replacement.listener === currentListener && replacement.watchdog === currentTimer && NSXPCListener.created==activeCreates
  checks["currentListenerStillAdmitted"] = currentListener.map { replacement.admits($0,NSXPCConnection()) } == true
  let foreign=NSXPCListener(machServiceName:"inert-other")
  checks["retiredOrForeignListenerCannotAdmit"] = !replacement.admits(foreign,NSXPCConnection())
  replacement.stopFilter(with:.userInitiated) {}
  checks["stopClosesCurrentServicesAndAdmission"] = currentListener?.invalidated==true && currentTimer?.cancelled==true && replacement.listener==nil && replacement.watchdog==nil && !replacement.admits(currentListener!,NSXPCConnection())
  checks["stopRetiresGraphAuthority"] = replacement.contexts.values.allSatisfy{!$0.graphAuthorityValid}

  let power=ActualProvider()
  power.startFilter { _ in };power.pending[0](nil)
  let firstEpoch=power.currentControlEpoch!
  checks["currentPreparationCanEnroll"] = power.canEnroll(callerEpoch:firstEpoch,preparationEpoch:firstEpoch)
  var slept=false
  power.sleep { slept=true }
  checks["sleepFencesPendingEnrollment"] = slept && !power.canEnroll(callerEpoch:firstEpoch,preparationEpoch:firstEpoch) && !power.admits(power.listener!,NSXPCConnection())
  power.wake()
  let awakeEpoch=power.currentControlEpoch!
  checks["wakeRequiresNewCallerAndPreparation"] = awakeEpoch != firstEpoch && !power.canEnroll(callerEpoch:firstEpoch,preparationEpoch:awakeEpoch) && !power.canEnroll(callerEpoch:awakeEpoch,preparationEpoch:firstEpoch) && power.canEnroll(callerEpoch:awakeEpoch,preparationEpoch:awakeEpoch)
  power.stopFilter(with:.userInitiated) {}
  checks["stoppedFilterRejectsPriorEpoch"] = !power.canEnroll(callerEpoch:awakeEpoch,preparationEpoch:awakeEpoch)
  power.startFilter { _ in }
  power.sleep {}
  power.pending[1](nil)
  checks["settingsCompletingDuringSleepCannotAdmit"] = power.currentControlEpoch == nil && !power.admits(power.listener!,NSXPCConnection())
  power.wake()
  let restarted=power.currentControlEpoch!
  checks["restartedFilterRequiresNewPreparation"] = restarted != awakeEpoch && !power.canEnroll(callerEpoch:restarted,preparationEpoch:awakeEpoch) && power.canEnroll(callerEpoch:restarted,preparationEpoch:restarted)

  let failed=ActualProvider();var failureReplies=0
  failed.startFilter { if $0 != nil { failureReplies += 1 } }
  failed.pending[0](FilterFailure.rejected("injected settings failure"))
  checks["currentSettingsErrorDoesNotPublishServices"] = failureReplies==1 && failed.listener==nil && !failed.normalProofFilterActive
  FilterBuild.configured=false
  let unconfigured=ActualProvider();var rejected=0
  unconfigured.startFilter { if $0 != nil { rejected += 1 } }
  checks["unconfiguredStillRejectsBeforeApply"] = rejected==1 && unconfigured.pending.isEmpty
  let data=try! JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys])
  print(String(decoding:data,as:UTF8.self))
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True,type=Path)
    parser.add_argument('--provider-source',type=Path,default=HERE/'Provider.swift')
    parser.add_argument('--expect-red',action='store_true')
    args=parser.parse_args();out=args.output
    if not out.is_absolute() or out.exists():parser.error('Fresh absolute output required')
    out.mkdir(mode=0o700);(out/'tmp').mkdir(mode=0o700)
    source=args.provider_source.read_bytes();text=source.decode()
    methods='\n'.join(declaration(text,m) for m in ['override func startFilter(', 'override func stopFilter('])
    fields='\n'.join(line for line in text.splitlines() if any('private var '+name+' =' in line for name in ('lifecycleGeneration','acceptsControlConnections','controlEpoch','systemSleeping'))).replace('private var','var')
    fixture = FIXTURE
    if 'private var currentControlEpoch:' in text:
        fields += '\n' + declaration(text, 'private var currentControlEpoch:').replace('private var','var')
        methods += '\n' + declaration(text, 'private func canEnroll(').replace('private func','func')
        methods += '\n' + '\n'.join(declaration(text, marker) for marker in ('override func sleep(', 'override func wake(', 'private func retirePowerInterval('))
        enrollment = declaration(text, 'func enroll(_ data: Data, caller:')
        if not ('guard canEnroll(callerEpoch: caller.controlEpoch, preparationEpoch: c.controlEpoch)' in enrollment
                and 'guard caller.controlEpoch == currentControlEpoch' in declaration(text, 'func preEnroll(_ data:')):
            parser.error('Current-epoch checks missing from enrollment')
    else:
        # The historical start/stop red control predates the power epoch.
        start = FIXTURE.index('  let power=ActualProvider()')
        end = FIXTURE.index('  let failed=ActualProvider()', start)
        if not args.expect_red:
            parser.error('Provider control epoch missing')
        fixture = fixture[:start] + fixture[end:]
    listener=declaration(text,'func listener(_ listener: NSXPCListener, shouldAcceptNewConnection')
    admission=listener[listener.index('{')+1:listener.index('guard FilterBuild.configured')]
    swift=out/'ActualProviderLifecycle.swift';swift.write_text(fixture.replace('__FIELDS__',fields).replace('__METHODS__',methods).replace('__ADMISSION__',admission))
    result={'schema':'P05_PROVIDER_START_STOP_GENERATION_V1','sourceSHA256':hashlib.sha256(source).hexdigest(),'testSHA256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'stages':[],
      'injectedBoundaries':['delayed apply callback delivery','inert XPC listener/timer creation','controlled signing configuration','inert context graph'],
      'actualProductionMethods':['startFilter','stopFilter','listener admission prefix'] + (['sleep','wake','retirePowerInterval','canEnroll','currentControlEpoch'] if fixture == FIXTURE else []),'NEOrSocketOrSigningOrInstallation':'NOT_RUN','qualification':False}
    aliasdir=Path(tempfile.mkdtemp(prefix='p05-ne-life-',dir='/private/tmp'));alias=aliasdir/'out';alias.symlink_to(out)
    def run(label,argv,limit):
        row={'label':label,'argv':argv};result['stages'].append(row)
        with (out/(label+'.stdout')).open('xb') as stdout,(out/(label+'.stderr')).open('xb') as stderr:
            p=subprocess.Popen(argv,stdout=stdout,stderr=stderr,start_new_session=True,env=dict(os.environ,TMPDIR=str(alias/'tmp')));row['pid']=p.pid
            try:p.wait(timeout=limit)
            except subprocess.TimeoutExpired:
                row['timedOut']=True;os.killpg(p.pid,signal.SIGKILL);p.wait(timeout=5)
            row.update(originalWait=p.returncode,reaped=True)
        return p.returncode
    try:
        binary=alias/'probe'
        code=run('compile',['/usr/bin/xcrun','swiftc','-j','1','-swift-version','5','-D','YNX_PRIVACY_ACCEPTANCE','-parse-as-library','-target',platform.machine()+'-apple-macosx15.0','-module-cache-path',str(alias/'module-cache'),str(alias/swift.name),'-o',str(binary)],30)
        if code:raise RuntimeError('compile failed')
        code=run('probe',[str(binary)],5)
        checks=json.loads((out/'probe.stdout').read_text());result['checks']=checks
        result['sourceDrift']=args.provider_source.read_bytes()!=source
        result['passed']=not result['sourceDrift'] and ((code==1 and not checks['stopThenLateApplyCompletesOwnRequestWithFailure'] and not checks['oldCompletionDoesNotReplaceNewListenerOrTimer']) if args.expect_red else (code==0 and len(checks)==17 and all(checks.values())))
        result['outcome']='EXPECTED_RED' if args.expect_red and result['passed'] else 'PASS' if result['passed'] else 'FAIL'
    except Exception as e:result.update(passed=False,firstCause=str(e))
    finally:
        (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');alias.unlink();aliasdir.rmdir()
    print(out/'RESULT.json');return 0 if result['passed'] else 1

if __name__=='__main__':raise SystemExit(main())
