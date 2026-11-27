#!/usr/bin/env python3
import copy
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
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

    def test_original_capsule_and_same_run_eleven_leaf_round_trip(self):
        result = b.seal(*self.args())
        reread = b.inspect(*self.args(), result['sourceSHA256'])
        self.assertEqual(result, reread)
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
        original = capsule.write
        def failure(path, data):
            if path.name == 'business-manifest.json': raise OSError('injected fsync failure')
            return original(path, data)
        with patch.object(capsule, 'write', side_effect=failure):
            with self.assertRaisesRegex(OSError, 'injected fsync failure'): b.seal(*self.args())
        self.assertTrue((self.root/'supply').is_dir())
        self.assertFalse((self.root/'supply/SOURCE.json').exists())
        with self.assertRaisesRegex(ValueError, 'fresh output required'): b.seal(*self.args())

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


if __name__ == '__main__':
    unittest.main(verbosity=2)
