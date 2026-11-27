#!/usr/bin/env python3
"""Immutable same-run client DATA capsule; never a runtime or issuer grant.

Original authenticated GitHub transport and direct-needs identity are supplied by
caller. A later dispatch must independently qualify the completed original run.
Inspection revalidates independently pinned contents, not the original inode or
same-UID custody across actions; it cannot grant an operation or release right.
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import stat

import pq_fresh_client_same_run as core

VERSION='YNX-FRESH-CLIENT-CAPSULE-DATA/v3'
API='repos/JiahaoAlbus/YNX-Chain/actions/'
ROLES=('run','jobs','artifact','archive')


def private_dir(path):
    path=Path(path)
    core.need(path.is_absolute() and path.resolve(strict=True)==path,'canonical original private directory required')
    s=path.lstat()
    core.need(stat.S_ISDIR(s.st_mode) and s.st_uid==os.geteuid() and stat.S_IMODE(s.st_mode)==0o700,'private owner directory required')
    return path


def read(path,maximum,empty=False):
    with core.owned_fd(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)) as fd:
        before=os.fstat(fd); at=Path(path).lstat()
        key=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        core.need(stat.S_ISREG(before.st_mode) and before.st_uid==os.geteuid() and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and (empty or before.st_size>0) and before.st_size<=maximum and key(before)==key(at),'private original file required')
        data=[];length=0
        while True:
            chunk=os.read(fd,min(65536,maximum+1-length))
            if not chunk:break
            length+=len(chunk);core.need(length<=maximum,'private original exceeds bound');data.append(chunk)
        raw=b''.join(data)
        core.need(len(raw)==before.st_size and key(before)==key(os.fstat(fd))==key(Path(path).lstat()),'private original changed during read')
        return raw


def write(path,data):
    with core.owned_fd(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)) as fd:
        os.fchmod(fd,0o600);core.need(os.write(fd,data)==len(data),'capsule short write');os.fsync(fd)
        before=os.fstat(fd)
    core.need(read(path,max(len(data),1),True)==data and (before.st_dev,before.st_ino)==(path.lstat().st_dev,path.lstat().st_ino),'capsule write identity differs')


def synced(path):
    with core.owned_fd(os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)) as fd:
        before=os.fstat(fd); p=path.lstat()
        core.need((before.st_dev,before.st_ino)==(p.st_dev,p.st_ino),'capsule directory differs')
        os.fsync(fd)
        after=os.fstat(fd);p=path.lstat()
        core.need((before.st_dev,before.st_ino)==(after.st_dev,after.st_ino)==(p.st_dev,p.st_ino),'capsule directory changed')


def endpoints(binding):
    r=binding['runId'];a=binding['artifactId']
    return {'run':API+f'runs/{r}', 'jobs':API+f'runs/{r}/jobs?per_page=100',
            'artifact':API+f'artifacts/{a}', 'archive':API+f'artifacts/{a}/zip'}


def validate_evidence(role,entry,binding):
    core.need(set(entry)=={'stdout','stderr','result'},'original transport files required')
    result=core.parse(entry['result']);core.need(set(result)=={'version','endpoint','cause','exitCode','deadlineExceeded','cleanupDebt','files'} and
        result['version']=='YNX-GITHUB-ORIGINAL-READ/v1' and result['endpoint']==endpoints(binding)[role] and result['cause'] is None and
        type(result['exitCode']) is int and result['exitCode']==0 and result['deadlineExceeded'] is False and result['cleanupDebt']==[] and set(result['files'])=={'stdout','stderr'},'original API result differs')
    for name in ('stdout','stderr'):
        p=result['files'][name];b=entry[name]
        core.need(set(p)=={'bytes','sha256','redacted','observedBytes','truncated'} and type(p['bytes']) is int and type(p['observedBytes']) is int and p['bytes']==len(b)==p['observedBytes'] and p['sha256']==core.sha(b) and p['redacted'] is False and p['truncated'] is False,'original API stream differs')
    core.need(len(entry['stdout'])>0,'original API response missing')


def evidence(root,binding):
    root=private_dir(root);selected={};ep=endpoints(binding)
    dirs=list(root.iterdir());core.need(len(dirs)==4,'exact receiver evidence inventory required')
    for path in dirs:
        core.need(path.name.startswith('github-read-'),'unexpected evidence path')
        path=private_dir(path);core.need({x.name for x in path.iterdir()}=={'stdout.bin','stderr.bin','result.json'},'original transport evidence incomplete')
        result=read(path/'result.json',1<<20);obj=core.parse(result)
        role=next((k for k,v in ep.items() if obj.get('endpoint')==v),None)
        core.need(role is not None,'unexpected original endpoint')
        entry={'result':result,'stdout':read(path/'stdout.bin',core.MAX_ZIP if role=='archive' else 1<<20),'stderr':read(path/'stderr.bin',32768,True)}
        validate_evidence(role,entry,binding)
        core.need(role not in selected,'duplicate receive endpoint evidence')
        selected[role]=entry
    core.need(set(selected)==set(ROLES),'complete original API evidence required')
    return selected


def encode(value):return (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()


def seal(binding_raw,evidence_root,client_dir,output,scratch):
    binding=core.parse(binding_raw);evidence_root=private_dir(evidence_root);client_dir=private_dir(client_dir);scratch=private_dir(scratch)
    entries=evidence(evidence_root,binding)
    core.need({p.name for p in client_dir.iterdir()}==core.MEMBERS,'original verified client is not closed')
    original={name:read(client_dir/name,core.MAX_MEMBER if name=='ynx-consensus-perf-client' else 65536) for name in core.MEMBERS}
    output=Path(output);parent=private_dir(output.parent)
    core.need(output.is_absolute() and str(output)==os.path.abspath(str(output)) and not output.exists() and not output.is_symlink(),'fresh capsule required')
    core.need(all(output != source and source not in output.parents and scratch != source and source not in scratch.parents for source in (evidence_root,client_dir)), 'original source custody cannot contain new output or scratch')
    try:
        output.mkdir(mode=0o700);synced(parent);original_output=output.lstat();original_parent=parent.lstat()
        result=core.consume(*(core.parse(entries[x]['stdout']) for x in ('run','jobs','artifact')),binding,entries['archive']['stdout'],scratch,str(output/'client'))
        for name,raw in original.items():core.need(read(output/'client'/name,core.MAX_MEMBER if name=='ynx-consensus-perf-client' else 65536)==raw,'original verified client differs')
        leaves={'binding.json':binding_raw}
        for role in ROLES:
            for k,raw in entries[role].items():leaves[role+'.'+k]=raw
        for name,raw in leaves.items():write(output/name,raw)
        files={n:core.pin(v) for n,v in leaves.items()}; files.update({'client/'+n:core.pin(v) for n,v in original.items()})
        manifest=dict(version=VERSION,binding=binding,files=files,archive=result['archive'],originalRunStatus='captured-in-progress',**core.qualification_unknown(),sourceOnly=True,executionAuthorized=False,authorityGranted=False,publicDeployment=False,nodeStarted=False,runtimeExecuted=False,independentFinality=False)
        raw=encode(manifest);write(output/'CAPSULE.json',raw);synced(output);synced(parent)
        verify_files(output,manifest)
        core.need(read(output/'CAPSULE.json',1<<20)==raw and evidence(evidence_root,binding)==entries and
                  {name:read(client_dir/name,core.MAX_MEMBER if name=='ynx-consensus-perf-client' else 65536) for name in core.MEMBERS}==original and
                  (output.lstat().st_dev,output.lstat().st_ino)==(original_output.st_dev,original_output.st_ino) and
                  (parent.lstat().st_dev,parent.lstat().st_ino)==(original_parent.st_dev,original_parent.st_ino), 'original inputs or capsule directory changed')
        return dict(version=VERSION,manifestSHA256=core.sha(raw),originalRunStatus='captured-in-progress',**core.qualification_unknown(),sourceOnly=True,executionAuthorized=False,authorityGranted=False,publicDeployment=False,nodeStarted=False,runtimeExecuted=False,independentFinality=False)
    except BaseException as error:
        core.note_original(error,'partial capsule retained or creation UNKNOWN at ',output);raise


def verify_files(root,manifest,*,_held=None):
    root=private_dir(root)
    if _held is not None:core.need(_held.root==root,'original held capsule root differs')
    client=private_dir(root/'client') if _held is None else root/'client'
    expected={'binding.json'}|{r+'.'+k for r in ROLES for k in ('stdout','stderr','result')}|{'client/'+n for n in core.MEMBERS}
    core.need(type(manifest) is dict and set(manifest)=={'version','binding','files','archive','originalRunStatus',*core.qualification_unknown(),'sourceOnly','executionAuthorized','authorityGranted','publicDeployment','nodeStarted','runtimeExecuted','independentFinality'} and manifest['version']==VERSION and manifest['originalRunStatus']=='captured-in-progress' and all(manifest[k]==v for k,v in core.qualification_unknown().items()) and manifest['sourceOnly'] is True and all(manifest[k] is False for k in ('executionAuthorized','authorityGranted','publicDeployment','nodeStarted','runtimeExecuted','independentFinality')),'capsule scope differs')
    root_names,client_names=({p.name for p in root.iterdir()},{p.name for p in client.iterdir()}) if _held is None else _held.inventory()
    core.need(type(manifest['files']) is dict and set(manifest['files'])==expected and root_names=={n for n in expected if '/' not in n}|{'client','CAPSULE.json'} and client_names==core.MEMBERS,'capsule closed file set differs')
    result={}
    for name,pin in manifest['files'].items():
        maximum=core.MAX_ZIP if name=='archive.stdout' else core.MAX_MEMBER if name=='client/ynx-consensus-perf-client' else 1<<20
        raw=read(root/name,maximum,name.endswith('.stderr')) if _held is None else _held.read(name,maximum,name.endswith('.stderr'))
        core.need(type(pin) is dict and set(pin)=={'bytes','sha256'} and type(pin['bytes']) is int and pin['bytes']>=0 and
                  type(pin['sha256']) is str and re.fullmatch('[0-9a-f]{64}',pin['sha256']) is not None and
                  pin==core.pin(raw),'capsule original pin differs: '+name);result[name]=raw
    return result


class _HeldCapsule:
    """Bind capsule reads to held directory FDs, without granting issuer authority."""
    def __init__(self,root,held,client_fd):
        self.root,self.held,self.client_fd=root,held,client_fd
        self.client_before=os.fstat(client_fd)
        self.check()

    def check(self):
        self.held.check()
        info=os.fstat(self.client_fd)
        key=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid)
        core.need(stat.S_ISDIR(info.st_mode) and info.st_uid==os.geteuid() and
                  stat.S_IMODE(info.st_mode)==0o700 and info.st_dev==os.fstat(self.held.fd).st_dev and
                  key(self.client_before)==key(info)==
                  key(os.stat('client',dir_fd=self.held.fd,follow_symlinks=False))==
                  key((self.root/'client').lstat()),'original capsule client directory changed')
        self.held.check()

    def inventory(self):
        self.check()
        root_names=set(os.listdir(self.held.fd));client_names=set(os.listdir(self.client_fd))
        self.check()
        return root_names,client_names

    def read(self,name,maximum,empty=False):
        self.check()
        if name.startswith('client/'):
            leaf=name[len('client/'):];directory_fd=self.client_fd
            core.need(leaf in core.MEMBERS,'original capsule client member required')
        else:
            leaf=name;directory_fd=self.held.fd
            core.need(leaf in {'CAPSULE.json','binding.json'}|{r+'.'+k for r in ROLES for k in ('stdout','stderr','result')},
                      'original capsule member required')
        with _owned_capsule_leaf(directory_fd,leaf) as fd:
            before=os.fstat(fd)
            key=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
            core.need(stat.S_ISREG(before.st_mode) and before.st_uid==os.geteuid() and
                      stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and
                      before.st_dev==os.fstat(directory_fd).st_dev and
                      (empty or before.st_size>0) and before.st_size<=maximum and
                      key(before)==key(os.stat(leaf,dir_fd=directory_fd,follow_symlinks=False)),
                      'private original capsule file required')
            chunks=[];length=0
            while True:
                part=os.read(fd,min(65536,maximum+1-length))
                if not part:break
                length+=len(part);core.need(length<=maximum,'original capsule exceeds bound');chunks.append(part)
            raw=b''.join(chunks)
            core.need(len(raw)==before.st_size and key(before)==key(os.fstat(fd))==
                      key(os.stat(leaf,dir_fd=directory_fd,follow_symlinks=False)),
                      'original capsule file changed during read')
        self.check()
        return raw


@contextlib.contextmanager
def _owned_capsule_leaf(directory_fd,name):
    registered=False
    try:
        fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory_fd)
        with core.owned_fd(fd) as owned:
            registered=True
            yield owned
    except BaseException as error:
        if not registered:core.note_original(error,'original capsule leaf FD acquisition or registration UNKNOWN')
        raise


@contextlib.contextmanager
def held_capsule(root,supplied_fd):
    root=Path(root)
    with core.borrow_private_dir(root,supplied_fd) as held, \
         core._acquire_owned_fd(lambda:os.open('client',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=held.fd)) as client_fd:
        tree=_HeldCapsule(root,held,client_fd)
        yield tree
        tree.check()


@contextlib.contextmanager
def _owned_verified_leaf(directory_fd,name):
    registered=False
    try:
        fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory_fd)
        with core.owned_fd(fd) as owned:
            registered=True
            yield owned
    except BaseException as error:
        if not registered:core.note_original(error,'original verified leaf FD acquisition or registration UNKNOWN')
        raise


def _read_verified_at(directory_fd,name,maximum):
    """Read a verified leaf from the retained original directory FD."""
    core.need(name in core.MEMBERS,'original verified client name required')
    with _owned_verified_leaf(directory_fd,name) as fd:
        before=os.fstat(fd)
        key=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        core.need(stat.S_ISREG(before.st_mode) and before.st_uid==os.geteuid() and
                  stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and
                  0 < before.st_size <= maximum and
                  key(before)==key(os.stat(name,dir_fd=directory_fd,follow_symlinks=False)),
                  'original verified client file differs')
        chunks=[];length=0
        while True:
            chunk=os.read(fd,min(65536,maximum+1-length))
            if not chunk:break
            length+=len(chunk);core.need(length<=maximum,'original verified client exceeds bound');chunks.append(chunk)
        raw=b''.join(chunks)
        core.need(len(raw)==before.st_size and key(before)==key(os.fstat(fd))==
                  key(os.stat(name,dir_fd=directory_fd,follow_symlinks=False)),
                  'original verified client changed during read')
        return raw


def _inspection_retention(value,client_pin):
    """Validate local retained DATA without claiming durable or exclusive custody."""
    fields={'version','directory','file','bytes','sha256','fileFsyncReturned',
            'directoryFsyncReturned','parentFsyncReturned','initialDirectoryIdentity',
            'exclusiveParent','physicalResourceQualification','nameDeletion'}
    core.need(type(value) is dict and set(value)==fields and
              value['version']=='YNX-FRESH-CLIENT-INSPECTION-RETAINED/v1' and
              type(value['directory']) is str and
              re.fullmatch(r'ynx-client-inspect-[0-9a-f]{32}',value['directory']) is not None and
              value['file']=='original-client' and type(value['bytes']) is int and
              0 < value['bytes'] <= core.MAX_MEMBER and type(value['sha256']) is str and
              re.fullmatch('[0-9a-f]{64}',value['sha256']) is not None and
              {'bytes':value['bytes'],'sha256':value['sha256']}==client_pin and
              value['fileFsyncReturned'] is True and value['directoryFsyncReturned'] is True and
              value['parentFsyncReturned'] is True and value['initialDirectoryIdentity']=='UNKNOWN' and
              value['exclusiveParent']=='NOT_SUPPLIED' and value['physicalResourceQualification']=='NOT_SUPPLIED' and
              value['nameDeletion']=='NOT_ATTEMPTED','original inspection retention differs')
    return dict(value)


def _check_inspection_retained(parent,retention):
    """Stream-check the retained original under its held scratch parent."""
    parent.check()
    name=retention['directory']; leaf=retention['file']
    with core._acquire_owned_fd(lambda:os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent.fd)) as directory:
        before=os.fstat(directory)
        dkey=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid)
        def check_directory():
            parent.check()
            core.need(stat.S_ISDIR(before.st_mode) and before.st_uid==os.geteuid() and
                      stat.S_IMODE(before.st_mode)==0o700 and before.st_dev==os.fstat(parent.fd).st_dev and
                      dkey(before)==dkey(os.fstat(directory))==
                      dkey(os.stat(name,dir_fd=parent.fd,follow_symlinks=False))==
                      dkey((parent.path/name).lstat()),'original retained inspection directory changed')
        check_directory()
        with _owned_verified_leaf(directory,leaf) as fd:
            file_before=os.fstat(fd)
            fkey=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
            core.need(stat.S_ISREG(file_before.st_mode) and file_before.st_uid==os.geteuid() and
                      stat.S_IMODE(file_before.st_mode)==0o600 and file_before.st_nlink==1 and
                      file_before.st_dev==before.st_dev and file_before.st_size==retention['bytes'] and
                      fkey(file_before)==fkey(os.stat(leaf,dir_fd=directory,follow_symlinks=False)),
                      'original retained inspection file differs')
            digest=hashlib.sha256();length=0
            while True:
                chunk=os.read(fd,min(65536,retention['bytes']+1-length))
                if not chunk:break
                length+=len(chunk);core.need(length<=retention['bytes'],'original retained inspection file grew')
                digest.update(chunk)
            core.need(length==retention['bytes'] and digest.hexdigest()==retention['sha256'] and
                      fkey(file_before)==fkey(os.fstat(fd))==
                      fkey(os.stat(leaf,dir_fd=directory,follow_symlinks=False)),
                      'original retained inspection file changed')
        check_directory()


@contextlib.contextmanager
def _retention_notes(retained):
    try:
        yield
    except BaseException as error:
        if retained:
            receipt,verified=retained[0]
            prefix=('original retained inspection relative path: ' if verified else
                    'reported inspection retention relative path (verification UNKNOWN): ')
            core.note_original(error,prefix,receipt['directory']+'/'+receipt['file'])
        raise


def inspect(capsule,binding_raw,manifest_sha,scratch,verified_output,*,scratch_parent_fd=None,verified_parent_fd=None,capsule_root_fd=None,_retain_verified=None):
    root=private_dir(capsule);scratch=private_dir(scratch);verified_output=Path(verified_output)
    core.need(verified_output.is_absolute() and verified_output != root and root not in verified_output.parents and scratch != root and root not in scratch.parents,'original capsule cannot contain output or scratch')
    core.need((scratch_parent_fd is None)==(verified_parent_fd is None),'both original parent FDs required')
    core.need(_retain_verified is None or (scratch_parent_fd is not None and callable(_retain_verified)),
              'original verified client FD receiver requires both parent FDs')
    core.need(re.fullmatch('[0-9a-f]{64}',manifest_sha) is not None,'independent capsule SHA required')
    known_retention=[]
    with _retention_notes(known_retention),contextlib.ExitStack() as stack:
        held_scratch=held_parent=held_input=None;retained=[]
        if scratch_parent_fd is not None:
            held_scratch=stack.enter_context(core.borrow_private_dir(scratch,scratch_parent_fd))
            held_parent=stack.enter_context(core.borrow_private_dir(verified_output.parent,verified_parent_fd))
        if capsule_root_fd is not None:
            held_input=stack.enter_context(held_capsule(root,capsule_root_fd))
        def read_manifest():
            return read(root/'CAPSULE.json',1<<20) if held_input is None else held_input.read('CAPSULE.json',1<<20)
        def read_files(manifest):
            return verify_files(root,manifest) if held_input is None else verify_files(root,manifest,_held=held_input)
        raw=read_manifest();core.need(core.sha(raw)==manifest_sha,'independent capsule SHA differs')
        manifest=core.parse(raw);files=read_files(manifest);binding=core.parse(binding_raw)
        core.need(files['binding.json']==binding_raw and manifest['binding']==binding,'direct needs binding differs')
        entries={role:{k:files[role+'.'+k] for k in ('stdout','stderr','result')} for role in ROLES}
        for role in ROLES:validate_evidence(role,entries[role],binding)
        def retain(fd):
            core.need(not retained,'original verified client FD repeated')
            registered=False
            try:
                duplicate=os.dup(fd)
                stack.enter_context(core.owned_fd(duplicate))
                registered=True
                retained.append((duplicate,os.fstat(duplicate)))
                if _retain_verified is not None:_retain_verified(duplicate)
            except BaseException as error:
                if not registered:core.note_original(error,'original verified client FD acquisition UNKNOWN')
                raise
        args=(*(core.parse(entries[x]['stdout']) for x in ('run','jobs','artifact')),binding,entries['archive']['stdout'],scratch,verified_output)
        if held_input is not None:held_input.check()
        if held_scratch is None:
            result=core.consume(*args)
            core.need('inspectionRetention' not in result,'legacy inspection retention differs')
        else:
            held_scratch.check();held_parent.check()
            result=core.consume(*args,scratch_parent_fd=held_scratch.fd,verified_parent_fd=held_parent.fd,_retain_verified=retain)
            core.need(len(retained)==1,'original verified client FD not retained')
            retention=_inspection_retention(result.get('inspectionRetention'),manifest['files']['client/ynx-consensus-perf-client'])
            known_retention.append((retention,False))
            _check_inspection_retained(held_scratch,retention)
            known_retention[0]=(retention,True)
        if held_input is not None:held_input.check()
        def check_verified():
            if held_parent is None:return
            held_scratch.check();held_parent.check()
            fd,before=retained[0];now=os.fstat(fd)
            path=os.stat(verified_output.name,dir_fd=held_parent.fd,follow_symlinks=False)
            key=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid)
            core.need(stat.S_ISDIR(now.st_mode) and now.st_uid==os.geteuid() and stat.S_IMODE(now.st_mode)==0o700 and
                      key(before)==key(now)==key(path)==key(verified_output.lstat()),'original verified client directory changed')
        check_verified()
        for name in core.MEMBERS:
            maximum=core.MAX_MEMBER if name=='ynx-consensus-perf-client' else 65536
            observed=read(verified_output/name,maximum) if held_parent is None else _read_verified_at(retained[0][0],name,maximum)
            core.need(result['files'][name]==manifest['files']['client/'+name] and observed==files['client/'+name], 'capsule verified client differs')
            check_verified()
        core.need(result['archive']==manifest['archive'] and read_files(manifest)==files and read_manifest()==raw,'original capsule changed during inspection')
        check_verified()
        response=dict(version=VERSION,manifestSHA256=manifest_sha,verifiedOutput=str(verified_output),originalRunStatus='captured-in-progress',**core.qualification_unknown(),sourceOnly=True,executionAuthorized=False,authorityGranted=False,publicDeployment=False,nodeStarted=False,runtimeExecuted=False,independentFinality=False)
        if held_scratch is not None:response['inspectionRetention']=retention
        return response


def main():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest='mode',required=True)
    s=sub.add_parser('seal');s.add_argument('--binding',required=True);s.add_argument('--evidence-root',required=True);s.add_argument('--client-dir',required=True);s.add_argument('--output',required=True);s.add_argument('--scratch-parent',required=True)
    i=sub.add_parser('inspect');i.add_argument('--capsule',required=True);i.add_argument('--binding',required=True);i.add_argument('--manifest-sha256',required=True);i.add_argument('--scratch-parent',required=True);i.add_argument('--verified-output',required=True);i.add_argument('--capsule-root-fd',type=int)
    a=p.parse_args();binding=read(a.binding,1<<20)
    if a.mode=='seal':result=seal(binding,a.evidence_root,a.client_dir,a.output,a.scratch_parent)
    else:result=inspect(a.capsule,binding,a.manifest_sha256,a.scratch_parent,a.verified_output,capsule_root_fd=a.capsule_root_fd)
    print(json.dumps(result,sort_keys=True))

if __name__=='__main__':main()
