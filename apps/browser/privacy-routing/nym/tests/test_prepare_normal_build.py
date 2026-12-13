#!/usr/bin/env python3
"""Offline source-selection and original build-entry controls.

The positive fixture is deliberately non-executable DATA, with signature flags
false. Only the copy/codec callee is used for that fixture. No signature verifier
is mocked or treated as successful. A compiler sentinel terminates the actual
normal build after its real Python source-contract check; no compiler runs.
"""
import argparse
import copy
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
BASE_SOURCE = BROWSER.parent.parent
TOR_FIXTURE_SUPPLY = None
SELECTOR_SOURCE = MODULE
ORIGINAL_OVERLAY = None
SUCCESSOR_SOURCE = 'apps/browser/privacy-routing/nym/successor.patch'
TOR_PATHS = {
    "apps/browser/native/Sources/YNXBrowserNative/" + name
    for name in ("BundledTorBackend.swift", "PrivacyTorPlatform.swift", "TorProtectedRouteProvider.swift")
} | {"apps/browser/privacy-routing/tor/tests/bundled-tor-build-contract.json"}


class NormalBuildSelectionTests(unittest.TestCase):
    def setUp(self):
        overlay_path = ORIGINAL_OVERLAY or NYM / 'protected-numeric/protected-numeric.patch'
        overlay_raw = overlay_path.read_bytes()
        overlay_pin = tool.digest(overlay_raw)
        if overlay_pin == '69a07fa7d1e0b043d21b6d6776608060ac0248b46e07780e8f712fd90722ed85':
            self.fail('Missing exact original backend overlay 382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3; public fixture-redacted patch is not backend supply; provide --original-overlay')
        self.assertEqual(overlay_pin, '382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3')
        self.root = Path(tempfile.mkdtemp(prefix='case-', dir=OUT))
        self.source = self.root / 'base/source'
        self.intake = tool.intake_module()
        self.reader = self.intake.shared_reader()
        names = [*tool.SOURCE_PATHS.values(), *['apps/browser/scripts/' + name for name in (
            'nym_build_pins.py', 'privacy_backend_supply.py', 'build-macos-app.sh', 'package-macos-native.py',
            'embedded_search.py')],
            'apps/browser/native/Sources/YNXBrowserNative/BrowserLocalSearchData.swift',
            'apps/browser/native/AppBundle/Info.plist',
            'apps/browser/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift',
            'apps/browser/privacy-routing/nym/protected-numeric/protected-numeric.patch']
        self.pins = {}
        for relative in names:
            raw = (overlay_raw if relative == 'apps/browser/privacy-routing/nym/protected-numeric/protected-numeric.patch'
                   else (BASE_SOURCE / relative).read_bytes())
            tool.write_new(self.source / relative, raw)
            self.pins[relative] = tool.digest(raw)
        generator = tool.load(self.source / 'apps/browser/scripts/nym_build_pins.py', 'nym_fixture_generator')
        fixture = TEST.parent / 'fixtures/normal-build-selection'
        payload = {
            'base-overlay.patch': overlay_raw,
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
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=15)
        except subprocess.TimeoutExpired:
            timed_out = True
            os.killpg(child.pid, 15)
            try:
                stdout, stderr = child.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, 9)
                stdout, stderr = child.communicate(timeout=3)
        record = {'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                  'reaped': child.returncode is not None, 'timedOut': timed_out,
                  'compilerSentinelObserved': json.loads(marker.read_text()) if marker.exists() else None}
        BUILD_OBSERVATIONS.append(record)
        (self.root / (name + '.stdout')).write_bytes(stdout)
        (self.root / (name + '.stderr')).write_bytes(stderr)
        self.assertFalse(timed_out, 'Bounded local build preflight timed out')
        return child.returncode, marker, stderr

    def tor_codec(self):
        """Reuse the existing Tor signed-stage DATA shape, never its admission path."""
        tor = BASE_SOURCE / 'apps/browser/privacy-routing/tor'
        support = ['build_contract.py', 'license_supply.py', 'tests/bundled-tor-manifest-v1.json',
                   'tests/bundled-tor-build-contract.json']
        relative_paths = sorted(TOR_PATHS | {'apps/browser/privacy-routing/tor/' + name for name in support})
        for relative in relative_paths:
            raw = (BASE_SOURCE / relative).read_bytes()
            tool.write_new(self.source / relative, raw)
            self.pins[relative] = tool.digest(raw)
        contract = tool.load(tor / 'build_contract.py', 'tor_data_codec_for_nym_selection')
        data = copy.deepcopy(contract.original_contract())
        data.update(schema='ynx-bundled-tor-signed-v2',
                    artiSHA256=tool.digest(b'DATA ONLY ARTI, NOT SIGNED'),
                    lyrebirdSHA256=tool.digest(b'DATA ONLY LYREBIRD, NOT SIGNED'),
                    preSignArtiSHA256=contract.ORIGINAL_ARTI,
                    preSignLyrebirdSHA256=contract.ORIGINAL_PT,
                    signingTeamIdentifier='DATA000001', artiIdentifier='fixture.arti',
                    lyrebirdIdentifier='fixture.lyrebird', artiCDHash='a' * 40,
                    lyrebirdCDHash='b' * 40, artiProjectionSHA256='c' * 64,
                    lyrebirdProjectionSHA256='d' * 64,
                    noticeCoverageSHA256='3f8d7745e1c04bf8c4bdd6134bd29fbb46cde56bd8ef6509d9ffbc898764b5bd')
        overlay = self.root / 'DATA-only-tor-overlay'
        raw = contract.encoded(data)
        contract.export_sources(overlay, raw)
        sources = {relative: (overlay / relative.removeprefix('apps/browser/')).read_bytes()
                   for relative in TOR_PATHS}
        self.assertEqual(set(sources), TOR_PATHS)
        return sources, raw

    def dual_snapshot(self, sources, name='dual-selected', pins=None, tor_only=False, stage_public_tor=False):
        output = self.root / name
        output.mkdir(mode=0o700)
        if stage_public_tor:
            # These are public resource bytes, not a returned signing receipt.
            for path in TOR_FIXTURE_SUPPLY.rglob('*'):
                if path.is_file():
                    tool.write_new(output / 'tor-resources' / path.relative_to(TOR_FIXTURE_SUPPLY), path.read_bytes())
            for leaf, raw in [('arti', b'DATA ONLY ARTI, NOT SIGNED'),
                              ('lyrebird', b'DATA ONLY LYREBIRD, NOT SIGNED'),
                              ('manifest.json', sources['apps/browser/privacy-routing/tor/tests/bundled-tor-build-contract.json'])]:
                (output / 'tor-resources' / leaf).write_bytes(raw)
        selected = tool.source_snapshot(self.source, self.pins if pins is None else pins,
                                        None if tor_only else self.resources,
                                        None if tor_only else self.generated, output, self.reader,
                                        tor_sources=sources)
        return output, selected

    def test_dual_complete_seven_source_leaves_and_original_readback(self):
        if TOR_FIXTURE_SUPPLY is None:
            self.skipTest('Optional public Tor notice/bridge bytes not supplied; no signature success simulated')
        sources, _ = self.tor_codec()
        output, selected = self.dual_snapshot(sources, stage_public_tor=True)
        changed = {name for name in selected if selected[name] != self.pins.get(name)}
        self.assertEqual(changed, set(tool.SOURCE_PATHS.values()) | TOR_PATHS | {SUCCESSOR_SOURCE})
        for name in self.pins:
            expected = (sources[name] if name in sources else
                        self.generated[next(key for key, rel in tool.SOURCE_PATHS.items() if rel == name)]
                        if name in tool.SOURCE_PATHS.values() else (self.source / name).read_bytes())
            self.assertEqual((output / 'source' / name).read_bytes(), expected)
            self.assertEqual(tool.digest((self.source / name).read_bytes()), self.pins[name])
        # Both source contracts and supply readers run in the actual source_snapshot.
        self.assertFalse((output / 'BUILD-SELECTION.json').exists())
        code, marker, _ = self.build_preflight(output / 'source', 'dual')
        self.assertEqual(code, 73)
        self.assertEqual(json.loads(marker.read_text())['runtimeSHA256'], self.expected_runtime)

    def test_dual_source_set_must_be_complete_before_copy(self):
        sources, _ = self.tor_codec()
        for relative in sorted(TOR_PATHS):
            with self.subTest(missing=relative):
                incomplete = dict(sources)
                incomplete.pop(relative)
                with self.assertRaisesRegex(ValueError, 'exact-tor-source-review-set-required'):
                    self.dual_snapshot(incomplete, name='missing-' + Path(relative).stem)
        sources['apps/browser/native/other.swift'] = b'not reviewed'
        with self.assertRaisesRegex(ValueError, 'exact-tor-source-review-set-required'):
            self.dual_snapshot(sources, name='extra-tor-source')

    def test_dual_old_baseline_without_four_tor_leaves_is_rejected(self):
        sources, _ = self.tor_codec()
        old_pins = {name: pin for name, pin in self.pins.items() if name not in TOR_PATHS}
        with self.assertRaisesRegex(ValueError, 'exact-tor-source-review-set-required'):
            self.dual_snapshot(sources, name='old-base', pins=old_pins)

    def test_dual_wrong_base_source_pin_is_rejected(self):
        sources, _ = self.tor_codec()
        name = sorted(TOR_PATHS)[0]
        (self.source / name).write_bytes((self.source / name).read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'input-pin-mismatch'):
            self.dual_snapshot(sources, name='wrong-base-pin')

    def test_dual_optional_candidate_requires_external_receipt_pin(self):
        intake = self.root / 'empty-nym-intake'
        intake.mkdir()
        for candidate, pin, cause in [
            (self.root / 'tor', None, 'tor-candidate-and-reviewed-receipt-pin-required'),
            (None, 'a' * 64, 'tor-candidate-and-reviewed-receipt-pin-required'),
            (self.root / 'tor', 'wrong', 'reviewed-tor-receipt-pin-required'),
            (self.root / 'tor', 'A' * 64, 'reviewed-tor-receipt-pin-required'),
        ]:
            with self.subTest(candidate=candidate, pin=pin):
                with self.assertRaisesRegex(ValueError, cause):
                    tool.prepare(self.root / 'not-read.json', 'a' * 64, intake, None,
                                 self.root / 'not-published', tor_candidate=candidate, tor_receipt_pin=pin)
        self.assertFalse((self.root / 'not-published').exists())

    def test_dual_cli_missing_signed_input_never_publishes_selection(self):
        intake = self.root / 'missing-real-nym-receipt'
        intake.mkdir()
        out = self.root / 'dual-cli-rejected'
        argv = [sys.executable, '-B', str(SELECTOR_SOURCE), '--base-manifest', str(self.root / 'unused.json'),
                '--base-manifest-sha256', 'a' * 64, '--signed-intake', str(intake),
                '--tor-candidate', str(self.root / 'missing-real-tor-candidate'),
                '--tor-receipt-sha256', 'b' * 64, '--output', str(out)]
        child = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        stdout, stderr = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 2, stderr)
        result = json.loads(stdout)
        self.assertEqual(result['status'], 'REJECTED')
        self.assertEqual(result['firstCause'], 'original-signed-intake-receipt-not-supplied')
        self.assertFalse(result['productionEligibility'])
        self.assertFalse(result['runtimeExecuted'])
        self.assertFalse((out / 'BUILD-SELECTION.json').exists())
        BUILD_OBSERVATIONS.append({'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                                   'reaped': child.returncode is not None})

    def test_dual_tor_only_codec_preserves_nym_and_replaces_exact_four(self):
        if TOR_FIXTURE_SUPPLY is None:
            self.skipTest('Optional public Tor notice/bridge bytes not supplied; no signature success simulated')
        sources, _ = self.tor_codec()
        output, selected = self.dual_snapshot(sources, tor_only=True, stage_public_tor=True)
        changed = {name for name in selected if selected[name] != self.pins.get(name)}
        self.assertEqual(changed, TOR_PATHS)
        for name in tool.SOURCE_PATHS.values():
            self.assertEqual((output / 'source' / name).read_bytes(), (self.source / name).read_bytes())
        self.assertFalse((output / 'resources').exists())
        self.assertFalse((output / 'BUILD-SELECTION.json').exists())
        code, marker, _ = self.build_preflight(output / 'source', 'tor-only')
        self.assertEqual(code, 73)
        original = json.loads((self.source / tool.SOURCE_PATHS['bundled-supply-manifest.json']).read_bytes())
        self.assertEqual(json.loads(marker.read_text())['runtimeSHA256'], original['runtimeSHA256'])

    def test_dual_tor_only_cli_rejects_missing_real_receipt_without_fallback(self):
        out = self.root / 'tor-only-cli-rejected'
        base = self.root / 'base/SOURCE-INPUTS.json'
        tool.write_new(base, tool.encode({'fileSHA256': self.pins}))
        candidate = self.root / 'missing-tor-receipt'
        candidate.mkdir()
        argv = [sys.executable, '-B', str(SELECTOR_SOURCE), '--base-manifest', str(base),
                '--base-manifest-sha256', tool.digest(base.read_bytes()),
                '--frozen-source', str(self.source), '--tor-candidate', str(candidate),
                '--tor-receipt-sha256', 'b' * 64, '--output', str(out)]
        child = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        stdout, stderr = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 2, stderr)
        self.assertTrue(stdout, stderr)
        result = json.loads(stdout)
        self.assertEqual(result['status'], 'REJECTED')
        self.assertNotEqual(result['firstCause'], 'original-signed-intake-receipt-not-supplied')
        self.assertFalse(result['compiled'])
        self.assertFalse(result['runtimeExecuted'])
        self.assertFalse(result['productionEligibility'])
        self.assertFalse((out / 'BUILD-SELECTION.json').exists())
        self.assertFalse((out / 'resources').exists())
        BUILD_OBSERVATIONS.append({'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                                   'reaped': child.returncode is not None})

    def test_original_build_reads_selected_contract_without_manual_source_edits(self):
        code, old_marker, _ = self.build_preflight(self.source, 'baseline')
        self.assertEqual(code, 73)
        old = json.loads(old_marker.read_text())
        self.assertNotEqual(old['runtimeSHA256'], self.expected_runtime)
        selected, pins = self.snapshot()
        changed = {name for name in pins if self.pins.get(name) != pins[name]}
        self.assertEqual(changed, set(tool.SOURCE_PATHS.values()) | {SUCCESSOR_SOURCE})
        self.assertEqual((selected / 'source' / SUCCESSOR_SOURCE).read_bytes(), self.resources['successor.patch'])
        code, marker, _ = self.build_preflight(selected / 'source', 'selected')
        self.assertEqual(code, 73)
        observed = json.loads(marker.read_text())
        self.assertEqual(observed['runtimeSHA256'], self.expected_runtime)
        self.assertEqual(observed['swiftPinsSHA256'], pins[tool.SOURCE_PATHS['BundledNymBuildPins.swift']])
        self.assertFalse((selected / 'BUILD-SELECTION.json').exists())  # DATA codec never publishes readiness.
        for name, pin in self.pins.items():
            self.assertEqual(tool.digest((self.source / name).read_bytes()), pin)

    def test_original_build_refuses_incompatible_runtime_policy_before_compiler(self):
        selected, _ = self.snapshot()
        provider = selected / 'source/apps/browser/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
        before = provider.read_text()
        self.assertIn('let schema = "YNX_NYM_REVIEWED_NETWORK_V1"', before)
        provider.write_text(before.replace('let schema = "YNX_NYM_REVIEWED_NETWORK_V1"',
                                           'let schema = "YNX_NYM_REVIEWED_NETWORK_UNKNOWN"', 1))
        code, marker, stderr = self.build_preflight(selected / 'source', 'incompatible-policy')
        self.assertNotEqual(code, 73)
        self.assertFalse(marker.exists())
        self.assertIn(b'Nym runtime policy schema disagrees with reviewed vendor', stderr)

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

    def test_unlisted_frozen_generator_is_rejected_before_import(self):
        root = self.root / 'received'
        root.mkdir()
        raw = b'{}'
        tool.write_new(root / 'RESULT.json', raw)
        pins = self.pins.copy()
        pins.pop('apps/browser/scripts/nym_build_pins.py')
        manifest = self.root / 'base/SOURCE-INPUTS.json'
        manifest_bytes = tool.encode({'fileSHA256': pins})
        tool.write_new(manifest, manifest_bytes)
        with self.assertRaisesRegex(ValueError, 'incomplete-frozen-source-contract'):
            tool.prepare(manifest, tool.digest(manifest_bytes), root, tool.digest(raw), self.root / 'untouched')
        self.assertFalse((self.root / 'untouched').exists())

    def test_selected_successor_requires_the_actual_received_patch(self):
        resources = dict(self.resources)
        resources.pop('successor.patch')
        with self.assertRaisesRegex(ValueError, 'successor patch is required in selected source'):
            self.snapshot('missing-successor', resources=resources)

    def test_selected_successor_rejects_received_patch_drift(self):
        resources = dict(self.resources)
        resources['successor.patch'] += b'\n'
        with self.assertRaisesRegex(ValueError, 'selected-successor-patch-mismatch'):
            self.snapshot('changed-successor', resources=resources)

    def test_public_static_overlay_cannot_replace_backend_resource(self):
        resources = dict(self.resources)
        lines = resources['resume-unconfigured.patch'].decode().splitlines(keepends=True)
        self.assertTrue(lines[210].startswith('+        let original = '))
        self.assertTrue(lines[211].startswith('+        let selected = '))
        lines[210] = '+        let original = "REDACTED_NYM_FIXTURE_ID_6.REDACTED_NYM_FIXTURE_ID_1@REDACTED_NYM_FIXTURE_ID_7";\n'
        lines[211] = '+        let selected = "REDACTED_NYM_FIXTURE_ID_5.REDACTED_NYM_FIXTURE_ID_2@REDACTED_NYM_FIXTURE_ID_3";\n'
        resources['resume-unconfigured.patch'] = ''.join(lines).encode()
        self.assertEqual(tool.digest(resources['resume-unconfigured.patch']),
                         '69a07fa7d1e0b043d21b6d6776608060ac0248b46e07780e8f712fd90722ed85')
        with self.assertRaisesRegex(ValueError, 'fixed backend byte mismatch'):
            self.snapshot('public-not-backend', resources=resources)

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
    global OUT, BASE_SOURCE, TOR_FIXTURE_SUPPLY, SELECTOR_SOURCE, ORIGINAL_OVERLAY, tool
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--module-source', type=Path, help='Explicit selector before-image; keeps original module location for its pinned dependencies')
    parser.add_argument('--base-source', type=Path, help='Optional actual frozen source/ root, e.g. Build65')
    parser.add_argument('--tor-fixture-supply', type=Path, help='Optional fixed public Tor notice/bridge bytes for DATA codec full readback; never signed admission')
    parser.add_argument('--dual-only', action='store_true')
    parser.add_argument('--original-overlay', type=Path, help='Optional exact original backend overlay for private DATA codec controls; public redacted patch is never backend supply')
    args = parser.parse_args()
    if args.original_overlay:
        ORIGINAL_OVERLAY = args.original_overlay.resolve(strict=True)
    if args.module_source:
        SELECTOR_SOURCE = args.module_source.resolve(strict=True)
        exec(compile(SELECTOR_SOURCE.read_bytes(), str(SELECTOR_SOURCE), 'exec'), tool.__dict__)
    if args.base_source:
        BASE_SOURCE = args.base_source.resolve(strict=True)
    if args.tor_fixture_supply:
        TOR_FIXTURE_SUPPLY = args.tor_fixture_supply.resolve(strict=True)
    OUT = args.output.absolute()
    OUT.mkdir(mode=0o700, parents=True, exist_ok=False)
    source_before = SELECTOR_SOURCE.read_bytes()
    loader = unittest.TestLoader()
    if args.dual_only:
        loader.testNamePatterns = ['*test_dual_*']
    suite = loader.loadTestsFromTestCase(NormalBuildSelectionTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    receipt = {'schema': 'P05_NYM_NORMAL_BUILD_SELECTION_CONTROLS_V1', 'passed': result.wasSuccessful(),
               'testsRun': result.testsRun, 'testsExecuted': result.testsRun - len(result.skipped),
               'backendCodecVerified': result.wasSuccessful() and result.testsRun > len(result.skipped),
               'sourceSHA256': tool.digest(source_before),
               'sourceDrift': SELECTOR_SOURCE.read_bytes() != source_before,
               'sourcePath': str(SELECTOR_SOURCE), 'baseSource': str(BASE_SOURCE),
               'torFixtureSupply': str(TOR_FIXTURE_SUPPLY) if TOR_FIXTURE_SUPPLY else None,
               'originalOverlay': str(ORIGINAL_OVERLAY) if ORIGINAL_OVERLAY else None,
               'skipped': [{'test': str(test), 'reason': reason} for test, reason in result.skipped], 'testSHA256': tool.digest(TEST.read_bytes()),
               'actualOriginalBuildPreflight': BUILD_OBSERVATIONS,
               'signaturePositive': 'NOT_RUN_NO_RETURNED_DEVELOPER_ID_COMPONENT',
               'signatureVerifierMocked': False, 'compilerExecuted': False, 'vendorExecuted': False,
               'positiveFixture': 'DATA_CODEC_ONLY_FALSE_SIGNATURE_FLAGS_NO_PUBLISHED_READY_SELECTION',
               'network': False, 'productionEligibility': False}
    receipt['status'] = ('VERIFIED_DATA_CONTROLS' if receipt['backendCodecVerified']
                         else 'NOT_RUN_ORIGINAL_BACKEND_OVERLAY_NOT_SUPPLIED')
    tool.write_new(OUT / 'RESULT.json', tool.encode(receipt))
    print(json.dumps({'passed': receipt['passed'], 'status': receipt['status'],
                      'testsRun': result.testsRun, 'testsExecuted': receipt['testsExecuted'],
                      'receipt': str(OUT / 'RESULT.json')}))
    return 0 if result.wasSuccessful() and not receipt['sourceDrift'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
