#!/usr/bin/env python3
"""Same-run public client DATA. Caller must supply authenticated GitHub API responses.

Does not confer release, process, transaction or network authority. The caller
owns HTTPS/authenticated API retrieval, same-run needs binding, resource limits,
and workflow completion qualification; this module never fetches network data.
"""
import argparse
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile

CLIENT_COMMIT = '491188519d038b361ce04faa80137e79a409bd0e'
CLIENT_TREE = '1f1ee4d9c0fdafc258f9a64ceaa3548efcac028d'
CLIENT_FORK_TREE = '3dc2cd40c99512ae628714d17ddb4dab2692e8c6'
CLIENT_CODE_TREE = '19b9fafcfbb3f434b9ff745fb785afb1d0741247'
VERSION = 'YNX-SAME-RUN-PERF-CLIENT-DATA/v2'
GO_VERSION = 'go version go1.26.11 linux/amd64'
REQUIRED_BUILD_ENV = {'GOENV':'off','GOWORK':'off','GOTOOLCHAIN':'local','GOFLAGS':'',
    'GOEXPERIMENT':'','GO111MODULE':'on','GOOS':'linux','GOARCH':'amd64','GOAMD64':'v1','CGO_ENABLED':'1','CC':'gcc'}
EMPTY_BUILD_ENV = ('CGO_CFLAGS','CGO_CPPFLAGS','CGO_CXXFLAGS','CGO_LDFLAGS','CGO_FFLAGS',
    'CGO_CFLAGS_ALLOW','CGO_CFLAGS_DISALLOW','CGO_CPPFLAGS_ALLOW','CGO_CPPFLAGS_DISALLOW',
    'CGO_CXXFLAGS_ALLOW','CGO_CXXFLAGS_DISALLOW','CGO_LDFLAGS_ALLOW','CGO_LDFLAGS_DISALLOW',
    'CGO_FFLAGS_ALLOW','CGO_FFLAGS_DISALLOW','GO_EXTLINK_ENABLED','GCCGO','GODEBUG','GOCACHEPROG',
    'GOINSECURE','GONOSUMDB','GONOPROXY','GOPRIVATE','GCC_EXEC_PREFIX','COMPILER_PATH',
    'LIBRARY_PATH','CPATH','C_INCLUDE_PATH','CPLUS_INCLUDE_PATH','OBJC_INCLUDE_PATH',
    'LD_PRELOAD','LD_LIBRARY_PATH','DYLD_INSERT_LIBRARIES','DYLD_LIBRARY_PATH')
REPO_ID = 1285041796
REPO_NAME = 'JiahaoAlbus/YNX-Chain'
WORKFLOW_ID = 322643672
HEAD_BRANCH = 'codex/ynx-pq-perf-integration'
JOB_NAME = 'Fresh performance client source DATA'
CHECKOUT = 'Checkout exact client source'
BUILD = 'Build original client without executing it'
UPLOAD = 'Upload exact client DATA'
ARTIFACT_PREFIX = 'ynx-fresh-client-data'
MAX_ZIP = 64 << 20
MAX_MEMBER = 128 << 20
MEMBERS = {'SOURCE.json', 'ynx-consensus-perf-client', 'go-build-info.txt'}


def need(ok, message):
    if not ok:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def pin(raw):
    return {'bytes': len(raw), 'sha256': sha(raw)}


def client_identity():
    return dict(clientCommit=CLIENT_COMMIT, clientTree=CLIENT_TREE,
                clientForkTree=CLIENT_FORK_TREE, clientCodeTree=CLIENT_CODE_TREE)


def qualification_unknown():
    return dict(clientSecurityQualification='NOT_SUPPLIED', pqInteroperability='NOT_SUPPLIED',
                normalRunCompletion='NOT_SUPPLIED')


def validate_producer_files(files):
    need(type(files) is dict and set(files) == MEMBERS | {'clientIdentity'}, 'direct needs producer member pins differ')
    need(files['clientIdentity'] == client_identity(), 'direct needs client identity differs')
    for name in MEMBERS:
        item = files[name]
        limit = MAX_MEMBER if name == 'ynx-consensus-perf-client' else 65536
        need(type(item) is dict and set(item) == {'bytes', 'sha256'} and
             type(item['bytes']) is int and 0 < item['bytes'] <= limit and
             type(item['sha256']) is str and re.fullmatch('[0-9a-f]{64}', item['sha256']) is not None,
             'direct needs producer member pins differ')


def parse(raw):
    def pairs(items):
        out = {}
        for key, value in items:
            need(key not in out, 'duplicate JSON field')
            out[key] = value
        return out
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite JSON')))


def note_original(error, prefix, detail=None):
    """Preserve the first exception even if cleanup-detail reporting fails.

    The marker is best effort: an exception may also refuse attribute writes.
    In either case a failed annotation leaves cleanup reporting UNKNOWN; it
    does not establish that a descriptor was closed or a debt was recorded.
    """
    incomplete = False
    try:
        message = prefix if detail is None else prefix + str(detail)
    except BaseException:
        incomplete = True
        message = prefix + '<detail unavailable: UNKNOWN>'
    try:
        before = getattr(error, '__notes__', None)
        if before is not None and type(before) is not list:
            raise TypeError('original exception notes are not a list')
        count = 0 if before is None else len(before)
        error.add_note(message)
        after = getattr(error, '__notes__', None)
        if type(after) is not list or len(after) != count + 1 or after[-1] != message:
            incomplete = True
    except BaseException:
        incomplete = True
    if incomplete:
        try:
            error.__dict__['ynxCleanupNoteStatus'] = 'UNKNOWN'
        except BaseException:
            pass
    return not incomplete


@contextlib.contextmanager
def owned_fd(fd, closer=None):
    error = None
    try:
        yield fd
    except BaseException as exc:
        error = exc
        raise
    finally:
        try:
            (closer or os.close)(fd)
        except BaseException as close_error:
            if error is None:
                raise
            note_original(error, 'additional close failure: ', close_error)


@contextlib.contextmanager
def _acquire_owned_fd(acquire):
    """Do not guess an FD when acquisition or registration is interrupted."""
    registered = False
    try:
        fd = acquire()
        with owned_fd(fd) as owned:
            registered = True
            yield owned
    except BaseException as error:
        if not registered:
            note_original(error, 'FD acquisition/registration UNKNOWN')
        raise


def _dir_identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid)


class _BorrowedPrivateDir:
    def __init__(self, path, fd, expected):
        self.path, self.fd, self.expected = path, fd, expected
        self.check()

    def check(self):
        info = os.fstat(self.fd)
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and
             stat.S_IMODE(info.st_mode) == 0o700 and
             _dir_identity(info) == self.expected == _dir_identity(self.path.lstat()),
             'private original directory FD differs')


@contextlib.contextmanager
def borrow_private_dir(path, supplied_fd):
    """Hold a borrowed directory; its issuer and first capture remain UNKNOWN."""
    path = Path(path)
    need(type(supplied_fd) is int and supplied_fd >= 0, 'original directory FD required')
    need(path.is_absolute() and path.resolve(strict=True) == path, 'canonical private directory required')
    original = os.fstat(supplied_fd)
    registered = False
    with contextlib.ExitStack() as stack:
        try:
            fd = os.dup(supplied_fd)
            stack.enter_context(owned_fd(fd))
            registered = True
        except BaseException as error:
            if not registered:
                note_original(error, 'original directory FD acquisition or registration UNKNOWN')
            raise
        held = _BorrowedPrivateDir(path, fd, _dir_identity(original))
        yield held
        held.check()


def bounded(path, limit, *, _close=None):
    with owned_fd(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK),_close) as fd:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= limit, 'input file bounds')
        chunks=[];total=0
        while True:
            chunk=os.read(fd,min(1 << 20,limit+1-total))
            if not chunk:break
            total+=len(chunk);chunks.append(chunk)
            if total > limit:break
        raw=b''.join(chunks)
        after = os.fstat(fd)
        need(len(raw) == before.st_size and len(raw) <= limit and
             (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns) ==
             (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns), 'input changed during read')
        return raw


def hex40(x):
    return isinstance(x, str) and re.fullmatch('[0-9a-f]{40}', x) is not None


def integer(x):
    return type(x) is int and x > 0


def reject_boolean_api_integers(value):
    numeric = {'id','run_id','run_attempt','run_number','workflow_id','check_suite_id',
               'repository_id','head_repository_id','size_in_bytes','total_count',
               'number','runner_id','runner_group_id'}
    if type(value) is dict:
        for key, item in value.items():
            if key in numeric:
                need(type(item) is not bool, 'boolean in integer API field')
            reject_boolean_api_integers(item)
    elif type(value) is list:
        for item in value:
            reject_boolean_api_integers(item)


def info_valid(raw, go_version):
    text = raw.decode('utf-8')
    version = go_version.split()[2]
    lines = text.splitlines()
    need(len(raw) <= 65536 and lines and lines[0].endswith(': '+version), 'original Go version differs')
    need(lines.count('\tpath\tgithub.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-perf-client') == 1, 'client Go path differs')
    fields = {}
    for line in lines[1:]:
        if line.startswith('\tbuild\t'):
            value = line[len('\tbuild\t'):]
            need('=' in value, 'malformed build field')
            key, val = value.split('=', 1)
            need(key not in fields, 'duplicate build field')
            fields[key] = val
    expected = {'vcs.revision': CLIENT_COMMIT, 'vcs.modified': 'false', 'GOOS': 'linux',
                'GOARCH': 'amd64', 'GOAMD64': 'v1', 'vcs': 'git', '-trimpath': 'true', '-buildmode': 'exe', '-compiler': 'gc', 'CGO_ENABLED': '1'}
    need(all(fields.get(k) == v for k, v in expected.items()), 'original client build fields differ')


def elf_valid(raw):
    need(len(raw) >= 64 and raw[:7] == b'\x7fELF\x02\x01\x01' and
         struct.unpack_from('<H', raw, 16)[0] in (2, 3) and struct.unpack_from('<H', raw, 18)[0] == 62 and
         struct.unpack_from('<I', raw, 20)[0] == 1, 'client must be ELF64 little-endian x86_64 executable')


def metadata(run, jobs, artifact, binding):
    for original in (run,jobs,artifact):
        reject_boolean_api_integers(original)
    need(set(binding) == {'sourceCommit','sourceTree','runId','attempt','producerJobId','artifactId','artifactDigest','goVersion','producerFiles'}, 'binding shape')
    source, tree = binding['sourceCommit'], binding['sourceTree']
    run_id, attempt, job_id, artifact_id = (binding[x] for x in ('runId','attempt','producerJobId','artifactId'))
    digest = binding['artifactDigest']
    validate_producer_files(binding['producerFiles'])
    need(hex40(source) and hex40(tree) and all(integer(x) for x in (run_id, attempt, job_id, artifact_id)) and attempt == 1 and
         isinstance(digest,str) and re.fullmatch('sha256:[0-9a-f]{64}',digest) and
         binding['goVersion'] == GO_VERSION, 'binding values')
    need(type(run.get('id')) is int and run.get('id') == run_id and run.get('head_sha') == source and run.get('event') == 'push' and
         type(run.get('workflow_id')) is int and run.get('workflow_id') == WORKFLOW_ID and run.get('head_branch') == HEAD_BRANCH and
         run.get('run_attempt') == 1 and type(run.get('run_attempt')) is int and run.get('status') == 'in_progress' and
         run.get('path') == '.github/workflows/resource-market-ci.yml' and
         all(type(run.get(key,{}).get('id')) is int and run[key].get('id') == REPO_ID and run[key].get('full_name') == REPO_NAME and run[key].get('fork') is False for key in ('repository','head_repository')),
         'same-run metadata differs')
    need(type(jobs.get('total_count')) is int and type(jobs.get('jobs')) is list and jobs['total_count'] == len(jobs['jobs']) and
         all(integer(j.get('id')) and type(j.get('run_id')) is int and j.get('run_id') == run_id and
             type(j.get('run_attempt')) is int and j.get('run_attempt') == attempt and j.get('head_sha') == source for j in jobs['jobs']) and
         len({j['id'] for j in jobs['jobs']}) == len(jobs['jobs']), 'incomplete or foreign original job inventory')
    found = [j for j in jobs['jobs'] if j.get('name') == JOB_NAME]
    need(len(found) == 1 and type(found[0].get('id')) is int and found[0].get('id') == job_id and type(found[0].get('run_id')) is int and found[0].get('run_id') == run_id and
         type(found[0].get('run_attempt')) is int and found[0].get('run_attempt') == 1 and found[0].get('head_sha') == source and
         found[0].get('status') == 'completed' and found[0].get('conclusion') == 'success', 'producer job differs')
    for name in (CHECKOUT, BUILD, UPLOAD):
        matches = [s for s in found[0].get('steps',[]) if s.get('name') == name]
        need(len(matches) == 1 and matches[0].get('status') == 'completed' and matches[0].get('conclusion') == 'success', 'producer step differs')
    numbers = [next(s.get('number') for s in found[0]['steps'] if s.get('name') == name) for name in (CHECKOUT, BUILD, UPLOAD)]
    need(all(integer(s.get('number')) for s in found[0]['steps']) and len({s['number'] for s in found[0]['steps']}) == len(found[0]['steps']) and all(integer(n) for n in numbers) and numbers == sorted(set(numbers)), 'producer step order differs')
    name = f'{ARTIFACT_PREFIX}-{source}-{run_id}-{attempt}'
    owner = artifact.get('workflow_run',{})
    need(type(artifact.get('id')) is int and artifact.get('id') == artifact_id and artifact.get('name') == name and artifact.get('expired') is False and
         artifact.get('digest') == digest and integer(artifact.get('size_in_bytes')) and artifact['size_in_bytes'] <= MAX_ZIP and
         type(owner.get('id')) is int and owner.get('id') == run_id and owner.get('head_sha') == source and
         type(owner.get('repository_id')) is int and owner.get('repository_id') == REPO_ID and
         type(owner.get('head_repository_id')) is int and owner.get('head_repository_id') == REPO_ID and owner.get('head_branch') == HEAD_BRANCH, 'producer artifact differs')
    return name


def _inspect_embedded_held(binary, declared, version, scratch_parent, supplied_fd):
    need(type(binary) is bytes and 0 < len(binary) <= MAX_MEMBER,
         'immutable retained inspection input exceeds bound')
    known = []
    try:
        return _inspect_embedded_held_inner(binary, declared, version, scratch_parent, supplied_fd, known)
    except BaseException as error:
        if known:
            note_original(error, 'original inspection scratch retained or status UNKNOWN under scratch at ', known[0])
        else:
            note_original(error, 'original inspection scratch location or creation UNKNOWN')
        raise


def _inspect_embedded_held_inner(binary, declared, version, scratch_parent, supplied_fd, known):
    parent = Path(scratch_parent)
    with borrow_private_dir(parent, supplied_fd) as held:
        name = 'ynx-client-inspect-' + secrets.token_hex(16)
        directory = parent / name
        path = directory / 'original-client'
        try:
            held.check()
            os.mkdir(name, 0o700, dir_fd=held.fd)
            known.append(name)
            with _acquire_owned_fd(lambda: os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                                                   dir_fd=held.fd)) as directory_fd:
                initial = os.fstat(directory_fd)
                def check_directory():
                    held.check()
                    need(stat.S_ISDIR(initial.st_mode) and initial.st_uid == os.geteuid() and
                         stat.S_IMODE(initial.st_mode) == 0o700 and
                         initial.st_dev == os.fstat(held.fd).st_dev and
                         _dir_identity(initial) == _dir_identity(os.fstat(directory_fd)) ==
                         _dir_identity(os.stat(name, dir_fd=held.fd, follow_symlinks=False)) ==
                         _dir_identity(directory.lstat()), 'original inspection directory changed')
                def identity(st):
                    return (st.st_dev, st.st_ino, st.st_mode, st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
                check_directory()
                with _acquire_owned_fd(lambda: os.open('original-client', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                                       0o600, dir_fd=directory_fd)) as fd:
                    os.fchmod(fd, 0o600)
                    need(os.write(fd, binary) == len(binary), 'binary scratch short write')
                    os.fsync(fd)
                    original = identity(os.fstat(fd))
                    need(original == identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)) ==
                         identity(path.lstat()) and original[3] == 1, 'binary path identity differs')
                    check_directory()
                    with _acquire_owned_fd(lambda: os.open('original-client', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                                                           dir_fd=directory_fd)) as reader:
                        need(original == identity(os.fstat(fd)) == identity(os.fstat(reader)) ==
                             identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)) ==
                             identity(path.lstat()), 'binary changed during inspection')
                        import fcntl
                        need(fcntl.fcntl(reader, fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY,
                             'original inspection FD must be read-only')
                        if sys.platform.startswith('linux'):
                            alias = '/proc/self/fd/' + str(reader)
                        elif sys.platform == 'darwin':
                            alias = '/dev/fd/' + str(reader)
                        else:
                            raise ValueError('original inspection FD path unsupported')
                        def check_alias():
                            # Darwin's /dev/fd stat may describe devfs rather
                            # than the open file; fstat the opened alias itself.
                            with _acquire_owned_fd(lambda: os.open(alias, os.O_RDONLY | os.O_NONBLOCK)) as probe:
                                need(original == identity(os.fstat(probe)), 'original inspection FD path differs')
                        check_alias()
                        # The Go process inherits this read-only FD. Its /proc or
                        # /dev/fd namespace remains an external assumption; a
                        # source-only result cannot establish issuer or process-domain custody.
                        observed = subprocess.check_output(['go', 'version', '-m', alias], stderr=subprocess.PIPE,
                                                           timeout=30, pass_fds=(reader,))
                        info_valid(observed, version)
                        info_valid(declared, version)
                        need(observed.partition(b'\n')[2] == declared.partition(b'\n')[2], 'embedded and declared buildinfo differs')
                        check_directory()
                        check_alias()
                        need(original == identity(os.fstat(fd)) == identity(os.fstat(reader)) ==
                             identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)) ==
                             identity(path.lstat()), 'binary changed during inspection')
                        os.lseek(reader, 0, os.SEEK_SET)
                        pieces, total = [], 0
                        while True:
                            piece = os.read(reader, min(1 << 20, len(binary) + 1 - total))
                            if not piece:
                                break
                            pieces.append(piece); total += len(piece)
                            need(total <= len(binary), 'binary changed during inspection')
                        need(b''.join(pieces) == binary and original == identity(os.fstat(reader)) ==
                             identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)),
                             'binary changed during inspection')
                    check_directory()
                    need(original == identity(os.fstat(fd)) ==
                         identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)),
                         'binary changed during inspection')
                # Conditional unlink by inode is unavailable. Retain the
                # original inspection DATA instead of deleting a name that may
                # have been replaced. This changes the successful scratch
                # contract and does not establish first-open or issuer custody.
                check_directory()
                need(original == identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)),
                     'binary changed before retention')
                os.fsync(directory_fd)
                os.fsync(held.fd)
                check_directory()
                need(original == identity(os.stat('original-client', dir_fd=directory_fd, follow_symlinks=False)),
                     'binary changed during retention')
                return dict(version='YNX-FRESH-CLIENT-INSPECTION-RETAINED/v1', directory=name,
                            file='original-client', bytes=len(binary), sha256=sha(binary),
                            fileFsyncReturned=True, directoryFsyncReturned=True, parentFsyncReturned=True,
                            initialDirectoryIdentity='UNKNOWN', exclusiveParent='NOT_SUPPLIED',
                            physicalResourceQualification='NOT_SUPPLIED', nameDeletion='NOT_ATTEMPTED')
        except BaseException as error:
            note_original(error, 'original private inspection data retained or cleanup UNKNOWN at ', directory)
            raise


def inspect_embedded(binary, declared, version, scratch_parent, *, scratch_parent_fd=None):
    elf_valid(binary)
    if scratch_parent_fd is not None:
        return _inspect_embedded_held(binary, declared, version, scratch_parent, scratch_parent_fd)
    parent = Path(scratch_parent)
    need(parent.is_absolute() and parent.resolve(strict=True) == parent and parent.is_dir(), 'original private scratch parent required')
    info = parent.stat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0, 'private scratch parent required')
    directory = Path(tempfile.mkdtemp(prefix='ynx-client-inspect-', dir=parent))
    path = directory/'original-client'
    try:
        with owned_fd(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)) as fd:
            os.fchmod(fd,0o600)
            need(os.write(fd,binary) == len(binary), 'binary scratch short write')
            os.fsync(fd)
            def identity(st):
                return (st.st_dev,st.st_ino,st.st_mode,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
            original = identity(os.fstat(fd))
            need(original == identity(path.lstat()) and original[3] == 1, 'binary path identity differs')
            observed = subprocess.check_output(['go','version','-m',str(path)],stderr=subprocess.PIPE,timeout=30)
            info_valid(observed, version)
            info_valid(declared, version)
            need(observed.partition(b'\n')[2] == declared.partition(b'\n')[2], 'embedded and declared buildinfo differs')
            need(original == identity(os.fstat(fd)) == identity(path.lstat()) and bounded(path,MAX_MEMBER) == binary and
                 original == identity(path.lstat()), 'binary changed during inspection')
    except BaseException as error:
        note_original(error, 'original private inspection data retained at ', directory)
        raise
    path.unlink()
    directory.rmdir()


def write_verified(output, originals, *, verified_parent_fd=None, _retain_verified=None,
                   _write=os.write, _sync=os.fsync, _close=os.close, _after_file=None):
    """Retain the exact validated three DATA leaves; never remove partials."""
    target = Path(output)
    need(target.is_absolute() and str(target) == os.path.abspath(str(target)) and
         target.name not in ('', '.', '..') and target.parent.resolve(strict=True) == target.parent,
         'canonical fresh output required')
    need(set(originals) == MEMBERS, 'validated originals required')
    need(verified_parent_fd is None or (type(verified_parent_fd) is int and verified_parent_fd >= 0),
         'original verified parent FD required')
    need(_retain_verified is None or callable(_retain_verified), 'original verified FD callback required')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    descriptors = []
    first = None
    pins = {}
    close_pending = False
    def acquire(open_original):
        registered = False
        try:
            fd = open_original()
            descriptors.append(fd)
            registered = True
            return fd
        except BaseException as error:
            if not registered:
                note_original(error, 'FD acquisition/registration UNKNOWN')
            raise
    def close(fd):
        nonlocal close_pending
        # Detach before attempting close. An interruption after close returns
        # must never cause the same descriptor number to be closed again.
        close_pending = True
        descriptors.remove(fd)
        _close(fd)
        close_pending = False
    def identity(info):
        return (info.st_dev,info.st_ino,info.st_mode,info.st_uid)
    try:
        original_parent = os.fstat(verified_parent_fd) if verified_parent_fd is not None else None
        parent = acquire(lambda: os.open(target.parent, flags) if verified_parent_fd is None else os.dup(verified_parent_fd))
        parent_info = os.fstat(parent)
        need(stat.S_ISDIR(parent_info.st_mode) and parent_info.st_uid == os.geteuid() and parent_info.st_mode & 0o077 == 0 and
             identity(parent_info) == identity(target.parent.lstat()) and
             (original_parent is None or identity(original_parent) == identity(parent_info)), 'private original output parent required')
        os.mkdir(target.name, 0o700, dir_fd=parent)
        directory = acquire(lambda: os.open(target.name, flags, dir_fd=parent))
        directory_info = os.fstat(directory)
        def check_directories():
            need(identity(parent_info) == identity(os.fstat(parent)) == identity(target.parent.lstat()) and
                 identity(directory_info) == identity(os.fstat(directory)) == identity(os.stat(target.name,dir_fd=parent,follow_symlinks=False)) and
                 stat.S_ISDIR(directory_info.st_mode) and directory_info.st_uid == os.geteuid() and
                 (original_parent is None or directory_info.st_dev == parent_info.st_dev) and
                 stat.S_IMODE(directory_info.st_mode) == 0o700,
                 'original output directory changed')
        check_directories()
        _sync(parent)
        for name in sorted(MEMBERS):
            content = originals[name]
            fd = acquire(lambda: os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory))
            os.fchmod(fd,0o600)
            need(_write(fd,content) == len(content), 'verified output short write')
            _sync(fd)
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and stat.S_IMODE(before.st_mode) == 0o600 and before.st_uid == os.geteuid() and before.st_nlink == 1 and before.st_size == len(content), 'verified output file identity differs')
            if _after_file is not None:
                _after_file(name,fd,target)
            close(fd)
            check_directories()
            reader = acquire(lambda: os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory))
            now = os.fstat(reader)
            path_info = os.stat(name,dir_fd=directory,follow_symlinks=False)
            key = lambda st: (st.st_dev,st.st_ino,st.st_mode,st.st_uid,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
            need(key(before) == key(now) == key(path_info), 'verified output path changed')
            parts=[]
            while True:
                part=os.read(reader,1 << 20)
                if not part:
                    break
                parts.append(part)
                need(sum(map(len,parts)) <= len(content), 'verified output grew')
            reread=b''.join(parts)
            need(reread == content and sha(reread) == sha(content) and key(now) == key(os.fstat(reader)) == key(os.stat(name,dir_fd=directory,follow_symlinks=False)), 'verified output pin changed')
            pins[name] = key(now)
            close(reader)
        _sync(directory)
        _sync(parent)
        check_directories()
        need(set(os.listdir(directory)) == MEMBERS, 'verified output member set changed')
        for name in sorted(MEMBERS):
            reader = acquire(lambda: os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory))
            original=pins[name]
            need(original == key(os.fstat(reader)) == key(os.stat(name,dir_fd=directory,follow_symlinks=False)), 'verified final path changed')
            digest=hashlib.sha256();size=0
            while True:
                part=os.read(reader,1 << 20)
                if not part: break
                size+=len(part)
                need(size <= len(originals[name]), 'verified final output grew')
                digest.update(part)
            need(size == len(originals[name]) and digest.hexdigest() == sha(originals[name]) and original == key(os.fstat(reader)) == key(os.stat(name,dir_fd=directory,follow_symlinks=False)), 'verified final pin changed')
            close(reader)
        if _retain_verified is not None:
            check_directories()
            # Callback borrows this FD; it must dup to retain and must not close
            # it. It conveys no issuer authority or first-open identity proof.
            _retain_verified(directory)
            check_directories()
    except BaseException as error:
        if close_pending:
            note_original(error, 'original FD close acknowledgement UNKNOWN')
        first=error
    finally:
        for fd in reversed(descriptors):
            try:
                _close(fd)
            except BaseException as error:
                if first is None:
                    first=error
                else:
                    note_original(first, 'additional close failure: ', error)
    if first is not None:
        note_original(first, 'partial original output retained at ', target)
        raise first
    return str(target)


def consume(run, jobs, artifact, binding, archive, scratch_parent, verified_output, *,
            scratch_parent_fd=None, verified_parent_fd=None, _retain_verified=None):
    """binding must come from trusted workflow context and direct needs outputs."""
    need((scratch_parent_fd is None) == (verified_parent_fd is None),
         'both original scratch and verified parent FDs required')
    if scratch_parent_fd is None:
        need(_retain_verified is None, 'retained verified FD requires original parent FDs')
        return _consume(run, jobs, artifact, binding, archive, scratch_parent, verified_output,
                        None, None, None)
    target = Path(verified_output)
    need(target.is_absolute() and str(target) == os.path.abspath(str(target)) and
         target.name not in ('', '.', '..') and target.parent.resolve(strict=True) == target.parent and
         not target.exists() and not target.is_symlink(), 'canonical fresh output required')
    # Both borrowed originals are checked before any Go inspection or output
    # creation. They may be the same caller FD, but each duplicate is owned and
    # closed independently. Neither establishes a trusted issuer.
    result = None
    try:
        with borrow_private_dir(scratch_parent, scratch_parent_fd) as scratch, \
             borrow_private_dir(target.parent, verified_parent_fd) as verified:
            scratch.check(); verified.check()
            result = _consume(run, jobs, artifact, binding, archive, scratch_parent, verified_output,
                              scratch.fd, verified.fd, _retain_verified)
            return result
    except BaseException as error:
        if type(result) is dict:
            _note_retention_location(error, result.get('inspectionRetention'))
        else:
            note_original(error, 'original inspection DATA return or cleanup status UNKNOWN')
        raise


def _note_retention_location(error, retention):
    try:
        need(type(retention) is dict and type(retention.get('directory')) is str and
             re.fullmatch(r'ynx-client-inspect-[0-9a-f]{32}', retention['directory']) is not None and
             retention.get('file') == 'original-client', 'original retention location differs')
        location = retention['directory'] + '/' + retention['file']
    except BaseException:
        note_original(error, 'original inspection DATA location UNKNOWN')
    else:
        note_original(error, 'original inspection DATA retained under scratch at ', location)


def _consume(run, jobs, artifact, binding, archive, scratch_parent, verified_output,
             scratch_parent_fd, verified_parent_fd, retain_verified):
    metadata(run, jobs, artifact, binding)
    need(len(archive) == artifact['size_in_bytes'] and len(archive) <= MAX_ZIP and
         'sha256:'+sha(archive) == binding['artifactDigest'], 'archive digest differs')
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        entries = z.infolist()
        need(len(entries) == 3 and {x.filename for x in entries} == MEMBERS, 'archive member set differs')
        raw = {}
        for x in entries:
            mode = x.external_attr >> 16
            limit = MAX_MEMBER if x.filename == 'ynx-consensus-perf-client' else 65536
            need(x.orig_filename == x.filename and not x.is_dir() and stat.S_IFMT(mode) in (0,stat.S_IFREG) and not (x.flag_bits & 1) and
                 0 < x.file_size <= limit, 'archive member shape differs')
            raw[x.filename] = z.read(x)
            need(len(raw[x.filename]) == x.file_size, 'archive member truncated')
    need(len(raw['SOURCE.json']) <= 65536, 'source record too large')
    source = parse(raw['SOURCE.json'])
    need(set(source) == {'version','sourceCommit','sourceTree','runId','attempt','producerJobId','clientCommit','clientTree','clientForkTree','clientCodeTree','argv','goVersion','files','sourceOnly','executionAuthorized','publicDeployment',*qualification_unknown()}, 'source record shape')
    need(source['version'] == VERSION and all(source[k] == binding[k] for k in ('sourceCommit','sourceTree','runId','attempt','producerJobId')) and
         all(type(source[k]) is int for k in ('runId','attempt','producerJobId')) and
         all(source[k] == v for k,v in client_identity().items()) and
         all(source[k] == v for k,v in qualification_unknown().items()) and
         source['sourceOnly'] is True and source['executionAuthorized'] is False and source['publicDeployment'] is False, 'source record identity differs')
    argv = source['argv']
    need(type(argv) is list and len(argv) == 10 and argv[:8] == ['go','build','-mod=readonly','-p','1','-trimpath','-buildvcs=true','-o'] and
         isinstance(argv[8],str) and Path(argv[8]).is_absolute() and Path(argv[8]).name == 'ynx-consensus-perf-client' and argv[9] == './cmd/ynx-consensus-perf-client' and
         source['goVersion'] == binding['goVersion'], 'build declaration differs')
    need(source['files'] == {n:pin(raw[n]) for n in ('ynx-consensus-perf-client','go-build-info.txt')}, 'source member pins differ')
    need(binding['producerFiles'] == {**{n:pin(raw[n]) for n in sorted(raw)}, 'clientIdentity':client_identity()}, 'direct needs producer member pins differ')
    info_valid(raw['go-build-info.txt'],source['goVersion'])
    if scratch_parent_fd is None:
        inspect_embedded(raw['ynx-consensus-perf-client'],raw['go-build-info.txt'],source['goVersion'],scratch_parent)
        output = write_verified(verified_output,raw)
        retention = None
    else:
        retention = inspect_embedded(raw['ynx-consensus-perf-client'],raw['go-build-info.txt'],source['goVersion'],scratch_parent,
                                     scratch_parent_fd=scratch_parent_fd)
        try:
            output = write_verified(verified_output,raw,verified_parent_fd=verified_parent_fd,
                                    _retain_verified=retain_verified)
        except BaseException as error:
            _note_retention_location(error, retention)
            raise
    result = {'version':VERSION,'sourceOnly':True,'executionAuthorized':False,'publicDeployment':False,
              'authorityGranted':False,'verifiedOutput':output,'archive':pin(archive),'files':{n:pin(raw[n]) for n in sorted(raw)}}
    if retention is not None:
        result['inspectionRetention'] = retention
    return result


def produce(checkout, output, source_commit, source_tree, run_id, attempt, producer_job_id, *, _after_producer_files=None):
    need(hex40(source_commit) and hex40(source_tree) and all(integer(x) for x in (run_id,attempt,producer_job_id)) and attempt == 1, 'producer identity differs')
    need(all(os.environ.get(k) == v for k,v in REQUIRED_BUILD_ENV.items()) and all(os.environ.get(k,'') == '' for k in EMPTY_BUILD_ENV) and os.environ.get('GOSUMDB') == 'sum.golang.org' and os.environ.get('CXX','') in ('','g++') and os.environ.get('AR','') in ('','ar') and os.environ.get('PKG_CONFIG','') in ('','pkg-config'), 'exact original Go build environment required')
    root=Path(checkout).resolve(strict=True); out=Path(output)
    need(out.is_absolute() and not out.exists() and not out.is_symlink() and out.parent.resolve(strict=True)==out.parent, 'fresh output required')
    need(out != root and root not in out.parents, 'build output must be outside source checkout')
    parent_info=out.parent.stat()
    need(stat.S_ISDIR(parent_info.st_mode) and parent_info.st_uid == os.geteuid() and parent_info.st_mode & 0o077 == 0, 'private original producer parent required')
    def dir_identity(st): return (st.st_dev,st.st_ino,st.st_mode,st.st_uid)
    def sync_dir(path,expected):
        with owned_fd(os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)) as fd:
            need(dir_identity(os.fstat(fd)) == dir_identity(path.lstat()) == expected, 'producer directory changed')
            os.fsync(fd)
            need(dir_identity(os.fstat(fd)) == dir_identity(path.lstat()) == expected, 'producer directory changed during sync')
    def command(*args):
        return subprocess.check_output(args,cwd=root,stderr=subprocess.PIPE).decode().strip()
    need(command('git','rev-parse','HEAD') == CLIENT_COMMIT and command('git','rev-parse','HEAD^{tree}') == CLIENT_TREE and
         command('git','rev-parse','HEAD:third_party/cometbft') == CLIENT_FORK_TREE and
         command('git','rev-parse','HEAD:cmd/ynx-consensus-perf-client') == CLIENT_CODE_TREE and
         command('git','status','--porcelain','--untracked-files=all') == '' and
         command('git','ls-files','--others','--ignored','--exclude-standard') == '', 'client source changed')
    version=command('go','version'); need(version == GO_VERSION,'exact Linux original Go required')
    out.mkdir(mode=0o700)
    out_info=out.lstat()
    need(stat.S_ISDIR(out_info.st_mode) and stat.S_IMODE(out_info.st_mode)==0o700 and out_info.st_uid==os.geteuid(), 'private original producer directory required')
    sync_dir(out.parent,dir_identity(parent_info))
    target=out/'ynx-consensus-perf-client'
    argv=['go','build','-mod=readonly','-p','1','-trimpath','-buildvcs=true','-o',str(target),'./cmd/ynx-consensus-perf-client']
    subprocess.run(argv,cwd=root,check=True)
    with owned_fd(os.open(target,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)) as fd:
        need(stat.S_ISREG(os.fstat(fd).st_mode) and os.fstat(fd).st_nlink == 1, 'original build file required')
        os.fchmod(fd,0o600)
    binary=bounded(target, MAX_MEMBER)
    elf_valid(binary)
    original_info=target.stat(follow_symlinks=False)
    info=subprocess.check_output(['go','version','-m',str(target)],cwd=root,stderr=subprocess.PIPE);info_valid(info,version)
    need(command('git','rev-parse','HEAD') == CLIENT_COMMIT and command('git','rev-parse','HEAD^{tree}') == CLIENT_TREE and command('git','rev-parse','HEAD:third_party/cometbft') == CLIENT_FORK_TREE and command('git','status','--porcelain','--untracked-files=all') == '' and command('git','ls-files','--others','--ignored','--exclude-standard') == '', 'source changed during build')
    source={'version':VERSION,'sourceCommit':source_commit,'sourceTree':source_tree,'runId':run_id,'attempt':attempt,'producerJobId':producer_job_id,**client_identity(),**qualification_unknown(),'argv':argv,'goVersion':version,'files':{'ynx-consensus-perf-client':pin(binary),'go-build-info.txt':pin(info)},'sourceOnly':True,'executionAuthorized':False,'publicDeployment':False}
    originals={'ynx-consensus-perf-client':binary,'go-build-info.txt':info,'SOURCE.json':(json.dumps(source,sort_keys=True,separators=(',',':'))+'\n').encode()}
    def file_identity(st):return (st.st_dev,st.st_ino,st.st_mode,st.st_uid,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
    expected={'ynx-consensus-perf-client':file_identity(original_info)}
    for name in ('go-build-info.txt','SOURCE.json'):
        with owned_fd(os.open(out/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)) as fd:
            os.fchmod(fd,0o600)
            need(os.write(fd,originals[name])==len(originals[name]),'producer original short write')
            os.fsync(fd)
            expected[name]=file_identity(os.fstat(fd))
    with owned_fd(os.open(target,os.O_RDONLY|os.O_NOFOLLOW)) as fd:
        before_sync=os.fstat(fd)
        need((before_sync.st_dev,before_sync.st_ino,before_sync.st_size,before_sync.st_mtime_ns,before_sync.st_ctime_ns) ==
             (original_info.st_dev,original_info.st_ino,original_info.st_size,original_info.st_mtime_ns,original_info.st_ctime_ns) and before_sync.st_nlink == 1, 'binary identity changed before fsync')
        os.fsync(fd)
        after_sync=os.fstat(fd)
        need((before_sync.st_dev,before_sync.st_ino,before_sync.st_size,before_sync.st_mtime_ns,before_sync.st_ctime_ns,before_sync.st_nlink) ==
             (after_sync.st_dev,after_sync.st_ino,after_sync.st_size,after_sync.st_mtime_ns,after_sync.st_ctime_ns,after_sync.st_nlink), 'binary identity changed during fsync')
    if _after_producer_files is not None:
        _after_producer_files(out)
    need(bounded(target,MAX_MEMBER)==binary and command('git','rev-parse','HEAD') == CLIENT_COMMIT and command('git','rev-parse','HEAD^{tree}') == CLIENT_TREE and command('git','rev-parse','HEAD:third_party/cometbft') == CLIENT_FORK_TREE and command('git','status','--porcelain','--untracked-files=all') == '' and command('git','ls-files','--others','--ignored','--exclude-standard') == '', 'binary or source changed after fsync')
    sync_dir(out,dir_identity(out_info));sync_dir(out.parent,dir_identity(parent_info))
    need(set(os.listdir(out))==MEMBERS,'producer original member set changed')
    for name in sorted(MEMBERS):
        with owned_fd(os.open(out/name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)) as fd:
            st=os.fstat(fd)
            need(file_identity(st)==expected[name]==file_identity((out/name).lstat()) and stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode)==0o600 and st.st_uid==os.geteuid() and st.st_nlink==1, 'producer original file identity changed')
            chunks=[];size=0
            while True:
                chunk=os.read(fd,1<<20)
                if not chunk:break
                size+=len(chunk);need(size<=len(originals[name]),'producer original grew');chunks.append(chunk)
            need(b''.join(chunks)==originals[name] and file_identity(os.fstat(fd))==expected[name]==file_identity((out/name).lstat()),'producer original pin changed')
    need(dir_identity(out.lstat())==dir_identity(out_info) and dir_identity(out.parent.lstat())==dir_identity(parent_info),'producer directory changed after readback')
    return dict(source,producerFiles={**{n:pin(originals[n]) for n in sorted(MEMBERS)}, 'clientIdentity':client_identity()})


def main():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest='mode',required=True)
    b=sub.add_parser('produce');b.add_argument('--checkout',required=True);b.add_argument('--output',required=True);b.add_argument('--source-commit',required=True);b.add_argument('--source-tree',required=True);b.add_argument('--run-id',type=int,required=True);b.add_argument('--attempt',type=int,required=True);b.add_argument('--producer-job-id',type=int,required=True)
    c=sub.add_parser('consume');
    for name in ('run','jobs','artifact','binding','archive'):c.add_argument('--'+name,required=True)
    c.add_argument('--scratch-parent',required=True)
    c.add_argument('--verified-output',required=True)
    a=p.parse_args()
    if a.mode=='produce':result=produce(a.checkout,a.output,a.source_commit,a.source_tree,a.run_id,a.attempt,a.producer_job_id)
    else:result=consume(*(parse(bounded(getattr(a,k),1 << 20)) for k in ('run','jobs','artifact','binding')),bounded(a.archive,MAX_ZIP),a.scratch_parent,a.verified_output)
    print(json.dumps(result,sort_keys=True))

if __name__=='__main__':main()
