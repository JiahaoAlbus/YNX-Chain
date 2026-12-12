#!/usr/bin/env python3
"""Actual Tor specification/environment -> actual helper validation, no vendor run.

Only extracted production declarations compile. The clock points below are DATA
for the helper's exact fixed deadline, not an OS/process/network timing claim.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time

from test_worker_ownership import segment


def run(argv, directory, stage, timeout, env):
    started = time.monotonic()
    with (directory / (stage + '.stdout')).open('xb') as out, (directory / (stage + '.stderr')).open('xb') as err:
        child = subprocess.Popen(argv, stdout=out, stderr=err, env=env)
        try:
            child.wait(timeout=timeout)
            timed_out = False
        except subprocess.TimeoutExpired:
            timed_out = True; child.kill(); child.wait(timeout=3)
    return dict(argv=argv, pid=child.pid, originalWait=child.returncode, reaped=child.poll() is not None,
                seconds=time.monotonic()-started, timedOut=timed_out)


def specification(provider):
    marker = 'gate.prepare(specification: .init('
    if provider.count(marker) != 1:
        raise ValueError('ambiguous real Arti specification')
    text = provider.split(marker, 1)[1].split('\n            try requireGeneration(expected)', 1)[0]
    if not text.endswith('))'):
        raise ValueError('real specification boundary changed')
    return 'BackendStartSpecification(' + text[:-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--baseline', type=Path, help='optional saved baseline repository root; default uses archived actual slices')
    parser.add_argument('--prepare-only', action='store_true', help='emit component inputs only; never report a test pass')
    args = parser.parse_args()
    output = args.output.resolve(); output.mkdir(mode=0o700, parents=True, exist_ok=False)
    browser = Path(__file__).resolve().parents[3]
    core_path = browser / 'native/Sources/YNXBrowserCore/OwnedBackendStartGate.swift'
    provider_path = browser / 'native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift'
    transport_path = browser / 'native/Sources/YNXBrowserNative/TorExternalTransport.swift'
    platform_path = browser / 'native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift'
    helper_path = browser / 'privacy-routing/leak-tests/platform-probe/macos-filter/BackendStartGate.m'
    inputs = [core_path, provider_path, transport_path, platform_path, helper_path, Path(__file__), Path(__file__).with_name('test_worker_ownership.py')]
    before = {p: p.read_bytes() for p in inputs}
    core, provider, transport, platform_source, helper = [before[p].decode() for p in inputs[:5]]
    legacy_path = Path(__file__).with_name('TorGateStartupLegacy.fixture.json')
    legacy_raw = legacy_path.read_bytes()
    if hashlib.sha256(legacy_raw).hexdigest() != '70a0707b35132608951dd5908921044f4f91fb28dc2d38e6b9d77501ecb331a3':
        raise ValueError('unreviewed original startup fixture')
    legacy = json.loads(legacy_raw)
    old_spec, old_environment = legacy['artiSpecification'], legacy['environmentMethod']
    if args.baseline:
        old_provider = (args.baseline / provider_path.relative_to(browser.parents[1])).read_text()
        old_transport = (args.baseline / transport_path.relative_to(browser.parents[1])).read_text()
        if specification(old_provider) != old_spec or segment(old_transport, '    static func environment(') != old_environment:
            raise ValueError('baseline slices do not match the archived actual source')
    declarations = '\n'.join(segment(core, m) for m in [
        'public enum BackendOutputStream:', 'public enum BackendOutputPolicy:',
        'public enum BackendSuspendedPreparationPolicy:', 'public struct BackendStartSpecification:',
        'public struct BackendStartGateFailure:'])
    env_method = segment(transport, '    static func environment(')
    old_env_method = old_environment.replace('static func environment(', 'static func oldEnvironment(', 1)
    bridge = segment(platform_source, '    struct BridgeConfiguration')
    config = segment(platform_source, '    static func configuration(')
    swift = r'''
import Foundation
import CoreFoundation
import CryptoKit
import Darwin
__DECLARATIONS__
enum TorPlatformError: Error { case invalidPort,invalidPin,binaryMismatch }
struct ArtiProcessAdapter {
 __BRIDGE__
 __CONFIG__
}
struct Pin { let executable:URL,binarySHA256:String }
struct Backend { let pin:Pin,directory:URL }
struct ActualProvider {
 static let artiRequirement="inert-test-code-requirement"
 static func newSpecification(backend:Backend,configURL:URL)->BackendStartSpecification { return __NEW_SPEC__ }
 static func oldSpecification(backend:Backend,configURL:URL)->BackendStartSpecification { return __OLD_SPEC__ }
}
struct ActualEnvironment { __ENV__
 __OLD_ENV__ }
@main struct Probe {
 static func main() throws {
  var checks:[String:Bool]=[:]
  let directory=URL(fileURLWithPath:"/private/tmp/ynx-inert-tor-owned-state")
  let backend=Backend(pin:Pin(executable:URL(fileURLWithPath:"/inert/arti"),binarySHA256:String(repeating:"a",count:64)),directory:directory)
  let configURL=directory.appendingPathComponent("protected-inert.toml")
  let current=ActualProvider.newSpecification(backend:backend,configURL:configURL)
  let old=ActualProvider.oldSpecification(backend:backend,configURL:configURL)
  let pt=ActualEnvironment.environment(directory:directory),oldPT=ActualEnvironment.oldEnvironment(directory:directory)
  checks["new-arti-has-no-HOME-override"] = current.environment == ["PATH":"/usr/bin:/bin"]
  checks["new-PT-explicit-state-EOF-and-no-HOME"] = Set(pt.keys)==["PATH","TOR_PT_STATE_LOCATION","TOR_PT_MANAGED_TRANSPORT_VER","TOR_PT_CLIENT_TRANSPORTS","TOR_PT_EXIT_ON_STDIN_CLOSE"] && pt["TOR_PT_STATE_LOCATION"]==directory.path && pt["TOR_PT_EXIT_ON_STDIN_CLOSE"]=="1"
  checks["old-real-two-specifications-override-HOME"] = old.environment["HOME"]==directory.path && oldPT["HOME"]==directory.path
  let fields=try current.suspendedPreparationFields(), oldFields=try old.suspendedPreparationFields()
  checks["only-new-Tor-Arti-selects-fixed-policy"] = fields["suspendedPreparationPolicy"] as? String == "torPeerHandshake" && oldFields.isEmpty
  let config=try ArtiProcessAdapter.configuration(port:19150,sessionDirectory:directory,deferBootstrap:false)
  checks["real-config-explicit-state-cache-and-no-default-DNS-RPC"] = config.contains("cache_dir = \"\(directory.appendingPathComponent("cache").path)\"") && config.contains("state_dir = \"\(directory.appendingPathComponent("state").path)\"") && config.contains("dns_listen = []") && config.contains("enable = false") && config.contains("watch_configuration = false")
  func ackRejected(_ value:[String:Any])->Bool {
   do { try current.requireSuspendedPreparationAcknowledgement(value);return false }catch{return true}
  }
  checks["new-policy-missing-ACK-rejected"] = ackRejected([:])
  checks["new-policy-default30-ACK-rejected"] = ackRejected(["suspendedPreparationPolicy":"torPeerHandshake","suspendedPreparationTimeoutSeconds":30])
  checks["new-policy-bool-ACK-rejected"] = ackRejected(["suspendedPreparationPolicy":"torPeerHandshake","suspendedPreparationTimeoutSeconds":true])
  checks["new-policy-exact60-ACK-accepted"] = !ackRejected(["suspendedPreparationPolicy":"torPeerHandshake","suspendedPreparationTimeoutSeconds":60])
  try old.requireSuspendedPreparationAcknowledgement([:])
  checks["default-policy-legacy-ACK-compatible"] = true
  var rejected=0
  for (args,keep,stream) in [(["nym"],false,BackendOutputStream.standardError), (current.arguments,true,.standardError), (current.arguments,false,.standardOutput)] {
   let other=BackendStartSpecification(executable:current.executable,executableSHA256:current.executableSHA256,codeRequirement:current.codeRequirement,arguments:args,environment:[:],keepStandardInputOpen:keep,output:stream,outputPolicy:.discardAfterBootstrap,suspendedPreparationPolicy:.torPeerHandshake)
   do {_ = try other.suspendedPreparationFields()}catch {rejected += 1}
  }
  checks["wrong-role-shape-input-or-stream-cannot-select-policy"] = rejected==3
  func manifest(_ value:BackendStartSpecification)throws->[String:Any] {
   var obj:[String:Any] = ["arguments":value.arguments,"environment":value.environment,"output":value.output.rawValue,"outputPolicy":value.outputPolicy.rawValue,"keepStandardInputOpen":value.keepStandardInputOpen,"outputCaptureLimit":value.outputCaptureLimit]
   obj.merge(try value.suspendedPreparationFields()){_,new in new};return obj
  }
  var doc:[String:Any] = ["checks":checks,"oldArtiEnvironment":old.environment,"newArtiEnvironment":current.environment,"oldPTEnvironment":oldPT,"newPTEnvironment":pt,"newArtiManifest":try manifest(current),"oldArtiManifest":try manifest(old)]
  doc["noNetworkOrVendorOrWindow"] = true
  print(String(decoding:try JSONSerialization.data(withJSONObject:doc,options:[.sortedKeys]),as:UTF8.self))
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''
    replacements = {'__DECLARATIONS__':declarations,'__BRIDGE__':bridge,'__CONFIG__':config,
                    '__NEW_SPEC__':specification(provider),'__OLD_SPEC__':old_spec,
                    '__ENV__':env_method,'__OLD_ENV__':old_env_method}
    for key,value in replacements.items(): swift=swift.replace(key,value)
    (output / 'ActualTorSpecification.swift').write_text(swift)
    # The actual environment rejection body is unchanged, apart from returning a
    # test Boolean instead of terminating the helper and omitting char** assembly.
    environment_loop=segment(helper,'for(NSString *key in environment)')
    guard=environment_loop.split('return 78;',1)[0].split('if(',1)[1]
    allowed='static BOOL allowed_environment(NSDictionary *environment){for(NSString *key in environment){if('+guard+'return NO;}return YES;}'
    objc='''#import <Foundation/Foundation.h>
#include <pwd.h>
#include <sys/stat.h>
#include <unistd.h>
'''+ '\n'.join(segment(helper,m) for m in ['static NSString *text(', 'static BOOL c_string(', 'static BOOL own_home(', 'static BOOL suspended_preparation_timeout('])+'\n'+allowed+r'''
int main(int argc,const char **argv){@autoreleasepool{
 if(argc!=2)return 64;
 NSDictionary *d=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:@(argv[1])] options:0 error:nil];
 NSMutableDictionary *checks=[NSMutableDictionary dictionary];
 checks[@"old-actual-PT-env-rejected-before-spawn"]=@(!allowed_environment(d[@"oldPTEnvironment"]));
 checks[@"old-actual-Arti-env-rejected-before-spawn"]=@(!allowed_environment(d[@"oldArtiEnvironment"]));
 checks[@"new-actual-PT-env-accepted"]=@(allowed_environment(d[@"newPTEnvironment"]));
 checks[@"new-actual-Arti-env-accepted"]=@(allowed_environment(d[@"newArtiEnvironment"]));
 double duration=0;
 BOOL okay=suspended_preparation_timeout(d[@"oldArtiManifest"],&duration);
 checks[@"all-default-callers-still30"]=@(okay&&duration==30.0);
 // The unchanged helper loop computes deadline=started+duration; no renewal.
 checks[@"old-pipeline-PT29-plus-two-graph5-overlaps-suspended-bound"]=@(29.0+5.0+5.0>duration);
 okay=suspended_preparation_timeout(d[@"newArtiManifest"],&duration);
 checks[@"new-Tor-Arti-bound-is60"]=@(okay&&duration==60.0);
 checks[@"bounded-PT-plus-graph-and-discard-fits-new-policy"]=@(30.0+5.0+5.0+5.0<duration);
 checks[@"new-Tor-suspension-still-hard-expires"]=@(61.0>duration);
 NSMutableDictionary *bad=[d[@"newArtiManifest"]mutableCopy];bad[@"suspendedPreparationPolicy"]=@600;
 checks[@"numeric-extension-refused"]=@(!suspended_preparation_timeout(bad,&duration));
 bad=[d[@"newArtiManifest"]mutableCopy];bad[@"suspendedPreparationPolicy"]=@"unbounded";
 checks[@"unknown-policy-refused"]=@(!suspended_preparation_timeout(bad,&duration));
 bad=[d[@"newArtiManifest"]mutableCopy];bad[@"arguments"]=@[@"proxy"];
 checks[@"wrong-args-refused"]=@(!suspended_preparation_timeout(bad,&duration));
 bad=[d[@"newArtiManifest"]mutableCopy];bad[@"keepStandardInputOpen"]=@YES;
 checks[@"interactive-stdin-refused"]=@(!suspended_preparation_timeout(bad,&duration));
 bad=[d[@"newArtiManifest"]mutableCopy];bad[@"outputPolicy"]=@"boundedCapture";
 checks[@"other-output-policy-refused"]=@(!suspended_preparation_timeout(bad,&duration));
 BOOL passed=YES;for(NSNumber *value in checks.allValues)if(!value.boolValue)passed=NO;
 NSData *out=[NSJSONSerialization dataWithJSONObject:checks options:NSJSONWritingSortedKeys error:nil];fwrite(out.bytes,1,out.length,stdout);fputc('\n',stdout);return passed?0:1;
}}
'''
    (output / 'ActualHelperValidation.m').write_text(objc)
    if args.prepare_only:
        report = dict(status='PREPARED_INPUTS_ONLY', compilerOrProbeRun=False,
                      archivedBaselineFixtureSHA256=hashlib.sha256(legacy_raw).hexdigest(),
                      generated={name: hashlib.sha256((output/name).read_bytes()).hexdigest()
                                 for name in ['ActualTorSpecification.swift', 'ActualHelperValidation.m']})
        (output/'RESULT.json').write_text(json.dumps(report, indent=2)+'\n')
        print(json.dumps(report)); return 0
    # A short task-owned TMPDIR avoids Darwin's deep TMPDIR loader issue. HOME
    # remains inherited and is never replaced by this test harness.
    with tempfile.TemporaryDirectory(prefix='ynx-tor-gate-',dir='/private/tmp') as temp:
        env=dict(os.environ);env['TMPDIR']=temp
        stages={}
        steps=[('compile-spec',['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-parse-as-library','-module-cache-path',str(output/'module-cache'),str(output/'ActualTorSpecification.swift'),'-o',str(output/'spec')],35),
               ('spec',[str(output/'spec')],5),
               ('compile-helper-validation',['/usr/bin/xcrun','clang','-fobjc-arc','-framework','Foundation',str(output/'ActualHelperValidation.m'),'-o',str(output/'helper-validation')],20),
               ('helper-validation',[str(output/'helper-validation'),str(output/'spec.stdout')],5)]
        for stage,argv,limit in steps:
            stages[stage]=run(argv,output,stage,limit,env)
            if stages[stage]['originalWait']!=0: break
    drift=[str(p) for p,raw in before.items() if p.read_bytes()!=raw]
    passed=len(stages)==4 and all(s['originalWait']==0 and s['reaped'] for s in stages.values()) and not drift
    controls={}
    for stage in ['spec','helper-validation']:
        if stage in stages and stages[stage]['originalWait']==0:
            doc=json.loads((output/(stage+'.stdout')).read_bytes());controls[stage]=doc.get('checks',doc)
    record=dict(status='PASS' if passed else 'FAIL',controls=controls,stages=stages,sourceDrift=drift,
                sourcePins={str(p.relative_to(browser)):hashlib.sha256(raw).hexdigest() for p,raw in before.items() if p.is_relative_to(browser)},
                archivedBaselineFixtureSHA256=hashlib.sha256(legacy_raw).hexdigest(),
                actualHelperPreSpawnValidation='EXTRACTED_ACTUAL_CALLEES',realHelperOrBackend='NOT_RUN',
                kernelSuspendTimer='NOT_RUN_DATA_TIMELINE_ONLY',NEOrQualification='NOT_GRANTED',network='NOT_RUN')
    (output/'RESULT.json').write_text(json.dumps(record,indent=2)+'\n')
    print(json.dumps({'status':record['status'],'checks':sum(len(x) for x in controls.values()),'stages':{k:v['originalWait']for k,v in stages.items()}}))
    return 0 if passed else 1


if __name__=='__main__': raise SystemExit(main())
