#!/usr/bin/env python3
"""Signed Tor source-cohort wiring DATA controls and optional real ad-hoc refusal.

No successful signature verifier is faked. Generated source tests are explicitly
DATA-only and do not call the staging success path or confer supply admission.
"""
import argparse
import copy
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys


def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result


def rejects(action):
    try: action()
    except (ValueError,TypeError,KeyError): return True
    return False


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--original-supply',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    tor=Path(__file__).resolve().parents[1];browser=tor.parents[1]
    contract=module('tor_build_contract_test',tor/'build_contract.py')
    stage=module('tor_stage_test',tor/'signed_supply_stage.py')
    checks={};steps=[]
    original=contract.original_contract();raw=contract.CONTRACT.read_bytes()
    checks['defaultV1ContractByteIdentical']=raw==contract.ORIGINAL.read_bytes() and contract.read_contract(raw)==original
    checks['V1PinsAndCDHashesPreserved']=(contract.resource_pins(original)['arti']==contract.ORIGINAL_ARTI
        and contract.requirement(original,'lyrebird')=='cdhash H"'+contract.ORIGINAL_PT_CDHASH+'"')
    data=copy.deepcopy(original)
    data.update(schema='ynx-bundled-tor-signed-v2',artiSHA256='a'*64,lyrebirdSHA256='b'*64,
        preSignArtiSHA256=contract.ORIGINAL_ARTI,preSignLyrebirdSHA256=contract.ORIGINAL_PT,
        signingTeamIdentifier='DATA000001',artiIdentifier='fixture.arti',lyrebirdIdentifier='fixture.lyrebird',
        artiCDHash='a'*40,lyrebirdCDHash='b'*40,artiProjectionSHA256='c'*64,lyrebirdProjectionSHA256='d'*64,
        noticeCoverageSHA256='3db980f61049d07d6128418eba7b3c3f61e8ac79fbfc91c49023937bfacb4ded')
    signedraw=contract.encoded(data)
    checks['closedSignedShapeParsedAsData']=contract.read_contract(signedraw)==data
    for field,value in [('artiVersion','3.0.0'),('lyrebirdVersion','0.10.0'),('artiSourceArchiveSHA256','e'*64),
        ('artiCargoLockSHA256','e'*64),('lyrebirdBundleArchiveSHA256','e'*64),('publicBridgesSHA256','e'*64),
        ('preSignArtiSHA256','e'*64),('noticeCoverageSHA256','e'*64),('artiCDHash','z'*40),('unknownAuthority',True)]:
        changed=copy.deepcopy(data);changed[field]=value
        checks['rejectChanged_'+field]=rejects(lambda:contract.read_contract(contract.encoded(changed)))
    checks['duplicateFieldRejected']=rejects(lambda:contract.read_contract(signedraw[:-2]+b',"artiVersion":"2.7.0"}\n'))
    checks['signedJSONWithoutMatchingSwiftRefused']=rejects(lambda:contract.check_source_set(signedraw))
    overlay=out/'DATA-ONLY-source-overlay'
    generated=contract.export_sources(overlay,signedraw)
    # Place only unchanged support sources next to the generated paths so the
    # actual source-contract loader runs at the same relative repo locations.
    support=['privacy-routing/tor/build_contract.py','privacy-routing/tor/tests/bundled-tor-manifest-v1.json',
        'privacy-routing/tor/license_supply.py','scripts/privacy_backend_supply.py','scripts/nym_build_pins.py']
    for relative in support:
        target=overlay/relative;target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(browser/relative,target)
    exported=module('tor_exported_contract_test',overlay/'privacy-routing/tor/build_contract.py')
    exported.check_source_set(signedraw)
    checks['generatedFullSourceOverlayClosesSourceContract']=True
    swift=(overlay/'native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift').read_text()
    checks['compiledIdentityContainsTeamIdentifierAndExactCDHash']=all(s in swift for s in
        ['DATA000001','fixture.arti','fixture.lyrebird',data['artiCDHash'],data['lyrebirdCDHash'],'.100.6.1.13'])
    sys.path.insert(0,str(overlay/'scripts'))
    try:
        supplier=module('tor_exported_supplier_test',overlay/'scripts/privacy_backend_supply.py')
        _,selected,value=supplier._tor_build_contract()
        checks['actualPackagerTorBranchConsumesExportedContract']=selected==signedraw and value==data
    finally: sys.path.pop(0)
    # Nym-only imports on a copy with NO Tor files must remain legal.
    isolated=out/'nym-only-import/scripts';isolated.mkdir(parents=True)
    for name in ['privacy_backend_supply.py','nym_build_pins.py']:shutil.copyfile(browser/'scripts'/name,isolated/name)
    child=subprocess.Popen([sys.executable,'-B','-c','import privacy_backend_supply; print("NYM_IMPORT_NO_TOR_FILES")'],cwd=isolated,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    stdout,stderr=child.communicate(timeout=10)
    (out/'nym-import.stdout').write_bytes(stdout);(out/'nym-import.stderr').write_bytes(stderr)
    steps.append(dict(stage='nym-import',pid=child.pid,originalWait=child.returncode,reaped=True))
    checks['standaloneNymImportHasNoTorDependency']=child.returncode==0 and b'NYM_IMPORT_NO_TOR_FILES' in stdout
    # New distribution semantics: actual signature verification precedes metadata.
    metadata='Identifier=fixture.arti\nTeamIdentifier=DATA000001\nCDHash='+'a'*40+'\nCodeDirectory v=20500 flags=0x10000(runtime)\nTimestamp=Nov 21, 2026\n'
    checks['metadataWrongTeamRejected']=rejects(lambda:stage.signature_metadata(metadata,'OTHER00001','fixture.arti'))
    checks['metadataNoTimestampRejected']=rejects(lambda:stage.signature_metadata(metadata.replace('Timestamp=Nov 21, 2026\n',''),'DATA000001','fixture.arti'))
    checks['metadataNoRuntimeRejected']=rejects(lambda:stage.signature_metadata(metadata.replace('(runtime)','(adhoc)'),'DATA000001','fixture.arti'))
    checks['metadataDuplicateIdentityRejected']=rejects(lambda:stage.signature_metadata(metadata+'TeamIdentifier=DATA000001\n','DATA000001','fixture.arti'))
    checks['oldSharedReaderStillPinned']=stage.reader().digest((tor/'signed_supply_intake.py').read_bytes())==stage.READER_SHA256
    if args.original_supply:
        expectation={'reviewedTeamIdentifier':'DATA000001','executables':{n:{'identifier':'fixture.'+n,'signedSHA256':contract.ORIGINAL_ARTI if n=='arti' else contract.ORIGINAL_PT} for n in ('arti','lyrebird')}}
        expected=out/'expectations.json';expected.write_bytes(contract.encoded(expectation));expected.chmod(0o600)
        target=out/'actual-adhoc-refusal'
        argv=[sys.executable,'-B',str(tor/'signed_supply_stage.py'),'--original-supply',str(args.original_supply),
            '--signed-pair',str(args.original_supply),'--expectations',str(expected),'--output',str(target)]
        child=subprocess.Popen(argv,stdout=subprocess.PIPE,stderr=subprocess.PIPE);stdout,stderr=child.communicate(timeout=40)
        (out/'actual-stage.stdout').write_bytes(stdout);(out/'actual-stage.stderr').write_bytes(stderr)
        steps.append(dict(stage='actual-adhoc-refusal',argv=argv,pid=child.pid,originalWait=child.returncode,reaped=True))
        result=json.loads((target/'RESULT.json').read_bytes())
        checks['actualAdhocRefusedBeforeResourcesOrSourcePublication']=child.returncode==2 and result['firstCause']=='tor-developer-id-signature-rejected' and not (target/'candidate').exists()
        checks['actualSignatureRefusalHasOriginalWaitReceipt']=(target/'evidence/arti/0.json').is_file() and json.loads((target/'evidence/arti/0.json').read_bytes())['originalWait']!=0
    record=dict(passed=all(checks.values()),checks=checks,stages=steps,sourceSHA256={str(p.relative_to(browser)):stage.reader().digest(p.read_bytes()) for p in
        [tor/'build_contract.py',tor/'signed_supply_stage.py',tor/'license_supply.py',browser/'scripts/privacy_backend_supply.py',Path(__file__)]},
        generatorOutput=generated,sourceOverlay='DATA_ONLY_NOT_VERIFIED_SIGNED_SUPPLY',signedStageSuccess='NOT_RUN_NO_REAL_RETURN',
        runtimeExecuted=False,signing=False,network=False)
    (out/'RESULT.json').write_bytes(contract.encoded(record));print(json.dumps(checks,sort_keys=True));return 0 if record['passed'] else 1


if __name__=='__main__':raise SystemExit(main())
