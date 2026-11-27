#!/usr/bin/env python3
import copy
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import pq_fresh_business_data_v2 as b
import pq_fresh_client_data_v2 as capsule
import pq_fresh_client_same_run as core
import test_pq_fresh_client_data_v2 as prior


def raw(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def put(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_bytes(data)
    path.chmod(mode)


def blob(data):
    return hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()


def elf(value):
    data = bytearray(80)
    data[:7] = b'\x7fELF\x02\x01\x01'
    struct.pack_into('<H', data, 16, 2)
    struct.pack_into('<H', data, 18, 62)
    struct.pack_into('<I', data, 20, 1)
    data[64:] = bytes([value]) * 16
    return bytes(data)


class Controls(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.binding, evidence, client, self.info = prior.prepare(self.root)
        self.go = patch.object(core.subprocess, 'check_output', return_value=self.info)
        self.go.start(); self.addCleanup(self.go.stop)
        cap = capsule.seal(self.binding, evidence, client, str(self.root / 'capsule'), str(self.root))
        self.cap_sha = cap['manifestSHA256']
        self.bind = core.parse(self.binding)
        self.source = self.root / 'protocol'; self.source.mkdir(mode=0o700)
        self.signed = self.root / 'signed'; self.signed.mkdir(mode=0o700)
        self.scratch = self.root / 'scratch'; self.scratch.mkdir(mode=0o700)
        self.leaf_raw = {b.LEAVES[0]: b'original one\n', b.LEAVES[1]: b'original two\n',
                         b.LEAVES[2]: (Path(__file__).resolve().parents[2] / b.LEAVES[2]).read_bytes()}
        for name, data in self.leaf_raw.items():
            put(self.source / name, data)
            if name in b.LEAVES[:2]: put(self.signed / 'source' / name, data)
        pins = {}
        for index, name in enumerate(b.BINARIES, 1):
            data = elf(index); put(self.signed / 'build' / name, data, 0o700); pins[name] = core.pin(data)
        put(self.signed/'build'/b.CLIENT, elf(4), 0o700)
        old_binaries = {name: dict(path=str(self.signed/'build'/name),
                                   **(pins[name] if name != b.CLIENT else core.pin(elf(4))),
                                   commit=self.bind['sourceCommit'] if name != b.CLIENT else b.ORIGINAL_CLIENT['performanceClientCommit'])
                        for name in (*b.BINARIES, b.CLIENT)}
        old_manifest = raw(dict(version='YNX-PQ-NETWORK-BUSINESS-BUILD/v1', protocolCommit=self.bind['sourceCommit'],
                                performanceClientCommit=b.ORIGINAL_CLIENT['performanceClientCommit'], sourceRoot=str(self.source),
                                sourceLeaves={n:core.sha(self.leaf_raw[n]) for n in b.LEAVES[:2]}, binaries=old_binaries))
        put(self.signed/'build/business-manifest.json', old_manifest)
        self.signed_record = dict(version='YNX-PQ-NETWORK-BUSINESS-SUPPLY/v1', classification='data',
            protocolCommit=self.bind['sourceCommit'], protocolTree=self.bind['sourceTree'],
            **b.ORIGINAL_CLIENT,
            runId=str(self.bind['runId']), runAttempt=str(self.bind['attempt']), platform='linux/amd64',
            originalRemoteSourceSHA256='1' * 64, originalRuntimeSourceSHA256='2' * 64,
            sourceLeaves={n:core.sha(self.leaf_raw[n]) for n in b.LEAVES[:2]},
            sourceGitBlobs={n:blob(self.leaf_raw[n]) for n in b.LEAVES[:2]},
            files={**{'build/'+n:p for n,p in pins.items()}, 'build/'+b.CLIENT:core.pin(elf(4)),
                   'build/business-manifest.json':core.pin(old_manifest),
                   **{'source/'+n:core.pin(self.leaf_raw[n]) for n in b.LEAVES[:2]}},
            locationBoundManifest=dict(file='build/business-manifest.json', **core.pin(old_manifest)),
            relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest=True,
            relocatedAbsoluteManifestRunnable=False, preparedRecipeSupplied=False,
            binariesExecuted=False, nodesStarted=False, workloadExecuted=False,
            authorityGranted=False, publicDeployment=False, pqActivation=False)
        signed_raw = raw(self.signed_record); put(self.signed / 'SOURCE.json', signed_raw)
        self.contract = dict(protocolCommit=self.bind['sourceCommit'], protocolTree=self.bind['sourceTree'],
            runId=self.bind['runId'], attempt=self.bind['attempt'], signedBusinessSourceSHA256=core.sha(signed_raw),
            remoteSourceSHA256='1'*64, runtimeSourceSHA256='2'*64, protocolBinaryPins=pins,
            clientCommit=core.CLIENT_COMMIT, clientTree=core.CLIENT_TREE, clientForkTree=core.CLIENT_FORK_TREE, clientCodeTree=core.CLIENT_CODE_TREE)
        def fake_git(root, *args):
            if args == ('rev-parse', 'HEAD'): return self.bind['sourceCommit']
            if args == ('rev-parse', 'HEAD^{tree}'): return self.bind['sourceTree']
            if len(args) == 2 and args[0] == 'rev-parse' and args[1].startswith('HEAD:'):
                return blob(self.leaf_raw[args[1][5:]])
            raise AssertionError(args)
        self.git = patch.object(b, 'git', side_effect=fake_git)
        self.git.start(); self.addCleanup(self.git.stop)

    def args(self):
        return (str(self.source), str(self.signed), self.binding, str(self.root/'capsule'),
                self.cap_sha, raw(self.contract), str(self.scratch), str(self.root/'supply'))

    def assert_inspection_scratch(self, result, scratch=None):
        """Read back each PUBLIC retained file; bytes are logical, not disk use."""
        scratch = self.scratch if scratch is None else Path(scratch)
        record = result['inspectionScratch']
        self.assertEqual(set(record), {'version', 'state', 'entries', 'logicalBytes', 'physicalResourceQualification'})
        self.assertEqual(record['version'], 'YNX-PQ-BUSINESS-INSPECTION-SCRATCH/v1')
        self.assertEqual(record['state'], 'RETAINED_UNQUALIFIED')
        self.assertEqual(record['physicalResourceQualification'], 'NOT_SUPPLIED')
        entries = record['entries']
        self.assertIs(type(entries), list)
        self.assertEqual(len(entries), 2)
        original = (self.root/'capsule'/'client'/b.CLIENT).read_bytes()
        paths = set()
        for entry in entries:
            self.assertEqual(set(entry), {'path', 'bytes', 'sha256', 'fileFsyncReturned',
                                          'directoryFsyncReturned', 'parentFsyncReturned',
                                          'initialDirectoryIdentity', 'exclusiveParent',
                                          'physicalResourceQualification', 'nameDeletion'})
            relative = entry['path']
            self.assertIs(type(relative), str)
            self.assertRegex(relative, r'^business-v2-inspect-[0-9a-f]{32}/ynx-client-inspect-[0-9a-f]{32}/original-client$')
            self.assertNotIn(relative, paths)
            paths.add(relative)
            path = scratch/relative
            for directory in (path.parent.parent, path.parent):
                info = directory.lstat()
                self.assertTrue(stat.S_ISDIR(info.st_mode))
                self.assertEqual(stat.S_IMODE(info.st_mode), 0o700)
            info = path.lstat()
            self.assertTrue(stat.S_ISREG(info.st_mode))
            self.assertEqual(stat.S_IMODE(info.st_mode), 0o600)
            self.assertEqual(info.st_nlink, 1)
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(entry['bytes'], len(original))
            self.assertEqual(entry['sha256'], core.sha(original))
            for field in ('fileFsyncReturned', 'directoryFsyncReturned', 'parentFsyncReturned'):
                self.assertIs(entry[field], True)
            self.assertEqual(entry['initialDirectoryIdentity'], 'UNKNOWN')
            self.assertEqual(entry['exclusiveParent'], 'NOT_SUPPLIED')
            self.assertEqual(entry['physicalResourceQualification'], 'NOT_SUPPLIED')
            self.assertEqual(entry['nameDeletion'], 'NOT_ATTEMPTED')
        self.assertIs(type(record['logicalBytes']), int)
        self.assertEqual(record['logicalBytes'], 2*len(original))
        self.assertLessEqual(record['logicalBytes'], 2*core.MAX_MEMBER)
        return paths

    def assert_same_business_result(self, left, right, left_scratch=None, right_scratch=None):
        left_paths = self.assert_inspection_scratch(left, left_scratch)
        right_paths = self.assert_inspection_scratch(right, right_scratch)
        self.assertTrue(left_paths.isdisjoint(right_paths))
        self.assertEqual({k:v for k,v in left.items() if k != 'inspectionScratch'},
                         {k:v for k,v in right.items() if k != 'inspectionScratch'})

    def assert_retention_notes(self, error, count):
        prefix = 'original retained inspection relative path: '
        paths = [note[len(prefix):] for note in getattr(error, '__notes__', ()) if note.startswith(prefix)]
        self.assertEqual(len(paths), count)
        self.assertEqual(len(set(paths)), count)
        original = (self.root/'capsule'/'client'/b.CLIENT).read_bytes()
        for relative in paths:
            self.assertRegex(relative, r'^business-v2-inspect-[0-9a-f]{32}/ynx-client-inspect-[0-9a-f]{32}/original-client$')
            self.assertEqual((self.scratch/relative).read_bytes(), original)
        return paths

    def test_original_capsule_and_same_run_eleven_leaf_round_trip(self):
        result = b.seal(*self.args())
        reread = b.inspect(*self.args(), result['sourceSHA256'])
        self.assert_same_business_result(result, reread)
        self.assertEqual(result['leafCount'], 11)
        self.assertEqual(result['clientSecurityQualification'], 'NOT_SUPPLIED')
        self.assertEqual(result['normalRunCompletion'], 'NOT_SUPPLIED')
        self.assertFalse(result['executionAuthorized'])
        self.assertEqual((self.root/'supply/build'/b.CLIENT).stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.root/'capsule/client'/b.CLIENT).stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.root/'supply/build'/b.CLIENT).read_bytes(), (self.root/'capsule/client'/b.CLIENT).read_bytes())

    def test_original_identity_and_independent_producer_pins(self):
        for field, value in [('protocolCommit', 'f'*40), ('protocolTree', 'f'*40), ('runId', True),
                             ('attempt', 2), ('signedBusinessSourceSHA256', 'f'*64),
                             ('remoteSourceSHA256', 'f'*64), ('runtimeSourceSHA256', 'f'*64),
                             ('clientCommit', 'f'*40), ('clientTree', 'f'*40), ('clientForkTree', 'f'*40), ('clientCodeTree', 'f'*40)]:
            with self.subTest(field=field):
                saved = self.contract[field]; self.contract[field] = value
                with self.assertRaises(Exception): b.seal(*self.args())
                self.assertFalse((self.root/'supply').exists())
                self.contract[field] = saved
        self.contract['protocolBinaryPins'][b.BINARIES[0]] = core.pin(elf(9))
        with self.assertRaisesRegex(ValueError, 'protocol binary pin'): b.seal(*self.args())

    def test_original_sources_custody_and_elf_are_enforced(self):
        for mode in ('source', 'sourceblob', 'mode', 'hardlink', 'elf'):
            with self.subTest(mode=mode):
                leaf = self.source / b.LEAVES[0]; binary = self.signed/'build'/b.BINARIES[0]
                if mode == 'source': put(leaf, b'changed')
                if mode == 'sourceblob': self.signed_record['sourceGitBlobs'][b.LEAVES[0]] = 'f'*40
                if mode == 'mode': binary.chmod(0o600)
                if mode == 'hardlink': os.link(binary, self.root/'link')
                if mode == 'elf': put(binary, b'not elf', 0o700)
                if mode == 'sourceblob':
                    data = raw(self.signed_record); put(self.signed/'SOURCE.json', data); self.contract['signedBusinessSourceSHA256'] = core.sha(data)
                with self.assertRaises(Exception): b.seal(*self.args())
                self.assertFalse((self.root/'supply').exists())
                if mode == 'source': put(leaf, self.leaf_raw[b.LEAVES[0]])
                if mode == 'sourceblob':
                    self.signed_record['sourceGitBlobs'][b.LEAVES[0]] = blob(self.leaf_raw[b.LEAVES[0]])
                    data = raw(self.signed_record); put(self.signed/'SOURCE.json', data); self.contract['signedBusinessSourceSHA256'] = core.sha(data)
                if mode == 'mode': binary.chmod(0o700)
                if mode == 'hardlink': (self.root/'link').unlink()
                if mode == 'elf': put(binary, elf(1), 0o700)

    def test_readback_rejects_missing_extra_tamper_and_wrong_pin(self):
        result = b.seal(*self.args()); supply = self.root/'supply'
        with self.assertRaises(Exception): b.inspect(*self.args(), '0'*64)
        for mode in ('extra', 'missing', 'tamper', 'mode', 'symlink'):
            with self.subTest(mode=mode):
                p = supply/'client/SOURCE.json'; saved = p.read_bytes()
                if mode == 'extra': put(supply/'extra', b'x')
                if mode == 'missing': p.unlink()
                if mode == 'tamper': put(p, b'changed')
                if mode == 'mode': p.chmod(0o644)
                if mode == 'symlink': p.unlink(); p.symlink_to(self.root/'client/SOURCE.json')
                with self.assertRaises(Exception): b.inspect(*self.args(), result['sourceSHA256'])
                if mode == 'extra': (supply/'extra').unlink()
                elif mode == 'symlink': p.unlink(); put(p, saved)
                else: put(p, saved)

    def test_capture_binding_or_capsule_pin_mismatch_never_seals(self):
        for mode in ('binding', 'capsulepin', 'capsulebytes'):
            with self.subTest(mode=mode):
                args = list(self.args())
                if mode == 'binding':
                    changed = copy.deepcopy(self.bind); changed['producerJobId'] += 1; args[2] = raw(changed)
                if mode == 'capsulepin': args[4] = 'f'*64
                if mode == 'capsulebytes':
                    p = self.root/'capsule/run.stdout'; saved = p.read_bytes(); put(p, saved+b' ')
                with self.assertRaises(Exception): b.seal(*args)
                self.assertFalse((self.root/'supply').exists())
                if mode == 'capsulebytes': put(p, saved)

    def test_duplicate_binaries_and_scope_escape_rejected(self):
        name = b.BINARIES[1]; data = elf(1)
        put(self.signed/'build'/name, data, 0o700)
        self.signed_record['files']['build/'+name] = core.pin(data)
        path = self.signed/'build/business-manifest.json'; old = core.parse(path.read_bytes())
        old['binaries'][name].update(core.pin(data)); old_raw = raw(old); put(path, old_raw)
        self.signed_record['files']['build/business-manifest.json'] = core.pin(old_raw)
        self.signed_record['locationBoundManifest'] = dict(file='build/business-manifest.json', **core.pin(old_raw))
        self.contract['protocolBinaryPins'][name] = core.pin(data)
        signed = raw(self.signed_record); put(self.signed/'SOURCE.json', signed)
        self.contract['signedBusinessSourceSHA256'] = core.sha(signed)
        with self.assertRaisesRegex(ValueError, 'distinct'): b.seal(*self.args())
        args = list(self.args()); args[-1] = str(self.signed/'escaped')
        with self.assertRaisesRegex(ValueError, 'separate'): b.seal(*args)

    def test_failure_keeps_partial_without_success_or_retry(self):
        original = b.DataTree.write
        def failure(tree, name, data, executable=False):
            if name == 'build/business-manifest.json': raise OSError('injected fsync failure')
            return original(tree, name, data, executable)
        with patch.object(b.DataTree, 'write', failure):
            with self.assertRaisesRegex(OSError, 'injected fsync failure') as first_failure: b.seal(*self.args())
        self.assert_retention_notes(first_failure.exception, 1)
        self.assertTrue((self.root/'supply').is_dir())
        self.assertFalse((self.root/'supply/SOURCE.json').exists())
        with self.assertRaisesRegex(ValueError, 'fresh output required'): b.seal(*self.args())

        # The DATA writer holds each directory through write, readback and
        # sync. A renamed directory must not redirect later output.
        replacement = self.root/'held-output'
        with b.data_tree(replacement, create=True) as held:
            (replacement/'source').rename(replacement/'original-source')
            (replacement/'source').mkdir(mode=0o700)
            with self.assertRaisesRegex(ValueError, 'DATA directory changed'):
                held.write('source/internal/consensus/example', b'x')
            (replacement/'source').rmdir()
            (replacement/'original-source').rename(replacement/'source')
        self.assertFalse((replacement/'source/internal/consensus/example').exists())

        real_open, real_write, real_close = os.open, os.write, os.close
        for fault in ('short', 'close', 'short-and-close'):
            with self.subTest(fault=fault):
                directory = self.root/('held-'+fault)
                with b.data_tree(directory, create=True) as held:
                    written = []
                    def tracked_open(path, flags, *args, **kwargs):
                        fd = real_open(path, flags, *args, **kwargs)
                        if path == 'fault': written.append(fd)
                        return fd
                    def short_write(fd, data):
                        if fd in written and fault != 'close':
                            return real_write(fd, data[:1])
                        return real_write(fd, data)
                    def failing_close(fd):
                        real_close(fd)
                        if fd in written and fault != 'short':
                            raise OSError('original DATA close failure')
                    with patch.object(b.os, 'open', side_effect=tracked_open), \
                         patch.object(b.os, 'write', side_effect=short_write), \
                         patch.object(b.os, 'close', side_effect=failing_close):
                        with self.assertRaises((ValueError, OSError)) as raised:
                            held.write('client/fault', b'partial')
                    if fault != 'close':
                        self.assertIn('short write', str(raised.exception))
                    else:
                        self.assertIn('original DATA close failure', str(raised.exception))
                    if fault == 'short-and-close':
                        self.assertTrue(any('original DATA close failure' in note
                                            for note in raised.exception.__notes__))
                self.assertTrue((directory/'client/fault').exists())

        original_inspect = capsule.inspect
        def replaced_scratch(*args, **kwargs):
            result = original_inspect(*args, **kwargs)
            temp = Path(args[3])
            temp.rename(temp.with_name(temp.name+'-original'))
            temp.mkdir(mode=0o700)
            return result
        attempt = list(self.args()); attempt[-1] = str(self.root/'scratch-check-output')
        with patch.object(capsule, 'inspect', side_effect=replaced_scratch):
            with self.assertRaisesRegex(ValueError, 'root changed') as raised:
                b.seal(*attempt)
        self.assertTrue(any('partial scratch DATA' in note for note in raised.exception.__notes__))
        self.assertFalse((self.root/'scratch-check-output').exists())

        # Replace the path before the callee runs while retaining the
        # original FD. It must not write into the replacement directory.
        displaced = []
        def replace_before_callee(*args, **kwargs):
            temp = Path(args[3])
            held_fd = kwargs['scratch_parent_fd']
            self.assertEqual(held_fd, kwargs['verified_parent_fd'])
            before = os.fstat(held_fd)
            old = temp.with_name(temp.name + '-held')
            temp.rename(old)
            temp.mkdir(mode=0o700)
            displaced.append((temp, old, before.st_ino))
            return original_inspect(*args, **kwargs)
        attempt = list(self.args()); attempt[-1] = str(self.root/'pre-callee-replacement-output')
        with patch.object(capsule, 'inspect', side_effect=replace_before_callee):
            with self.assertRaises((ValueError, OSError)) as raised:
                b.seal(*attempt)
        self.assertTrue(any('partial scratch DATA' in note for note in raised.exception.__notes__))
        self.assertEqual(len(displaced), 1)
        replacement_temp, original_temp, inode = displaced[0]
        self.assertEqual(original_temp.stat().st_ino, inode)
        self.assertEqual(list(replacement_temp.iterdir()), [])
        self.assertTrue(original_temp.is_dir())
        self.assertFalse((self.root/'pre-callee-replacement-output').exists())

        # Original callee error remains first, with its temporary data held;
        # no second call or fabricated output follows it.
        fd_failure = OSError('original held-FD capsule failure')
        fd_calls = []
        def failed_fd_callee(*args, **kwargs):
            fd = kwargs['scratch_parent_fd']
            self.assertEqual(fd, kwargs['verified_parent_fd'])
            self.assertEqual(os.fstat(fd).st_ino, Path(args[3]).stat().st_ino)
            fd_calls.append(Path(args[3]))
            raise fd_failure
        attempt = list(self.args()); attempt[-1] = str(self.root/'held-fd-failure-output')
        with patch.object(capsule, 'inspect', side_effect=failed_fd_callee):
            with self.assertRaises(OSError) as raised:
                b.seal(*attempt)
        self.assertIs(raised.exception, fd_failure)
        self.assertTrue(any('partial scratch DATA' in note for note in fd_failure.__notes__))
        self.assertEqual(len(fd_calls), 1)
        self.assertTrue(fd_calls[0].is_dir())
        self.assertFalse((self.root/'held-fd-failure-output').exists())

        # The callee already returned a well-shaped receipt, but the
        # business reader fails before independently checking the file.
        # Preserve the reported relative path without claiming verification.
        business_read_failure = OSError('original business client read failure')
        original_tree_read = b.SourceTree.read
        failed_reads = []
        def fail_business_client_read(tree, relative, *args, **kwargs):
            if tree.path.name == 'client' and tree.path.parent.name.startswith('business-v2-inspect-') and relative == 'SOURCE.json':
                failed_reads.append(tree.path)
                raise business_read_failure
            return original_tree_read(tree, relative, *args, **kwargs)
        attempt = list(self.args()); attempt[-1] = str(self.root/'business-client-read-failure-output')
        with patch.object(b.SourceTree, 'read', new=fail_business_client_read):
            with self.assertRaises(OSError) as reported_failure:
                b.seal(*attempt)
        self.assertIs(reported_failure.exception, business_read_failure)
        self.assertEqual(len(failed_reads), 1)
        prefix = 'reported retained inspection relative path (verification UNKNOWN): '
        reported = [note[len(prefix):] for note in getattr(business_read_failure, '__notes__', ()) if note.startswith(prefix)]
        self.assertEqual(len(reported), 1)
        self.assertRegex(reported[0], r'^business-v2-inspect-[0-9a-f]{32}/ynx-client-inspect-[0-9a-f]{32}/original-client$')
        self.assertEqual((self.scratch/reported[0]).read_bytes(), (self.root/'capsule'/'client'/b.CLIENT).read_bytes())
        self.assertFalse(any(note.startswith('original retained inspection relative path: ') for note in business_read_failure.__notes__))
        self.assertFalse(Path(attempt[-1]).exists())

        # A later independent read failure keeps the earlier held original's
        # relative name in the original exception; it never invents success.
        original_read = b.originals
        later_failure = OSError('original second read failed')
        read_calls = []
        def fail_second(*args, **kwargs):
            read_calls.append(1)
            if len(read_calls) == 2: raise later_failure
            return original_read(*args, **kwargs)
        attempt = list(self.args()); attempt[-1] = str(self.root/'second-read-failure-output')
        with patch.object(b, 'originals', side_effect=fail_second):
            with self.assertRaises(OSError) as second_failure: b.seal(*attempt)
        self.assertIs(second_failure.exception, later_failure)
        self.assertEqual(len(read_calls), 2)
        self.assert_retention_notes(second_failure.exception, 1)
        self.assertTrue(Path(attempt[-1]).is_dir())

        # A callee receipt is DATA, not authority. The original held file and
        # all closed-schema fields must agree before creating a final supply.
        for fault in ('sha256', 'bytes', 'sync', 'directory', 'identity', 'extra'):
            with self.subTest(forged_retention=fault):
                calls = []
                def forged_retention(*args, **kwargs):
                    result = original_inspect(*args, **kwargs)
                    calls.append(Path(args[3]))
                    value = copy.deepcopy(result)
                    receipt = value['inspectionRetention']
                    if fault == 'sha256': receipt['sha256'] = '0'*64
                    elif fault == 'bytes': receipt['bytes'] += 1
                    elif fault == 'sync': receipt['directoryFsyncReturned'] = False
                    elif fault == 'directory': receipt['directory'] = '../outside'
                    elif fault == 'identity': receipt['initialDirectoryIdentity'] = 'CONFIRMED'
                    else: receipt['extra'] = True
                    return value
                attempt = list(self.args()); attempt[-1] = str(self.root/('forged-retention-'+fault))
                with patch.object(capsule, 'inspect', side_effect=forged_retention):
                    with self.assertRaises((ValueError, OSError)):
                        b.seal(*attempt)
                self.assertEqual(len(calls), 1)
                self.assertTrue(calls[0].is_dir())
                self.assertTrue(list(calls[0].glob('ynx-client-inspect-*/original-client')))
                self.assertFalse(Path(attempt[-1]).exists())

        # Fail after the original callee has provided the real verified
        # client FD. The business duplicate must be closed exactly once,
        # while the original error and already-created partial remain.
        callback_failure = OSError('original verified client callback failure')
        callback_state = []
        real_dup = os.dup
        def fail_after_retain(*args, **kwargs):
            receiver = kwargs['_retain_verified']
            def fail_receiver(client_fd):
                actual = os.fstat(client_fd)
                client = Path(args[4])
                self.assertEqual((actual.st_dev, actual.st_ino),
                                 (client.stat().st_dev, client.stat().st_ino))
                owned = []
                def observe_dup(fd):
                    duplicate = real_dup(fd)
                    if fd == client_fd: owned.append(duplicate)
                    return duplicate
                with patch.object(b.os, 'dup', side_effect=observe_dup):
                    receiver(client_fd)
                self.assertEqual(len(owned), 1)
                callback_state.append((client, owned[0], actual.st_ino))
                raise callback_failure
            kwargs['_retain_verified'] = fail_receiver
            return original_inspect(*args, **kwargs)
        attempt = list(self.args()); attempt[-1] = str(self.root/'callback-failure-output')
        with patch.object(capsule, 'inspect', side_effect=fail_after_retain):
            with self.assertRaises(OSError) as raised:
                b.seal(*attempt)
        self.assertIs(raised.exception, callback_failure)
        self.assertEqual(len(callback_state), 1)
        client_path, duplicate, inode = callback_state[0]
        self.assertEqual(client_path.stat().st_ino, inode)
        self.assertEqual({p.name for p in client_path.iterdir()}, core.MEMBERS)
        with self.assertRaises(OSError): os.fstat(duplicate)
        self.assertFalse((self.root/'callback-failure-output').exists())

        class NoteFailure(OSError):
            def add_note(self, note): raise RuntimeError('injected note failure')

        # The original capsule inspection fails after the scratch directory
        # exists; a second failure while annotating must not replace it.
        scratch_failure = NoteFailure('original capsule inspection failure')
        attempt = list(self.args()); attempt[-1] = str(self.root/'note-scratch-output')
        before = set(self.scratch.iterdir())
        with patch.object(capsule, 'inspect', side_effect=scratch_failure):
            with self.assertRaises(NoteFailure) as raised:
                b.seal(*attempt)
        self.assertIs(raised.exception, scratch_failure)
        self.assertEqual(scratch_failure.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
        self.assertTrue(set(self.scratch.iterdir()) - before)
        self.assertFalse((self.root/'note-scratch-output').exists())

        # The output branch retains partial bytes without inventing a
        # successful cleanup annotation or retrying the operation.
        output_failure = NoteFailure('original output write failure')
        attempt = list(self.args()); attempt[-1] = str(self.root/'note-partial-output')
        def output_fail(tree, name, data, executable=False):
            if name == 'build/business-manifest.json': raise output_failure
            return original(tree, name, data, executable)
        with patch.object(b.DataTree, 'write', output_fail):
            with self.assertRaises(NoteFailure) as raised:
                b.seal(*attempt)
        self.assertIs(raised.exception, output_failure)
        self.assertEqual(output_failure.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
        self.assertTrue((self.root/'note-partial-output').is_dir())
        self.assertFalse((self.root/'note-partial-output/SOURCE.json').exists())

    def test_independent_scope_fields_and_original_manifest(self):
        original = (self.signed/'build/business-manifest.json').read_bytes()
        put(self.signed/'build/business-manifest.json', b'changed')
        with self.assertRaisesRegex(ValueError, 'manifest differs'): b.seal(*self.args())
        put(self.signed/'build/business-manifest.json', original)
        result = b.seal(*self.args())
        path = self.root/'supply/SOURCE.json'; obj = core.parse(path.read_bytes())
        obj['executionAuthorized'] = True
        put(path, raw(obj))
        with self.assertRaises(Exception): b.inspect(*self.args(), core.sha(raw(obj)))
        self.assertFalse(result['executionAuthorized'])

    def test_wrong_old_manifest_or_producer_cannot_be_relabelled(self):
        for mode in ('notjson', 'oldclient', 'path', 'entrycommit', 'version', 'missing'):
            with self.subTest(mode=mode):
                original_record = copy.deepcopy(self.signed_record)
                path = self.signed/'build/business-manifest.json'; original_manifest = path.read_bytes()
                m = core.parse(original_manifest)
                if mode == 'notjson': changed = b'not JSON'
                else:
                    if mode == 'oldclient': self.signed_record['performanceClientCommit'] = 'a'*40
                    if mode == 'path': m['binaries'][b.BINARIES[0]]['path'] = '/elsewhere'
                    if mode == 'entrycommit': m['binaries'][b.BINARIES[0]]['commit'] = 'f'*40
                    if mode == 'version': m['version'] = 'other'
                    if mode == 'missing': del m['binaries'][b.BINARIES[0]]
                    changed = raw(m)
                put(path, changed)
                self.signed_record['files']['build/business-manifest.json'] = core.pin(changed)
                self.signed_record['locationBoundManifest'] = dict(file='build/business-manifest.json', **core.pin(changed))
                source = raw(self.signed_record); put(self.signed/'SOURCE.json', source)
                self.contract['signedBusinessSourceSHA256'] = core.sha(source)
                with self.assertRaises(Exception): b.seal(*self.args())
                self.assertFalse((self.root/'supply').exists())
                self.signed_record = original_record
                put(path, original_manifest)
                source = raw(self.signed_record); put(self.signed/'SOURCE.json', source)
                self.contract['signedBusinessSourceSHA256'] = core.sha(source)

    def test_real_git_blob_pins_and_dirty_bytes(self):
        self.git.stop(); self.go.stop()
        checkout = self.root/'actual-git'; checkout.mkdir(mode=0o700)
        subprocess.run(['git', 'init', '-q', str(checkout)], check=True, capture_output=True)
        path = checkout / b.LEAVES[0]; put(path, b'actual source\n')
        subprocess.run(['git', '-C', str(checkout), 'add', b.LEAVES[0]], check=True, capture_output=True)
        subprocess.run(['git', '-C', str(checkout), '-c', 'user.name=synthetic', '-c', 'user.email=synthetic@example.invalid',
                        'commit', '-q', '-m', 'synthetic'], check=True, capture_output=True)
        object_id = b.git(checkout, 'rev-parse', 'HEAD:' + b.LEAVES[0])
        self.assertEqual(b.source_bytes(checkout, b.LEAVES[0], object_id), b'actual source\n')
        put(path, b'dirty source\n')
        with self.assertRaisesRegex(ValueError, 'Git object'): b.source_bytes(checkout, b.LEAVES[0], object_id)

    def test_existing_source_tree_accepts_held_root_and_rejects_links(self):
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        original = self.signed/'build'/b.BINARIES[0]
        root_fd = os.open(self.signed, flags)
        try:
            class NoteFailure(InterruptedError):
                def add_note(self, note): raise RuntimeError('injected note failure')
            original_failure = NoteFailure('original FD acquisition interrupted')
            unknown = []
            def interrupted_acquisition():
                unknown.append(os.dup(root_fd))
                raise original_failure
            try:
                with b.contextlib.ExitStack() as stack:
                    with self.assertRaises(NoteFailure) as raised:
                        b.acquire_owned_fd(stack, interrupted_acquisition)
                self.assertIs(raised.exception, original_failure)
                self.assertEqual(original_failure.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
                self.assertTrue(os.fstat(unknown[0]).st_ino)
            finally:
                for fd in unknown: os.close(fd)  # test-only known synthetic handle
            with b.source_tree(self.signed, root_fd) as tree:
                self.assertEqual(tree.read('build/'+b.BINARIES[0], b.MAX_BINARY, 0o700, elf=True), original.read_bytes())
                for path in ('../SOURCE.json', 'build/../SOURCE.json', '/SOURCE.json'):
                    with self.subTest(path=path), self.assertRaisesRegex(ValueError, 'relative original'):
                        tree.read(path, 65536, 0o600)
            # source_tree owns only its duplicate, not the caller's root handle.
            self.assertTrue(os.fstat(root_fd).st_ino)
            # Simulate an exception after the OS supplied a handle but before
            # ExitStack safely registers it. The original exception remains
            # primary and the caller must treat the FD state as unknown.
            real_enter = b.contextlib.ExitStack.enter_context
            real_open, real_dup = os.open, os.dup
            for kind in ('root-open', 'root-dup', 'directory', 'leaf'):
                with self.subTest(registration_failure=kind):
                    obtained, calls = [], [0]
                    def failing_enter(stack, manager):
                        calls[0] += 1
                        if calls[0] == (2 if kind == 'leaf' else 1):
                            raise InterruptedError('original registration failure')
                        return real_enter(stack, manager)
                    def tracked_open(*args, **kwargs):
                        fd = real_open(*args, **kwargs); obtained.append(fd); return fd
                    def tracked_dup(fd):
                        duplicate = real_dup(fd); obtained.append(duplicate); return duplicate
                    try:
                        if kind in ('root-open', 'root-dup'):
                            with patch.object(b.os, 'open', side_effect=tracked_open), \
                                 patch.object(b.os, 'dup', side_effect=tracked_dup), \
                                 patch.object(b.contextlib.ExitStack, 'enter_context', failing_enter):
                                with self.assertRaisesRegex(InterruptedError, 'original registration failure') as raised:
                                    with b.source_tree(self.signed, root_fd if kind == 'root-dup' else None): pass
                        else:
                            with b.source_tree(self.signed, root_fd) as tree:
                                with patch.object(b.os, 'open', side_effect=tracked_open), \
                                     patch.object(b.contextlib.ExitStack, 'enter_context', failing_enter):
                                    with self.assertRaisesRegex(InterruptedError, 'original registration failure') as raised:
                                        tree.read('build/'+b.BINARIES[0], b.MAX_BINARY, 0o700)
                        self.assertTrue(any('FD_HANDLE_OR_CLOSE_UNKNOWN' in note
                                            for note in raised.exception.__notes__))
                        self.assertTrue(obtained)
                    finally:
                        # The test knows the deliberately unregistered handle;
                        # production cannot infer it after an interrupted call.
                        if obtained: os.close(obtained[-1])
            with self.assertRaisesRegex(ValueError, 'root changed'):
                with b.source_tree(self.source, root_fd): pass
            moved = self.signed/'build-original'
            (self.signed/'build').rename(moved)
            (self.signed/'build').symlink_to(moved, target_is_directory=True)
            with b.source_tree(self.signed, root_fd) as tree:
                with self.assertRaises(OSError): tree.read('build/'+b.BINARIES[0], b.MAX_BINARY, 0o700)
        finally:
            os.close(root_fd)

    def test_existing_source_tree_detects_parent_replacement_and_preserves_first_cause(self):
        original_open, original_read, original_close = os.open, os.read, os.close
        build = self.signed/'build'
        for phase in ('after-open', 'during-read', 'other-device', 'close', 'read-and-close'):
            with self.subTest(phase=phase):
                moved = self.signed/'build-original'
                open_fds, changed = set(), [False]
                def do_open(path, flags, *args, **kwargs):
                    fd = original_open(path, flags, *args, **kwargs)
                    if path == 'build' and kwargs.get('dir_fd') is not None:
                        open_fds.add(fd)
                        if phase == 'after-open':
                            build.rename(moved); build.mkdir(mode=0o700); changed[0] = True
                    return fd
                def do_fstat(fd):
                    value = real_fstat(fd)
                    if phase == 'other-device' and fd in open_fds:
                        fields = list(value); fields[stat.ST_DEV] += 1
                        return os.stat_result(fields)
                    return value
                def do_read(fd, length):
                    if phase == 'read-and-close': raise OSError('original read failure')
                    data = original_read(fd, length)
                    if phase == 'during-read' and not changed[0]:
                        build.rename(moved); build.mkdir(mode=0o700); changed[0] = True
                    return data
                failed_close = [False]
                def do_close(fd):
                    original_close(fd)
                    if phase in ('close', 'read-and-close') and not failed_close[0]:
                        failed_close[0] = True
                        raise OSError('original close failure')
                real_fstat = os.fstat
                try:
                    with b.source_tree(self.signed) as tree:
                        with patch.object(b.os, 'open', side_effect=do_open), patch.object(b.os, 'fstat', side_effect=do_fstat), \
                             patch.object(b.os, 'read', side_effect=do_read), patch.object(b.os, 'close', side_effect=do_close):
                            with self.assertRaises((ValueError, OSError)) as raised:
                                tree.read('build/'+b.BINARIES[0], b.MAX_BINARY, 0o700)
                    if phase == 'read-and-close':
                        self.assertIn('original read failure', str(raised.exception))
                        self.assertTrue(any('original close failure' in n for n in raised.exception.__notes__))
                    elif phase == 'close': self.assertIn('original close failure', str(raised.exception))
                    elif phase == 'other-device': self.assertIn('crossed device', str(raised.exception))
                    else: self.assertIn('directory changed', str(raised.exception))
                finally:
                    if changed[0]: build.rmdir(); moved.rename(build)

    def test_seal_and_inspect_forward_both_root_fds_on_every_original_read(self):
        # Unsupported interpreters must reject every direct helper entry
        # before path resolution, descriptor operations or Git launch.
        from contextlib import ExitStack
        args = self.args()
        source_tree = b.SourceTree.__new__(b.SourceTree)
        data_tree = b.DataTree.__new__(b.DataTree)
        calls = (
            ('main', lambda: b.main()),
            ('seal', lambda: b.seal(*args)),
            ('inspect', lambda: b.inspect(*args, 'a' * 64)),
            ('originals', lambda: b.originals(*args[:-1])),
            ('_originals', lambda: b._originals(*args[:-1], source_tree, source_tree, None)),
            ('source_tree', lambda: b.source_tree(self.source).__enter__()),
            ('data_tree', lambda: b.data_tree(self.root / 'supply').__enter__()),
            ('acquire_owned_fd', lambda: b.acquire_owned_fd(None, lambda: os.open(self.source, os.O_RDONLY))),
            ('source_init', lambda: b.SourceTree(self.source, -1)),
            ('source_check', source_tree.check),
            ('source_read', lambda: source_tree.read('x', 1, 0o600)),
            ('data_init', lambda: b.DataTree(None, None)),
            ('data_check', data_tree.check),
            ('data_directory', lambda: data_tree.directory('client', create=True)),
            ('data_write', lambda: data_tree.write('client/x', b'x')),
            ('data_sync', data_tree.sync),
            ('protected', lambda: b.protected(self.source / 'x', 1, 0o600)),
            ('git', lambda: b.git(self.source, 'status')),
            ('source_bytes', lambda: b.source_bytes(self.source, 'x', 'a' * 40, source_tree)),
            ('check_sealed_files', lambda: b.check_sealed_files(data_tree, {})),
            ('check_closed', lambda: b.check_closed(data_tree)),
            ('validate', lambda: b.validate(None, None, None, None, None, None, tree=data_tree)),
        )
        with ExitStack() as stack:
            stack.enter_context(patch.object(b.sys, 'version_info', (3, 10)))
            # setUp normally substitutes Git for its public fixture; restore
            # the real wrapper for this particular refusal control.
            stack.enter_context(patch.object(b, 'git', self.git.temp_original))
            spies = []
            for name in ('open', 'dup', 'fstat', 'stat', 'read', 'write', 'mkdir', 'fsync'):
                spies.append(stack.enter_context(patch.object(b.os, name, side_effect=AssertionError(name))))
            for name in ('resolve', 'lstat'):
                spies.append(stack.enter_context(patch.object(Path, name, side_effect=AssertionError(name))))
            spies.append(stack.enter_context(patch.object(b.subprocess, 'check_output', side_effect=AssertionError('Git'))))
            spies.append(stack.enter_context(patch.object(capsule, 'private_dir', side_effect=AssertionError('private_dir'))))
            spies.append(stack.enter_context(patch.object(capsule, 'read', side_effect=AssertionError('input read'))))
            for name, call in calls:
                with self.subTest(unsupported_entry=name), self.assertRaisesRegex(RuntimeError, 'Python 3.11 or newer required'):
                    call()
            for spy in spies:
                spy.assert_not_called()

        # The caller must own the retention collector before originals can
        # create anything. The Python runtime refusal above remains earlier.
        with ExitStack() as stack:
            spies = [stack.enter_context(patch.object(b, 'source_tree', side_effect=AssertionError('source_tree'))),
                     stack.enter_context(patch.object(capsule, 'private_dir', side_effect=AssertionError('private_dir')))]
            for name in ('open', 'dup', 'fstat', 'stat', 'read', 'write', 'mkdir', 'fsync'):
                spies.append(stack.enter_context(patch.object(b.os, name, side_effect=AssertionError(name))))
            for name in ('resolve', 'lstat'):
                spies.append(stack.enter_context(patch.object(Path, name, side_effect=AssertionError(name))))
            for invalid in (None, {}, (), False):
                with self.subTest(invalid_retention_collector=invalid), self.assertRaisesRegex(ValueError, 'retention collector'):
                    b.originals(*args[:-1], _retention=invalid)
                with self.subTest(invalid_internal_retention_collector=invalid), self.assertRaisesRegex(ValueError, 'retention collector'):
                    b._originals(*args[:-1], source_tree, source_tree, None, _retention=invalid)
            for spy in spies:
                spy.assert_not_called()

        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        protocol_fd = os.open(self.source, flags)
        signed_fd = os.open(self.signed, flags)
        scratch_fd = os.open(self.scratch, flags)
        output_fd = os.open(self.root, flags)
        capsule_fd = os.open(self.root/'capsule', flags)
        try:
            actual_inspect = capsule.inspect
            observed_temp = []
            observed_capsules = []
            observed_clients = {}
            client_reads = []
            real_read = b.SourceTree.read
            def trace_read(tree, relative, *pos, **kw):
                expected = observed_clients.get(str(tree.path))
                if expected is not None and relative in core.MEMBERS:
                    held = os.fstat(tree.fd)
                    self.assertEqual((held.st_dev, held.st_ino), expected)
                    client_reads.append((str(tree.path), relative))
                return real_read(tree, relative, *pos, **kw)
            def trace_inspect(*pos, **kw):
                scratch_parent = kw.get('scratch_parent_fd')
                verified_parent = kw.get('verified_parent_fd')
                self.assertIs(type(scratch_parent), int)
                self.assertEqual(scratch_parent, verified_parent)
                # _originals owns this one original temporary FD. The callee
                # borrows it twice and must not close it on return.
                before = os.fstat(scratch_parent)
                path = Path(pos[3]).lstat()
                self.assertEqual((before.st_dev, before.st_ino), (path.st_dev, path.st_ino))
                capsule_held = kw['capsule_root_fd']
                held_info, caller_info = os.fstat(capsule_held), os.fstat(capsule_fd)
                self.assertEqual((held_info.st_dev, held_info.st_ino), (caller_info.st_dev, caller_info.st_ino))
                observed_capsules.append(capsule_held)
                receiver = kw['_retain_verified']
                def trace_client(fd):
                    client = Path(pos[4])
                    info, path_info = os.fstat(fd), client.lstat()
                    self.assertEqual((info.st_dev, info.st_ino), (path_info.st_dev, path_info.st_ino))
                    self.assertNotIn(str(client), observed_clients)
                    receiver(fd)
                    self.assertEqual((info.st_dev, info.st_ino), (os.fstat(fd).st_dev, os.fstat(fd).st_ino))
                    observed_clients[str(client)] = (info.st_dev, info.st_ino)
                kw['_retain_verified'] = trace_client
                result = actual_inspect(*pos, **kw)
                after = os.fstat(scratch_parent)
                self.assertEqual((before.st_dev, before.st_ino), (after.st_dev, after.st_ino))
                self.assertEqual((held_info.st_dev, held_info.st_ino),
                                 (os.fstat(capsule_held).st_dev, os.fstat(capsule_held).st_ino))
                observed_temp.append((before.st_dev, before.st_ino))
                return result
            with patch.object(b.SourceTree, 'read', new=trace_read), \
                 patch.object(capsule, 'inspect', side_effect=trace_inspect), \
                 patch.object(b, 'originals', wraps=b.originals) as reads:
                result = b.seal(*self.args(), protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
                                scratch_parent_fd=scratch_fd, output_parent_fd=output_fd,
                                capsule_root_fd=capsule_fd)
                inspected = b.inspect(*self.args(), result['sourceSHA256'],
                                      protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
                                      scratch_parent_fd=scratch_fd, output_parent_fd=output_fd,
                                      capsule_root_fd=capsule_fd)
            self.assert_same_business_result(result, inspected)
            self.assertEqual(len(reads.call_args_list), 4)
            self.assertEqual(len(observed_temp), 4)
            self.assertEqual(len(set(observed_temp)), 4)
            self.assertEqual(len(observed_capsules), 4)
            self.assertEqual(observed_capsules[0], observed_capsules[1])
            self.assertEqual(observed_capsules[2], observed_capsules[3])
            self.assertTrue(all(fd != capsule_fd for fd in observed_capsules))
            self.assertEqual(len(observed_clients), 4)
            self.assertEqual(len(client_reads), 16)
            for client in observed_clients:
                names = [name for path, name in client_reads if path == client]
                self.assertEqual(set(names), core.MEMBERS)
                self.assertEqual(names.count('SOURCE.json'), 2)
                self.assertEqual(len(names), 4)
            for call in reads.call_args_list:
                self.assertEqual({k:v for k,v in call.kwargs.items() if k not in ('_retention', 'capsule_root_fd')},
                                 {'protocol_root_fd': protocol_fd, 'signed_root_fd': signed_fd,
                                  'scratch_parent_fd': scratch_fd})
                self.assertIn(call.kwargs['capsule_root_fd'], observed_capsules)
                self.assertIs(type(call.kwargs['_retention']), list)
            seal_retention = reads.call_args_list[0].kwargs['_retention']
            inspect_retention = reads.call_args_list[2].kwargs['_retention']
            self.assertIs(seal_retention, reads.call_args_list[1].kwargs['_retention'])
            self.assertIs(inspect_retention, reads.call_args_list[3].kwargs['_retention'])
            self.assertIsNot(seal_retention, inspect_retention)
            self.assertEqual(seal_retention, result['inspectionScratch']['entries'])
            self.assertEqual(inspect_retention, inspected['inspectionScratch']['entries'])
            self.assertTrue(os.fstat(protocol_fd).st_ino)
            self.assertTrue(os.fstat(signed_fd).st_ino)
            self.assertTrue(os.fstat(scratch_fd).st_ino)
            self.assertTrue(os.fstat(output_fd).st_ino)
            self.assertTrue(os.fstat(capsule_fd).st_ino)
            for supplied in ({'protocol_root_fd': protocol_fd}, {'signed_root_fd': signed_fd},
                             {'protocol_root_fd': -1, 'signed_root_fd': signed_fd},
                             {'protocol_root_fd': True, 'signed_root_fd': signed_fd},
                             {'scratch_parent_fd': scratch_fd}, {'output_parent_fd': output_fd}):
                with self.subTest(supplied=supplied), self.assertRaisesRegex(ValueError, 'root FD'):
                    b.inspect(*self.args(), result['sourceSHA256'], **supplied)
            with self.assertRaisesRegex(ValueError, 'root changed'):
                b.inspect(*self.args(), result['sourceSHA256'], scratch_parent_fd=output_fd, output_parent_fd=scratch_fd)
            for invalid in (-1, True, 'not-an-fd'):
                with self.subTest(invalid_capsule_fd=invalid), self.assertRaisesRegex(ValueError, 'capsule root FD'):
                    b.inspect(*self.args(), result['sourceSHA256'], capsule_root_fd=invalid)
            with self.assertRaisesRegex(ValueError, 'root changed'):
                b.inspect(*self.args(), result['sourceSHA256'], capsule_root_fd=protocol_fd)
            self.assertTrue(os.fstat(capsule_fd).st_ino)

            # The direct entry must reject an unrelated capsule root before
            # opening the other source trees or invoking Git.
            with patch.object(b, 'source_tree', side_effect=AssertionError('unexpected source tree')) as trees, \
                 patch.object(b, 'git', side_effect=AssertionError('unexpected Git')) as git:
                with self.assertRaisesRegex(ValueError, 'capsule root changed'):
                    b.originals(*self.args()[:-1], capsule_root_fd=protocol_fd, _retention=[])
                trees.assert_not_called()
                git.assert_not_called()
            self.assertTrue(os.fstat(protocol_fd).st_ino)

            # Replacing the capsule path between the two original reads must
            # reject the second pass and leave the foreign directory untouched.
            original_capsule = self.root/'capsule'
            moved_capsule = self.root/'original-capsule-held'
            replacement_args = list(self.args()); replacement_args[-1] = str(self.root/'replacement-supply')
            real_originals = b.originals
            original_calls = []
            def replace_capsule_on_second(*pos, **kw):
                original_calls.append(kw['capsule_root_fd'])
                if len(original_calls) == 2:
                    original_capsule.rename(moved_capsule)
                    original_capsule.mkdir(mode=0o700)
                return real_originals(*pos, **kw)
            try:
                with patch.object(b, 'originals', side_effect=replace_capsule_on_second):
                    with self.assertRaisesRegex((ValueError, OSError), 'root changed|directory FD differs') as changed:
                        b.seal(*replacement_args, capsule_root_fd=capsule_fd)
                self.assertEqual(len(original_calls), 2)
                self.assertEqual(original_calls[0], original_calls[1])
                self.assertEqual(list(original_capsule.iterdir()), [])
                self.assertTrue((self.root/'replacement-supply').is_dir())
            finally:
                if moved_capsule.exists():
                    original_capsule.rmdir()
                    moved_capsule.rename(original_capsule)
            self.assert_retention_notes(changed.exception, 1)
            self.assertTrue(os.fstat(capsule_fd).st_ino)

            # Close the borrowed duplicate once after both successful reads;
            # a close acknowledgement failure remains the first cause.
            close_args = list(self.args()); close_args[-1] = str(self.root/'close-failure-supply')
            captured, closed = [], []
            original_close = os.close
            close_error = OSError('original capsule root close failure')
            def capture_held(*pos, **kw):
                if not captured:
                    captured.append(kw['capsule_root_fd'])
                return real_originals(*pos, **kw)
            def fail_original_close(fd):
                if captured and fd == captured[0] and not closed:
                    closed.append(fd)
                    original_close(fd)
                    raise close_error
                return original_close(fd)
            with patch.object(b, 'originals', side_effect=capture_held), patch.object(os, 'close', side_effect=fail_original_close):
                with self.assertRaises(OSError) as close_failed:
                    b.seal(*close_args, capsule_root_fd=capsule_fd)
            self.assertIs(close_failed.exception, close_error)
            self.assertEqual(closed, captured)
            self.assert_retention_notes(close_failed.exception, 2)
            self.assertTrue((self.root/'close-failure-supply').is_dir())
            self.assertTrue(os.fstat(capsule_fd).st_ino)

            # The held duplicate stays bound to the original capsule, but a
            # caller rebinding its numeric FD before return remains a failure.
            rebound_args = list(self.args()); rebound_args[-1] = str(self.root/'rebound-supply')
            saved_capsule_fd = os.dup(capsule_fd)
            rebound_calls = []
            def rebind_caller_on_second(*pos, **kw):
                rebound_calls.append(kw['capsule_root_fd'])
                if len(rebound_calls) == 2:
                    os.dup2(protocol_fd, capsule_fd)
                return real_originals(*pos, **kw)
            try:
                with patch.object(b, 'originals', side_effect=rebind_caller_on_second):
                    with self.assertRaisesRegex(ValueError, 'original capsule root FD changed') as rebound:
                        b.seal(*rebound_args, capsule_root_fd=capsule_fd)
                self.assertEqual(len(rebound_calls), 2)
                self.assertEqual(rebound_calls[0], rebound_calls[1])
                self.assertTrue((self.root/'rebound-supply').is_dir())
            finally:
                os.dup2(saved_capsule_fd, capsule_fd)
                os.close(saved_capsule_fd)
            self.assert_retention_notes(rebound.exception, 2)
            self.assertEqual(os.fstat(capsule_fd).st_ino, (self.root/'capsule').stat().st_ino)
        finally:
            os.close(capsule_fd)
            os.close(output_fd)
            os.close(scratch_fd)
            os.close(signed_fd)
            os.close(protocol_fd)

    def test_cli_inherits_and_validates_the_same_root_fds_across_both_passes(self):
        # PUBLIC synthetic files; the child runs the actual CLI main and real
        # inherited directory FDs. Git identity and Go build-info are fixtures.
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        protocol_fd = os.open(self.source, flags)
        signed_fd = os.open(self.signed, flags)
        scratch_fd = os.open(self.scratch, flags)
        output_fd = os.open(self.root, flags)
        capsule_fd = os.open(self.root/'capsule', flags)
        binding = self.root/'binding.json'; put(binding, self.binding)
        contract = self.root/'contract.json'; put(contract, raw(self.contract))
        config = self.root/'public-child-fixture.json'
        put(config, raw({'commit': self.bind['sourceCommit'], 'tree': self.bind['sourceTree'],
                         'blobs': {name: blob(data) for name, data in self.leaf_raw.items()},
                         'goInfoHex': self.info.hex()}))
        runner = r'''
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import pq_fresh_business_data_v2 as b
import pq_fresh_client_same_run as core
fixture = json.loads(Path(sys.argv[2]).read_bytes())
trace = Path(sys.argv[3])
events = []
def synthetic_git(root, *args):
    if args == ('rev-parse', 'HEAD'): return fixture['commit']
    if args == ('rev-parse', 'HEAD^{tree}'): return fixture['tree']
    if len(args) == 2 and args[0] == 'rev-parse' and args[1].startswith('HEAD:'):
        return fixture['blobs'][args[1][5:]]
    raise AssertionError(args)
b.git = synthetic_git
core.subprocess.check_output = lambda *args, **kwargs: bytes.fromhex(fixture['goInfoHex'])
original = b.originals
def traced(*args, **kwargs):
    capsule_fd = kwargs.get('capsule_root_fd')
    if capsule_fd is not None:
        import os
        os.fstat(capsule_fd)
    events.append([kwargs.get('protocol_root_fd'), kwargs.get('signed_root_fd'), kwargs.get('scratch_parent_fd'), capsule_fd])
    return original(*args, **kwargs)
b.originals = traced
sys.argv = [b.__file__] + sys.argv[4:]
try:
    b.main()
finally:
    trace.write_text(json.dumps(events))
'''
        base = ['--protocol-root', str(self.source), '--signed-root', str(self.signed),
                '--binding', str(binding), '--capsule', str(self.root/'capsule'),
                '--capsule-sha256', self.cap_sha, '--contract', str(contract),
                '--scratch-parent', str(self.scratch), '--output', str(self.root/'child-supply')]
        pair = ['--protocol-root-fd', str(protocol_fd), '--signed-root-fd', str(signed_fd),
                '--scratch-parent-fd', str(scratch_fd), '--output-parent-fd', str(output_fd),
                '--capsule-root-fd', str(capsule_fd)]
        inherited = (protocol_fd, signed_fd, scratch_fd, output_fd, capsule_fd)
        def run(mode, arguments, trace_name, pass_fds):
            trace = self.root/trace_name
            result = subprocess.run([sys.executable, '-B', '-c', runner, str(Path(b.__file__).resolve().parent),
                                     str(config), str(trace), mode, *arguments],
                                    pass_fds=pass_fds, capture_output=True, text=True, timeout=15)
            return result, json.loads(trace.read_text())
        try:
            sealed, events = run('seal', base+pair, 'seal-trace.json', inherited)
            self.assertEqual(sealed.returncode, 0, sealed.stderr)
            self.assertEqual([e[:3] for e in events], [[protocol_fd, signed_fd, scratch_fd]] * 2)
            self.assertEqual(events[0][3], events[1][3])
            self.assertIs(type(events[0][3]), int)
            self.assertNotEqual(events[0][3], capsule_fd)
            record = json.loads(sealed.stdout)
            self.assertEqual(record['leafCount'], 11)
            self.assertFalse(record['executionAuthorized'])
            inspected, events = run('inspect', base+pair+['--source-sha256', record['sourceSHA256']],
                                    'inspect-trace.json', inherited)
            self.assertEqual(inspected.returncode, 0, inspected.stderr)
            self.assertEqual([e[:3] for e in events], [[protocol_fd, signed_fd, scratch_fd]] * 2)
            self.assertEqual(events[0][3], events[1][3])
            self.assertIs(type(events[0][3]), int)
            self.assertNotEqual(events[0][3], capsule_fd)
            self.assert_same_business_result(record, json.loads(inspected.stdout))
            self.assertTrue(os.fstat(protocol_fd).st_ino)
            self.assertTrue(os.fstat(signed_fd).st_ino)
            self.assertTrue(os.fstat(scratch_fd).st_ino)
            self.assertTrue(os.fstat(output_fd).st_ino)
            self.assertTrue(os.fstat(capsule_fd).st_ino)
            for mode in ('missing-protocol', 'missing-signed', 'swapped', 'missing-scratch', 'missing-output', 'swapped-parents'):
                with self.subTest(mode=mode):
                    if mode == 'missing-protocol': option = ['--signed-root-fd', str(signed_fd)]
                    elif mode == 'missing-signed': option = ['--protocol-root-fd', str(protocol_fd)]
                    elif mode == 'swapped': option = ['--protocol-root-fd', str(signed_fd), '--signed-root-fd', str(protocol_fd)]
                    elif mode == 'missing-scratch': option = ['--output-parent-fd', str(output_fd)]
                    elif mode == 'missing-output': option = ['--scratch-parent-fd', str(scratch_fd)]
                    else: option = ['--scratch-parent-fd', str(output_fd), '--output-parent-fd', str(scratch_fd)]
                    failed, events = run('inspect', base+option+['--source-sha256', record['sourceSHA256']],
                                         'failed-'+mode+'.json', inherited)
                    self.assertNotEqual(failed.returncode, 0)
                    wrong_pair = mode in ('swapped', 'swapped-parents')
                    self.assertIn('root changed' if wrong_pair else 'supplied together', failed.stderr)
                    self.assertEqual(len(events), 1 if mode == 'swapped' else 0)
        finally:
            os.close(capsule_fd)
            os.close(output_fd)
            os.close(scratch_fd)
            os.close(signed_fd)
            os.close(protocol_fd)


if __name__ == '__main__':
    unittest.main(verbosity=2)
