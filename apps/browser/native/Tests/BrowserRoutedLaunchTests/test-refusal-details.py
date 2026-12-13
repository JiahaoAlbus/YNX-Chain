#!/usr/bin/env python3
"""Actual routed-window refusal details preserve first failure and actionable stages.

Only public refusal DATA and the copied production UI formatting block are used;
no app/window, qualification, backend, user settings or network is opened.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import time


def declaration(s, marker):
    assert s.count(marker)==1, marker
    start=s.index(marker);end=s.index('{',start)+1;depth=1
    while depth:
        depth+=(s[end]=='{')-(s[end]=='}');end+=1
    return s[start:end]


def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('output',type=Path);args=ap.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    native=Path(__file__).resolve().parents[2];window=native/'Sources/YNXBrowserNative/PrivacyRouteWindow.swift';core=native/'Sources/YNXBrowserCore/RoutedProductionQualification.swift'
    wr,cr=window.read_bytes(),core.read_bytes();source=wr.decode();start=declaration(source,'private func startProtectedAttempt(')
    block=declaration(start,'if protection == nil {')
    marker='private static func qualificationMessage('
    helper=declaration(source,marker) if marker in source else ''
    summary=start[start.index('            let outcome = self.backendFailureDetail()'):start.index('            reason.stringValue = summary')]
    actual='''import Foundation
@MainActor enum RouteApprovalInventory { static var missingPackageInputs:[String]=[] }
'''+declaration(cr.decode(),'public enum RoutedQualificationFailure:')+'''
@MainActor final class ActualPresentation {
 struct Session { let qualificationFailure:RoutedQualificationFailure? }
 var session:Session?
 var backendFailureDetail:()->String?={ nil }
 func visibleSummary(_ failure:RoutedQualificationFailure?,incompletePackage:Bool,detail:String,outcome:String?=nil)->String {
  session=Session(qualificationFailure:failure);backendFailureDetail={ outcome }
'''+summary+'''
  return summary
 }
 static func describe(_ original:String,missing:[String],hasProtection:Bool=false)->String {
  RouteApprovalInventory.missingPackageInputs=missing
  let protection:Bool?=hasProtection ? true:nil
  var protectionDetail=original
'''+block+'''
  return protectionDetail
 }
'''+helper+'''
 static func summary(_ value:RoutedQualificationFailure)->String {'''+('qualificationMessage(value)' if helper else '"NOT_IMPLEMENTED"')+'''}
}
@main enum Probe {
 @MainActor static func main()throws {
  var checks:[String:Bool]=[:]
  let presentation=ActualPresentation()
  checks["visible-signing-before-generic-package"]=presentation.visibleSummary(.signingNotConfigured,incompletePackage:true,detail:"all missing") == ActualPresentation.summary(.signingNotConfigured)
  checks["visible-issuer-before-generic-package"]=presentation.visibleSummary(.qualificationIssuerNotSupplied,incompletePackage:true,detail:"all missing") == ActualPresentation.summary(.qualificationIssuerNotSupplied)
  checks["visible-expiry-before-stale-detail"]=presentation.visibleSummary(.expired,incompletePackage:false,detail:"old install detail") == ActualPresentation.summary(.expired)
  checks["actual-backend-first-cause-not-overwritten"]=presentation.visibleSummary(.revoked,incompletePackage:true,detail:"old detail",outcome:"actual backend terminal") == "actual backend terminal"
  let original="first-failure: identity or approval refusal"
  let missing=["Team signing","approval peer","provider binding"]
  let detail=ActualPresentation.describe(original,missing:missing)
  checks["first-refusal-retained-before-missing-inventory"]=detail.hasPrefix(original)
  checks["all-package-prerequisites-still-listed"]=missing.allSatisfy{detail.contains($0)}
  checks["no-missing-input-retains-original"]=ActualPresentation.describe(original,missing:[]).hasPrefix(original)
  checks["no-false-missing-for-owned-protection"]=ActualPresentation.describe(original,missing:missing,hasProtection:true)==original
  let noTeam=ActualPresentation.summary(.signingNotConfigured),issuer=ActualPresentation.summary(.qualificationIssuerNotSupplied)
  let revoked=ActualPresentation.summary(.revoked),expired=ActualPresentation.summary(.expired),closed=ActualPresentation.summary(.closed)
  checks["signing-and-issuer-have-distinct-next-steps"]=noTeam != issuer && noTeam.contains("Apple") && issuer.contains("批准服务")
  checks["runtime-expiry-not-install-failure"]=expired != noTeam && expired.contains("到期") && expired.contains("重新连接")
  checks["revocation-is-blocked-not-a-network-success"]=revoked.contains("阻断") && !revoked.contains("已连接")
  checks["closed-owner-needs-original-retirement"]=closed.contains("退出") && closed.contains("重新连接")
  for value in [RoutedQualificationFailure.wrongMode,.invalidSignature,.helperNotBound,.installationChanged] {
   let message=ActualPresentation.summary(value)
   checks["identity-refusal-has-install-action-"+value.rawValue]=message != "NOT_IMPLEMENTED" && !message.contains("检查网络") && !message.contains("已连接")
  }
  print(String(data:try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]),encoding:.utf8)!)
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''
    swift=out/'ActualRefusalPresentation.swift';swift.write_text(actual);(out/window.name).write_bytes(wr);(out/core.name).write_bytes(cr)
    sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True).strip();binary=out/'probe';rows=[]
    for name,argv,budget in [('compile',['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'cache'),str(swift),'-o',str(binary)],30),('actual',[str(binary)],5)]:
        started=time.monotonic()
        with (out/(name+'.stdout')).open('wb') as stdout,(out/(name+'.stderr')).open('wb') as stderr:
            child=subprocess.Popen(argv,stdout=stdout,stderr=stderr,env={**os.environ,'TMPDIR':'/tmp'})
            try:code=child.wait(timeout=budget);timedout=False
            except subprocess.TimeoutExpired:child.kill();code=child.wait(timeout=3);timedout=True
        rows.append(dict(stage=name,argv=argv,pid=child.pid,originalWait=code,reaped=True,timedOut=timedout,seconds=time.monotonic()-started))
        if code or timedout:break
    checks=json.loads((out/'actual.stdout').read_text()) if (out/'actual.stdout').exists() and (out/'actual.stdout').stat().st_size else {}
    drift=window.read_bytes()!=wr or core.read_bytes()!=cr
    passed=len(rows)==2 and checks and all(checks.values()) and not drift and all(r['originalWait']==0 and not r['timedOut'] for r in rows)
    result=dict(status='PASS' if passed else 'FAIL',checks=checks,stages=rows,inputs={str(window):hashlib.sha256(wr).hexdigest(),str(core):hashlib.sha256(cr).hexdigest()},sourceDrift=drift,scope='Actual production missing-input block and qualification presentation, public error/inventory DATA only; no permission or process/window/network action.')
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2));raise SystemExit(not passed)
if __name__=='__main__':main()
