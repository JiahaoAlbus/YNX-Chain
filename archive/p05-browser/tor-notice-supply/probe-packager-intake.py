#!/usr/bin/env python3
"""Actual unmodified packager CLI, stopped after supply intake and before App effects."""
from pathlib import Path
import datetime,hashlib,json,os,runpy,sys
ROOT=Path(__file__).resolve().parent
BROWSER=ROOT/'consumer-source/apps/browser'
P05=ROOT.parent.parent
BUILD=P05/'browser-integrated-build47-20261206.vLRcOQNj'
PACKAGER=BROWSER/'scripts/package-macos-native.py'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
meta=json.loads((ROOT/'MATERIALIZATION.json').read_text())
for name,pin in json.loads((ROOT/'CONSUMER-SOURCE-INPUTS.json').read_text()).items():assert sha(ROOT/'consumer-source'/name)==pin,name
assert PACKAGER.read_bytes()==(BUILD/'source/apps/browser/scripts/package-macos-native.py').read_bytes()
argv=[str(PACKAGER),'--binary',str(BUILD/'normal-build/inputs/YNXBrowserNative'),'--output',str(ROOT/'never-created.app'),'--tor-supply',str(ROOT/'Tor'),'--spawn-gate-helper',str(BUILD/'normal-build/inputs/YNXBackendStartGate')]
assert sha(Path(argv[2]))=='49ca7fdef368b6349bcbea10cb91f0a16e3b29229842ded514a8f598f6b7f59d'
assert sha(Path(argv[-1]))=='a511bdd6d2a4b06cde1f45e1a1a506118dd4ad6d79fd81ed4d003a9ed7f7c653'
class IntakeObservedStop(Exception):pass
captured={}
def stop_only_observer(frame,event,arg):
 if event=='line' and frame.f_code.co_filename==str(PACKAGER) and frame.f_code.co_name=='package' and 'supplies'in frame.f_locals:
  assert set(frame.f_locals['supplies'])=={'tor'}
  captured['files']=frame.f_locals['supplies']['tor'];captured['stage']=frame.f_globals['stage_supply'];captured['read']=frame.f_globals['read_supply'];captured['line']=frame.f_lineno
  raise IntakeObservedStop()
 return stop_only_observer
sys.path.insert(0,str(BROWSER/'scripts'));sys.argv=argv
try:
 sys.settrace(stop_only_observer)
 runpy.run_path(str(PACKAGER),run_name='__main__')
 raise AssertionError('packager did not hit the stop-only observer')
except IntakeObservedStop:pass
finally:sys.settrace(None)
assert not(ROOT/'never-created.app').exists()
files=captured['files'];assert {n:x[2]for n,x in files.items()}==meta['candidateFilesSHA256']
stage=ROOT/'resource-stage'
report=captured['stage']('tor',files,stage)
resource=stage/'Contents/Resources/PrivacyBackends/Tor';readback=captured['read']('tor',resource)
assert {n:x[2]for n,x in readback.items()}==meta['candidateFilesSHA256']
coverage=report['licenseCoverage'];assert coverage['coverageSHA256']==meta['candidateCoverageSHA256'] and coverage['rootArtiLicense']=='BYTES_PRESENT' and coverage['dependenciesWithNoticeBytes']==431 and len(coverage['unknownDependencies'])==0 and coverage['noticeCoverageComplete'] is True
assert report['runtimeActivated'] is False and report['productionIsolationAdmitted'] is False
for name in ['arti','lyrebird']:
 assert (ROOT/'Tor'/name).stat().st_mode&0o777==(resource/name).stat().st_mode&0o777==0o755
for n,pin in meta['priorFilesSHA256'].items():assert sha(Path(meta['prior'])/n)==pin
assert not(stage/'Contents/Info.plist').exists() and not(stage/'Contents/MacOS').exists()
# Same manifest and vendor byte pins continue to match the exact frozen Swift loader.
contract=json.loads((ROOT/'Tor/manifest.json').read_text());native=BROWSER/'native/Sources/YNXBrowserNative/BundledTorBackend.swift';text=native.read_text()
for key in ['artiSHA256','lyrebirdSHA256','publicBridgesSHA256']:
 if key=='publicBridgesSHA256':assert 'static let bridgesSHA256 = '+json.dumps(contract[key]) in text
 else:assert 'static let '+key+' = '+json.dumps(contract[key]) in text
assert native.read_bytes()==(BUILD/'source/apps/browser/native/Sources/YNXBrowserNative/BundledTorBackend.swift').read_bytes()
assert (ROOT/'Tor/manifest.json').read_bytes()==(ROOT/'consumer-source/apps/browser/privacy-routing/tor/tests/bundled-tor-build-contract.json').read_bytes()
result={'status':'ACTUAL_PACKAGER_SUPPLY_PHASE_AND_RESOURCE_STAGE_PASS','atUTC':datetime.datetime.now(datetime.timezone.utc).isoformat(),'pid':os.getpid(),'packagerCLIArgv':argv,'packagerSHA256':sha(PACKAGER),'stopOnlyObserver':'Stopped actual unmodified __main__ CLI at first package line after actual supplies assignment; no verifier return or policy changed','stoppedAtPackageLine':captured['line'],'validatedResourceFiles':len(files),'stagedResourceFiles':len(readback),'licenseCoverage':coverage,'manifestUnchangedSHA256':sha(ROOT/'Tor/manifest.json'),'swiftLoaderSourceUnchanged':True,'swiftLoaderRuntimeExecuted':False,'applicationCreated':False,'wholeApplicationPackagingCompleted':False,'signingPerformed':False,'vendorExecuted':False,'network':'NOT_RUN','originalSupplyRecheckedUnchanged':True,'productionIsolationAdmitted':False}
(ROOT/'PACKAGER-INTAKE-RESULT.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');print(json.dumps(result,ensure_ascii=False,indent=2))
