#!/usr/bin/env python3
"""Run the normal build's Nym source gate against isolated wire-contract drift.

No executable supply, signature verifier, compiler, network or qualification is
used. The fixed overlay is input DATA; a pass means source compatibility only.
"""
import argparse
import gzip
import hashlib
import json
import os
import runpy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
BROWSER = HERE.parents[2]
MODULE = BROWSER / 'scripts/nym_build_pins.py'
PROVIDER = 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
OVERLAY = 'privacy-routing/nym/protected-numeric/protected-numeric.patch'
FILES = [
    'scripts/nym_build_pins.py', PROVIDER, OVERLAY,
    'privacy-routing/nym/bundled-supply-manifest.json',
    'privacy-routing/nym/bundled-supply-schema.json',
    'native/Sources/YNXBrowserCore/BundledNymBuildPins.swift',
]
OUT = None
SELECTED_MODULE = MODULE
STEPS = []
SUCCESSOR = 'privacy-routing/nym/successor.patch'
SUCCESSOR_FIXTURE = HERE / 'fixtures/normal-build-selection/normal-directory-progress-from-9cf032.patch.gz'


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class RuntimeSupplyCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='case-', dir=OUT))
        self.originals = {}
        for relative in FILES:
            raw = (SELECTED_MODULE if relative == 'scripts/nym_build_pins.py'
                   else BROWSER / relative).read_bytes()
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
            self.originals[relative] = digest(raw)

    def gate(self):
        argv = [sys.executable, '-B', str(self.root / 'scripts/nym_build_pins.py')]
        child = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1'),
                                 start_new_session=True)
        try:
            stdout, stderr = child.communicate(timeout=5)
        finally:
            if child.poll() is None:
                child.kill()
                child.communicate(timeout=2)
        STEPS.append({'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
                      'reaped': child.returncode is not None})
        (self.root / 'stdout').write_bytes(stdout)
        (self.root / 'stderr').write_bytes(stderr)
        return child.returncode, stderr

    def changed_provider_rejected(self, before, after, expected):
        path = self.root / PROVIDER
        raw = path.read_text()
        self.assertIn(before, raw)
        path.write_text(raw.replace(before, after, 1))
        code, stderr = self.gate()
        self.assertNotEqual(code, 0, 'Old manifest/pin triplet alone accepted incompatible provider')
        self.assertIn(expected.encode(), stderr)
        for relative in FILES:
            if relative != PROVIDER:
                self.assertEqual(digest((self.root / relative).read_bytes()), self.originals[relative])

    def successor_data(self, include_patch=True):
        """A manifest/source DATA codec fixture, never a claimed signature return."""
        functions = runpy.run_path(str(self.root / 'scripts/nym_build_pins.py'))
        manifest = self.root / 'privacy-routing/nym/bundled-supply-manifest.json'
        data = json.loads(manifest.read_bytes())
        patch = gzip.decompress(SUCCESSOR_FIXTURE.read_bytes())
        data.update(sourceTreeSHA256='a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66',
                    sourceFileCount=6612,
                    preSignRuntimeSHA256=functions['PROGRESS_ORIGINAL'],
                    runtimeSHA256=digest(b'DATA ONLY NO VERIFIED SIGNATURE'),
                    runtimeIdentifier='data.only.not.verified.nym', runtimeCDHash='a' * 40,
                    runtimeTeamIdentifier='DATA000001', successorPatchSHA256=digest(patch))
        raw = (json.dumps(data, indent=2) + '\n').encode()
        functions['read_contract'](raw)
        manifest.write_bytes(raw)
        (self.root / 'privacy-routing/nym/bundled-supply-schema.json').write_text(
            json.dumps(functions['schema'](data), indent=2) + '\n')
        (self.root / 'native/Sources/YNXBrowserCore/BundledNymBuildPins.swift').write_text(
            functions['swift_pins'](raw, data))
        if include_patch:
            path = self.root / SUCCESSOR
            path.write_bytes(patch)
        return functions, data, patch

    def test_successor_data_requires_actual_patch_not_only_v2_label(self):
        self.successor_data(include_patch=False)
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'successor patch is required in selected source', stderr)

    def test_successor_data_rejects_changed_patch(self):
        self.successor_data()
        path = self.root / SUCCESSOR
        path.write_bytes(path.read_bytes() + b'\n')
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'successor patch differs from reviewed supply', stderr)

    def test_successor_effective_sources_are_derived_from_both_exact_patches(self):
        functions, data, patch = self.successor_data()
        effective = functions['effective_runtime_sources'](
            data, (self.root / OVERLAY).read_text())
        # Exact public bfcf source hashes, not a runtime/signature success claim.
        self.assertEqual(digest(effective['network'].encode()),
                         '537b459b976922d0df6bfecccfc4b3d0ee42fa7f5eb6a6313dc0d17856170623')
        self.assertEqual(digest(effective['directory'].encode()),
                         '8a486fc7930f335e5115a8c6a9379c7394dcc8c094975e0a367ef0643120389f')
        code, stderr = self.gate()
        self.assertEqual(code, 0, stderr)
        self.assertEqual((self.root / SUCCESSOR).read_bytes(), patch)

    def test_exact_hunk_base_mismatch_is_rejected(self):
        functions, data, _ = self.successor_data()
        base = (self.root / OVERLAY).read_text().replace(
            '+async fn get(path:&str,page:Option<u64>)',
            '+async fn get_changed(path:&str,page:Option<u64>)', 1)
        with self.assertRaisesRegex(ValueError, 'static protocol overlay differs from exact reviewed sources'):
            functions['effective_runtime_sources'](data, base)

    def public_fixture_patch(self):
        path = self.root / OVERLAY
        raw = path.read_bytes()
        if digest(raw) == '382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3':
            lines = raw.decode().splitlines(keepends=True)
            # The exact public commit replaces only these two test lines. Do
            # not print or save their original contents as public test inputs.
            self.assertTrue(lines[210].startswith('+        let original = '))
            self.assertTrue(lines[211].startswith('+        let selected = '))
            lines[210] = '+        let original = "REDACTED_NYM_FIXTURE_ID_6.REDACTED_NYM_FIXTURE_ID_1@REDACTED_NYM_FIXTURE_ID_7";\n'
            lines[211] = '+        let selected = "REDACTED_NYM_FIXTURE_ID_5.REDACTED_NYM_FIXTURE_ID_2@REDACTED_NYM_FIXTURE_ID_3";\n'
            raw = ''.join(lines).encode()
        self.assertEqual(digest(raw),
                         '69a07fa7d1e0b043d21b6d6776608060ac0248b46e07780e8f712fd90722ed85')
        path.write_bytes(raw)
        return path

    def test_missing_full_patch_is_rejected(self):
        (self.root / OVERLAY).unlink()
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'static compatibility requires the complete reviewed patch', stderr)

    def test_exact_public_fixture_redaction_is_static_compatible(self):
        self.public_fixture_patch()
        code, stderr = self.gate()
        self.assertEqual(code, 0, stderr)

    def test_public_patch_other_byte_change_is_rejected(self):
        path = self.public_fixture_patch()
        path.write_bytes(path.read_bytes() + b'\n')
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'static protocol overlay differs from exact reviewed sources', stderr)

    def test_arbitrary_redaction_marker_is_not_accepted(self):
        path = self.public_fixture_patch()
        path.write_bytes(path.read_bytes().replace(b'REDACTED_NYM_FIXTURE_ID_6',
                                                  b'REDACTED_NYM_FIXTURE_ID_0', 1))
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'static protocol overlay differs from exact reviewed sources', stderr)

    def test_static_subset_has_no_redacted_or_original_test_fixture(self):
        functions = runpy.run_path(str(self.root / 'scripts/nym_build_pins.py'))
        sources = functions['_static_protocol_sources']((self.root / OVERLAY).read_bytes().decode())
        self.assertEqual(set(sources), {'common/http-api-client/src/reviewed_policy.rs',
                                       'common/http-api-client/src/reviewed_network.rs',
                                       'clients/socks5/src/commands/reviewed.rs',
                                       'clients/socks5/src/commands/mod.rs'})
        self.assertFalse(any('REDACTED_NYM_FIXTURE' in text for text in sources.values()))
        self.assertNotIn('clients/socks5/src/commands/run.rs', sources)

    def test_successor_matches_exact_public_static_base(self):
        self.successor_data()
        self.public_fixture_patch()
        code, stderr = self.gate()
        self.assertEqual(code, 0, stderr)
        (self.root / SUCCESSOR).unlink()
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'successor patch is required in selected source', stderr)

    def test_current_exact_source_compatible(self):
        code, stderr = self.gate()
        self.assertEqual(code, 0, stderr)

    def test_policy_schema_mismatch(self):
        self.changed_provider_rejected('let schema = "YNX_NYM_REVIEWED_NETWORK_V1"',
                                       'let schema = "YNX_NYM_REVIEWED_NETWORK_V99"',
                                       'policy schema disagrees')

    def test_policy_stage_mismatch(self):
        self.changed_provider_rejected('if stage == "directory-bootstrap"',
                                       'if stage == "directory-bootstrap-unknown"',
                                       'policy stages disagree')

    def test_bootstrap_source_mismatch(self):
        self.changed_provider_rejected('static var bootstrapSourceHash: String { "596d541b',
                                       'static var bootstrapSourceHash: String { "096d541b',
                                       'bootstrap source pin disagrees')

    def test_bootstrap_ip_mismatch(self):
        self.changed_provider_rejected('addresses: ["92.39.63.14"]',
                                       'addresses: ["92.39.63.15"]', 'bootstrap endpoints disagree')

    def test_bootstrap_port_mismatch(self):
        self.changed_provider_rejected('host: "validator.nymtech.net", port: 443',
                                       'host: "validator.nymtech.net", port: 444', 'bootstrap endpoints disagree')

    def test_cli_policy_hash_binding_mismatch(self):
        self.changed_provider_rejected('"--ynx-reviewed-network-sha256"',
                                       '"--ynx-reviewed-network-unknown"', 'policy CLI binding disagrees')

    def test_directory_command_mismatch(self):
        self.changed_provider_rejected('arguments: ["ynx-reviewed-directory"]',
                                       'arguments: ["ynx-unreviewed-directory"]', 'directory command disagrees')

    def test_directory_dto_mismatch(self):
        self.changed_provider_rejected('Set(envelope.keys) == ["schema", "basic", "described", "epoch"]',
                                       'Set(envelope.keys) == ["schema", "basic", "described"]',
                                       'directory envelope disagrees')

    def test_directory_schema_mismatch(self):
        self.changed_provider_rejected('envelope["schema"] as? String == "YNX_NYM_DIRECTORY_V1"',
                                       'envelope["schema"] as? String == "YNX_NYM_DIRECTORY_V99"',
                                       'directory envelope disagrees')

    def test_overlay_content_mismatch(self):
        path = self.root / OVERLAY
        path.write_bytes(path.read_bytes() + b'\n')
        code, stderr = self.gate()
        self.assertNotEqual(code, 0)
        self.assertIn(b'static protocol overlay differs from exact reviewed sources', stderr)


def main():
    global OUT, SELECTED_MODULE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--module-source', type=Path, help='Explicit before-image for regression comparison')
    args = parser.parse_args()
    if args.module_source:
        SELECTED_MODULE = args.module_source.resolve(strict=True)
    OUT = args.output.absolute()
    OUT.mkdir(mode=0o700, exist_ok=False)
    initial = {relative: digest((SELECTED_MODULE if relative == 'scripts/nym_build_pins.py'
                                else BROWSER / relative).read_bytes()) for relative in FILES}
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(RuntimeSupplyCompatibilityTests))
    stable = all(digest((SELECTED_MODULE if relative == 'scripts/nym_build_pins.py'
                        else BROWSER / relative).read_bytes()) == pin for relative, pin in initial.items())
    receipt = {'passed': result.wasSuccessful() and stable, 'testsRun': result.testsRun,
               'fileSHA256': initial, 'testSHA256': digest(Path(__file__).read_bytes()),
               'successorFixtureSHA256': digest(SUCCESSOR_FIXTURE.read_bytes()),
               'signaturePositive': 'NOT_RUN_DATA_CODEC_ONLY',
               'sourceStable': stable, 'steps': STEPS, 'network': False, 'signing': False,
               'vendorExecuted': False, 'compilerExecuted': False, 'productionEligibility': False,
               'interpretation': 'SOURCE_COMPATIBILITY_ONLY_NOT_RUNTIME_OR_ROUTE_PROOF'}
    (OUT / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps({'passed': receipt['passed'], 'testsRun': result.testsRun,
                      'result': str(OUT / 'RESULT.json')}))
    return 0 if receipt['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
