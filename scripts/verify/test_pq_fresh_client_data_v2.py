#!/usr/bin/env python3
import copy
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import pq_fresh_client_data_v2 as c
import pq_fresh_client_same_run as core
import test_pq_fresh_client_same_run as old


def raw(value):return (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()

def put(path,data):
    path.write_bytes(data);path.chmod(0o600)

def prepare(root, *, identify=False):
    run,jobs,artifact,binding,archive=old.fixture()
    binding_raw=raw(binding);evidence=root/'evidence';evidence.mkdir(mode=0o700)
    endpoints=c.endpoints(binding)
    items=[('run',raw(run)),('jobs',raw(jobs)),('artifact',raw(artifact)),('archive',archive)]
    if identify:
        prior=copy.deepcopy(jobs);prior['jobs'][0]['status']='in_progress';prior['jobs'][0]['runner_name']='synthetic-runner';prior['jobs'][0]['steps'][1].update(status='in_progress',conclusion=None);items.insert(0,('jobs',raw(prior)))
    for number,(role,body) in enumerate(items):
        d=evidence/f'github-read-{number}';d.mkdir(mode=0o700)
        streams={'stdout':body,'stderr':b''}
        result={'version':'YNX-GITHUB-ORIGINAL-READ/v1','endpoint':endpoints[role],'cause':None,'exitCode':0,'deadlineExceeded':False,'cleanupDebt':[],
                'files':{k:{**core.pin(v),'redacted':False,'observedBytes':len(v),'truncated':False} for k,v in streams.items()}}
        for name,data in [('stdout.bin',body),('stderr.bin',b''),('result.json',raw(result))]:put(d/name,data)
    client=root/'client';client.mkdir(mode=0o700)
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for name in core.MEMBERS:put(client/name,z.read(name))
        info=z.read('go-build-info.txt')
    return binding_raw,evidence,client,b'/inspection/original-client: go1.26.11\n'+info.partition(b'\n')[2]


class Controls(unittest.TestCase):
    def test_seal_inspect_original_three_bytes_and_pins(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
            with patch.object(core.subprocess,'check_output',return_value=info) as go:
                sealed=c.seal(binding,evidence,client,str(root/'capsule'),str(root))
                result=c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'verified'))
            self.assertEqual(go.call_count,2);self.assertFalse(result['authorityGranted']);self.assertFalse(result['runtimeExecuted']);self.assertFalse(result['nodeStarted']);self.assertEqual(result['originalRunStatus'],'captured-in-progress');self.assertEqual(result['normalRunCompletion'],'NOT_SUPPLIED')
            # The legacy no-FD path retains its prior success-cleanup contract.
            self.assertNotIn('inspectionRetention',result)
            self.assertEqual(list(root.glob('ynx-client-inspect-*')),[])
            for name in core.MEMBERS:self.assertEqual((root/'verified'/name).read_bytes(),(client/name).read_bytes())
            self.assertEqual(len(list((root/'capsule').iterdir())),15)

            # The normal inspect path borrows the caller's held scratch and
            # verified-output parent. Both roles may legitimately refer to
            # the same directory; inspect must not close the caller's FD.
            fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:
                retained=[]
                def observe_original_client(child_fd):
                    retained.append((child_fd,os.fstat(child_fd)))
                    self.assertTrue(stat.S_ISDIR(retained[-1][1].st_mode))
                    self.assertEqual(os.stat('SOURCE.json',dir_fd=child_fd,follow_symlinks=False).st_size,
                                     (client/'SOURCE.json').stat().st_size)
                with patch.object(core.subprocess,'check_output',return_value=info) as held_go:
                    held=c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'held-verified'),
                                   scratch_parent_fd=fd,verified_parent_fd=fd,_retain_verified=observe_original_client)
                self.assertEqual(held_go.call_count,1);self.assertEqual(held['manifestSHA256'],sealed['manifestSHA256'])
                retention=held['inspectionRetention']
                self.assertEqual(set(retention),{'version','directory','file','bytes','sha256','fileFsyncReturned',
                                                'directoryFsyncReturned','parentFsyncReturned','initialDirectoryIdentity',
                                                'exclusiveParent','physicalResourceQualification','nameDeletion'})
                self.assertEqual(retention['version'],'YNX-FRESH-CLIENT-INSPECTION-RETAINED/v1')
                self.assertRegex(retention['directory'],r'^ynx-client-inspect-[0-9a-f]{32}$')
                self.assertEqual(retention['file'],'original-client')
                original=(client/'ynx-consensus-perf-client').read_bytes()
                saved=root/retention['directory']/retention['file']
                self.assertTrue(stat.S_ISDIR(saved.parent.lstat().st_mode))
                info_saved=saved.lstat()
                self.assertTrue(stat.S_ISREG(info_saved.st_mode));self.assertEqual(stat.S_IMODE(info_saved.st_mode),0o600)
                self.assertEqual(info_saved.st_nlink,1);self.assertEqual(saved.read_bytes(),original)
                self.assertEqual(retention['bytes'],len(original));self.assertEqual(retention['sha256'],core.sha(original))
                for field in ('fileFsyncReturned','directoryFsyncReturned','parentFsyncReturned'):
                    self.assertIs(retention[field],True)
                self.assertEqual(retention['initialDirectoryIdentity'],'UNKNOWN')
                self.assertEqual(retention['exclusiveParent'],'NOT_SUPPLIED')
                self.assertEqual(retention['physicalResourceQualification'],'NOT_SUPPLIED')
                self.assertEqual(retention['nameDeletion'],'NOT_ATTEMPTED')
                self.assertEqual(len(retained),1)
                self.assertEqual((retained[0][1].st_dev,retained[0][1].st_ino),
                                 ((root/'held-verified').stat().st_dev,(root/'held-verified').stat().st_ino))
                with self.assertRaises(OSError):os.fstat(retained[0][0])
                self.assertFalse(held['authorityGranted']);os.fstat(fd)
                for name in core.MEMBERS:self.assertEqual((root/'held-verified'/name).read_bytes(),(client/name).read_bytes())

                # Later failures preserve the reported relative name, but a
                # receipt whose file readback failed stays explicitly UNKNOWN.
                for verified, target in ((False, 'retention-check-failed'), (True, 'later-client-read-failed')):
                    with self.subTest(retention_verified=verified):
                        first=OSError('original retained validation failure' if not verified else 'original later client read failure')
                        hook='_check_inspection_retained' if not verified else '_read_verified_at'
                        with patch.object(c,hook,side_effect=first),patch.object(core.subprocess,'check_output',return_value=info):
                            with self.assertRaises(OSError) as failure:
                                c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/target),
                                          scratch_parent_fd=fd,verified_parent_fd=fd)
                        self.assertIs(failure.exception,first)
                        prefix=('original retained inspection relative path: ' if verified else
                                'reported inspection retention relative path (verification UNKNOWN): ')
                        paths=[note[len(prefix):] for note in getattr(first,'__notes__',()) if note.startswith(prefix)]
                        self.assertEqual(len(paths),1)
                        self.assertRegex(paths[0],r'^ynx-client-inspect-[0-9a-f]{32}/original-client$')
                        self.assertEqual((root/paths[0]).read_bytes(),original)
                        self.assertTrue((root/target).is_dir());os.fstat(fd)

                observed=[];first=RuntimeError('original verified FD receiver failure')
                def reject_original_client(child_fd):
                    observed.append(child_fd);os.fstat(child_fd);raise first
                with patch.object(core.subprocess,'check_output',return_value=info):
                    with self.assertRaises(RuntimeError) as failure:
                        c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'receiver-failed'),
                                  scratch_parent_fd=fd,verified_parent_fd=fd,_retain_verified=reject_original_client)
                self.assertIs(failure.exception,first);self.assertEqual(len(observed),1)
                self.assertTrue((root/'receiver-failed').is_dir());os.fstat(fd)
                with self.assertRaises(OSError):os.fstat(observed[0])

                # If open returns an original verified leaf but interruption
                # prevents FD registration, preserve the handle as UNKNOWN;
                # known borrowed duplicates still close exactly once.
                real_open,real_close=os.open,os.close
                original_read=c._read_verified_at;inside=[False];unknown=[];unknown_at=[];closed=[];received=[]
                first=InterruptedError('original verified leaf FD registration interrupted')
                def marked_read(*args):
                    inside[0]=True
                    try:return original_read(*args)
                    finally:inside[0]=False
                def interrupted_open(path,*args,**kwargs):
                    opened=real_open(path,*args,**kwargs)
                    if inside[0] and path in core.MEMBERS and kwargs.get('dir_fd') is not None:
                        unknown.append(opened);unknown_at.append(len(closed));raise first
                    return opened
                def tracked_close(handle):
                    closed.append(handle);real_close(handle)
                try:
                    with patch.object(c,'_read_verified_at',side_effect=marked_read), \
                         patch.object(c.os,'open',side_effect=interrupted_open), \
                         patch.object(c.os,'close',side_effect=tracked_close), \
                         patch.object(core.subprocess,'check_output',return_value=info):
                        with self.assertRaises(InterruptedError) as failure:
                            c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'read-interrupted'),
                                      scratch_parent_fd=fd,verified_parent_fd=fd,_retain_verified=lambda child:received.append(child))
                    self.assertIs(failure.exception,first)
                    self.assertTrue(any('UNKNOWN' in note for note in getattr(first,'__notes__',())))
                    self.assertEqual(len(unknown),1);self.assertNotIn(unknown[0],closed[unknown_at[0]:])
                    self.assertEqual(len(received),1);self.assertEqual(closed[unknown_at[0]:].count(received[0]),1)
                    self.assertTrue((root/'read-interrupted').is_dir());os.fstat(fd);os.fstat(unknown[0])
                finally:
                    for handle in unknown:real_close(handle)  # the synthetic injection retained this exact FD

                foreign=root/'foreign';foreign.mkdir(mode=0o700)
                other=os.open(foreign,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                try:
                    for role in ('scratch','verified'):
                        with self.subTest(wrong_parent=role),patch.object(core.subprocess,'check_output') as no_go:
                            kwargs=dict(scratch_parent_fd=other if role=='scratch' else fd,
                                        verified_parent_fd=other if role=='verified' else fd)
                            with self.assertRaises((ValueError,RuntimeError,OSError)):
                                c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/('wrong-'+role)),**kwargs)
                            no_go.assert_not_called();self.assertFalse((root/('wrong-'+role)).exists())
                            self.assertEqual(list(foreign.iterdir()),[]);os.fstat(fd);os.fstat(other)
                finally:os.close(other)
                file_fd=os.open(root/'capsule'/'CAPSULE.json',os.O_RDONLY|os.O_NOFOLLOW)
                try:
                    for role in ('scratch','verified'):
                        with self.subTest(non_directory=role),patch.object(core.subprocess,'check_output') as no_go:
                            kwargs=dict(scratch_parent_fd=file_fd if role=='scratch' else fd,
                                        verified_parent_fd=file_fd if role=='verified' else fd)
                            with self.assertRaises((ValueError,RuntimeError,OSError)):
                                c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/('file-'+role)),**kwargs)
                            no_go.assert_not_called();self.assertFalse((root/('file-'+role)).exists());os.fstat(file_fd)
                finally:os.close(file_fd)
            finally:os.close(fd)

            # The actual inspect → capsule.read → shared owned_fd path keeps
            # its original read failure when close and annotation both fail.
            class NoteFailure(OSError):
                def add_note(self,note):raise RuntimeError('injected note failure')
            first=NoteFailure('original capsule read failure'); watched=[];closed=[]
            original_open,original_read,original_close=os.open,os.read,os.close
            def tracked_open(path,*args,**kwargs):
                fd=original_open(path,*args,**kwargs)
                if Path(path)==root/'capsule'/'CAPSULE.json':watched.append(fd)
                return fd
            def failing_read(fd,size):
                if fd in watched:raise first
                return original_read(fd,size)
            def failing_close(fd):
                original_close(fd)
                if fd in watched:closed.append(fd);raise OSError('original capsule close failure')
            with patch.object(c.os,'open',side_effect=tracked_open),patch.object(c.os,'read',side_effect=failing_read),patch.object(c.os,'close',side_effect=failing_close):
                with self.assertRaises(NoteFailure) as caught:
                    c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'failed-verified'))
            self.assertIs(caught.exception,first)
            self.assertEqual(first.__dict__.get('ynxCleanupNoteStatus'),'UNKNOWN')
            self.assertEqual(watched,closed);self.assertEqual(len(closed),1)
            self.assertFalse((root/'failed-verified').exists())
    def test_inspect_wrong_manifest_binding_tamper_and_extra(self):
        for mode in ('manifest','binding','client','raw','extra','symlink','oldversion','fakequalification'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as temp:
                root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
                with patch.object(core.subprocess,'check_output',return_value=info):
                    sealed=c.seal(binding,evidence,client,str(root/'capsule'),str(root));sha=sealed['manifestSHA256']
                    if mode=='manifest':sha='0'*64
                    if mode=='binding':binding=raw(dict(core.parse(binding),producerJobId=99))
                    if mode=='client':put(root/'capsule'/'client'/'SOURCE.json',b'changed')
                    if mode=='raw':put(root/'capsule'/'jobs.stdout',b'changed')
                    if mode=='extra':put(root/'capsule'/'extra',b'changed')
                    if mode=='oldversion':
                        path=root/'capsule'/'CAPSULE.json';obj=core.parse(path.read_bytes());obj['version']='YNX-FRESH-CLIENT-CAPSULE-DATA/v2';put(path,raw(obj));sha=core.sha(path.read_bytes())
                    if mode=='fakequalification':
                        path=root/'capsule'/'CAPSULE.json';obj=core.parse(path.read_bytes());obj['pqInteroperability']='PASS';put(path,raw(obj));sha=core.sha(path.read_bytes())
                    if mode=='symlink':
                        p=root/'capsule'/'run.stdout';p.unlink();p.symlink_to(root/'client'/'SOURCE.json')
                    with self.assertRaises(Exception):c.inspect(str(root/'capsule'),binding,sha,str(root),str(root/'verified'))
                    self.assertFalse((root/'verified').exists())
    def test_seal_missing_duplicate_or_invalid_transport_and_client(self):
        for mode in ('missing','duplicate','failed','badpin','client','existing','mode','hardlink','truncated','redacted','cleanup'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as temp:
                root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
                if mode=='missing':(evidence/'github-read-0'/'stdout.bin').unlink()
                if mode=='duplicate':
                    d=evidence/'github-read-8';d.mkdir(mode=0o700)
                    for p in (evidence/'github-read-0').iterdir():put(d/p.name,p.read_bytes())
                if mode=='failed':
                    p=evidence/'github-read-0'/'result.json';put(p,raw(dict(core.parse(p.read_bytes()),exitCode=1)))
                if mode=='badpin':
                    p=evidence/'github-read-0'/'stdout.bin';put(p,p.read_bytes()+b' ')
                if mode=='client':put(client/'SOURCE.json',b'wrong')
                if mode=='existing':(root/'capsule').mkdir(mode=0o700)
                if mode=='mode':(evidence/'github-read-0'/'stdout.bin').chmod(0o644)
                if mode=='hardlink':os.link(evidence/'github-read-0'/'stdout.bin',root/'linked')
                if mode in ('truncated','redacted'):
                    p=evidence/'github-read-0'/'result.json';obj=core.parse(p.read_bytes());obj['files']['stdout'][mode]=True;put(p,raw(obj))
                if mode=='cleanup':
                    p=evidence/'github-read-0'/'result.json';obj=core.parse(p.read_bytes());obj['cleanupDebt']=['original-close-failure'];put(p,raw(obj))
                with patch.object(core.subprocess,'check_output',return_value=info):
                    with self.assertRaises(Exception):c.seal(binding,evidence,client,str(root/'capsule'),str(root))
    def test_fifth_identify_response_is_not_discarded(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root,identify=True)
            with patch.object(core.subprocess,'check_output',return_value=info):
                with self.assertRaisesRegex(ValueError,'exact receiver evidence inventory required'):
                    c.seal(binding,evidence,client,str(root/'capsule'),str(root))
            self.assertFalse((root/'capsule').exists())

    def test_empty_stderr_pin_bytes_boolean_rejected_even_with_new_manifest_sha(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
            with patch.object(core.subprocess,'check_output',return_value=info):
                c.seal(binding,evidence,client,str(root/'capsule'),str(root))
                manifest=root/'capsule'/'CAPSULE.json';changed=core.parse(manifest.read_bytes());changed['files']['run.stderr']['bytes']=False;put(manifest,raw(changed))
                with self.assertRaisesRegex(ValueError,'capsule original pin differs'):
                    c.inspect(str(root/'capsule'),binding,core.sha(manifest.read_bytes()),str(root),str(root/'verified'))
    def test_failure_preserves_partial_capsule_without_authority_receipt(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
            with patch.object(core.subprocess,'check_output',side_effect=RuntimeError('original go failure')):
                with self.assertRaisesRegex(RuntimeError,'original go failure'):c.seal(binding,evidence,client,str(root/'capsule'),str(root))
            self.assertTrue((root/'capsule').is_dir());self.assertFalse((root/'capsule'/'CAPSULE.json').exists())
            with self.assertRaises(ValueError):c.seal(binding,evidence,client,str(root/'capsule'),str(root))

    def test_outputs_never_enter_original_sources_or_capsule(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root)
            with patch.object(core.subprocess,'check_output',return_value=info):
                with self.assertRaisesRegex(ValueError,'original source custody'):c.seal(binding,evidence,client,str(client/'capsule'),str(root))
                sealed=c.seal(binding,evidence,client,str(root/'capsule'),str(root))
                with self.assertRaisesRegex(ValueError,'original capsule cannot contain'):
                    c.inspect(str(root/'capsule'),binding,sealed['manifestSHA256'],str(root),str(root/'capsule'/'new'))
            self.assertFalse((client/'capsule').exists());self.assertFalse((root/'capsule'/'new').exists())

    def test_source_change_during_seal_never_returns_success(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();binding,evidence,client,info=prepare(root);original=core.consume
            def changed(*args,**kwargs):
                result=original(*args,**kwargs)
                path=evidence/'github-read-0'/'stdout.bin';put(path,path.read_bytes()+b' ')
                return result
            with patch.object(core.subprocess,'check_output',return_value=info),patch.object(core,'consume',side_effect=changed):
                with self.assertRaisesRegex(ValueError,'original API stream differs'):
                    c.seal(binding,evidence,client,str(root/'capsule'),str(root))
            self.assertTrue((root/'capsule').is_dir())

if __name__=='__main__':unittest.main(verbosity=2)
