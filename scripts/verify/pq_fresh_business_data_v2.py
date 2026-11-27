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
import stat
import subprocess
import tempfile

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
            error.add_note('FD_HANDLE_OR_CLOSE_UNKNOWN: original acquisition or registration incomplete')
        raise


class SourceTree:
    """Read existing originals relative to a pinned, already-open root FD.

    This does not establish the caller's authority over that root, nor custody
    of output/scratch paths or of processes which still receive pathnames.
    """

    def __init__(self, path, fd):
        self.path = Path(path)
        self.fd = fd
        self.initial = os.fstat(fd)
        need(stat.S_ISDIR(self.initial.st_mode) and self.initial.st_uid == os.geteuid() and
             not self.initial.st_mode & 0o022, 'protected source root required')
        self.check()

    def check(self):
        need(directory_identity(self.initial) == directory_identity(os.fstat(self.fd)) ==
             directory_identity(self.path.lstat()), 'original source root changed')

    def read(self, relative, maximum, modes, elf=False):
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


def protected(path, maximum, mode, elf=False):
    """Read a bounded original once, with no symlink and identity readback."""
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
    return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()


def source_bytes(root, leaf, blob, tree=None):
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


def originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch,
              *, protocol_root_fd=None, signed_root_fd=None):
    # The optional FD entry binds inputs to roots held by the original caller.
    # Legacy path callers acquire roots here; that acquisition is not proof of
    # external custody, and does not enable the disabled resource guard.
    root_fd_pair(protocol_root_fd, signed_root_fd)
    with source_tree(protocol_root, protocol_root_fd) as protocol_tree, source_tree(signed_root, signed_root_fd) as signed_tree:
        return _originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha,
                          contract_raw, scratch, protocol_tree, signed_tree)


def _originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch,
               protocol_tree, signed_tree):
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
    temp = Path(tempfile.mkdtemp(prefix='business-v2-inspect-', dir=scratch))
    os.chmod(temp, 0o700)
    result = capsule.inspect(capsule_root, binding_raw, capsule_sha, str(temp), str(temp / 'client'))
    need(result['normalRunCompletion'] == 'NOT_SUPPLIED' and result['executionAuthorized'] is False,
         'capsule scope differs')
    client = temp / 'client'
    record = core.parse(capsule.read(client / 'SOURCE.json', 65536))
    need(all(record[k] == c[v] for k, v in (('clientCommit', 'clientCommit'), ('clientTree', 'clientTree'), ('clientForkTree', 'clientForkTree'),
                                              ('clientCodeTree', 'clientCodeTree'))), 'client identity differs from independent contract')
    for name in ('SOURCE.json', 'go-build-info.txt', CLIENT):
        raw = protected(client / name, MAX_BINARY if name == CLIENT else 65536, 0o600, elf=name == CLIENT)
        files['build/' + name if name == CLIENT else 'client/' + name] = raw
    need(len({core.sha(files['build/' + n]) for n in (*BINARIES, CLIENT)}) == 4 and
         sum(len(files['build/' + n]) for n in (*BINARIES, CLIENT)) <= 512 << 20,
         'four distinct bounded binaries required')
    need(signed_tree.read('SOURCE.json', 65536, 0o600) == signed_raw and
         git(protocol_root, 'rev-parse', 'HEAD') == c['protocolCommit'] and
         git(protocol_root, 'rev-parse', 'HEAD^{tree}') == c['protocolTree'], 'source changed during verification')
    return c, files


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


def check_sealed_files(root, originals):
    for name in [*(f'build/{n}' for n in (*BINARIES, CLIENT)), *(f'source/{n}' for n in LEAVES),
                 'client/SOURCE.json', 'client/go-build-info.txt']:
        actual = protected(root / name, MAX_BINARY if name.startswith('build/') else 256 << 10,
                           0o700 if name.startswith('build/') else 0o600, name.startswith('build/'))
        need(actual == originals[name], 'sealed original bytes differ')


def check_closed(root):
    expected_dirs = {'build', 'source', 'source/internal', 'source/internal/consensus', 'client'}
    expected_files = {'SOURCE.json', 'build/business-manifest.json',
                      *(f'build/{n}' for n in (*BINARIES, CLIENT)),
                      *(f'source/{n}' for n in LEAVES), 'client/SOURCE.json', 'client/go-build-info.txt'}
    dirs, files = set(), set()
    for path in root.rglob('*'):
        relative = str(path.relative_to(root)); s = path.lstat()
        if stat.S_ISDIR(s.st_mode):
            capsule.private_dir(path); dirs.add(relative)
        else:
            files.add(relative)
    need(dirs == expected_dirs and files == expected_files, 'eleven-leaf catalog differs')


def validate(root, source_pin, c, files, binding_raw, capsule_sha):
    root = capsule.private_dir(root)
    need(sha256(source_pin), 'independent supply SOURCE pin required')
    check_closed(root)
    manifest_raw, source_raw = expected(c, files, binding_raw, capsule_sha)
    need(capsule.read(root / 'SOURCE.json', 65536) == source_raw and core.sha(source_raw) == source_pin and
         capsule.read(root / 'build/business-manifest.json', 65536) == manifest_raw,
         'sealed original bytes or independent pin differ')
    check_sealed_files(root, files)
    return dict(version=VERSION, sourceSHA256=source_pin, leafCount=11, **FLAGS)


def seal(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, output,
         *, protocol_root_fd=None, signed_root_fd=None):
    root_fd_pair(protocol_root_fd, signed_root_fd)
    root_fds = dict(protocol_root_fd=protocol_root_fd, signed_root_fd=signed_root_fd)
    output = Path(output); parent = capsule.private_dir(output.parent)
    need(output.is_absolute() and output.parent / output.name == output and not output.exists() and not output.is_symlink(),
         'fresh output required')
    roots = [Path(x).resolve(strict=True) for x in (protocol_root, signed_root, capsule_root, scratch)]
    need(all(output != r and r not in output.parents and output not in r.parents for r in roots),
         'output must be separate from original inputs and scratch')
    c, files = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
    manifest_raw, source_raw = expected(c, files, binding_raw, capsule_sha)
    output.mkdir(mode=0o700); capsule.synced(parent)
    try:
        for name in ('build', 'source', 'source/internal', 'source/internal/consensus', 'client'):
            (output / name).mkdir(mode=0o700)
        for name, raw in files.items():
            path = output / name
            capsule.write(path, raw)
            if name.startswith('build/'):
                before = path.lstat()
                with core.owned_fd(os.open(path, os.O_RDONLY | os.O_NOFOLLOW)) as fd:
                    current = os.fstat(fd)
                    need(identity(before) == identity(current) and stat.S_ISREG(current.st_mode) and
                         current.st_uid == os.geteuid() and current.st_nlink == 1 and
                         stat.S_IMODE(current.st_mode) == 0o600, 'new DATA binary identity differs')
                    os.fchmod(fd, 0o700)
                    os.fsync(fd)
                    final = os.fstat(fd)
                    need(identity(final) == identity(path.lstat()), 'new DATA binary changed after mode update')
        capsule.write(output / 'build/business-manifest.json', manifest_raw)
        capsule.write(output / 'SOURCE.json', source_raw)
        for name in ('source/internal/consensus', 'source/internal', 'source', 'build', 'client', ''):
            capsule.synced(output / name)
        capsule.synced(parent)
        first_pins = {name: core.pin(data) for name, data in files.items()}
        del files, raw
        c2, files2 = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
        need(c2 == c and {name: core.pin(data) for name, data in files2.items()} == first_pins,
             'original inputs changed during seal')
        return validate(output, core.sha(source_raw), c, files2, binding_raw, capsule_sha)
    except BaseException as error:
        error.add_note('partial DATA supply retained at ' + str(output))
        raise


def inspect(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, supply, source_pin,
            *, protocol_root_fd=None, signed_root_fd=None):
    root_fd_pair(protocol_root_fd, signed_root_fd)
    root_fds = dict(protocol_root_fd=protocol_root_fd, signed_root_fd=signed_root_fd)
    root = capsule.private_dir(supply)
    roots = [Path(x).resolve(strict=True) for x in (protocol_root, signed_root, capsule_root, scratch)]
    need(all(root != other and other not in root.parents and root not in other.parents for other in roots),
         'supply must be separate from original inputs and scratch')
    c, files = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
    result = validate(supply, source_pin, c, files, binding_raw, capsule_sha)
    first_pins = {name: core.pin(data) for name, data in files.items()}
    del files
    c2, files2 = originals(protocol_root, signed_root, binding_raw, capsule_root, capsule_sha, contract_raw, scratch, **root_fds)
    need(c2 == c and {name: core.pin(data) for name, data in files2.items()} == first_pins,
         'original inputs changed during inspection')
    validate(supply, source_pin, c, files2, binding_raw, capsule_sha)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('seal', 'inspect'))
    for name in ('protocol-root', 'signed-root', 'binding', 'capsule', 'capsule-sha256', 'contract', 'scratch-parent', 'output'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--source-sha256')
    parser.add_argument('--protocol-root-fd', type=int)
    parser.add_argument('--signed-root-fd', type=int)
    a = parser.parse_args()
    root_fd_pair(a.protocol_root_fd, a.signed_root_fd)
    binding, contract_raw = capsule.read(a.binding, 1 << 20), capsule.read(a.contract, 1 << 20)
    args = (a.protocol_root, a.signed_root, binding, a.capsule, a.capsule_sha256, contract_raw, a.scratch_parent, a.output)
    if a.mode == 'seal':
        need(a.source_sha256 is None, 'seal cannot take an output pin')
        result = seal(*args, protocol_root_fd=a.protocol_root_fd, signed_root_fd=a.signed_root_fd)
    else:
        result = inspect(*args, a.source_sha256, protocol_root_fd=a.protocol_root_fd, signed_root_fd=a.signed_root_fd)
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
