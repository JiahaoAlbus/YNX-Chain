#!/usr/bin/env python3
import copy
import fcntl
import io
import inspect
import json
import os
import shutil
import stat
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
import pq_fresh_client_same_run as m

S='a'*40;T='b'*40;RUN=12;JOB=24;AID=31

def fixture(members=None):
    info=('client: go1.26.11\n\tpath\tgithub.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-perf-client\n\tbuild\t-trimpath=true\n\tbuild\tGOOS=linux\n\tbuild\tGOARCH=amd64\n\tbuild\tGOAMD64=v1\n\tbuild\t-buildmode=exe\n\tbuild\t-compiler=gc\n\tbuild\tCGO_ENABLED=1\n\tbuild\tvcs=git\n\tbuild\tvcs.revision='+m.CLIENT_COMMIT+'\n\tbuild\tvcs.modified=false\n').encode()
    binary=elf()
    source=dict(version=m.VERSION,sourceCommit=S,sourceTree=T,runId=RUN,attempt=1,producerJobId=JOB,**m.client_identity(),**m.qualification_unknown(),argv=['go','build','-mod=readonly','-p','1','-trimpath','-buildvcs=true','-o','/private/ynx-consensus-perf-client','./cmd/ynx-consensus-perf-client'],goVersion='go version go1.26.11 linux/amd64',files={'ynx-consensus-perf-client':m.pin(binary),'go-build-info.txt':m.pin(info)},sourceOnly=True,executionAuthorized=False,publicDeployment=False)
    files={'SOURCE.json':json.dumps(source).encode(),'ynx-consensus-perf-client':binary,'go-build-info.txt':info}
    if members:files=members(files)
    f=io.BytesIO()
    with zipfile.ZipFile(f,'w') as z:
        for name,raw in files.items():z.writestr(name,raw)
    blob=f.getvalue();repo=dict(id=m.REPO_ID,full_name=m.REPO_NAME,fork=False)
    run=dict(id=RUN,head_sha=S,event='push',run_attempt=1,status='in_progress',workflow_id=m.WORKFLOW_ID,head_branch=m.HEAD_BRANCH,path='.github/workflows/resource-market-ci.yml',repository=repo,head_repository=copy.deepcopy(repo))
    steps=[dict(name=n,status='completed',conclusion='success',number=i+1) for i,n in enumerate((m.CHECKOUT,m.BUILD,m.UPLOAD))]
    jobs=dict(total_count=1,jobs=[dict(id=JOB,name=m.JOB_NAME,run_id=RUN,run_attempt=1,head_sha=S,status='completed',conclusion='success',steps=steps)])
    binding=dict(sourceCommit=S,sourceTree=T,runId=RUN,attempt=1,producerJobId=JOB,artifactId=AID,artifactDigest='sha256:'+m.sha(blob),goVersion='go version go1.26.11 linux/amd64',producerFiles={**{n:m.pin(raw) for n,raw in files.items()},'clientIdentity':m.client_identity()})
    artifact=dict(id=AID,name=f'{m.ARTIFACT_PREFIX}-{S}-{RUN}-1',expired=False,digest=binding['artifactDigest'],size_in_bytes=len(blob),workflow_run=dict(id=RUN,head_sha=S,repository_id=m.REPO_ID,head_repository_id=m.REPO_ID,head_branch=m.HEAD_BRANCH))
    return run,jobs,artifact,binding,blob

def elf():
    raw=bytearray(64);raw[:7]=b'\x7fELF\x02\x01\x01';struct.pack_into('<H',raw,16,2);struct.pack_into('<H',raw,18,62);struct.pack_into('<I',raw,20,1);return bytes(raw)+b'PUBLIC synthetic executable bytes'

def consume(*args, observed=None):
    with tempfile.TemporaryDirectory() as directory:
        scratch=Path(directory).resolve()
        with zipfile.ZipFile(io.BytesIO(fixture()[-1])) as z:
            info=z.read('go-build-info.txt')
        if observed is None:observed=b'/independent-inspection/client: go1.26.11\n'+info.partition(b'\n')[2]
        with patch.object(m.subprocess,'check_output',return_value=observed) as tool:
            result=m.consume(*args,str(scratch),str(scratch/'verified'))
            assert tool.call_count==1 and tool.call_args.args[0][:3]==['go','version','-m']
            return result

class Controls(unittest.TestCase):
    def test_public_data_only(self):
        result=consume(*fixture());self.assertFalse(result['authorityGranted']);self.assertFalse(result['executionAuthorized']);self.assertTrue(result['sourceOnly'])

    def test_verified_originals_durable_no_replace(self):
        originals={'SOURCE.json':b'source','go-build-info.txt':b'info','ynx-consensus-perf-client':elf()}
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve();target=root/'out'
            self.assertEqual(m.write_verified(str(target),originals),str(target))
            self.assertEqual(target.stat().st_mode & 0o777,0o700)
            for name,raw in originals.items():
                self.assertEqual((target/name).read_bytes(),raw)
                self.assertEqual((target/name).stat().st_mode & 0o777,0o600)
            with self.assertRaises(FileExistsError):m.write_verified(str(target),originals)
            link=root/'alias';link.symlink_to(target,target_is_directory=True)
            with self.assertRaises(FileExistsError):m.write_verified(str(link),originals)

            # A caller-held parent remains open; a foreign directory FD must
            # be refused before the held output is created.
            parent_fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            foreign=root/'foreign';foreign.mkdir(mode=0o700)
            foreign_fd=os.open(foreign,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:
                held=root/'held-out'
                self.assertEqual(m.write_verified(str(held),originals,verified_parent_fd=parent_fd),str(held))
                for name,raw in originals.items():self.assertEqual((held/name).read_bytes(),raw)
                with self.assertRaises(FileExistsError):m.write_verified(str(held),originals,verified_parent_fd=parent_fd)
                with self.assertRaises((ValueError,RuntimeError,OSError)):
                    m.write_verified(str(foreign/'..'/'noncanonical'),originals,verified_parent_fd=parent_fd)
                self.assertFalse((root/'noncanonical').exists())
                with self.assertRaises((ValueError,RuntimeError,OSError)):
                    m.write_verified(str(root/'wrong-out'),originals,verified_parent_fd=foreign_fd)
                self.assertFalse((root/'wrong-out').exists());self.assertEqual(list(foreign.iterdir()),[])
                os.fstat(parent_fd);os.fstat(foreign_fd)

                # Synthetic different-device metadata for the newly-created
                # child isolates the explicit parent/child same-device check.
                real_stat,real_fstat=os.stat,os.fstat;device_target=root/'device-out'
                def changed_device(info):
                    row=list(info);row[stat.ST_DEV]=info.st_dev+1;return os.stat_result(row)
                def fstat_device(handle):
                    info=real_fstat(handle)
                    try:child=real_stat(device_target,follow_symlinks=False)
                    except FileNotFoundError:return info
                    return changed_device(info) if (info.st_dev,info.st_ino)==(child.st_dev,child.st_ino) else info
                def stat_device(path,*args,**kwargs):
                    info=real_stat(path,*args,**kwargs)
                    return changed_device(info) if path=='device-out' and kwargs.get('dir_fd') is not None else info
                with patch.object(m.os,'fstat',side_effect=fstat_device),patch.object(m.os,'stat',side_effect=stat_device):
                    with self.assertRaises((ValueError,RuntimeError,OSError)):
                        m.write_verified(str(device_target),originals,verified_parent_fd=parent_fd)
                self.assertTrue(device_target.is_dir());self.assertEqual(list(device_target.iterdir()),[]);os.fstat(parent_fd)
            finally:
                os.close(foreign_fd);os.close(parent_fd)

            # Once a parent is renamed and a foreign directory appears at the
            # old pathname, the remaining writes must not enter that path.
            parent=root/'swappable';parent.mkdir(mode=0o700)
            parent_fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            moved=root/'original-parent'
            def replace_parent(name,fd,directory):
                if name=='SOURCE.json':
                    parent.rename(moved);parent.mkdir(mode=0o700)
            try:
                with self.assertRaises((ValueError,RuntimeError,OSError)):
                    m.write_verified(str(parent/'output'),originals,verified_parent_fd=parent_fd,_after_file=replace_parent)
                self.assertEqual(list(parent.iterdir()),[])
                self.assertTrue((moved/'output'/'SOURCE.json').is_file())
                os.fstat(parent_fd)
            finally:os.close(parent_fd)

    def test_verified_output_faults_retain_partial_and_first_cause(self):
        originals={'SOURCE.json':b'source','go-build-info.txt':b'info','ynx-consensus-perf-client':elf()}
        for mode in ('short','parent-sync','file-sync','dir-sync','last-parent-sync','close','replace','hardlink','late-pin'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as temp:
                root=Path(temp).resolve();target=root/'out';n=[0];closed=[False]
                def write(fd,data):
                    return os.write(fd,data[:-1] if mode=='short' else data)
                def sync(fd):
                    n[0]+=1
                    if n[0] == {'parent-sync':1,'file-sync':2,'dir-sync':5,'last-parent-sync':6}.get(mode):raise OSError('original sync failure')
                    os.fsync(fd)
                def close(fd):
                    os.close(fd)
                    if mode=='close' and not closed[0]:closed[0]=True;raise OSError('original close failure')
                def after(name,fd,directory):
                    if mode=='replace' and name=='SOURCE.json':
                        path=directory/name;path.unlink();path.write_bytes(originals[name])
                    if mode=='hardlink' and name=='SOURCE.json':os.link(directory/name,root/'outside-link')
                    if mode=='late-pin' and name=='go-build-info.txt':(directory/'SOURCE.json').write_bytes(b'bad')
                with self.assertRaises((OSError,ValueError)) as raised:
                    m.write_verified(str(target),originals,_write=write,_sync=sync,_close=close,_after_file=after)
                self.assertTrue(target.is_dir())
                self.assertTrue(any('partial original output retained' in n for n in raised.exception.__notes__))
                if mode in ('parent-sync','file-sync','dir-sync','last-parent-sync'):self.assertIn('original sync failure',str(raised.exception))
                if mode=='close':self.assertIn('original close failure',str(raised.exception))
                with self.assertRaises(FileExistsError):m.write_verified(str(target),originals)

        # A successful mkdir followed by interrupted first open leaves the
        # original partial; the caller FD remains open and no retry occurs.
        with tempfile.TemporaryDirectory() as temp:
            parent=Path(temp).resolve();target=parent/'first-open';caller=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            real_open=os.open;attempts=[]
            def interrupted_open(path,*args,**kwargs):
                if path=='first-open' and kwargs.get('dir_fd') is not None:
                    attempts.append(path);raise InterruptedError('original output child open interrupted')
                return real_open(path,*args,**kwargs)
            try:
                with patch.object(m.os,'open',side_effect=interrupted_open):
                    with self.assertRaisesRegex(InterruptedError,'original output child open interrupted'):
                        m.write_verified(str(target),originals,verified_parent_fd=caller)
                self.assertEqual(attempts,['first-open']);self.assertTrue(target.is_dir())
                self.assertEqual(list(target.iterdir()),[]);os.fstat(caller)
            finally:os.close(caller)

        # Interrupt on the interpreter line immediately after an actual close
        # returns and before acknowledgement; never re-close that FD number.
        with tempfile.TemporaryDirectory() as temp:
            parent=Path(temp).resolve();target=parent/'close-ack'
            caller=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            source,first_line=inspect.getsourcelines(m.write_verified)
            ack_lines=[first_line+i for i,line in enumerate(source) if line.strip()=='close_pending = False']
            self.assertGreaterEqual(len(ack_lines),2);ack_line=ack_lines[-1]
            closed=[];old_trace=sys.gettrace();interrupted=InterruptedError('original after-close acknowledgement interrupted')
            def tracked_close(fd):
                closed.append(fd);os.close(fd)
            def trace(frame,event,arg):
                if event=='line' and frame.f_code.co_name=='close' and frame.f_lineno==ack_line and frame.f_code.co_filename==m.__file__:
                    sys.settrace(None)
                    raise interrupted
                return trace
            try:
                try:
                    sys.settrace(trace)
                    with self.assertRaises(InterruptedError) as caught:
                        m.write_verified(str(target),originals,verified_parent_fd=caller,_close=tracked_close)
                finally:sys.settrace(old_trace)
                self.assertIs(caught.exception,interrupted)
                self.assertTrue(any('close acknowledgement UNKNOWN' in note for note in getattr(interrupted,'__notes__',())))
                self.assertEqual(len(closed),3);self.assertEqual(len(set(closed)),3)
                with self.assertRaises(OSError):os.fstat(closed[0])
                os.fstat(caller);self.assertEqual((target/'SOURCE.json').read_bytes(),originals['SOURCE.json'])
            finally:os.close(caller)

    def test_verified_output_write_failure_wins_over_close_failure(self):
        originals={'SOURCE.json':b'source','go-build-info.txt':b'info','ynx-consensus-perf-client':elf()}
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp).resolve()/'out'
            def bad_write(fd,data):raise OSError('original write failure')
            def bad_close(fd):os.close(fd);raise OSError('later close failure')
            with self.assertRaisesRegex(OSError,'original write failure') as caught:
                m.write_verified(str(target),originals,_write=bad_write,_close=bad_close)
            self.assertTrue(any('later close failure' in n for n in caught.exception.__notes__))
            self.assertTrue(target.is_dir())

        # A cleanup close which really closes and then interrupts does not
        # replace an earlier write failure or get retried.
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp).resolve()/'out';closed=[];first=OSError('original write failure')
            def bad_write(fd,data):raise first
            def interrupted_close(fd):
                closed.append(fd);os.close(fd)
                if len(closed)==1:raise InterruptedError('original cleanup close interrupted after close')
            with self.assertRaises(OSError) as caught:
                m.write_verified(str(target),originals,_write=bad_write,_close=interrupted_close)
            self.assertIs(caught.exception,first)
            self.assertTrue(any('original cleanup close interrupted after close' in note for note in getattr(first,'__notes__',())))
            self.assertEqual(len(closed),3);self.assertEqual(len(set(closed)),3)
            self.assertTrue(target.is_dir())

        class NoteFailure(OSError):
            def add_note(self, note): raise RuntimeError('injected note failure')
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp).resolve()/'out'; original=NoteFailure('original write failure'); closed=[]
            def bad_write(fd,data): raise original
            def bad_close(fd):
                closed.append(fd);os.close(fd);raise OSError('later close failure')
            with self.assertRaises(NoteFailure) as caught:
                m.write_verified(str(target),originals,_write=bad_write,_close=bad_close)
            self.assertIs(caught.exception,original)
            self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
            self.assertEqual(len(closed),3);self.assertEqual(len(set(closed)),3)
            self.assertTrue(target.is_dir())

        # An asynchronous interruption may occur after open/dup returned at
        # the kernel boundary but before Python registered the returned FD.
        # Preserve that state as UNKNOWN and never guess the handle to close.
        for stage in ('parent','directory','writer','reader','final-reader'):
            with self.subTest(unregistered_stage=stage),tempfile.TemporaryDirectory() as temp:
                parent=Path(temp).resolve();target=parent/'unregistered'
                caller=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                real_open,real_dup,real_close=os.open,os.dup,os.close
                unknown=[];unknown_at=[];closed=[];reads=[0]
                first=InterruptedError('original '+stage+' FD handoff interrupted')
                def intercepted_dup(fd):
                    result=real_dup(fd)
                    if stage=='parent' and fd==caller:
                        unknown.append(result);unknown_at.append(len(closed));raise first
                    return result
                def intercepted_open(path,flags,*args,**kwargs):
                    result=real_open(path,flags,*args,**kwargs)
                    relative=kwargs.get('dir_fd') is not None
                    access=flags & os.O_ACCMODE
                    match=(stage=='directory' and relative and path=='unregistered') or \
                          (stage=='writer' and relative and path=='SOURCE.json' and access==os.O_WRONLY)
                    if relative and path=='SOURCE.json' and access==os.O_RDONLY:
                        reads[0]+=1
                        match=match or (stage=='reader' and reads[0]==1) or (stage=='final-reader' and reads[0]==2)
                    if match:
                        unknown.append(result);unknown_at.append(len(closed));raise first
                    return result
                def tracked_close(fd):
                    closed.append(fd);real_close(fd)
                try:
                    with patch.object(m.os,'dup',side_effect=intercepted_dup),patch.object(m.os,'open',side_effect=intercepted_open):
                        with self.assertRaises(InterruptedError) as raised:
                            m.write_verified(str(target),originals,verified_parent_fd=caller,_close=tracked_close)
                    self.assertIs(raised.exception,first)
                    self.assertTrue(any('UNKNOWN' in note for note in getattr(first,'__notes__',())))
                    self.assertEqual(len(unknown),1);self.assertNotIn(unknown[0],closed[unknown_at[0]:])
                    os.fstat(unknown[0]);os.fstat(caller)
                    self.assertEqual(target.exists(),stage!='parent')
                finally:
                    for fd in unknown:real_close(fd)  # the injected test alone retained this handle
                    real_close(caller)
    def test_official_identity_and_needs_mismatch(self):
        self.assertEqual(m.client_identity(), dict(clientCommit='491188519d038b361ce04faa80137e79a409bd0e',
            clientTree='1f1ee4d9c0fdafc258f9a64ceaa3548efcac028d',
            clientForkTree='3dc2cd40c99512ae628714d17ddb4dab2692e8c6',
            clientCodeTree='19b9fafcfbb3f434b9ff745fb785afb1d0741247'))
        for key,value in (('clientCommit','70e7e450997a0ae77dbad5a8be3682f482c6ddd8'),
                          ('clientTree','4866cc3924c060eb6a29939915d39b1c5c625607'),
                          ('clientForkTree','f'*40),('clientCodeTree','f'*40)):
            args=list(fixture());args[3]['producerFiles']['clientIdentity'][key]=value
            with self.subTest(client_identity=key),self.assertRaisesRegex(ValueError,'client identity'):
                consume(*args)
        def consistent_old_source(files):
            source=json.loads(files['SOURCE.json']);source['version']='YNX-SAME-RUN-PERF-CLIENT-DATA/v1'
            source['clientCommit']='70e7e450997a0ae77dbad5a8be3682f482c6ddd8'
            source['clientTree']='4866cc3924c060eb6a29939915d39b1c5c625607';del source['clientForkTree']
            files['go-build-info.txt']=files['go-build-info.txt'].replace(m.CLIENT_COMMIT.encode(),source['clientCommit'].encode())
            source['files']['go-build-info.txt']=m.pin(files['go-build-info.txt']);files['SOURCE.json']=json.dumps(source).encode()
            return files
        old=list(fixture(consistent_old_source));old[3]['producerFiles'].pop('clientIdentity')
        with self.assertRaisesRegex(ValueError,'producer member pins'):
            consume(*old)
        for section,key,value in [(0,'id',13),(0,'status','completed'),(0,'run_attempt',2),(0,'run_attempt',True),(0,'workflow_id',True),(0,'workflow_id',99),(0,'head_branch','main'),(0,'event','workflow_dispatch'),(0,'head_sha','d'*40),(2,'id',32),(2,'expired',True),(2,'name','foreign'),(2,'digest','sha256:'+'0'*64),(3,'sourceTree','e'*40),(3,'artifactId',32),(3,'producerJobId',25),(3,'attempt',2),(3,'goVersion','go version go1.25.13 linux/amd64')]:
            args=list(fixture());args[section][key]=value
            with self.subTest(section=section,key=key),self.assertRaises(Exception):consume(*args)
        for change in ('missing-source','wrong-source','wrong-binary'):
            args=list(fixture());pins=args[3]['producerFiles']
            if change=='missing-source':del pins['SOURCE.json']
            if change=='wrong-source':pins['SOURCE.json']['sha256']='0'*64
            if change=='wrong-binary':pins['ynx-consensus-perf-client']['bytes']+=1
            with self.subTest(change=change),self.assertRaisesRegex(ValueError,'producer member pins'):
                consume(*args)

    def test_bounded_original_error_survives_close_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'empty';path.write_bytes(b'')
            def fail_close(fd):os.close(fd);raise OSError('original close failure')
            with self.assertRaisesRegex(ValueError,'input file bounds') as caught:
                m.bounded(path,100,_close=fail_close)
            self.assertTrue(any('original close failure' in note for note in caught.exception.__notes__))

            class NoteFailure(ValueError):
                def add_note(self, note): raise RuntimeError('injected note failure')
            class NoteAndMarkerFailure(NoteFailure):
                def __getattribute__(self, name):
                    if name == '__dict__': raise RuntimeError('injected marker failure')
                    return super().__getattribute__(name)
            class SilentNote(ValueError):
                def add_note(self, note): pass
            class UnprintableClose(OSError):
                def __str__(self): raise RuntimeError('injected close formatting failure')
            for kind in ('note', 'note-and-marker', 'silent-note', 'close-format', 'close-only'):
                with self.subTest(kind=kind):
                    fd=os.open(path,os.O_RDONLY); calls=[]
                    original=(NoteAndMarkerFailure('original first') if kind == 'note-and-marker' else
                              NoteFailure('original first') if kind == 'note' else
                              SilentNote('original first') if kind == 'silent-note' else ValueError('original first'))
                    close_error=UnprintableClose() if kind == 'close-format' else OSError('original close')
                    def close_once(handle):
                        calls.append(handle);os.close(handle);raise close_error
                    with self.assertRaises(BaseException) as failure:
                        with m.owned_fd(fd, close_once):
                            if kind != 'close-only': raise original
                    self.assertIs(failure.exception, close_error if kind == 'close-only' else original)
                    self.assertEqual(calls,[fd])
                    with self.assertRaises(OSError):os.fstat(fd)
                    if kind not in ('close-only', 'note-and-marker'):
                        self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
                    if kind == 'note-and-marker':
                        with self.assertRaisesRegex(RuntimeError,'injected marker failure'):
                            getattr(original,'__dict__')
                    if kind == 'close-format':
                        self.assertTrue(any('detail unavailable: UNKNOWN' in n for n in original.__notes__))

            # Actual private-inspection path: a failed note must not replace
            # the original Go-inspection failure or remove its scratch DATA.
            original=NoteFailure('original inspection failed')
            with patch.object(m.subprocess,'check_output',side_effect=original):
                with self.assertRaises(NoteFailure) as failure:
                    m.inspect_embedded(elf(), b'', m.GO_VERSION, str(Path(temp).resolve()))
            self.assertIs(failure.exception, original)
            self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
            self.assertEqual(len(list(Path(temp).glob('ynx-client-inspect-*/original-client'))), 1)

        # A close failure on the owned duplicate cannot replace a Go failure
        # or cause the borrowed caller FD to be closed or retried.
        with tempfile.TemporaryDirectory() as temp:
            scratch=Path(temp).resolve();borrowed=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            original=NoteFailure('original held inspection failure');duplicates=[];closed=[]
            real_dup,real_close=os.dup,os.close
            def tracked_dup(fd):
                result=real_dup(fd)
                if fd==borrowed:duplicates.append(result)
                return result
            def failing_close(fd):
                real_close(fd)
                if fd in duplicates:closed.append(fd);raise OSError('owned parent close failed')
            try:
                with patch.object(m.os,'dup',side_effect=tracked_dup),patch.object(m.os,'close',side_effect=failing_close), \
                     patch.object(m.subprocess,'check_output',side_effect=original):
                    with self.assertRaises(NoteFailure) as failure:
                        m.inspect_embedded(elf(),b'',m.GO_VERSION,str(scratch),scratch_parent_fd=borrowed)
                self.assertIs(failure.exception,original)
                self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'),'UNKNOWN')
                self.assertTrue(duplicates);self.assertEqual(duplicates,closed)
                self.assertEqual(len(set(closed)),len(closed));os.fstat(borrowed)
                self.assertEqual(len(list(scratch.glob('ynx-client-inspect-*/original-client'))),1)
            finally:real_close(borrowed)

    def test_producer_rejects_unsealed_build_environment_before_io(self):
        valid={**m.REQUIRED_BUILD_ENV,'GOSUMDB':'sum.golang.org'}
        for field,value in [('GOENV','on'),('GOWORK','auto'),('GOFLAGS','-tags=evil'),('GOEXPERIMENT','foo'),('GO111MODULE','off'),('GOOS','darwin'),('GOARCH','arm64'),('GOAMD64','v3'),('CGO_ENABLED','0'),('CC','other'),('CXX','other'),('AR','other'),('PKG_CONFIG','other'),('CGO_CFLAGS','-DEVIL'),('CGO_LDFLAGS','-levil'),('GOCACHEPROG','evil'),('GONOSUMDB','*'),('GOSUMDB','off'),('CPATH','/tmp/evil'),('LD_PRELOAD','evil')]:
            env={**valid,field:value}
            with self.subTest(field=field),patch.dict(m.os.environ,env,clear=True),patch.object(m.subprocess,'check_output',side_effect=AssertionError('unexpected IO')):
                with self.assertRaisesRegex(ValueError,'environment required'):m.produce('/missing','/missing/out',S,T,RUN,1,JOB)
    def test_producer_uniqueness_and_step_failure(self):
        for mode in ('duplicate','wrongjob','wrongsha','wrongrun','failed','skip','missing','order','incomplete','boolattempt','boolstep'):
            args=list(fixture());jobs=args[1];job=jobs['jobs'][0]
            if mode=='duplicate':jobs['jobs'].append(copy.deepcopy(job));jobs['total_count']=2
            if mode=='wrongjob':job['id']+=1
            if mode=='wrongsha':job['head_sha']='e'*40
            if mode=='wrongrun':job['run_id']+=1
            if mode=='failed':job['conclusion']='failure'
            if mode=='skip':job['steps'][1]['conclusion']='skipped'
            if mode=='missing':job['steps'].pop()
            if mode=='order':job['steps'][0]['number']=9
            if mode=='incomplete':jobs['total_count']=2
            if mode=='boolattempt':job['run_attempt']=True
            if mode=='boolstep':job['steps'][0]['number']=True
            with self.subTest(mode=mode),self.assertRaises(Exception):consume(*args)
    def test_nonproducer_jobs_must_belong_to_same_run_attempt_and_source(self):
        for mode in ('valid','foreign-run','foreign-attempt','foreign-source','duplicate-id'):
            args=list(fixture());other=copy.deepcopy(args[1]['jobs'][0]);other['name']='Other original job';other['id']=JOB+1
            if mode=='foreign-run':other['run_id']+=1
            if mode=='foreign-attempt':other['run_attempt']+=1
            if mode=='foreign-source':other['head_sha']='f'*40
            if mode=='duplicate-id':other['id']=JOB
            args[1]['jobs'].append(other);args[1]['total_count']=2
            with self.subTest(mode=mode):
                if mode=='valid':self.assertFalse(consume(*args)['authorityGranted'])
                else:
                    with self.assertRaisesRegex(ValueError,'foreign original job inventory'):consume(*args)
    def test_boolean_in_other_api_integer_fields_rejected(self):
        for field in ('run_number','check_suite_id'):
            args=list(fixture());args[0][field]=True
            with self.subTest(field=field),self.assertRaisesRegex(ValueError,'boolean in integer'):
                consume(*args)
        args=list(fixture());args[1]['jobs'][0]['runner_id']=True
        with self.assertRaisesRegex(ValueError,'boolean in integer'):consume(*args)
    def test_archive_shape_and_buildinfo(self):
        for mode in ('missing','extra','source','badinfo','wrongcommit','wrongtree','oldcommit','oldtree','wrongfork','oldversion','fakequalification'):
            def change(f):
                if mode=='missing':del f['SOURCE.json']
                if mode=='extra':f['extra']=b'x'
                if mode=='source':f['SOURCE.json']=b'{"version":"bad"}'
                if mode=='badinfo':f['go-build-info.txt']=b'bad'
                if mode in ('wrongcommit','wrongtree'):
                    src=json.loads(f['SOURCE.json']);src['clientCommit' if mode=='wrongcommit' else 'clientTree']='f'*40;f['SOURCE.json']=json.dumps(src).encode()
                if mode in ('oldcommit','oldtree','wrongfork','oldversion'):
                    src=json.loads(f['SOURCE.json']);key,value={'oldcommit':('clientCommit','70e7e450997a0ae77dbad5a8be3682f482c6ddd8'),'oldtree':('clientTree','4866cc3924c060eb6a29939915d39b1c5c625607'),'wrongfork':('clientForkTree','f'*40),'oldversion':('version','YNX-SAME-RUN-PERF-CLIENT-DATA/v1')}[mode];src[key]=value;f['SOURCE.json']=json.dumps(src).encode()
                if mode=='fakequalification':
                    src=json.loads(f['SOURCE.json']);src['clientSecurityQualification']='PASS';f['SOURCE.json']=json.dumps(src).encode()
                return f
            with self.subTest(mode=mode),self.assertRaises(Exception):consume(*fixture(change))
    def test_archive_digest_crc_truncation_and_symlink(self):
        args=list(fixture());args[-1]=args[-1][:-1]
        with self.assertRaises(Exception):consume(*args)
        args=list(fixture());raw=bytearray(args[-1]);central=raw.find(b'PK\x01\x02');self.assertGreater(central,0);flags=struct.unpack_from('<H',raw,central+8)[0];struct.pack_into('<H',raw,central+8,flags|1);args[-1]=bytes(raw);args[2]['digest']=args[3]['artifactDigest']='sha256:'+m.sha(args[-1])
        with self.assertRaises(Exception):consume(*args)
        args=list(fixture());raw=bytearray(args[-1]);i=raw.find(b'PUBLIC synthetic executable bytes');self.assertGreater(i,0);raw[i]^=1;args[-1]=bytes(raw);args[2]['digest']=args[3]['artifactDigest']='sha256:'+m.sha(args[-1])
        with self.assertRaises(Exception):consume(*args)
        args=list(fixture());data=io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(args[-1])) as original,zipfile.ZipFile(data,'w') as z:
            for name in original.namelist():
                info=zipfile.ZipInfo(name);info.create_system=3;info.external_attr=(stat.S_IFLNK|0o777)<<16 if name=='SOURCE.json' else (stat.S_IFREG|0o600)<<16;z.writestr(info,original.read(name))
        args[-1]=data.getvalue();args[2]['size_in_bytes']=len(args[-1]);args[2]['digest']=args[3]['artifactDigest']='sha256:'+m.sha(args[-1])
        with self.assertRaises(Exception):consume(*args)
    def test_duplicate_member_rejected(self):
        args=list(fixture());f=io.BytesIO(args[-1]);
        with zipfile.ZipFile(f,'a') as z:z.writestr('SOURCE.json',b'{}')
        args[-1]=f.getvalue();args[2]['size_in_bytes']=len(args[-1]);args[2]['digest']=args[3]['artifactDigest']='sha256:'+m.sha(args[-1])
        with self.assertRaises(Exception):consume(*args)

    def test_nul_suffixed_original_filename_rejected(self):
        args=list(fixture());buf=io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(args[-1])) as original,zipfile.ZipFile(buf,'w') as z:
            for name in original.namelist():
                z.writestr('SOURCE.jsonXY' if name=='SOURCE.json' else name,original.read(name))
        raw=buf.getvalue();self.assertEqual(raw.count(b'SOURCE.jsonXY'),2)
        args[-1]=raw.replace(b'SOURCE.jsonXY',b'SOURCE.json\0x')
        args[2]['size_in_bytes']=len(args[-1]);args[2]['digest']=args[3]['artifactDigest']='sha256:'+m.sha(args[-1])
        with self.assertRaisesRegex(ValueError,'archive member shape differs'):consume(*args)

    def test_bad_buildinfo_with_consistent_member_pin_rejected(self):
        for old,new in ((m.CLIENT_COMMIT,'f'*40),('vcs.modified=false','vcs.modified=true'),('GOARCH=amd64','GOARCH=arm64'),('-trimpath=true','-trimpath=false'),('go1.26.11','go1.25.13'),('GOAMD64=v1','GOAMD64=v2'),('CGO_ENABLED=1','CGO_ENABLED=0'),('GOOS=linux','GOOS=linux\n\tbuild\tGOOS=linux')):
            def changed(files):
                files['go-build-info.txt']=files['go-build-info.txt'].replace(old.encode(),new.encode())
                source=json.loads(files['SOURCE.json']);source['files']['go-build-info.txt']=m.pin(files['go-build-info.txt']);files['SOURCE.json']=json.dumps(source).encode();return files
            with self.subTest(old=old),self.assertRaises(Exception):consume(*fixture(changed))

    def test_old_go_consistent_across_all_inputs_is_rejected(self):
        def old_go(files):
            files['go-build-info.txt']=files['go-build-info.txt'].replace(b'go1.26.11',b'go1.25.13')
            source=json.loads(files['SOURCE.json']);source['goVersion']='go version go1.25.13 linux/amd64';source['files']['go-build-info.txt']=m.pin(files['go-build-info.txt']);files['SOURCE.json']=json.dumps(source).encode();return files
        args=list(fixture(old_go));args[3]['goVersion']='go version go1.25.13 linux/amd64'
        with self.assertRaisesRegex(ValueError,'binding values'):consume(*args,observed=b'consistent old version')

    def test_embedded_mismatch_and_pseudobinary_rejected(self):
        args=fixture()
        with zipfile.ZipFile(io.BytesIO(args[-1])) as z:info=z.read('go-build-info.txt')
        with self.assertRaisesRegex(ValueError,'embedded and declared'):
            consume(*args,observed=info+b'\tbuild\t-extra=1\n')
        def pseudo(files):
            files['ynx-consensus-perf-client']=b'not-an-ELF'
            source=json.loads(files['SOURCE.json']);source['files']['ynx-consensus-perf-client']=m.pin(files['ynx-consensus-perf-client']);files['SOURCE.json']=json.dumps(source).encode();return files
        with self.assertRaisesRegex(ValueError,'ELF64'):consume(*fixture(pseudo))
        def wrong_arch(files):
            raw=bytearray(files['ynx-consensus-perf-client']);struct.pack_into('<H',raw,18,183);files['ynx-consensus-perf-client']=bytes(raw)
            source=json.loads(files['SOURCE.json']);source['files']['ynx-consensus-perf-client']=m.pin(files['ynx-consensus-perf-client']);files['SOURCE.json']=json.dumps(source).encode();return files
        with self.assertRaisesRegex(ValueError,'ELF64'):consume(*fixture(wrong_arch))

    def test_failed_go_inspection_keeps_first_cause_and_original(self):
        args=fixture()
        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve()
            with patch.object(m.subprocess,'check_output',side_effect=RuntimeError('original go inspection failure')):
                with self.assertRaisesRegex(RuntimeError,'original go inspection failure') as raised:
                    m.consume(*args,str(scratch),str(scratch/'verified'))
            self.assertTrue(any('retained at' in note for note in raised.exception.__notes__))
            retained=list(scratch.iterdir());self.assertEqual(len(retained),1)
            self.assertEqual((retained[0]/'original-client').read_bytes(),elf())

        with zipfile.ZipFile(io.BytesIO(fixture()[-1])) as z:info=z.read('go-build-info.txt')

        # A real outer scratch-FD close can fail after the retained inspection
        # completed. Its original error stays first and the original relative
        # directory is identified without retrying the descriptor close.
        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve();caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            real_dup,real_close=os.dup,os.close;borrowed=[];closed=[]
            first=OSError('original inspection scratch borrow close failure')
            def tracked_dup(fd):
                result=real_dup(fd)
                if fd==caller and not borrowed:borrowed.append(result)
                return result
            def failed_close(fd):
                closed.append(fd);real_close(fd)
                if borrowed and fd==borrowed[0]:raise first
            try:
                with patch.object(m.os,'dup',side_effect=tracked_dup), \
                     patch.object(m.os,'close',side_effect=failed_close), \
                     patch.object(m.subprocess,'check_output',return_value=info):
                    with self.assertRaises(OSError) as raised:
                        m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                self.assertIs(raised.exception,first);self.assertEqual(len(borrowed),1)
                self.assertEqual(closed.count(borrowed[0]),1)
                retained=list(scratch.glob('ynx-client-inspect-*/original-client'))
                self.assertEqual(len(retained),1);self.assertEqual(retained[0].read_bytes(),elf());os.fstat(caller)
                self.assertIn('original inspection scratch retained or status UNKNOWN under scratch at '+retained[0].parent.name,
                              getattr(first,'__notes__',()))
            finally:os.close(caller)

        # Once _consume succeeded, a failure closing either of its original
        # parent duplicates must preserve the same output and retained path.
        for failed_index in (0,1):
            with self.subTest(failed_outer_borrow=failed_index),tempfile.TemporaryDirectory() as directory:
                scratch=Path(directory).resolve();target=scratch/'verified'
                caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                real_dup,real_close=os.dup,os.close;borrowed=[];closed=[]
                first=OSError('original consume borrow close failure')
                def tracked_dup(fd):
                    result=real_dup(fd)
                    if fd==caller and len(borrowed)<2:borrowed.append(result)
                    return result
                def failed_close(fd):
                    closed.append(fd);real_close(fd)
                    if len(borrowed)==2 and fd==borrowed[failed_index]:raise first
                try:
                    with patch.object(m.os,'dup',side_effect=tracked_dup), \
                         patch.object(m.os,'close',side_effect=failed_close), \
                         patch.object(m.subprocess,'check_output',return_value=info):
                        with self.assertRaises(OSError) as raised:
                            m.consume(*fixture(),str(scratch),str(target),
                                      scratch_parent_fd=caller,verified_parent_fd=caller)
                    self.assertIs(raised.exception,first);self.assertEqual(len(borrowed),2)
                    self.assertEqual(closed.count(borrowed[failed_index]),1)
                    retained=list(scratch.glob('ynx-client-inspect-*/original-client'))
                    self.assertEqual(len(retained),1);self.assertEqual(retained[0].read_bytes(),elf())
                    relative=retained[0].relative_to(scratch).as_posix()
                    self.assertIn('original inspection DATA retained under scratch at '+relative,
                                  getattr(first,'__notes__',()))
                    self.assertTrue((target/'SOURCE.json').is_file());os.fstat(caller)
                finally:os.close(caller)

        # The real held inspection must already be retained when the real
        # verified-output mkdir is interrupted after creating its directory.
        # A failing annotation may not replace that original failure.
        class NoteFailure(InterruptedError):
            def add_note(self,note):raise RuntimeError('injected note failure')
        for note_fails in (False,True):
            with self.subTest(output_failure_note=note_fails),tempfile.TemporaryDirectory() as directory:
                scratch=Path(directory).resolve();target=scratch/'verified'
                caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                first=(NoteFailure if note_fails else InterruptedError)('original output mkdir interrupted')
                original_mkdir=os.mkdir;attempts=[]
                def interrupted_output(name,mode=0o777,*,dir_fd=None):
                    if name=='verified' and dir_fd is not None:
                        attempts.append(name)
                        original_mkdir(name,mode,dir_fd=dir_fd)
                        raise first
                    return original_mkdir(name,mode,dir_fd=dir_fd)
                try:
                    with patch.object(m.os,'mkdir',side_effect=interrupted_output), \
                         patch.object(m.subprocess,'check_output',return_value=info) as go:
                        with self.assertRaises(InterruptedError) as raised:
                            m.consume(*fixture(),str(scratch),str(target),
                                      scratch_parent_fd=caller,verified_parent_fd=caller)
                    self.assertIs(raised.exception,first);self.assertEqual(attempts,['verified']);self.assertEqual(go.call_count,1)
                    retained=list(scratch.glob('ynx-client-inspect-*/original-client'))
                    self.assertEqual(len(retained),1);self.assertEqual(retained[0].read_bytes(),elf())
                    self.assertTrue(target.is_dir());self.assertEqual(list(target.iterdir()),[]);os.fstat(caller)
                    if note_fails:
                        self.assertEqual(first.__dict__.get('ynxCleanupNoteStatus'),'UNKNOWN')
                    else:
                        relative=retained[0].relative_to(scratch).as_posix()
                        self.assertIn('original inspection DATA retained under scratch at '+relative,
                                      getattr(first,'__notes__',()))
                finally:os.close(caller)

        # A forged or malformed inspection receipt may not replace the real
        # output failure, or introduce an untrusted relative path in its notes.
        malformed=(None,{}, {'directory': [],'file':'original-client'},
                   {'directory':'../foreign','file':'original-client'},
                   {'directory':'ynx-client-inspect-'+'a'*32,'file':'../foreign'},
                   {'directory':'ynx-client-inspect-'+'g'*32,'file':'original-client'})
        for forged in malformed:
            with self.subTest(forged_retention=repr(forged)),tempfile.TemporaryDirectory() as directory:
                scratch=Path(directory).resolve();target=scratch/'verified'
                caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                first=InterruptedError('original output mkdir interrupted');attempts=[];original_mkdir=os.mkdir
                def interrupted_output(name,mode=0o777,*,dir_fd=None):
                    if name=='verified' and dir_fd is not None:
                        attempts.append(name);original_mkdir(name,mode,dir_fd=dir_fd);raise first
                    return original_mkdir(name,mode,dir_fd=dir_fd)
                try:
                    with patch.object(m.os,'mkdir',side_effect=interrupted_output), \
                         patch.object(m,'inspect_embedded',return_value=forged) as inspected:
                        with self.assertRaises(InterruptedError) as raised:
                            m.consume(*fixture(),str(scratch),str(target),
                                      scratch_parent_fd=caller,verified_parent_fd=caller)
                    self.assertIs(raised.exception,first);self.assertEqual(attempts,['verified'])
                    inspected.assert_called_once()
                    notes=getattr(first,'__notes__',())
                    self.assertIn('original inspection DATA location UNKNOWN',notes)
                    self.assertFalse(any('../foreign' in note for note in notes))
                    self.assertTrue(target.is_dir());self.assertEqual(list(target.iterdir()),[]);os.fstat(caller)
                finally:os.close(caller)

        # Legacy path entry keeps its original successful-cleanup behavior.
        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve()
            with patch.object(m.subprocess,'check_output',return_value=info):
                self.assertIsNone(m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch)))
            self.assertEqual(list(scratch.iterdir()),[])

        # Reject mutable aliases and inputs over the configured limit before
        # opening or creating any scratch object or starting Go. The reduced
        # test limit exercises the real bound without allocating 128 MiB.
        self.assertEqual(m.MAX_MEMBER,128 << 20)
        for mode in ('mutable','oversize'):
            with self.subTest(retained_input=mode),tempfile.TemporaryDirectory() as directory:
                scratch=Path(directory).resolve();caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                original_open=os.open;original_mkdir=os.mkdir
                payload=bytearray(elf()) if mode=='mutable' else elf()
                limit=len(payload)-1 if mode=='oversize' else m.MAX_MEMBER
                try:
                    with patch.object(m,'MAX_MEMBER',limit),patch.object(m.os,'open',wraps=original_open) as opened, \
                         patch.object(m.os,'mkdir',wraps=original_mkdir) as mkdir, \
                         patch.object(m.subprocess,'check_output') as no_go:
                        with self.assertRaisesRegex(ValueError,'retained inspection input exceeds bound'):
                            m.inspect_embedded(payload,info,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                        opened.assert_not_called();mkdir.assert_not_called();no_go.assert_not_called()
                    self.assertEqual(list(scratch.iterdir()),[]);os.fstat(caller)
                finally:os.close(caller)

        def check_retained(receipt,scratch,original,observed=None):
            self.assertIs(type(receipt),dict)
            name=receipt.get('directory')
            self.assertIs(type(name),str)
            self.assertRegex(name,r'^ynx-client-inspect-[0-9a-f]{32}$')
            self.assertEqual(receipt,dict(version='YNX-FRESH-CLIENT-INSPECTION-RETAINED/v1',
                directory=name,file='original-client',bytes=len(original),sha256=m.sha(original),
                fileFsyncReturned=True,directoryFsyncReturned=True,parentFsyncReturned=True,
                initialDirectoryIdentity='UNKNOWN',exclusiveParent='NOT_SUPPLIED',
                physicalResourceQualification='NOT_SUPPLIED',nameDeletion='NOT_ATTEMPTED'))
            directory=scratch/name;path=directory/'original-client'
            self.assertTrue(directory.is_dir());self.assertFalse(directory.is_symlink())
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode),0o700)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o600)
            self.assertEqual(path.stat().st_nlink,1)
            self.assertEqual(path.stat().st_size,len(original));self.assertEqual(path.read_bytes(),original)
            self.assertEqual(m.sha(path.read_bytes()),receipt['sha256'])
            if observed is not None:self.assertEqual((path.stat().st_dev,path.stat().st_ino),observed)
            return path

        # The low-level embedded inspection uses a borrowed scratch parent;
        # Go is a fake PUBLIC fixture and never executes the input binary.
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();scratch=root/'scratch';scratch.mkdir(mode=0o700)
            foreign=root/'foreign';foreign.mkdir(mode=0o700)
            fd=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            wrong=os.open(foreign,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            seen=[]
            try:
                def probe_held_reader(argv,**kwargs):
                    self.assertEqual(argv[:3],['go','version','-m'])
                    prefix='/proc/self/fd/' if sys.platform=='linux' else '/dev/fd/'
                    self.assertTrue(argv[3].startswith(prefix))
                    reader=int(argv[3][len(prefix):])
                    self.assertEqual(kwargs.get('pass_fds'),(reader,))
                    self.assertEqual(fcntl.fcntl(reader,fcntl.F_GETFL)&os.O_ACCMODE,os.O_RDONLY)
                    original=list(scratch.glob('ynx-client-inspect-*/original-client'))
                    self.assertEqual(len(original),1)
                    self.assertEqual((os.fstat(reader).st_dev,os.fstat(reader).st_ino),
                                     (original[0].stat().st_dev,original[0].stat().st_ino))
                    seen.append((os.fstat(reader).st_dev,os.fstat(reader).st_ino))
                    # A child or inspector may advance a shared offset. The
                    # original reader must be rewound before its own readback.
                    self.assertEqual(os.read(reader,7),elf()[:7])
                    return info
                with patch.object(m.subprocess,'check_output',side_effect=probe_held_reader) as tool, \
                     patch.object(m.os,'unlink',side_effect=AssertionError('held success must not unlink')), \
                     patch.object(m.os,'rmdir',side_effect=AssertionError('held success must not rmdir')):
                    receipt=m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=fd)
                self.assertEqual(tool.call_count,1);self.assertEqual(len(seen),1)
                retained=check_retained(receipt,scratch,elf(),seen[0]);os.fstat(fd)
                self.assertEqual(list(scratch.iterdir()),[retained.parent])
                with patch.object(m.subprocess,'check_output') as no_go:
                    with self.assertRaises((ValueError,RuntimeError,OSError)):
                        m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=wrong)
                    no_go.assert_not_called();self.assertEqual(list(foreign.iterdir()),[]);os.fstat(wrong)

                moved=root/'original-scratch'
                def replace_parent(argv,**kwargs):
                    scratch.rename(moved);scratch.mkdir(mode=0o700)
                    return info
                with patch.object(m.subprocess,'check_output',side_effect=replace_parent):
                    with self.assertRaises((ValueError,RuntimeError,OSError)):
                        m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=fd)
                self.assertEqual(list(scratch.iterdir()),[])
                self.assertEqual(len(list(moved.glob('ynx-client-inspect-*/original-client'))),2)
                self.assertEqual((moved/receipt['directory']/'original-client').read_bytes(),elf())
                os.fstat(fd)
            finally:os.close(wrong);os.close(fd)

        # Two independent inspections retain two distinct originals, with
        # explicit per-file and parent sync evidence and cumulative size.
        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve();caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            actual_sync=os.fsync;syncs=[]
            def synced(fd):
                info_fd=os.fstat(fd);syncs.append((info_fd.st_dev,info_fd.st_ino,info_fd.st_mode))
                return actual_sync(fd)
            try:
                with patch.object(m.subprocess,'check_output',return_value=info), \
                     patch.object(m.os,'fsync',side_effect=synced), \
                     patch.object(m.os,'unlink',side_effect=AssertionError('held success must not unlink')), \
                     patch.object(m.os,'rmdir',side_effect=AssertionError('held success must not rmdir')):
                    receipts=[m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                              for _ in range(2)]
                self.assertNotEqual(receipts[0]['directory'],receipts[1]['directory'])
                retained=[check_retained(item,scratch,elf()) for item in receipts]
                self.assertEqual(sum(item['bytes'] for item in receipts),2*len(elf()))
                self.assertEqual(sum(path.stat().st_size for path in retained),2*len(elf()))
                synced_identities={(dev,ino) for dev,ino,_ in syncs}
                for path in retained:
                    self.assertIn((path.stat().st_dev,path.stat().st_ino),synced_identities)
                    self.assertIn((path.parent.stat().st_dev,path.parent.stat().st_ino),synced_identities)
                self.assertIn((os.fstat(caller).st_dev,os.fstat(caller).st_ino),synced_identities)
                os.fstat(caller)
            finally:os.close(caller)

        # A post-Go directory or parent fsync failure keeps the original
        # first error and partial, with no name deletion or retry.
        for phase in ('directory','parent'):
            with self.subTest(retained_sync_failure=phase),tempfile.TemporaryDirectory() as directory:
                scratch=Path(directory).resolve();caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                actual_sync=os.fsync;go_calls=[];failures=[]
                def observed_go(*args,**kwargs):go_calls.append(1);return info
                def interrupted_sync(fd):
                    item=os.fstat(fd);parent=os.fstat(caller)
                    is_parent=(item.st_dev,item.st_ino)==(parent.st_dev,parent.st_ino)
                    if go_calls and stat.S_ISDIR(item.st_mode) and is_parent==(phase=='parent'):
                        failures.append(phase);raise OSError('original '+phase+' fsync failure')
                    return actual_sync(fd)
                try:
                    with patch.object(m.subprocess,'check_output',side_effect=observed_go), \
                         patch.object(m.os,'fsync',side_effect=interrupted_sync), \
                         patch.object(m.os,'unlink',side_effect=AssertionError('partial must not unlink')), \
                         patch.object(m.os,'rmdir',side_effect=AssertionError('partial must not rmdir')):
                        with self.assertRaisesRegex(OSError,'original '+phase+' fsync failure'):
                            m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                    self.assertEqual(go_calls,[1]);self.assertEqual(failures,[phase])
                    originals=list(scratch.glob('ynx-client-inspect-*/original-client'))
                    self.assertEqual(len(originals),1);self.assertEqual(originals[0].read_bytes(),elf());os.fstat(caller)
                finally:os.close(caller)

        # Use the real local Go executable and a real inherited file FD. The
        # input is the public host Go tool itself, not a client binary; this
        # control patches only client-specific ELF/build-identity validation
        # because the host tool can be Mach-O and is not the client. Existing
        # synthetic controls above continue to exercise those validations.
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();scratch=root/'scratch';scratch.mkdir(mode=0o700)
            self.assertIn(sys.platform,('darwin','linux'),'original Go FD path is not supported on this host')
            go_executable=shutil.which('go')
            self.assertIsNotNone(go_executable,'original Go executable is required')
            go_path=Path(go_executable).resolve(strict=True)
            source=root/'public-host-go';source.write_bytes(go_path.read_bytes());source.chmod(0o600)
            self.assertEqual(stat.S_IMODE(source.stat().st_mode),0o600)
            original_go=source.read_bytes()
            real_check_output=m.subprocess.check_output
            env={**os.environ,'GOTOOLCHAIN':'local'}
            declared=real_check_output([str(go_path),'version','-m',str(source)],stderr=m.subprocess.PIPE,timeout=30,env=env)
            self.assertIn(b'\n\tpath\tcmd/go\n',declared)
            caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);calls=[]
            def actual_go(argv,**kwargs):
                self.assertEqual(argv[:3],['go','version','-m'])
                reader=int(argv[3].rsplit('/',1)[1]);self.assertEqual(kwargs.get('pass_fds'),(reader,))
                self.assertEqual(fcntl.fcntl(reader,fcntl.F_GETFL)&os.O_ACCMODE,os.O_RDONLY)
                original_stat=os.fstat(reader)
                result=real_check_output(argv,**kwargs)
                calls.append((argv,result,(original_stat.st_dev,original_stat.st_ino)))
                return result
            try:
                with patch.object(m,'elf_valid'),patch.object(m,'info_valid'), \
                     patch.object(m.subprocess,'check_output',side_effect=actual_go),patch.dict(os.environ,{'GOTOOLCHAIN':'local'}):
                    receipt=m.inspect_embedded(original_go,declared,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                self.assertEqual(len(calls),1)
                self.assertEqual(calls[0][1].partition(b'\n')[2],declared.partition(b'\n')[2])
                check_retained(receipt,scratch,original_go,calls[0][2]);os.fstat(caller)
            finally:os.close(caller)

        # The held reader and directory entry must still identify the same
        # bytes after Go returns; reject replacement, truncation and bad output.
        with zipfile.ZipFile(io.BytesIO(fixture()[-1])) as z:info=z.read('go-build-info.txt')
        for mode in ('replace','truncate','go-short','alias-wrong'):
            with self.subTest(held_reader_fault=mode),tempfile.TemporaryDirectory() as directory:
                root=Path(directory).resolve();scratch=root/'scratch';scratch.mkdir(mode=0o700)
                caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                foreign=root/'foreign';foreign.write_bytes(elf())
                real_open=os.open;alias_calls=[];go_calls=[]
                prefix='/proc/self/fd/' if sys.platform=='linux' else '/dev/fd/'
                def open_original(path,flags,*args,**kwargs):
                    if mode=='alias-wrong' and str(path).startswith(prefix):
                        alias_calls.append(str(path));return real_open(foreign,flags,*args,**kwargs)
                    return real_open(path,flags,*args,**kwargs)
                def inspect_original(argv,**kwargs):
                    go_calls.append((argv,kwargs))
                    target=next(scratch.glob('ynx-client-inspect-*/original-client'))
                    if mode=='replace':
                        saved=target.with_name('original-retained');target.rename(saved)
                        target.write_bytes(elf())
                    elif mode=='truncate':
                        os.truncate(target,8)
                    return b'bad truncated Go output' if mode=='go-short' else info
                try:
                    with patch.object(m.os,'open',side_effect=open_original), \
                         patch.object(m.subprocess,'check_output',side_effect=inspect_original):
                        with self.assertRaises((ValueError,RuntimeError,OSError)):
                            m.inspect_embedded(elf(),info,m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                    self.assertEqual(len(go_calls),0 if mode=='alias-wrong' else 1)
                    if mode=='alias-wrong':self.assertEqual(len(alias_calls),1)
                    self.assertEqual(len(list(scratch.glob('ynx-client-inspect-*/original-client'))),1)
                    if mode=='replace':self.assertEqual(len(list(scratch.glob('ynx-client-inspect-*/original-retained'))),1)
                    os.fstat(caller)
                finally:os.close(caller)

        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve();caller=os.open(scratch,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            real_open=os.open;attempts=[]
            def interrupted_open(path,*args,**kwargs):
                if Path(path).name.startswith('ynx-client-inspect-') and kwargs.get('dir_fd') is not None:
                    attempts.append(str(path));raise InterruptedError('original scratch child open interrupted')
                return real_open(path,*args,**kwargs)
            try:
                with patch.object(m.os,'open',side_effect=interrupted_open),patch.object(m.subprocess,'check_output') as no_go:
                    with self.assertRaisesRegex(InterruptedError,'original scratch child open interrupted'):
                        m.inspect_embedded(elf(),b'',m.GO_VERSION,str(scratch),scratch_parent_fd=caller)
                self.assertEqual(len(attempts),1);no_go.assert_not_called();os.fstat(caller)
                retained=list(scratch.glob('ynx-client-inspect-*'))
                self.assertEqual(len(retained),1);self.assertEqual(list(retained[0].iterdir()),[])
            finally:os.close(caller)

    def test_inspection_replaced_inode_even_when_bytes_match(self):
        args=fixture()
        with zipfile.ZipFile(io.BytesIO(args[-1])) as z:info=z.read('go-build-info.txt')
        with tempfile.TemporaryDirectory() as directory:
            scratch=Path(directory).resolve()
            def swap(argv,**kwargs):
                path=Path(argv[3]);replacement=path.with_name('replacement');replacement.write_bytes(elf());replacement.replace(path);return info
            with patch.object(m.subprocess,'check_output',side_effect=swap):
                with self.assertRaisesRegex(ValueError,'binary changed during inspection'):
                    m.consume(*args,str(scratch),str(scratch/'verified'))

    def test_producer_exact_checkout_build_and_failure_preservation(self):
        original = fixture()
        with zipfile.ZipFile(io.BytesIO(original[-1])) as z:
            info=z.read('go-build-info.txt')
        with tempfile.TemporaryDirectory() as directory:
            directory=Path(directory).resolve();root=directory/'checkout';root.mkdir();out=directory/'original-data'
            calls=[]
            def check_output(argv,**kwargs):
                calls.append(argv)
                if argv==('git','rev-parse','HEAD'):return (m.CLIENT_COMMIT+'\n').encode()
                if argv==('git','rev-parse','HEAD^{tree}'):return (m.CLIENT_TREE+'\n').encode()
                if argv==('git','rev-parse','HEAD:third_party/cometbft'):return (m.CLIENT_FORK_TREE+'\n').encode()
                if argv==('git','rev-parse','HEAD:cmd/ynx-consensus-perf-client'):return (m.CLIENT_CODE_TREE+'\n').encode()
                if argv==('git','status','--porcelain','--untracked-files=all'):return b''
                if argv==('git','ls-files','--others','--ignored','--exclude-standard'):return b''
                if argv==('go','version'):return b'go version go1.26.11 linux/amd64\n'
                if list(argv[:3])==['go','version','-m']:return info
                raise AssertionError(argv)
            def run(argv,**kwargs):
                calls.append(argv);self.assertEqual(argv[2:8],['-mod=readonly','-p','1','-trimpath','-buildvcs=true','-o'])
                Path(argv[8]).write_bytes(elf())
            with patch.dict(m.os.environ,{**m.REQUIRED_BUILD_ENV,'GOSUMDB':'sum.golang.org'},clear=True),patch.object(m.subprocess,'check_output',side_effect=check_output),patch.object(m.subprocess,'run',side_effect=run):
                for field in ('HEAD', 'HEAD^{tree}', 'HEAD:third_party/cometbft', 'HEAD:cmd/ynx-consensus-perf-client'):
                    def wrong(argv,**kwargs):
                        if argv==('git','rev-parse',field):return b'f'*40+b'\n'
                        return check_output(argv,**kwargs)
                    with self.subTest(checkout=field),patch.object(m.subprocess,'check_output',side_effect=wrong),self.assertRaisesRegex(ValueError,'client source changed'):
                        m.produce(str(root),str(directory/('refused-'+str(len(calls)))),S,T,RUN,1,JOB)
                result=m.produce(str(root),str(out),S,T,RUN,1,JOB)
                self.assertEqual(result['files']['ynx-consensus-perf-client'],m.pin(elf()))
                self.assertEqual(set(p.name for p in out.iterdir()),m.MEMBERS)
                self.assertEqual(result['producerFiles'],{**{p.name:m.pin(p.read_bytes()) for p in out.iterdir()},'clientIdentity':m.client_identity()})
                with self.assertRaises(ValueError):m.produce(str(root),str(out),S,T,RUN,1,JOB)
                failed=Path(directory)/'failed'
                with patch.object(m.subprocess,'run',side_effect=RuntimeError('original build failure')):
                    with self.assertRaisesRegex(RuntimeError,'original build failure'):m.produce(str(root),str(failed),S,T,RUN,1,JOB)
                self.assertTrue(failed.is_dir())
                self.assertEqual(list(failed.iterdir()),[])
                with self.assertRaises(ValueError):m.produce(str(root),str(failed),S,T,RUN,1,JOB)
                swapped=directory/'swapped'
                def replacement(argv,**kwargs):
                    if list(argv[:3])==['go','version','-m']:
                        victim=Path(argv[3]);other=victim.with_name('replacement');other.write_bytes(elf());other.replace(victim)
                        return info
                    return check_output(argv,**kwargs)
                with patch.object(m.subprocess,'check_output',side_effect=replacement):
                    with self.assertRaisesRegex(ValueError,'identity changed before fsync'):
                        m.produce(str(root),str(swapped),S,T,RUN,1,JOB)
                self.assertTrue(swapped.is_dir())
                for leaf in sorted(m.MEMBERS):
                  for mode in ('same-size-write','replace','hardlink','mode'):
                    tampered=directory/('tampered-'+mode+'-'+leaf)
                    def tamper(outdir):
                        p=outdir/leaf
                        if mode=='same-size-write':p.write_bytes(b'x'*p.stat().st_size)
                        if mode=='replace':
                            old=p.read_bytes();p.unlink();p.write_bytes(old)
                        if mode=='hardlink':os.link(p,directory/('extra-link-'+leaf))
                        if mode=='mode':p.chmod(0o644)
                    with self.subTest(mode=mode,leaf=leaf),self.assertRaises(ValueError):
                        m.produce(str(root),str(tampered),S,T,RUN,1,JOB,_after_producer_files=tamper)
                    self.assertTrue(tampered.is_dir())
            self.assertEqual(sum(isinstance(c,list) and c[:2]==['go','build'] for c in calls),14)

if __name__=='__main__':unittest.main(verbosity=2)
