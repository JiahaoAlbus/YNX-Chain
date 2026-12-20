"""Offline QA6 source/selector checks; full mode still requires the real pinned catalog.

No substitute payload hashes, guest execution or native dialogs are used here.
"""
import argparse
import ast
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import unittest
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parents[1]
EXPECTED = {"81.19.1.1": "81.19", "81.19.1.3": "81.19",
            "81.20.1.1": "81.20", "81.21.1.1": "81.21"}
ORIGINAL_ROWS = {'81.19.1.1': '3c58d76f8e96589b7cbab2e3da624a409d1722dd920e38d4c4a1df9542034fbc', '81.19.1.3': '01e639746600746c737faf258440f514de971c8025b10396bcbf75eb15f5e254', '81.20.1.1': '85e83450ab79e374e130c608ad5f6514e6b731af57fb0bf78e11794a16204471'}


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


kit = load("qa6_prepare_checks", HERE / "prepare.py")
installed = load("qa6_installed_checks", HERE / "tests/installed.py")


class CatalogSourceChecks(unittest.TestCase):
    def test_exact_four_version_bindings(self):
        self.assertEqual(kit.SUPPORTED_GUESTS, EXPECTED)
        code = (HERE / "GuestRelease.cs").read_text(encoding="utf-8")
        self.assertIn('(\"81.21\", \"81.21.1.1\")', code)
        self.assertIn('items.Count == 4', code)
        self.assertIn('items[3].Release == \"81.21.1.1\"', code)

    def test_resolver_only_narrows_names_and_never_falls_back(self):
        # Name-only DATA has no hashes and cannot pass reviewed_guests.
        names = {release: {"guestVersion": version} for release, version in EXPECTED.items()}
        for release in EXPECTED:
            self.assertEqual(kit.resolve_release(names, release), release)
        for version in ('81.20', '81.21'):
            self.assertEqual(kit.resolve_release(names, version), version + '.1.1')
        for value in (None, '', '81.19', 'latest', '81.21.1.2', '../81.21.1.1'):
            with self.assertRaises(ValueError):
                kit.resolve_release(names, value)
        del names['81.21.1.1']
        with self.assertRaises(ValueError):
            kit.resolve_release(names, '81.21')

    def test_original_three_release_rows_are_preserved(self):
        data = json.loads((HERE / 'supply.json').read_bytes())
        for release, expected in ORIGINAL_ROWS.items():
            raw = json.dumps(data['releases'][release], sort_keys=True, separators=(',', ':')).encode()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), expected)

    def test_missing_real_new_release_is_not_accepted(self):
        data = json.loads((HERE / 'supply.json').read_bytes())
        data['releases'].pop('81.21.1.1', None)
        data['guest'] = '81.20'
        with self.assertRaises(ValueError):
            kit.reviewed_guests(data)

    def test_native_and_python_still_require_same_real_catalog_pin(self):
        raw = (HERE / 'supply.json').read_bytes().replace(b'\r\n', b'\n')
        digest = re.search(r'const string CatalogDigest = "([0-9a-f]{64})";',
                           (HERE / 'GuestRelease.cs').read_text(encoding="utf-8")).group(1)
        self.assertEqual(kit.SUPPLY_SHA, digest)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)

    def test_compact_rule_is_version_bound(self):
        code = (HERE / 'DesktopProbe.cs').read_text(encoding="utf-8")
        self.assertIn('"81.20" or "81.21" => true', code)
        self.assertIn('"81.19" => false', code)
        self.assertIn('No reviewed layout for this guest.', code)
        self.assertIn('routeBanner < width', code)

    def test_dialog_indices_preserve_all_old_versions_and_new_last_entry(self):
        for index, release in enumerate(EXPECTED):
            self.assertEqual(installed.picker_radio_id(EXPECTED, release), 1000 + index)
        with self.assertRaises(ValueError):
            installed.picker_radio_id(EXPECTED, '81.21')

    def test_qa6_versions_architectures_and_python_syntax(self):
        project = ElementTree.parse(HERE / 'YNXBrowser.VM.csproj')
        self.assertEqual(kit.VERSION, '0.4.3-windows-vm-qa6')
        self.assertEqual(project.findtext('./PropertyGroup/Version'), kit.VERSION)
        self.assertEqual(kit.MACHINE, {'win-x64': 0x8664, 'win-arm64': 0xAA64})
        for path in [*HERE.glob('*.py'), *(HERE / 'tests').glob('*.py')]:
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true',
                        help='Explicitly omit real 81.21 payload/catalog acceptance; run source/name controls only.')
    args = parser.parse_args()
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(CatalogSourceChecks))
    if not result.wasSuccessful():
        return 1
    if args.source_only:
        print('SOURCE CONTROLS ONLY. No 81.21 payload, C# runtime, native dialog or VM acceptance.')
        return 0
    try:
        data = kit.manifest(HERE / 'supply.json', kit.SUPPLY_SHA)
        kit.reviewed_guests(data)
    except (KeyError, ValueError) as error:
        print('Real reviewed 81.21.1.1 catalog is missing or inconsistent: ' + str(error), file=sys.stderr)
        return 2
    print('Real pinned four-release catalog codec matched. No payload bytes or Windows execution tested.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
