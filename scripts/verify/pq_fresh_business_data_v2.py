#!/usr/bin/env python3
"""Seal/inspect an eleven-leaf business DATA supply; never grant execution.

The caller must independently retain and supply the direct-needs binding,
capsule manifest pin, and original signed-business SOURCE pin. HTTP origin,
terminal CI success, security qualification and runtime authorization are not
established here. Inputs and temporary verification data remain private.
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys

import pq_fresh_client_data_v2 as capsule
import pq_fresh_client_same_run as core

VERSION = 'YNX-PQ-FRESH-BUSINESS-DATA/v3'
MANIFEST = 'YNX-PQ-FRESH-BUSINESS-MANIFEST-DATA/v3'
BINARIES = ('consensus.test', 'ynx-bft-gatewayd', 'ynx-consensus-proof-verify')
CLIENT = 'ynx-consensus-perf-client'
LEAVES = ('internal/consensus/pq_network_e2e_test.go',
          'internal/consensus/pq_network_business_test.go',
          'internal/consensus/pq_network_fresh_business_test.go')
FRESH_SHA = '919a942ecfe7e85582613b8a09a10c23443a671c104ef46e6c919fb7338994c1'
ORIGINAL_CLIENT = {'performanceClientCommit': '3f5b1ce792616b01b38fe4320c6d4d83fbcc22a0',
                   'performanceClientTree': '2fb228ab5646fad232e0e06f2dd26a5ba30bb372',
                   'performanceClientCommandTree': '4762ac0be18454c3504939cb2d9e232cdbfc1114',
                   'performanceClientGoModBlob': '622faa4b1c6f388d855a8a7f031bb78a5f20dfb4',
                   'performanceClientGoSumBlob': '994c2b5795bc8d495199930d841c0e66f13e7a40'}
MAX_BINARY = 128 << 20
FLAGS = dict(sourceOnly=True, executionAuthorized=False, authorityGranted=False,
             publicDeployment=False, nodeStarted=False, runtimeExecuted=False,
             independentFinality=False, normalRunCompletion='NOT_SUPPLIED',
             clientSecurityQualification='NOT_SUPPLIED',
             pqInteroperability='NOT_SUPPLIED',
             formalReleaseQualification='NOT_SUPPLIED')


def need(value, message):
    core.need(value, message)


def require_runtime():
    # FD cleanup and partial-DATA failures preserve their first cause using
    # BaseException.add_note, introduced in Python 3.11. Reject earlier
    # runtimes before opening, inspecting or creating any original input.
    if sys.version_info < (3, 11):
        raise RuntimeError('Python 3.11 or newer required')


def sha40(value):
    return type(value) is str and re.fullmatch('[0-9a-f]{40}', value) is not None


def sha256(value):
    return type(value) is str and re.fullmatch('[0-9a-f]{64}', value) is not None


def identity(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_nlink, s.st_size,
            s.st_mtime_ns, s.st_ctime_ns)


def directory_identity(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid)


def acquire_owned_fd(stack, acquire):
    """Register one original FD; report an interrupted handoff conservatively."""
    require_runtime()
    registered = False
    try:
        fd = acquire()
        stack.enter_context(core.owned_fd(fd))
        registered = True
        return fd
    except BaseException as error:
        # An interruption can land after the OS returns an FD but before the
        # Python assignment or ExitStack registration is known to have worked.
        # Do not guess the FD or try to close a possibly registered handle.
        if not registered:
            core.note_original(error, 'FD_HANDLE_OR_CLOSE_UNKNOWN: original acquisition or registration incomplete')
        raise


class SourceTree:
    """Read existing originals relative to a pinned, already-open root FD.

    This does not establish the caller's authority over that root, nor custody
    of output/scratch paths or of processes which still receive pathnames.
    """

    def __init__(self, path, fd):
        require_runtime()
        self.path = Path(path)
        self.fd = fd
        self.initial = os.fstat(fd)
        need(stat.S_ISDIR(self.initial.st_mode) and self.initial.st_uid == os.geteuid() and
             not self.initial.st_mode & 0o022, 'protected source root required')
        self.check()

    def check(self):
        require_runtime()
        need(directory_identity(self.initial) == directory_identity(os.fstat(self.fd)) ==
             directory_identity(self.path.lstat()), 'original source root changed')

    def read(self, relative, maximum, modes, elf=False):
        require_runtime()
        parts = relative.split('/')
        need(parts and all(p not in ('', '.', '..') and '\x00' not in p for p in parts),
             'relative original source path required')
        modes = (modes,) if type(modes) is int else tuple(modes)
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        with contextlib.ExitStack() as stack:
            parent = self.fd
            chain = []
            self.check()
            for part in parts[:-1]:
                fd = acquire_owned_fd(stack, lambda: os.open(part, flags, dir_fd=parent))
                before = os.fstat(fd)
                need(stat.S_ISDIR(before.st_mode) and before.st_uid == os.geteuid() and
                     not before.st_mode & 0o022 and before.st_dev == self.initial.st_dev and
                     directory_identity(before) == directory_identity(os.stat(part, dir_fd=parent, follow_symlinks=False)),
                     'original source directory changed or crossed device')
                chain.append((parent, part, fd, before))
                parent = fd

            def check_chain():
                self.check()
                for parent_fd, name, fd, before in chain:
                    need(directory_identity(before) == directory_identity(os.fstat(fd)) ==
                         directory_identity(os.stat(name, dir_fd=parent_fd, follow_symlinks=False)),
                         'original source directory changed')

            check_chain()
            name = parts[-1]
            fd = acquire_owned_fd(stack, lambda: os.open(
                name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent))
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid() and before.st_nlink == 1 and
                 stat.S_IMODE(before.st_mode) in modes and before.st_dev == self.initial.st_dev and
                 0 < before.st_size <= maximum and
                 identity(before) == identity(os.stat(name, dir_fd=parent, follow_symlinks=False)),
                 'original input identity, mode or bound differs')
            chunks, length = [], 0
            while True:
                part = os.read(fd, min(65536, maximum + 1 - length))
                if not part:
                    break
                chunks.append(part)
                length += len(part)
                need(length <= maximum, 'original input exceeds bound')
            raw = b''.join(chunks)
            need(length == before.st_size and identity(before) == identity(os.fstat(fd)) ==
                 identity(os.stat(name, dir_fd=parent, follow_symlinks=False)), 'original input changed while reading')
            check_chain()
        if elf:
            core.elf_valid(raw)
        return raw


@contextlib.contextmanager
def source_tree(root, trusted_fd=None):
    """Duplicate an independently held root FD, or acquire one for legacy callers."""
    require_runtime()
    root = Path(root)
    need(root.is_absolute() and root.resolve(strict=True) == root, 'canonical source root required')
    need(trusted_fd is None or (type(trusted_fd) is int and trusted_fd >= 0), 'original root FD required')
    with contextlib.ExitStack() as stack:
        fd = acquire_owned_fd(stack, lambda: (
            os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW) if trusted_fd is None
            else os.dup(trusted_fd)))
        tree = SourceTree(root, fd)
        yield tree
        tree.check()


class DataTree:
    """Hold each DATA directory; creation and issuer custody remain UNKNOWN."""
    def __init__(self, root, stack):
        require_runtime()
        self.root = root
        self.stack = stack
        self.dirs = {'': (root.fd, root.initial, None, None)}

    def check(self):
        require_runtime()
        self.root.check()
        for name, (fd, before, parent, leaf) in self.dirs.items():
            if not name:
                continue
            need(directory_identity(before) == directory_identity(os.fstat(fd)) ==
                 directory_identity(os.stat(leaf, dir_fd=parent, follow_symlinks=False)),
                 'original DATA directory changed')

    def directory(self, name, create=False):
        require_runtime()
        parent_name, _, leaf = name.rpartition('/')
        need(leaf not in ('', '.', '..') and parent_name in self.dirs, 'original DATA directory required')
        parent = self.dirs[parent_name][0]
        self.check()
        if create:
            os.mkdir(leaf, 0o700, dir_fd=parent)
        fd = acquire_owned_fd(self.stack, lambda: os.open(
            leaf, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent))
        before = os.fstat(fd)
        need(stat.S_ISDIR(before.st_mode) and before.st_uid == os.geteuid() and
             stat.S_IMODE(before.st_mode) == 0o700 and before.st_dev == self.root.initial.st_dev and
             directory_identity(before) == directory_identity(os.stat(leaf, dir_fd=parent, follow_symlinks=False)),
             'original DATA directory changed or crossed device')
        self.dirs[name] = (fd, before, parent, leaf)
        self.check()

    def write(self, name, raw, executable=False):
        require_runtime()
        directory, _, leaf = name.rpartition('/')
        need(directory in self.dirs and leaf not in ('', '.', '..'), 'original DATA file required')
        self.check()
        parent = self.dirs[directory][0]
        with contextlib.ExitStack() as stack:
            fd = acquire_owned_fd(stack, lambda: os.open(
                leaf, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent))
            os.fchmod(fd, 0o600)
            need(os.write(fd, raw) == len(raw), 'capsule short write')
            if executable:
                os.fchmod(fd, 0o700)
            os.fsync(fd)
            info = os.fstat(fd)
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
                 stat.S_IMODE(info.st_mode) == (0o700 if executable else 0o600) and
                 info.st_dev == self.root.initial.st_dev and
                 identity(info) == identity(os.stat(leaf, dir_fd=parent, follow_symlinks=False)),
                 'new DATA file identity differs')
        self.check()
        need(self.root.read(name, max(len(raw), 1), 0o700 if executable else 0o600) == raw,
             'capsule write identity differs')
        self.check()

    def sync(self):
        require_runtime()
        for name in ('source/internal/consensus', 'source/internal', 'source', 'build', 'client', ''):
            self.check()
            os.fsync(self.dirs[name][0])
            self.check()


@contextlib.contextmanager
def data_tree(path, create=False, parent_fd=None):
    require_runtime()
    path = Path(path)
    parent = capsule.private_dir(path.parent)
    need(path.is_absolute() and path.name not in ('', '.', '..'), 'canonical DATA path required')
    with source_tree(parent, parent_fd) as held_parent, contextlib.ExitStack() as stack:
        if create:
            os.mkdir(path.name, 0o700, dir_fd=held_parent.fd)
        fd = acquire_owned_fd(stack, lambda: os.open(
            path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=held_parent.fd))
        root = SourceTree(path, fd)
        need(stat.S_IMODE(root.initial.st_mode) == 0o700 and
             root.initial.st_dev == held_parent.initial.st_dev and
             directory_identity(root.initial) == directory_identity(
                 os.stat(path.name, dir_fd=held_parent.fd, follow_symlinks=False)),
             'original DATA root changed or crossed device')
        tree = DataTree(root, stack)
        for name in ('build', 'source', 'source/internal', 'source/internal/consensus', 'client'):
            tree.directory(name, create=create)
        held_parent.check()
        os.fsync(held_parent.fd) if create else None
        yield tree
        tree.check()
        held_parent.check()
        need(directory_identity(root.initial) == directory_identity(
            os.stat(path.name, dir_fd=held_parent.fd, follow_symlinks=False)), 'original DATA root changed')
        if create:
            os.fsync(held_parent.fd)
            tree.check(); held_parent.check()


def protected(path, maximum, mode, elf=False):
    """Read a bounded original once, with no symlink and identity readback."""
    require_runtime()
    path = Path(path)
    need(path.is_absolute() and path.resolve(strict=True) == path, 'canonical input required')
    with core.owned_fd(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)) as fd:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid() and
             before.st_nlink == 1 and stat.S_IMODE(before.st_mode) == mode and
             0 < before.st_size <= maximum and identity(before) == identity(path.lstat()),
             'original input identity, mode or bound differs')
        chunks, length = [], 0
        while True:
            part = os.read(fd, min(65536, maximum + 1 - length))
            if not part:
                break
            chunks.append(part)
            length += len(part)
            need(length <= maximum, 'original input exceeds bound')
        raw = b''.join(chunks)
        need(length == before.st_size and identity(before) == identity(os.fstat(fd)) == identity(path.lstat()),
             'original input changed while reading')
    if elf:
        core.elf_valid(raw)
    return raw


def git(root, *args):
    require_runtime()
    return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()


def source_bytes(root, leaf, blob, tree=None):
    require_runtime()
    if tree is None:
        with source_tree(root) as opened:
            return source_bytes(root, leaf, blob, opened)
    raw = tree.read(leaf, 256 << 10, (0o600, 0o644))
    actual = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
    need(sha40(blob) and actual == blob and git(root, 'rev-parse', 'HEAD:' + leaf) == blob,
         'original source differs from Git object')
    return raw


def contract(raw, binding):
    value = core.parse(raw)
    keys = {'protocolCommit', 'protocolTree', 'runId', 'attempt', 'protocolBinaryPins',
            'signedBusinessSourceSHA256', 'remoteSourceSHA256', 'runtimeSourceSHA256',
            'clientCommit', 'clientTree', 'clientForkTree', 'clientCodeTree'}
    need(type(value) is dict and set(value) == keys and
         all(sha40(value[k]) for k in ('protocolCommit', 'protocolTree', 'clientCommit', 'clientTree', 'clientForkTree', 'clientCodeTree')) and
         all(sha256(value[k]) for k in ('signedBusinessSourceSHA256', 'remoteSourceSHA256', 'runtimeSourceSHA256')) and
         type(value['protocolBinaryPins']) is dict and set(value['protocolBinaryPins']) == set(BINARIES) and
         all(type(p) is dict and set(p) == {'bytes', 'sha256'} and type(p['bytes']) is int and
             0 < p['bytes'] <= MAX_BINARY and sha256(p['sha256']) for p in value['protocolBinaryPins'].values()) and
         type(value['runId']) is int and value['runId'] > 0 and type(value['attempt']) is int and value['attempt'] == 1,
         'independent business contract differs')
    need(value['protocolCommit'] == binding['sourceCommit'] and value['protocolTree'] == binding['sourceTree'] and
         value['runId'] == binding['runId'] and value['attempt'] == binding['attempt'],
         'direct-needs and business source/run differ')
    return value


def root_fd_pair(protocol_root_fd, signed_root_fd):
    need((protocol_root_fd is None) == (signed_root_fd is None), 'original root FDs must be supplied together')
    for fd in (protocol_root_fd, signed_root_fd):
        need(fd is None or (type(fd) is int and fd >= 0), 'original root FD required')


def validate_capsule_fd(capsule_root_fd):
    need(capsule_root_fd is None or (type(capsule_root_fd) is int and capsule_root_fd >= 0),
         'original capsule root FD required')


def check_capsule_root(capsule_root, capsule_root_fd):
    """Check the caller's root before reading any other originals; authority is unknown."""
    validate_capsule_fd(capsule_root_fd)
    if capsule_root_fd is not None:
        path = capsule.private_dir(capsule_root)
        held = os.fstat(capsule_root_fd)
        need(directory_identity(held) == directory_identity(path.lstat()),
             'original capsule root changed')


@contextlib.contextmanager
def optional_capsule_root(capsule_root, capsule_root_fd):
    """Borrow the original capsule root without asserting its issuer."""
    validate_capsule_fd(capsule_root_fd)
    if capsule_root_fd is None:
        yield None
        return
    original = os.fstat(capsule_root_fd)
    with source_tree(capsule.private_dir(capsule_root), capsule_root_fd) as held:
        def check_original():
            need(directory_identity(original) == directory_identity(held.initial) ==
                 directory_identity(os.fstat(capsule_root_fd)), 'original capsule root FD changed')
        check_original()
        yield held
        check_original()


def originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch,
              *, protocol_root_fd=None, signed_root_fd=None, scratch_parent_fd=None,
              capsule_root_fd=None, _retention=None):
    require_runtime()
    need(type(_retention) is list, 'original retention collector required')
    # The optional FD entry binds inputs to roots held by the original caller.
    # Legacy path callers acquire roots here; that acquisition is not proof of
    # external custody, and does not enable the disabled resource guard.
    root_fd_pair(protocol_root_fd, signed_root_fd)
    check_capsule_root(capsule_root, capsule_root_fd)
    with source_tree(protocol_root, protocol_root_fd) as protocol_tree, source_tree(signed_root, signed_root_fd) as signed_tree:
        return _originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha,
                          contract_raw, scratch, protocol_tree, signed_tree, scratch_parent_fd, _retention,
                          capsule_root_fd=capsule_root_fd)


def _originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch,
               protocol_tree, signed_tree, scratch_parent_fd, _retention=None, *, capsule_root_fd=None):
    require_runtime()
    need(type(_retention) is list, 'original retention collector required')
    protocol_root = Path(protocol_root)
    need(protocol_root.is_absolute() and protocol_root.resolve(strict=True) == protocol_root, 'canonical source checkout required')
    signed_root = capsule.private_dir(signed_root)
    scratch = capsule.private_dir(scratch)
    caproot = capsule.private_dir(capsule_root)
    need(all(scratch != root and root not in scratch.parents for root in (protocol_root, signed_root, caproot)),
         'scratch must be separate from original input roots')
    binding = core.parse(binding_raw)
    c = contract(contract_raw, binding)
    need(git(protocol_root, 'rev-parse', 'HEAD') == c['protocolCommit'] and
         git(protocol_root, 'rev-parse', 'HEAD^{tree}') == c['protocolTree'], 'protocol checkout differs')
    signed_raw = signed_tree.read('SOURCE.json', 65536, 0o600)
    need(core.sha(signed_raw) == c['signedBusinessSourceSHA256'], 'signed-business SOURCE pin differs')
    signed = core.parse(signed_raw)
    fields = {'version', 'classification', 'protocolCommit', 'protocolTree', 'performanceClientCommit',
              'performanceClientTree', 'performanceClientCommandTree', 'performanceClientGoModBlob',
              'performanceClientGoSumBlob', 'runId', 'runAttempt', 'platform', 'originalRemoteSourceSHA256',
              'originalRuntimeSourceSHA256', 'sourceLeaves', 'sourceGitBlobs', 'files', 'locationBoundManifest',
              'relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest',
              'relocatedAbsoluteManifestRunnable', 'preparedRecipeSupplied', 'binariesExecuted', 'nodesStarted',
              'workloadExecuted', 'authorityGranted', 'publicDeployment', 'pqActivation'}
    need(type(signed) is dict and set(signed) == fields and
         signed.get('version') == 'YNX-PQ-NETWORK-BUSINESS-SUPPLY/v1' and
         signed.get('classification') == 'data' and signed.get('protocolCommit') == c['protocolCommit'] and
         signed.get('protocolTree') == c['protocolTree'] and signed.get('runId') == str(c['runId']) and
         signed.get('runAttempt') == str(c['attempt']) and signed.get('platform') == 'linux/amd64' and
         signed.get('originalRemoteSourceSHA256') == c['remoteSourceSHA256'] and
         signed.get('originalRuntimeSourceSHA256') == c['runtimeSourceSHA256'] and
         all(signed.get(k) == v for k, v in ORIGINAL_CLIENT.items()) and
         signed.get('relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest') is True and
         all(signed.get(k) is False for k in ('relocatedAbsoluteManifestRunnable', 'preparedRecipeSupplied',
                                              'binariesExecuted', 'nodesStarted', 'workloadExecuted',
                                              'authorityGranted', 'publicDeployment', 'pqActivation')),
         'original signed-business source/run or scope differs')
    need(type(signed.get('files')) is dict and type(signed.get('sourceLeaves')) is dict and
         type(signed.get('sourceGitBlobs')) is dict and set(signed['sourceLeaves']) == set(LEAVES[:2]) and
         set(signed['sourceGitBlobs']) == set(LEAVES[:2]) and
         set(signed['files']) == {'build/business-manifest.json', *(f'build/{n}' for n in (*BINARIES, CLIENT)),
                                  *(f'source/{n}' for n in LEAVES[:2])}, 'original signed-business source leaves differ')
    old_manifest = signed_tree.read('build/business-manifest.json', 65536, 0o600)
    need(signed['files']['build/business-manifest.json'] == core.pin(old_manifest) and
         signed['locationBoundManifest'] == dict(file='build/business-manifest.json', **core.pin(old_manifest)),
         'original signed-business manifest differs')
    old = core.parse(old_manifest)
    need(type(old) is dict and set(old) == {'version', 'protocolCommit', 'performanceClientCommit', 'sourceRoot',
                                            'sourceLeaves', 'binaries'} and
         old['version'] == 'YNX-PQ-NETWORK-BUSINESS-BUILD/v1' and
         old['protocolCommit'] == c['protocolCommit'] and old['performanceClientCommit'] == ORIGINAL_CLIENT['performanceClientCommit'] and
         old['sourceRoot'] == str(protocol_root) and old['sourceLeaves'] == signed['sourceLeaves'] and
         type(old['binaries']) is dict and set(old['binaries']) == set((*BINARIES, CLIENT)),
         'original signed-business manifest contract differs')
    for name in (*BINARIES, CLIENT):
        entry = old['binaries'][name]
        need(type(entry) is dict and set(entry) == {'path', 'bytes', 'sha256', 'commit'} and
             entry['path'] == str(signed_root / 'build' / name) and
             entry['commit'] == (ORIGINAL_CLIENT['performanceClientCommit'] if name == CLIENT else c['protocolCommit']) and
             {'bytes': entry['bytes'], 'sha256': entry['sha256']} == signed['files']['build/' + name],
             'original signed-business manifest binary differs')
    old_client = signed_tree.read('build/' + CLIENT, MAX_BINARY, 0o700, elf=True)
    need(core.pin(old_client) == signed['files']['build/' + CLIENT], 'original signed-business client differs')
    del old_client
    files = {}
    for name in BINARIES:
        raw = signed_tree.read('build/' + name, MAX_BINARY, 0o700, elf=True)
        need(signed['files'].get('build/' + name) == core.pin(raw) == c['protocolBinaryPins'][name],
             'independent original protocol binary pin differs')
        files['build/' + name] = raw
    for leaf in LEAVES:
        blob = git(protocol_root, 'rev-parse', 'HEAD:' + leaf)
        raw = source_bytes(protocol_root, leaf, blob, protocol_tree)
        if leaf in LEAVES[:2]:
            previous = signed_tree.read('source/' + leaf, 256 << 10, 0o600)
            need(previous == raw and signed['sourceLeaves'][leaf] == core.sha(raw) and
                 signed['sourceGitBlobs'][leaf] == blob and signed['files'].get('source/' + leaf) == core.pin(raw),
                 'original signed-business source differs')
        else:
            need(core.sha(raw) == FRESH_SHA, 'frozen fresh-business source differs')
        files['source/' + leaf] = raw
    # Retain all temporary results. Never retry a missing or partial original.
    temp_name = 'business-v2-inspect-' + secrets.token_hex(16)
    temp = scratch / temp_name
    reported = None
    try:
        with source_tree(scratch, scratch_parent_fd) as scratch_tree, contextlib.ExitStack() as stack:
            os.mkdir(temp_name, 0o700, dir_fd=scratch_tree.fd)
            temp_fd = acquire_owned_fd(stack, lambda: os.open(
                temp_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=scratch_tree.fd))
            temp_tree = SourceTree(temp, temp_fd)
            need(stat.S_IMODE(temp_tree.initial.st_mode) == 0o700 and
                 temp_tree.initial.st_dev == scratch_tree.initial.st_dev and
                 directory_identity(temp_tree.initial) == directory_identity(
                     os.stat(temp_name, dir_fd=scratch_tree.fd, follow_symlinks=False)),
                 'original scratch directory changed or crossed device')
            os.fsync(scratch_tree.fd)
            retained_client = []
            def retain_client(fd):
                need(not retained_client, 'original scratch client FD repeated')
                retained_client.append(acquire_owned_fd(stack, lambda: os.dup(fd)))
            capsule_fds = dict(scratch_parent_fd=temp_fd, verified_parent_fd=temp_fd,
                               _retain_verified=retain_client)
            if capsule_root_fd is not None:
                capsule_fds['capsule_root_fd'] = capsule_root_fd
            result = capsule.inspect(capsule_root, binding_raw, capsule_sha, str(temp), str(temp / 'client'),
                                     **capsule_fds)
            receipt = result.get('inspectionRetention')
            need(type(receipt) is dict, 'reported original inspection retention required')
            receipt = capsule._inspection_retention(receipt, {'bytes': receipt.get('bytes'), 'sha256': receipt.get('sha256')})
            reported = temp_name + '/' + receipt['directory'] + '/' + receipt['file']
            scratch_tree.check(); temp_tree.check()
            need(result['normalRunCompletion'] == 'NOT_SUPPLIED' and result['executionAuthorized'] is False,
                 'capsule scope differs')
            need(len(retained_client) == 1, 'original scratch client FD not retained')
            client_fd = retained_client[0]
            client_tree = SourceTree(temp / 'client', client_fd)
            need(stat.S_IMODE(client_tree.initial.st_mode) == 0o700 and
                 client_tree.initial.st_dev == temp_tree.initial.st_dev and
                 directory_identity(client_tree.initial) == directory_identity(
                     os.stat('client', dir_fd=temp_fd, follow_symlinks=False)), 'original scratch client changed')
            record = core.parse(client_tree.read('SOURCE.json', 65536, 0o600))
            need(all(record[k] == c[v] for k, v in (('clientCommit', 'clientCommit'), ('clientTree', 'clientTree'), ('clientForkTree', 'clientForkTree'),
                                                      ('clientCodeTree', 'clientCodeTree'))), 'client identity differs from independent contract')
            for name in ('SOURCE.json', 'go-build-info.txt', CLIENT):
                raw = client_tree.read(name, MAX_BINARY if name == CLIENT else 65536, 0o600, elf=name == CLIENT)
                files['build/' + name if name == CLIENT else 'client/' + name] = raw
            retained = capsule._inspection_retention(result.get('inspectionRetention'), core.pin(files['build/' + CLIENT]))
            retained_fd = acquire_owned_fd(stack, lambda: os.open(
                retained['directory'], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=temp_fd))
            retained_tree = SourceTree(temp / retained['directory'], retained_fd)
            need(stat.S_IMODE(retained_tree.initial.st_mode) == 0o700 and
                 retained_tree.initial.st_dev == temp_tree.initial.st_dev and
                 directory_identity(retained_tree.initial) == directory_identity(
                     os.stat(retained['directory'], dir_fd=temp_fd, follow_symlinks=False)),
                 'original retained inspection directory changed')
            with contextlib.ExitStack() as retained_stack:
                leaf_fd = acquire_owned_fd(retained_stack, lambda: os.open(
                    retained['file'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=retained_fd))
                before = os.fstat(leaf_fd)
                need(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid() and
                     stat.S_IMODE(before.st_mode) == 0o600 and before.st_nlink == 1 and
                     before.st_dev == retained_tree.initial.st_dev and before.st_size == retained['bytes'] and
                     identity(before) == identity(os.stat(retained['file'], dir_fd=retained_fd, follow_symlinks=False)),
                     'original retained inspection file differs')
                digest = hashlib.sha256(); length = 0
                while True:
                    part = os.read(leaf_fd, min(65536, retained['bytes'] + 1 - length))
                    if not part:
                        break
                    length += len(part)
                    need(length <= retained['bytes'], 'original retained inspection file grew')
                    digest.update(part)
                need(length == retained['bytes'] and digest.hexdigest() == retained['sha256'] and
                     identity(before) == identity(os.fstat(leaf_fd)) ==
                     identity(os.stat(retained['file'], dir_fd=retained_fd, follow_symlinks=False)),
                     'original retained inspection file changed')
            retained_tree.check()
            _retention.append(dict(path=temp_name + '/' + retained['directory'] + '/' + retained['file'],
                                   **{key: retained[key] for key in ('bytes','sha256','fileFsyncReturned',
                                       'directoryFsyncReturned','parentFsyncReturned','initialDirectoryIdentity',
                                       'exclusiveParent','physicalResourceQualification','nameDeletion')}))
            client_tree.check(); temp_tree.check(); scratch_tree.check()
            os.fsync(temp_fd); os.fsync(scratch_tree.fd)
            client_tree.check(); temp_tree.check(); scratch_tree.check()
    except BaseException as error:
        if reported is not None and not any(type(item) is dict and item.get('path') == reported for item in _retention):
            core.note_original(error, 'reported retained inspection relative path (verification UNKNOWN): ', reported)
        core.note_original(error, 'partial scratch DATA retained or creation UNKNOWN at ', temp)
        raise
    need(len({core.sha(files['build/' + n]) for n in (*BINARIES, CLIENT)}) == 4 and
         sum(len(files['build/' + n]) for n in (*BINARIES, CLIENT)) <= 512 << 20,
         'four distinct bounded binaries required')
    need(signed_tree.read('SOURCE.json', 65536, 0o600) == signed_raw and
         git(protocol_root, 'rev-parse', 'HEAD') == c['protocolCommit'] and
         git(protocol_root, 'rev-parse', 'HEAD^{tree}') == c['protocolTree'], 'source changed during verification')
    return c, files


@contextlib.contextmanager
def _retention_notes(entries):
    """On failure, retain the first cause and identify already-recorded DATA."""
    try:
        yield
    except BaseException as error:
        for item in entries:
            core.note_original(error, 'original retained inspection relative path: ', item['path'])
        raise


def _inspection_scratch(entries):
    need(type(entries) is list and len(entries) == 2 and entries[0]['path'] != entries[1]['path'] and
         entries[0]['bytes'] == entries[1]['bytes'] and entries[0]['sha256'] == entries[1]['sha256'],
         'two distinct original retained inspections required')
    logical = sum(item['bytes'] for item in entries)
    need(logical <= 2 * MAX_BINARY, 'retained inspection logical size exceeds bound')
    return dict(version='YNX-PQ-BUSINESS-INSPECTION-SCRATCH/v1', state='RETAINED_UNQUALIFIED',
                entries=[dict(item) for item in entries], logicalBytes=logical,
                physicalResourceQualification='NOT_SUPPLIED')


def expected(c, files, binding_raw, capsule_sha):
    pins = {name: core.pin(raw) for name, raw in sorted(files.items())}
    m = dict(version=MANIFEST, protocolCommit=c['protocolCommit'], protocolTree=c['protocolTree'],
             runId=c['runId'], attempt=c['attempt'], clientCommit=c['clientCommit'],
             clientTree=c['clientTree'], clientForkTree=c['clientForkTree'], clientCodeTree=c['clientCodeTree'], files=pins, **FLAGS)
    manifest_raw = capsule.encode(m)
    all_pins = dict(pins, **{'build/business-manifest.json': core.pin(manifest_raw)})
    s = dict(version=VERSION, contract=c, directNeedsSHA256=core.sha(binding_raw),
             capsuleManifestSHA256=capsule_sha, files=all_pins, **FLAGS)
    return manifest_raw, capsule.encode(s)


def check_sealed_files(tree, originals):
    require_runtime()
    for name in [*(f'build/{n}' for n in (*BINARIES, CLIENT)), *(f'source/{n}' for n in LEAVES),
                 'client/SOURCE.json', 'client/go-build-info.txt']:
        tree.check()
        actual = tree.root.read(name, MAX_BINARY if name.startswith('build/') else 256 << 10,
                                0o700 if name.startswith('build/') else 0o600, name.startswith('build/'))
        need(actual == originals[name], 'sealed original bytes differ')
        tree.check()


def check_closed(tree):
    require_runtime()
    expected_dirs = {'build', 'source', 'source/internal', 'source/internal/consensus', 'client'}
    expected_files = {'SOURCE.json', 'build/business-manifest.json',
                      *(f'build/{n}' for n in (*BINARIES, CLIENT)),
                      *(f'source/{n}' for n in LEAVES), 'client/SOURCE.json', 'client/go-build-info.txt'}
    dirs, files = set(), set()
    tree.check()
    for parent_name, (fd, _, _, _) in tree.dirs.items():
        for name in os.listdir(fd):
            relative = parent_name + '/' + name if parent_name else name
            s = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(s.st_mode):
                dirs.add(relative)
            else:
                files.add(relative)
    need(dirs == expected_dirs and files == expected_files, 'eleven-leaf catalog differs')
    tree.check()


def validate(root, source_pin, c, files, binding_raw, capsule_sha, *, tree=None):
    require_runtime()
    if tree is None:
        with data_tree(capsule.private_dir(root)) as opened:
            return validate(root, source_pin, c, files, binding_raw, capsule_sha, tree=opened)
    need(sha256(source_pin), 'independent supply SOURCE pin required')
    check_closed(tree)
    manifest_raw, source_raw = expected(c, files, binding_raw, capsule_sha)
    need(tree.root.read('SOURCE.json', 65536, 0o600) == source_raw and core.sha(source_raw) == source_pin and
         tree.root.read('build/business-manifest.json', 65536, 0o600) == manifest_raw,
         'sealed original bytes or independent pin differ')
    check_sealed_files(tree, files)
    return dict(version=VERSION, sourceSHA256=source_pin, leafCount=11, **FLAGS)


def seal(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, output,
         *, protocol_root_fd=None, signed_root_fd=None, scratch_parent_fd=None, output_parent_fd=None,
         capsule_root_fd=None):
    require_runtime()
    root_fd_pair(protocol_root_fd, signed_root_fd)
    root_fd_pair(scratch_parent_fd, output_parent_fd)
    validate_capsule_fd(capsule_root_fd)
    output = Path(output); parent = capsule.private_dir(output.parent)
    need(output.is_absolute() and output.parent / output.name == output and not output.exists() and not output.is_symlink(),
         'fresh output required')
    roots = [Path(x).resolve(strict=True) for x in (protocol_root, signed_root, capsule_root, scratch)]
    need(all(output != r and r not in output.parents and output not in r.parents for r in roots),
         'output must be separate from original inputs and scratch')
    retention = []
    with _retention_notes(retention), source_tree(capsule.private_dir(scratch), scratch_parent_fd) as held_scratch, \
         source_tree(parent, output_parent_fd) as held_parent, optional_capsule_root(capsule_root, capsule_root_fd) as held_capsule:
        root_fds = dict(protocol_root_fd=protocol_root_fd, signed_root_fd=signed_root_fd,
                        scratch_parent_fd=scratch_parent_fd if scratch_parent_fd is not None else held_scratch.fd,
                        _retention=retention)
        if held_capsule is not None:
            root_fds['capsule_root_fd'] = held_capsule.fd
        c, files = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
        manifest_raw, source_raw = expected(c, files, binding_raw, capsule_sha)
        try:
            with data_tree(output, create=True, parent_fd=held_parent.fd) as tree:
                for name, raw in files.items():
                    tree.write(name, raw, name.startswith('build/'))
                tree.write('build/business-manifest.json', manifest_raw)
                tree.write('SOURCE.json', source_raw)
                tree.sync()
                first_pins = {name: core.pin(data) for name, data in files.items()}
                del files, raw
                c2, files2 = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
                need(c2 == c and {name: core.pin(data) for name, data in files2.items()} == first_pins,
                     'original inputs changed during seal')
                result = validate(output, core.sha(source_raw), c, files2, binding_raw, capsule_sha, tree=tree)
                result['inspectionScratch'] = _inspection_scratch(retention)
                return result
        except BaseException as error:
            core.note_original(error, 'partial DATA supply retained or creation UNKNOWN at ', output)
            raise


def inspect(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, supply, source_pin,
            *, protocol_root_fd=None, signed_root_fd=None, scratch_parent_fd=None, output_parent_fd=None,
            capsule_root_fd=None):
    require_runtime()
    root_fd_pair(protocol_root_fd, signed_root_fd)
    root_fd_pair(scratch_parent_fd, output_parent_fd)
    validate_capsule_fd(capsule_root_fd)
    root = capsule.private_dir(supply)
    roots = [Path(x).resolve(strict=True) for x in (protocol_root, signed_root, capsule_root, scratch)]
    need(all(root != other and other not in root.parents and root not in other.parents for other in roots),
         'supply must be separate from original inputs and scratch')
    retention = []
    with _retention_notes(retention), source_tree(capsule.private_dir(scratch), scratch_parent_fd) as held_scratch, \
         source_tree(capsule.private_dir(root.parent), output_parent_fd) as held_parent, optional_capsule_root(capsule_root, capsule_root_fd) as held_capsule:
        root_fds = dict(protocol_root_fd=protocol_root_fd, signed_root_fd=signed_root_fd,
                        scratch_parent_fd=scratch_parent_fd if scratch_parent_fd is not None else held_scratch.fd,
                        _retention=retention)
        if held_capsule is not None:
            root_fds['capsule_root_fd'] = held_capsule.fd
        c, files = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
        with data_tree(root, parent_fd=held_parent.fd) as tree:
            result = validate(supply, source_pin, c, files, binding_raw, capsule_sha, tree=tree)
            first_pins = {name: core.pin(data) for name, data in files.items()}
            del files
            c2, files2 = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
            need(c2 == c and {name: core.pin(data) for name, data in files2.items()} == first_pins,
                 'original inputs changed during inspection')
            validate(supply, source_pin, c, files2, binding_raw, capsule_sha, tree=tree)
            result['inspectionScratch'] = _inspection_scratch(retention)
            return result


def main():
    require_runtime()
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('seal', 'inspect'))
    for name in ('protocol-root', 'signed-root', 'binding', 'capsule', 'capsule-sha256', 'contract', 'scratch-parent', 'output'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--source-sha256')
    parser.add_argument('--protocol-root-fd', type=int)
    parser.add_argument('--signed-root-fd', type=int)
    parser.add_argument('--scratch-parent-fd', type=int)
    parser.add_argument('--output-parent-fd', type=int)
    parser.add_argument('--capsule-root-fd', type=int)
    a = parser.parse_args()
    root_fd_pair(a.protocol_root_fd, a.signed_root_fd)
    root_fd_pair(a.scratch_parent_fd, a.output_parent_fd)
    validate_capsule_fd(a.capsule_root_fd)
    binding, contract_raw = capsule.read(a.binding, 1 << 20), capsule.read(a.contract, 1 << 20)
    args = (a.protocol_root, a.signed_root, binding, a.capsule, a.capsule_sha256, contract_raw, a.scratch_parent, a.output)
    if a.mode == 'seal':
        need(a.source_sha256 is None, 'seal cannot take an output pin')
        result = seal(*args, protocol_root_fd=a.protocol_root_fd, signed_root_fd=a.signed_root_fd,
                      scratch_parent_fd=a.scratch_parent_fd, output_parent_fd=a.output_parent_fd,
                      capsule_root_fd=a.capsule_root_fd)
    else:
        result = inspect(*args, a.source_sha256, protocol_root_fd=a.protocol_root_fd, signed_root_fd=a.signed_root_fd,
                         scratch_parent_fd=a.scratch_parent_fd, output_parent_fd=a.output_parent_fd,
                         capsule_root_fd=a.capsule_root_fd)
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
