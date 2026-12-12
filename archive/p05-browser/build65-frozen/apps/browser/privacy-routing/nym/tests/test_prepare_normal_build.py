#!/usr/bin/env python3
"""Offline source-selection and original build-entry controls.

The positive fixture is deliberately non-executable DATA, with signature flags
false. Only the copy/codec callee is used for that fixture. No signature verifier
is mocked or treated as successful. A compiler sentinel terminates the actual
normal build after its real Python source-contract check; no compiler runs.
"""
import argparse
import gzip
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.dont_write_bytecode = True
TEST = Path(__file__).resolve()
NYM = TEST.parents[1]
BROWSER = NYM.parents[1]
MODULE = NYM / 'prepare_normal_build.py'
spec = importlib.util.spec_from_file_location('nym_normal_build_selection_tested', MODULE)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
OUT = None
BUILD_OBSERVATIONS = []


class NormalBuildSelectionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='case-', dir=OUT))
        self.source = self.root / 'base/source'
        self.intake = tool.intake_module()
        self.reader = self.intake.shared_reader()
        names = [*tool.SOURCE_PATHS.values(), *['apps/browser/scripts/' + name for name in (
            'nym_build_pins.py', 'privacy_backend_supply.py', 'build-macos-app.sh', 'package-macos-native.py')],
            'apps/browser/native/AppBundle/Info.plist']
        self.pins = {}
        for relative in names:
            raw = (BROWSER.parent.parent / relative).read_bytes()
            tool.write_new(self.source / relative, raw)
            self.pins[relative] = tool.digest(raw)
        generator = tool.load(self.source / 'apps/browser/scripts/nym_build_pins.py', 'nym_fixture_generator')
        fixture = TEST.parent / 'fixtures/normal-build-selection'
        payload = {
            'base-overlay.patch': (NYM / 'protected-numeric/protected-numeric.patch').read_bytes(),
            'normal-directory-progress-from-9cf032.patch': gzip.decompress(
                (fixture / 'normal-directory-progress-from-9cf032.patch.gz').read_bytes()),
            'LICENSE.Apache-2.0.txt': (fixture / 'LICENSE.Apache-2.0.txt').read_bytes(),
        }
        identity = {'identifier': 'data.only.not.verified.nym', 'teamIdentifier': 'ABCDE12345',
                    'codeDirectoryHash': 'a' * 40, 'developerIDApplicationVerified': False,
                    'hardenedRuntime': False, 'secureTimestampPresent': False}
        self.resources = self.intake.resources(payload, {'files': {}}, b'DATA ONLY, NOT A MACH-O OR SIGNED INPUT',
                                               identity, 'b' * 64, self.intake.PRESIGN_SHA256)
        raw = self.resources['manifest.json']
        contract = generator.read_contract(raw)
        self.generated = {
            'BundledNymBuildPins.swift': generator.swift_pins(raw, contract).encode(),
            'bundled-supply-manifest.json': raw,
            'bundled-supply-schema.json': (json.dumps(generator.schema(contract), indent=2) + '\n').encode(),
        }
        self.expected_runtime = contract['runtimeSHA256']

    def snapshot(self, name='selected', resources=None, generated=None):
        output = self.root / name
        output.mkdir(mode=0o700)
        pins = tool.source_snapshot(self.source, self.pins, self.resources if resources is None else resources,
                                    self.generated if generated is None else generated, output, self.reader)
        return output, pins

    def build_preflight(self, source, name, build=None):
        tools = self.root / ('sentinels-' + name)
        tools.mkdir()
        for command, text in {
            'node': '#!/bin/sh\nexit 0\n',
            'xcodebuild': '#!/bin/sh\nprintf "%s\\n" /fixture-sdk-not-used-by-compiler\n',
            'swift': '''#!/usr/bin/python3
import hashlib, json, os, pathlib, sys
native = pathlib.Path(sys.argv[sys.argv.index('--package-path') + 1])
browser = native.parent
manifest = browser / 'privacy-routing/nym/bundled-supply-manifest.json'
pins = native / 'Sources/YNXBrowserCore/BundledNymBuildPins.swift'
pathlib.Path(os.environ['NYM_TEST_COMPILER_SENTINEL']).write_text(json.dumps({
    'runtimeSHA256': json.loads(manifest.read_text())['runtimeSHA256'],
    'swiftPinsSHA256': hashlib.sha256(pins.read_bytes()).hexdigest()}))
sys.exit(73)
''',
        }.items():
            tool.write_new(tools / command, text.encode(), 0o700)
        marker = self.root / (name + '-compiler-sentinel.json')
        env = dict(os.environ, PATH=str(tools) + os.pathsep + os.environ['PATH'],
                   PYTHONDONTWRITEBYTECODE='1', NYM_TEST_COMPILER_SENTINEL=str(marker), TMPDIR=str(self.root))
        argv = (build['argv'] if build is not None else
                ['/bin/bash', str(source / 'apps/browser/scripts/build-macos-app.sh'),
                 '--prepare-reviewed-inputs', str(self.root / (name + '-normal-build'))])
        cwd = build['cwd'] if build is not None else source / 'apps/browser'
        child = subprocess.Popen(argv, cwd=cwd, env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            stdout, stderr = child.communicate(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, 15)
            stdout, stderr = child.communicate(timeout=3)
            self.fail('Bounded local build preflight timed out')
        record = {'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                  'reaped': child.returncode is not None,
                  'compilerSentinelObserved': json.loads(marker.read_text()) if marker.exists() else None}
        BUILD_OBSERVATIONS.append(record)
        (self.root / (name + '.stdout')).write_bytes(stdout)
        (self.root / (name + '.stderr')).write_bytes(stderr)
        return child.returncode, marker, stderr

    def test_original_build_reads_selected_contract_without_manual_source_edits(self):
        code, old_marker, _ = self.build_preflight(self.source, 'baseline')
        self.assertEqual(code, 73)
        old = json.loads(old_marker.read_text())
        self.assertNotEqual(old['runtimeSHA256'], self.expected_runtime)
        selected, pins = self.snapshot()
        changed = {name for name in pins if self.pins[name] != pins[name]}
        self.assertEqual(changed, set(tool.SOURCE_PATHS.values()))
        code, marker, _ = self.build_preflight(selected / 'source', 'selected')
        self.assertEqual(code, 73)
        observed = json.loads(marker.read_text())
        self.assertEqual(observed['runtimeSHA256'], self.expected_runtime)
        self.assertEqual(observed['swiftPinsSHA256'], pins[tool.SOURCE_PATHS['BundledNymBuildPins.swift']])
        self.assertFalse((selected / 'BUILD-SELECTION.json').exists())  # DATA codec never publishes readiness.
        for name, pin in self.pins.items():
            self.assertEqual(tool.digest((self.source / name).read_bytes()), pin)

    def test_original_build_refuses_mixed_selected_triplet_before_compiler(self):
        selected, _ = self.snapshot()
        schema = selected / 'source' / tool.SOURCE_PATHS['bundled-supply-schema.json']
        schema.write_bytes((self.source / tool.SOURCE_PATHS['bundled-supply-schema.json']).read_bytes())
        code, marker, stderr = self.build_preflight(selected / 'source', 'mixed')
        self.assertNotEqual(code, 73)
        self.assertFalse(marker.exists())
        self.assertIn(b'Nym source manifest, package schema and compiled pins disagree', stderr)

    def test_portable_evidence_sibling_source_ignores_old_machine_commands(self):
        extracted = self.root / 'Another Mac 解包'
        extracted.mkdir()
        moved = extracted / 'source'
        self.source.rename(moved)
        self.source = moved
        old_browser = '/Volumes/OriginalMachine/PrivateBuild/source/apps/browser'
        base = {'fileSHA256': self.pins, 'build': {
            'cwd': old_browser, 'argv': ['/bin/bash', old_browser + '/scripts/build-macos-app.sh',
                                       '--build-candidate', '/Volumes/OriginalMachine/out',
                                       '--nym-supply', '/Volumes/OriginalMachine/supply',
                                       '--untrusted-extra-argument', 'must never execute']}}
        manifest = extracted / 'evidence/BUILD61-SOURCE-INPUTS.json'
        raw = tool.encode(base)
        tool.write_new(manifest, raw)
        self.assertEqual(tool.checked(self.reader, manifest, tool.digest(raw)), raw)
        selected, _ = self.snapshot('portable-selected')
        build = tool.normal_build_command(base, selected / 'source', selected)
        self.assertNotIn('OriginalMachine', json.dumps(build))
        self.assertNotIn('untrusted', json.dumps(build))
        code, marker, _ = self.build_preflight(selected / 'source', 'portable', build=build)
        self.assertEqual(code, 73)
        self.assertEqual(json.loads(marker.read_text())['runtimeSHA256'], self.expected_runtime)
        self.assertEqual(manifest.read_bytes(), raw)

    def test_receipt_cannot_be_selected_without_external_review_pin(self):
        root = self.root / 'unreviewed-receipt'
        root.mkdir()
        tool.write_new(root / 'RESULT.json', b'{}')
        with self.assertRaisesRegex(ValueError, 'reviewed-intake-receipt-pin-required'):
            tool.prepare(self.root / 'not-read.json', 'a' * 64, root, None, self.root / 'not-created')

    def test_normal_reader_refuses_resource_drift(self):
        changed = dict(self.resources)
        changed['nym-socks5-client'] += b' changed'
        with self.assertRaisesRegex(ValueError, 'fixed backend byte mismatch'):
            self.snapshot(resources=changed)

    def test_source_hash_and_output_exclusivity_are_preserved(self):
        path = self.source / 'apps/browser/native/AppBundle/Info.plist'
        path.write_bytes(path.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'input-pin-mismatch'):
            self.snapshot()
        with self.assertRaises(FileExistsError):
            tool.write_new(path, b'cannot replace old source')

    def test_exact_three_generated_paths_required(self):
        bad = dict(self.generated)
        bad['extra'] = b'not selected'
        with self.assertRaisesRegex(ValueError, 'exact-generated-source-set-required'):
            self.snapshot(generated=bad)
        for name in ['../escape', '/absolute', 'apps/browser/../escape', 'apps\\browser\\file']:
            with self.assertRaisesRegex(ValueError, 'invalid-frozen-source-path'):
                tool.source_name(name)

    def test_frozen_evidence_is_selected_by_hash_as_read_only_data(self):
        names = ['evidence/off-bundle/NE-HANDOFF.json', 'evidence/product-delta/address.json',
                 'evidence/search/NymHiddenChallenge-HANDOFF.json']
        raw = b'{"test":true}\n'
        for name in names:
            tool.write_new(self.source / name, raw, 0o700)
            self.pins[name] = tool.digest(raw)
        output, selected = self.snapshot()
        for name in names:
            copied = output / 'source' / name
            self.assertEqual(copied.read_bytes(), raw)
            self.assertEqual(selected[name], self.pins[name])
            self.assertEqual(copied.stat().st_mode & 0o777, 0o400)
        (self.source / names[0]).write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'input-pin-mismatch'):
            self.snapshot('changed-evidence')
        for name in ['evidence/product-delta/run.py', 'evidence/other/test.json',
                     'evidence/search/nested/a.json', 'evidence/search/../../a.json']:
            with self.assertRaisesRegex(ValueError, 'invalid-frozen-source-path'):
                tool.source_name(name)

    def test_rejected_intake_never_reaches_copy_or_signature(self):
        root = self.root / 'rejected-intake'
        root.mkdir()
        raw = tool.encode({'schema': 'YNX_NYM_SIGNED_SUPPLY_INTAKE_V1', 'status': 'REJECTED'})
        tool.write_new(root / 'RESULT.json', raw)
        manifest = self.root / 'base/SOURCE-INPUTS.json'
        tool.write_new(manifest, tool.encode({'fileSHA256': self.pins}))
        output = self.root / 'rejected-output'
        output.mkdir()
        with mock.patch.object(tool, 'source_snapshot') as copy_spy:
            with self.assertRaisesRegex(ValueError, 'successful-original-intake-required'):
                tool.prepare(manifest, tool.digest(manifest.read_bytes()), root, tool.digest(raw), output)
            copy_spy.assert_not_called()
        self.assertFalse((output / 'evidence').exists())
        self.assertFalse((output / 'BUILD-SELECTION.json').exists())

    def test_missing_receipt_has_precise_real_cli_failure_without_fabricated_pin(self):
        intake = self.root / 'no-receipt'
        intake.mkdir()
        out = self.root / 'cli-output'
        argv = ['/usr/bin/python3', '-B', str(MODULE), '--base-manifest', str(self.root / 'base/unused-base.json'),
                '--base-manifest-sha256', 'a' * 64, '--signed-intake', str(intake), '--output', str(out)]
        child = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        stdout, stderr = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 2, stderr)
        result = json.loads(stdout)
        self.assertEqual(result['firstCause'], 'original-signed-intake-receipt-not-supplied')
        self.assertFalse(result['compiled'])
        self.assertFalse((out / 'BUILD-SELECTION.json').exists())
        BUILD_OBSERVATIONS.append({'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                                   'reaped': child.returncode is not None})


def main():
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    OUT = args.output.absolute()
    OUT.mkdir(mode=0o700, parents=True, exist_ok=False)
    source_before = MODULE.read_bytes()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(NormalBuildSelectionTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    receipt = {'schema': 'P05_NYM_NORMAL_BUILD_SELECTION_CONTROLS_V1', 'passed': result.wasSuccessful(),
               'testsRun': result.testsRun, 'sourceSHA256': tool.digest(source_before),
               'sourceDrift': MODULE.read_bytes() != source_before, 'testSHA256': tool.digest(TEST.read_bytes()),
               'actualOriginalBuildPreflight': BUILD_OBSERVATIONS,
               'signaturePositive': 'NOT_RUN_NO_RETURNED_DEVELOPER_ID_COMPONENT',
               'signatureVerifierMocked': False, 'compilerExecuted': False, 'vendorExecuted': False,
               'positiveFixture': 'DATA_CODEC_ONLY_FALSE_SIGNATURE_FLAGS_NO_PUBLISHED_READY_SELECTION',
               'network': False, 'productionEligibility': False}
    tool.write_new(OUT / 'RESULT.json', tool.encode(receipt))
    print(json.dumps({'passed': receipt['passed'], 'testsRun': result.testsRun, 'receipt': str(OUT / 'RESULT.json')}))
    return 0 if result.wasSuccessful() and not receipt['sourceDrift'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
