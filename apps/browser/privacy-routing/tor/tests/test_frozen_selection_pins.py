#!/usr/bin/env python3
"""Offline source-pin closure for the real Tor/Nym signed-supply selection entry.

The only candidate is an explicitly invalid empty receipt. No signed resources,
signature verifier doubles, backend, compiler, signing or external command is used.
"""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SOURCE_ROOT = Path(__file__).resolve().parents[5]
TOR = 'apps/browser/privacy-routing/tor/'
PREPARE = 'apps/browser/privacy-routing/nym/prepare_normal_build.py'
GENERATOR = 'apps/browser/scripts/nym_build_pins.py'
INPUTS = {}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def load(relative, name, root=None):
    path = (root or SOURCE_ROOT) / relative
    raw = path.read_bytes()
    if root is None:
        INPUTS[path] = raw
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


class FrozenSelectionPins(unittest.TestCase):
    def setUp(self):
        self.selector = load(TOR + 'selected_supply.py', 'pin_test_selector')
        self.prepare = load(PREPARE, 'pin_test_prepare')
        self.intake = self.prepare.intake_module()
        self.reader = self.intake.shared_reader()
        self.temporary = tempfile.TemporaryDirectory(prefix='ynx-selection-input-', dir='/tmp')
        self.root = Path(self.temporary.name).resolve()
        self.addCleanup(self.temporary.cleanup)

    def test_exact_module_pin_closure(self):
        for relative, pin in self.selector.MODULE_PINS.items():
            with self.subTest(relative=relative):
                raw = self.selector.bootstrap_source(SOURCE_ROOT / relative)
                INPUTS[SOURCE_ROOT / relative] = raw
                self.assertEqual(digest(raw), pin)

    def test_prepare_loads_exact_current_selector(self):
        raw = (SOURCE_ROOT / (TOR + 'selected_supply.py')).read_bytes()
        self.assertEqual(self.prepare.TOR_SELECTION_SHA256, digest(raw))
        selected = self.prepare.tor_selector(self.reader)
        self.assertEqual(selected.MODULE_PINS, self.selector.MODULE_PINS)

    def test_real_intake_and_current_compatibility_gate(self):
        path = SOURCE_ROOT / 'apps/browser/privacy-routing/nym/signed_supply_intake.py'
        INPUTS[path] = path.read_bytes()
        self.assertEqual(digest(INPUTS[path]), self.prepare.INTAKE_SHA256)
        stage = load(TOR + 'signed_supply_stage.py', 'pin_test_stage')
        self.assertEqual(stage.READER_SHA256, self.intake.TOR_READER_SHA256)
        staged_reader = stage.reader()
        self.assertEqual(digest(Path(staged_reader.__file__).read_bytes()), stage.READER_SHA256)
        self.assertTrue(callable(staged_reader.payload_projection))

        generator = load(GENERATOR, 'pin_test_current_generator')
        # Exercise the actual new static source/wire check, not only its presence.
        for relative in ['apps/browser/privacy-routing/nym/bundled-supply-manifest.json',
                         'apps/browser/privacy-routing/nym/bundled-supply-schema.json',
                         'apps/browser/native/Sources/YNXBrowserCore/BundledNymBuildPins.swift',
                         'apps/browser/privacy-routing/nym/protected-numeric/protected-numeric.patch',
                         'apps/browser/native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift']:
            path = SOURCE_ROOT / relative
            INPUTS[path] = path.read_bytes()
        generator.check_source_set()
        report = generator.check_runtime_compatibility()
        self.assertIs(report['sourceCompatibilityOnly'], True)
        self.assertEqual(report['runtimeContract'], 'ynx-protected-numeric-v2')

    def reject_candidate(self, source, reason):
        candidate = self.root / 'candidate'
        candidate.mkdir(mode=0o700)
        invalid_receipt = b'{}\n'
        (candidate / 'RECEIPT.json').write_bytes(invalid_receipt)
        output = self.root / 'resources'
        evidence = self.root / 'evidence'
        # This diagnostic must stop before any external signature/readback tool.
        with patch('subprocess.Popen', side_effect=AssertionError('External command forbidden in pin regression')):
            with self.assertRaisesRegex(ValueError, '^' + reason + '$'):
                self.selector.select_candidate(candidate, digest(invalid_receipt), source, output, evidence)
        self.assertFalse(output.exists())

    def test_current_source_reaches_real_receipt_refusal(self):
        self.reject_candidate(SOURCE_ROOT, 'successful-original-tor-intake-required')

    def test_changed_generator_is_still_rejected_before_execution(self):
        source = self.root / 'source'
        names = list(self.selector.MODULE_PINS) + list(self.selector.SOURCE_PATHS)
        names.append(TOR + 'tests/bundled-tor-manifest-v1.json')
        for relative in names:
            target = source / relative
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            shutil.copyfile(SOURCE_ROOT / relative, target)
        generator = source / GENERATOR
        generator.write_bytes(generator.read_bytes() + b'\nraise AssertionError("Changed generator executed")\n')
        self.reject_candidate(source, 'frozen-tor-module-pin-mismatch')

    def test_changed_selector_is_still_rejected_before_execution(self):
        source = self.root / 'source'
        for relative in [PREPARE, TOR + 'selected_supply.py']:
            target = source / relative
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            shutil.copyfile(SOURCE_ROOT / relative, target)
        selected = source / (TOR + 'selected_supply.py')
        selected.write_bytes(selected.read_bytes() + b'\nraise AssertionError("Changed selector executed")\n')
        prepare = load(PREPARE, 'pin_test_modified_selector_prepare', source)
        with self.assertRaisesRegex(ValueError, '^input-pin-mismatch$'):
            prepare.tor_selector(self.reader)


def main():
    global SOURCE_ROOT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', type=Path, default=SOURCE_ROOT)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    SOURCE_ROOT = args.source_root.resolve(strict=True)
    if args.output:
        args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    log = io.StringIO()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(FrozenSelectionPins)
    result = unittest.TextTestRunner(stream=log, verbosity=2).run(suite)
    drift = [str(path) for path, raw in INPUTS.items() if path.read_bytes() != raw]
    passed = result.wasSuccessful() and not drift
    receipt = dict(status='PASS' if passed else 'FAIL', testsRun=result.testsRun,
        failures=len(result.failures), errors=len(result.errors), pid=os.getpid(),
        sourceSHA256={str(path): digest(raw) for path, raw in INPUTS.items()}, sourceDrift=drift,
        signedCandidate='NOT_SUPPLIED; deliberately invalid empty receipt only',
        vendorExecuted=False, signatureOrPlatformAssessment='NOT_RUN', network='NOT_RUN')
    if args.output:
        (args.output / 'test.log').write_text(log.getvalue())
        (args.output / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(log.getvalue(), end='')
    print(json.dumps(receipt, sort_keys=True))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
