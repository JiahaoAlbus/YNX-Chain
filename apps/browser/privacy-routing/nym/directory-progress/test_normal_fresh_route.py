#!/usr/bin/python3
"""New normal adapter DATA/real owned-pipe controls; no vendor or public network."""
import copy
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import threading
import time
import types
import unittest

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('normal_route_under_test',HERE/'normal_fresh_route.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


def encode(value):
    alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    number=int.from_bytes(value,'big');text=''
    while number:number,rem=divmod(number,58);text=alphabet[rem]+text
    return '1'*(len(value)-len(value.lstrip(b'\0')))+text


def fixture():
    keys=[encode(bytes([x])*32) for x in range(1,7)]
    def node(nid,key,entry,exit,score):
        return dict(node_id=nid,ed25519_identity_pubkey=key,ip_addresses=['8.8.8.8'],performance=str(score),
                    role='Inactive',supported_roles={'entry':entry,'exit_nr':exit},
                    entry=dict(hostname='gateway.example.com',wss_port=443) if entry else None)
    nodes=[node(1,keys[0],True,False,.9),node(2,keys[1],False,True,.8)]
    details=[]
    for row in nodes:
        details.append(dict(node_id=row['node_id'],description=dict(
            host_information=dict(keys={'ed25519':row['ed25519_identity_pubkey']},ip_address=['8.8.8.8'],hostname='gateway.example.com'),
            mixnet_websockets={'wss_port':443},
            network_requester=dict(address=keys[2]+'.'+keys[3]+'@'+row['ed25519_identity_pubkey'],uses_exit_policy=True))))
    return dict(basic={'nodes':{'data':nodes}},described={'data':details},epoch={}),keys


def fixture_key_bytes(value):
    # Pure DATA fixture decoder; production always uses original R2 identity_bytes.
    alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';number=0
    for char in value:number=number*58+alphabet.index(char)
    raw=b'\0'*(len(value)-len(value.lstrip('1')))+(number.to_bytes((number.bit_length()+7)//8,'big') if number else b'')
    if len(raw)!=32:raise ValueError('fixture-key-size')
    return raw


def require_owned_sources(test):
    if not all(path.is_file() for path,_ in m.DEPENDENCIES.values()):
        test.skipTest('Original exact WD R2/custodian inputs NOT_SUPPLIED; real owned-process group not run')


class DataControls(unittest.TestCase):
    def choose(self,value):
        return m.choose(value,types.SimpleNamespace(epoch=7,epoch_end_utc=dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=30)),fixture_key_bytes)
    def test_normal_full_snapshot_without_sideband_selects_capability(self):
        value,_=fixture();before=copy.deepcopy(value);result=self.choose(value)
        self.assertEqual((result['entryID'],result['requesterID']),(1,2));self.assertEqual(value,before)
        self.assertNotIn('typedCandidates',value)
    def test_bad_highest_hostname_skips_only_candidate(self):
        value,keys=fixture();extra=copy.deepcopy(value['basic']['nodes']['data'][0]);extra.update(node_id=3,ed25519_identity_pubkey=keys[4])
        desc=copy.deepcopy(value['described']['data'][0]);desc['node_id']=3;desc['description']['host_information']['keys']['ed25519']=keys[4]
        value['basic']['nodes']['data'][0]['entry']['hostname']='bad_host'
        value['basic']['nodes']['data'].append(extra);value['described']['data'].append(desc)
        self.assertEqual(self.choose(value)['entryID'],3)
    def test_zero_eligible_and_known_conflicts_reject(self):
        for mutate in [lambda v:v['basic']['nodes']['data'][0]['entry'].update(wss_port=None),
                       lambda v:v['described']['data'][0]['description']['host_information'].update(ip_address=['8.8.4.4']),
                       lambda v:v['basic']['nodes']['data'].append(copy.deepcopy(v['basic']['nodes']['data'][0])),
                       lambda v:v['described']['data'][1]['description']['network_requester'].update(address='bad',uses_exit_policy=True)]:
            value,_=fixture();mutate(value)
            with self.subTest(mutation=mutate):
                with self.assertRaises(Exception):self.choose(value)
    def test_cross_key_ID_and_empty_IP_still_reject(self):
        for mutation in ('cross','empty'):
            value,_=fixture()
            if mutation=='cross':value['described']['data'][0]['node_id']=99
            else:value['basic']['nodes']['data'][0]['ip_addresses']=[]
            with self.assertRaises(ValueError):self.choose(value)
    def test_floor_denies_before_child_or_scope_consumption(self):
        with self.assertRaisesRegex(ValueError,'fresh-resource-floor'):
            m.require_start(dict(homeFreeBytes=2415919103,WDFreeBytes=100*m.GIB,memoryFreePercent=90))
    def test_owned_body_FIFO_rejects_without_writer_or_block(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get('NYM_NORMAL_TEST_ROOT',tempfile.gettempdir())) as root:
            path=Path(root)/'body';os.mkfifo(path,0o600);started=time.monotonic()
            with self.assertRaisesRegex(ValueError,'HTTPS-owned-body-boundary'):m.read_body(path)
            self.assertLess(time.monotonic()-started,.5)


class OwnedPipeControls(unittest.TestCase):
    def test_actual_success_failure_and_cancel_join_original_children(self):
        require_owned_sources(self)
        # Only harmless Python children. No fake signed backend/authority or vendor.
        for mode in ('success','exit7','cancel'):
            deps=m.load_dependencies();r2=deps['normal_r2'];glue=deps['owned_lifecycle'];guard=deps['normal_guard']
            glue.RUNTIME_SHA=m.BINARY_SHA
            make=glue.configure(r2,guard,types.SimpleNamespace(facts=lambda:dict(homeFreeBytes=3*m.GIB,WDFreeBytes=100*m.GIB,memoryFreePercent=90)),m.BINARY)
            with tempfile.TemporaryDirectory(dir=os.environ.get('NYM_NORMAL_TEST_ROOT',tempfile.gettempdir())) as root:
                exp=make(types.SimpleNamespace(out=Path(root)/'case',port=63781,budget_seconds=5))
                # Tiny controlled work deadline here only; production 95/110/360 unchanged.
                exp.end=time.monotonic()+3
                program={'success':'print("{\\"ok\\":true}")','exit7':'raise SystemExit(7)',
                         'cancel':'import time;time.sleep(2)'}[mode]
                timer=threading.Timer(.15,lambda:setattr(exp,'stopRequested',True)) if mode=='cancel' else None
                if timer:timer.start()
                try:
                    if mode=='success':self.assertEqual(json.loads(exp.run('owned-control',[sys.executable,'-IB','-c',program],seconds=1)),{'ok':True})
                    else:
                        with self.assertRaises(r2.Failed):exp.run('owned-control',[sys.executable,'-IB','-c',program],seconds=1)
                finally:
                    if timer:timer.cancel();timer.join()
                    for child in exp.children:
                        if child.stopped is None:exp.stop_child(child)
                    exp.log.close()
                self.assertEqual(len(exp.children),1)
                child=exp.children[0]
                self.assertTrue(child.cleanup_confirmed);self.assertTrue(all(child.eof));self.assertTrue(all(child.closed))
                self.assertIsNotNone(child.process.returncode)
                self.assertTrue(all(not t.is_alive() for t in child.threads));self.assertEqual(child.custodian.owned(),[])
                if mode=='exit7':self.assertEqual(child.process.returncode,7)


class NormalCallerControls(unittest.TestCase):
    def test_normal_capture_caller_consumes_original_dual_pipe_child(self):
        require_owned_sources(self)
        deps=m.load_dependencies();r2=deps['normal_r2'];glue=deps['owned_lifecycle'];guard=deps['normal_guard']
        glue.RUNTIME_SHA=m.BINARY_SHA
        make=glue.configure(r2,guard,types.SimpleNamespace(facts=lambda:dict(homeFreeBytes=3*m.GIB,WDFreeBytes=100*m.GIB,memoryFreePercent=90)),m.BINARY)
        now=dt.datetime.now(dt.timezone.utc);start=now-dt.timedelta(minutes=10)
        page=lambda rows:dict(data=rows,pagination=dict(page=0,size=len(rows),total=len(rows)))
        value=dict(schema='YNX_NYM_DIRECTORY_V1',basic=dict(nodes=page([{'node_id':1}]),metadata=dict(
            status=None,absolute_epoch_id=7,rotation_id=2,refreshed_at=now.strftime('%Y-%m-%d %H:%M:%S.%f +00:00:00'))),
            described=page([{'node_id':1}]),epoch=dict(total_elapsed_epochs=7,epoch_length=dict(secs=3600,nanos=0),
                current_epoch_start=start.strftime('%Y-%m-%dT%H:%M:%SZ')))
        payload=json.dumps(value)+'\n'
        with tempfile.TemporaryDirectory(dir=os.environ.get('NYM_NORMAL_TEST_ROOT',tempfile.gettempdir())) as root:
            exp=make(types.SimpleNamespace(out=Path(root)/'case',port=63781,budget_seconds=5));exp.end=time.monotonic()+3
            def controlled_policy(label):
                exp.policy_expiries[label]=int(time.time())+110
                return [sys.executable,'-IB','-c','import sys;sys.stdout.write('+repr(payload)+')']
            exp.policy=controlled_policy
            try:
                parsed,summary,epoch_deadline,capture_deadline=m.capture_directory(exp,deps['normal_capture'])
                self.assertEqual(parsed,value);self.assertEqual(summary.epoch,7)
                self.assertEqual(summary.payload_sha256,hashlib.sha256(payload[:-1].encode()).hexdigest())
                self.assertGreater(epoch_deadline,time.monotonic_ns());self.assertGreater(capture_deadline,time.monotonic_ns())
                child=exp.children[-1];self.assertEqual(child.process.returncode,0)
                self.assertTrue(child.cleanup_confirmed and all(child.eof) and all(child.closed))
            finally:
                for child in exp.children:
                    if child.stopped is None:exp.stop_child(child)
                exp.log.close()
    def test_expired_scope_and_changed_target_reject_without_child_or_claim(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get('NYM_NORMAL_TEST_ROOT',tempfile.gettempdir())) as root:
            for mode in ('expired','changed-target'):
                out=Path(root)/('case-'+mode)
                scope=m.scope_data(out,int(time.time())-(901 if mode=='expired' else 0))
                if mode=='changed-target':scope['target']='https://example.com/'
                f=Path(root)/(mode+'.json');raw=json.dumps(scope).encode();f.write_bytes(raw);f.chmod(0o600)
                with self.assertRaises(ValueError):m.checked_scope(f,hashlib.sha256(raw).hexdigest())
                self.assertFalse(out.exists());self.assertFalse(out.with_name(out.name+'.claim.json').exists())


if __name__=='__main__':unittest.main(verbosity=2)
