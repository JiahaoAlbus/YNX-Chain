"""Real harmless owned children; no vendor provenance, network, profile or normal authority."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
GLUE=HERE.parents[2]/'qa-glue'
ENTRY=HERE/'run-directory-once.py'
if str(GLUE) not in sys.path:sys.path.insert(0,str(GLUE))
ROOT=None
OBSERVED=[]


def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    result=importlib.util.module_from_spec(spec);sys.modules[name]=result;spec.loader.exec_module(result);return result


class Clock:
    def __init__(self):self.offset=0
    def time(self):return time.time()+self.offset
    def monotonic(self):return time.monotonic()+self.offset
    def monotonic_ns(self):return time.monotonic_ns()+int(self.offset*10**9)


class ConsumerControls(unittest.TestCase):
    def exercise(self,mode):
        target=load('consumer_'+mode.replace('-','_'),ENTRY)
        original=target.module(target.GUARD)
        decoder=target.module(target.GLUE/'qa_capability_directory_capture.py')
        body=target.module(target.GLUE/'qa_directory_body_failure.py')
        clock=Clock();target.time=clock
        case=Path(tempfile.mkdtemp(prefix=mode+'.',dir=ROOT));os.chmod(case,0o700);target.WORK=case
        artifact=case/'harmless-child';target.ARTIFACT=artifact
        key='11111111111111111111111111111111'
        value={'schema':'YNX_NYM_DIRECTORY_V1','basic':{'metadata':{'absolute_epoch_id':1},'nodes':{'pagination':{'total':1,'size':1,'page':0},'data':[{'node_id':1,'ed25519_identity_pubkey':key,'ip_addresses':['9.9.9.9'],'supported_roles':{'entry':True,'exit_nr':True},'entry':{'hostname':'fixture.invalid','ws_port':80,'wss_port':443}}]}},'described':{'pagination':{'total':1,'size':1,'page':0},'data':[{'node_id':1,'description':{'host_information':{'hostname':'fixture.invalid','ip_address':['9.9.9.9'],'keys':{'ed25519':key}},'mixnet_websockets':{'ws_port':80,'wss_port':443},'network_requester':{'uses_exit_policy':True,'address':key+'.'+key+'@'+key}}}]},'epoch':{'total_elapsed_epochs':1}}
        program="#!/usr/bin/python3\nimport sys,json,hashlib,time\nvalue="+repr(value)+"\nraw=json.dumps(value,separators=(',',':')).encode()\n"
        if mode=='stale-epoch':
            report={'schema':'YNX_NYM_QA_EPOCH_DIAGNOSTIC_V1','NoProductionAuthority':True,'diagnosticOnly':True,'runID':'not-a-permit','reason':'epoch_remaining_not_above_300s','legacyError':'qa-directory-stale-epoch','sourceHash':'3958eb64c35bbb69a8fbad0754554d1d4a2dcfd634f1c170b17eaab8e16d243c','metadataSourceHash':'6571bfabcefe7d274bc02e01a993d4656cd8d8c534f7693d748450b87cbafcce','basicAbsoluteEpochID':2,'totalElapsedEpochs':2,'epochLengthSeconds':3600,'epochLengthNanos':0,'currentEpochStartUTC':'2026-11-21T10:00:00Z','epochEndUTC':'2026-11-21T11:00:00Z','nowUTC':'2026-11-21T11:00:00Z','nowUnixMilliseconds':'1795258800000','remainingMilliseconds':'0','minimumRemainingSeconds':300,'refreshedAtUTC':'2026-11-21T11:00:00Z','metadataAgeMilliseconds':'0'}
            program+="sys.stdout.write('An error occurred: qa-directory-stale-epoch\\n');sys.stderr.write('YNX_NYM_QA_EPOCH_DIAGNOSTIC_V1 '+"+repr(json.dumps(report))+"+'\\n');sys.stdout.flush();sys.stderr.flush();time.sleep(.08);sys.exit(1)\n"
        elif mode=='observer-error':
            program+="sys.stdout.write('An error occurred: qa-directory-body-idle\\n');sys.stdout.flush();time.sleep(.08);sys.exit(1)\n"
        else:
            program+="sys.stdout.buffer.write(raw+b'\\n');sys.stdout.flush();sys.stderr.write('YNX_NYM_QA_CAPABILITY_CANDIDATES_V2 '+json.dumps(dict(schema='YNX_NYM_QA_CAPABILITY_CANDIDATES_V2',runID=sys.argv[-1],payloadSHA256=hashlib.sha256(raw).hexdigest(),entryNodeIDs=[1],exitNodeIDs=[1]))+'\\n');sys.stderr.flush();time.sleep(.08)\n"
        artifact.write_text(program);artifact.chmod(0o500)
        class Custodian(original.Build):
            def cleanup(self):
                result=super().cleanup()
                if mode=='cancel-cleanup':os.kill(os.getpid(),signal.SIGTERM)
                if mode=='expire-cleanup':clock.offset=125
                if mode=='outcome-error':self.child_outcome_recording_failure={'type':'OSError','message':'fixture-outcome-observation'}
                return result
        g=types.SimpleNamespace(Build=Custodian,CallerCancelled=original.CallerCancelled,GIB=original.GIB,utc=original.utc)
        target.capacity=lambda unused:dict(utc=original.utc(),memoryFreePercent=50,homeFreeBytes=5*1024**3,WDFreeBytes=100*1024**3)
        # Capacity injection is for this tiny harmless component, not a live
        # vendor gate; production defaults and actual system clocks never change.
        parsed=decoder.parse_directory_output
        def parse(*args):
            result=parsed(*args)
            if mode=='expire-parse':clock.offset=125
            if mode=='cancel-parse':os.kill(os.getpid(),signal.SIGTERM)
            return result
        local_decoder=types.SimpleNamespace(parse_directory_output=parse,require_terminal_capture=decoder.require_terminal_capture)
        def optional(*args,**kwargs):
            if mode=='observer-error':raise OSError('untrusted diagnostic detail must not escape')
            return None
        observer=target.directory_observer() if mode=='stale-epoch' else types.SimpleNamespace(public_body_failure=body.public_body_failure,public_recovery=optional)
        network=types.SimpleNamespace(network_fingerprint=lambda:dict(fingerprintSHA256='fixture-network',components={'fixture':{'exit':0}}))
        scope=case/'scope.json';stamp=int(time.time());sha=target.sha(artifact)
        target.save(scope,dict(schema='P05_NYM_BODY_DIAGNOSTIC_SCOPE_V1',runnerSHA256=target.sha(ENTRY),buildReceiptSHA256='0'*64,binarySHA256=sha,notBefore=stamp-1,latestStart=stamp+60,purpose='fresh-empty-profile-directory-body-only'))
        previous={sig:signal.getsignal(sig) for sig in (signal.SIGINT,signal.SIGTERM)}
        try:
            code=target.fetch(g,local_decoder,observer,network,'0'*64,sha,'1'*64,scope,target.sha(scope))
        finally:
            for sig,handler in previous.items():signal.signal(sig,handler)
        if mode=='stale-epoch':
            observation=observer.persist(case,target.sha,target.save)
            self.assertIsNotNone(observation)
            fields=json.loads(observation.read_text())['publicEpoch'];self.assertEqual(fields['reason'],'epoch_remaining_not_above_300s')
        receipt=case/'once-fresh-directory/receipt.json';value=json.loads(receipt.read_text())
        self.assertEqual(value['remainingOwned'],[]);self.assertIsNone(value['cleanupFailure'])
        self.assertTrue(value['FDClosed']);self.assertEqual(value['capturedEOF'],['stderr','stdout'])
        self.assertTrue(value['processes'][0]['reaped']);self.assertTrue(value['freshQAProfileRemainsEmpty'])
        OBSERVED.append(dict(mode=mode,originalChild=value['processes'][0],returned=code,receipt=str(receipt),sha256=target.sha(receipt)))
        return code,value

    def test_normal_main_binds_recovery_observer(self):
        target=load('main_wiring',ENTRY)
        def observe(*args):
            self.assertTrue(callable(getattr(args[2],'public_recovery',None)),'normal main did not bind recovery observation')
            return 0
        with patch.object(sys,'argv',[str(ENTRY),'--execute','--build-receipt-sha256','0'*64,'--binary-sha256','1'*64,'--scope-sha256','2'*64]),patch.object(target,'verified_build',return_value='3'*64),patch.object(target,'fetch',side_effect=observe):
            self.assertEqual(target.main(),0)

    def test_isolated_actual_cli_help_imports_its_pinned_dependencies(self):
        with subprocess.Popen(['/usr/bin/python3','-I','-B',str(ENTRY),'--help'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True) as child:
            stdout,stderr=child.communicate(timeout=3)
            OBSERVED.append(dict(mode='help-import',pid=child.pid,exit=child.returncode,reaped=True))
            self.assertEqual(child.returncode,0,stderr.decode());self.assertIn(b'--scope-sha256',stdout)

    def test_complete_current_capture_can_finish(self):
        code,value=self.exercise('complete');self.assertEqual(code,0);self.assertIsNone(value['firstFailure']);self.assertIsNotNone(value['completedDirectory'])

    def test_decode_expiry_rejects_success(self):
        code,value=self.exercise('expire-parse');self.assertEqual(code,1);self.assertIn('capture-expired',value['firstFailure']['cause']);self.assertIsNone(value['completedDirectory'])

    def test_decode_cancellation_rejects_success(self):
        code,value=self.exercise('cancel-parse');self.assertEqual(code,1);self.assertEqual(value['firstFailure']['cause'],'caller-cancelled');self.assertIsNone(value['completedDirectory'])

    def test_cleanup_expiry_rejects_success(self):
        code,value=self.exercise('expire-cleanup');self.assertEqual(code,1);self.assertIn('capture-expired',value['firstFailure']['cause']);self.assertIsNone(value['completedDirectory'])

    def test_cleanup_cancellation_rejects_success(self):
        code,value=self.exercise('cancel-cleanup');self.assertEqual(code,1);self.assertEqual(value['firstFailure']['cause'],'caller-cancelled');self.assertIsNone(value['completedDirectory'])

    def test_unconfirmed_outcome_never_reports_complete(self):
        code,value=self.exercise('outcome-error');self.assertEqual(code,1);self.assertIsNotNone(value['firstFailure']);self.assertIsNone(value['completedDirectory'])

    def test_actual_epoch_diagnostic_does_not_become_directory_success(self):
        code,value=self.exercise('stale-epoch');self.assertEqual(code,1);self.assertEqual(value['firstFailure']['cause'],'directory-original-exit:1');self.assertEqual(value['fixedErrorLabels'],['qa-directory-stale-epoch']);self.assertIsNone(value['completedDirectory'])

    def test_optional_diagnostic_keeps_original_nonzero(self):
        code,value=self.exercise('observer-error');self.assertEqual(code,1);self.assertEqual(value['firstFailure']['cause'],'directory-original-exit:1');self.assertIsNone(value['completedDirectory']);self.assertIn('OSError',[x['type'] for x in value['diagnosticErrors']])

if __name__=='__main__':
    cli=argparse.ArgumentParser();cli.add_argument('--out',type=Path,required=True);options=cli.parse_args();ROOT=options.out;ROOT.mkdir(mode=0o700)
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(ConsumerControls))
    with (ROOT/'CONTROL_RESULT.json').open('x') as f:json.dump(dict(sourceSHA256=hashlib.sha256(ENTRY.read_bytes()).hexdigest(),tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),actualChildren=OBSERVED,publicNetworkRequests=0,vendorBuilt=False,NoProductionAuthority=True),f,indent=2);f.write('\n')
    raise SystemExit(not result.wasSuccessful())
