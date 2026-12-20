"""Offline QA7 source/selector checks; default requires the real pinned catalog.

No substitute payload hashes, guest execution or native dialogs are used here.
"""
import argparse
import ast
from copy import deepcopy
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parents[1]
EXPECTED = {"81.19.1.1": "81.19", "81.19.1.3": "81.19", "81.20.1.1": "81.20",
            "81.21.1.1": "81.21", "81.23.1.1": "81.23"}
ORIGINAL_ROWS = {
    '81.19.1.1': '3c58d76f8e96589b7cbab2e3da624a409d1722dd920e38d4c4a1df9542034fbc',
    '81.19.1.3': '01e639746600746c737faf258440f514de971c8025b10396bcbf75eb15f5e254',
    '81.20.1.1': '85e83450ab79e374e130c608ad5f6514e6b731af57fb0bf78e11794a16204471',
    '81.21.1.1': 'ca81788b05970520713d500857ed4cc51075bbf077f69bc716d77b2583afc35d',
}
NEW_PINS = {
    'archiveSHA256': '97f8e640a652f3a279af57e13ab6aa9bcc73b35561c962e1f67d004e67ddf945',
    'imageSHA256': '3d09dd72151a088bb3f6867637330e27bd24107bde29d4a00a20c7d187087728',
    'sourceBuildRecordSHA256': '8f1891a7865aec5772dd34c360cd64d19f7eafa19505893a39d497cfc880fcc6',
    'applicationDebSHA256': 'ad14c93a592e5e957e533d3dc861a85452b74a49492ba351c306238691d365cb',
    'templateSHA256': '8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b',
}


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


kit = load('qa7_prepare_checks', HERE / 'prepare.py')
installed = load('qa7_installed_checks', HERE / 'tests/installed.py')


class CatalogSourceChecks(unittest.TestCase):
    def catalog(self):
        return json.loads((HERE / 'supply.json').read_bytes())

    def test_exact_five_version_bindings(self):
        self.assertEqual(kit.SUPPORTED_GUESTS, EXPECTED)
        code = (HERE / 'GuestRelease.cs').read_text(encoding='utf-8')
        for version, release in [('81.21', '81.21.1.1'), ('81.23', '81.23.1.1')]:
            self.assertIn(f'("{version}", "{release}")', code)
        self.assertIn('items.Count == 5', code)
        self.assertIn('items[3].Release == "81.21.1.1"', code)
        self.assertIn('items[4].Release == "81.23.1.1"', code)

    def test_resolver_only_narrows_names_and_never_falls_back(self):
        names = {release: {'guestVersion': version} for release, version in EXPECTED.items()}
        for release in EXPECTED:
            self.assertEqual(kit.resolve_release(names, release), release)
        for version in ('81.20', '81.21', '81.23'):
            self.assertEqual(kit.resolve_release(names, version), version + '.1.1')
        for value in (None, '', '81.19', 'latest', '81.21.1.2', '81.23.1.2', '../81.23.1.1'):
            with self.assertRaises(ValueError):
                kit.resolve_release(names, value)
        del names['81.23.1.1']
        with self.assertRaises(ValueError):
            kit.resolve_release(names, '81.23')

    def test_original_four_release_rows_are_preserved(self):
        data = self.catalog()
        for release, expected in ORIGINAL_ROWS.items():
            raw = json.dumps(data['releases'][release], sort_keys=True, separators=(',', ':')).encode()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), expected)

    def test_new_system_is_distinct_but_profile_contract_is_identical(self):
        data = self.catalog()
        old, new = (data['releases'][key] for key in ('81.21.1.1', '81.23.1.1'))
        for key, value in NEW_PINS.items():
            self.assertEqual(new[key], value)
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(old[key], new[key])
        for key in ('profileSchema', 'guestArchitecture', 'templateSHA256', 'templateBytes'):
            self.assertEqual(old[key], new[key])
        self.assertEqual((new['bytes'], new['imageBytes'], new['templateBytes'],
                          new['releaseBytes'], new['offlineManifestBytes']),
                         (794644480, 789839872, 4653056, 1610, 1703))

    def test_missing_or_relabelled_release_cannot_pass_reviewed_set(self):
        data = self.catalog()
        for release in EXPECTED:
            missing = deepcopy(data)
            del missing['releases'][release]
            with self.assertRaises(ValueError):
                kit.reviewed_guests(missing)
        for key in ('imageSHA256', 'archiveSHA256', 'toolReleaseSHA256'):
            wrong = deepcopy(data)
            wrong['releases']['81.23.1.1'][key] = data['releases']['81.21.1.1'][key]
            with self.assertRaises(ValueError):
                kit.reviewed_guests(wrong)
        for key, value in [('profileSchema', 2), ('guestArchitecture', 'x64'),
                           ('templateSHA256', NEW_PINS['imageSHA256'])]:
            wrong = deepcopy(data)
            wrong['releases']['81.23.1.1'][key] = value
            with self.assertRaises(ValueError):
                kit.reviewed_guests(wrong)

    def test_altered_catalog_is_rejected_before_its_metadata_is_used(self):
        data = self.catalog()
        data['releases']['81.23.1.1']['applicationDebSHA256'] = '1' * 63 + '2'
        with tempfile.TemporaryDirectory(prefix='ynx-catalog-') as temporary:
            changed = Path(temporary) / 'supply.json'
            changed.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                kit.manifest(changed, kit.SUPPLY_SHA)

    def test_native_and_python_still_require_same_real_catalog_pin(self):
        raw = (HERE / 'supply.json').read_bytes().replace(b'\r\n', b'\n')
        digest = re.search(r'const string CatalogDigest = "([0-9a-f]{64})";',
                           (HERE / 'GuestRelease.cs').read_text(encoding='utf-8')).group(1)
        self.assertEqual(kit.SUPPLY_SHA, digest)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
        self.assertEqual(kit.reviewed_guests(kit.manifest(HERE / 'supply.json', digest)).keys(), EXPECTED.keys())

    def test_new_sealed_record_requires_exact_hash_and_retains_legacy_guard(self):
        code = (HERE / 'Models.cs').read_text(encoding='utf-8')
        self.assertIn('(release.Version == "81.21" || release.Version == "81.23") &&', code)
        self.assertIn('Hash(receipt) == release.BuildHash', code)
        self.assertIn('release.Version == "81.19" ||', code)
        self.assertIn('!metadata.TryGetProperty("version", out _)', code)

    def test_compact_rule_remains_version_bound(self):
        code = (HERE / 'DesktopProbe.cs').read_text(encoding='utf-8')
        self.assertIn('"81.20" or "81.21" or "81.23" => true', code)
        self.assertIn('"81.19" => false', code)
        self.assertIn('No reviewed layout for this guest.', code)
        self.assertIn('routeBanner < width', code)

    def test_dialog_indices_preserve_four_old_versions_and_new_last_entry(self):
        for index, release in enumerate(EXPECTED):
            self.assertEqual(installed.picker_radio_id(EXPECTED, release), 1000 + index)
        with self.assertRaises(ValueError):
            installed.picker_radio_id(EXPECTED, '81.23')

    def test_qa7_versions_architectures_and_python_syntax(self):
        project = ElementTree.parse(HERE / 'YNXBrowser.VM.csproj')
        self.assertEqual(kit.VERSION, '0.4.3-windows-vm-qa7')
        self.assertEqual(project.findtext('./PropertyGroup/Version'), kit.VERSION)
        for leaf in ['Program.cs', 'Setup.cs', 'NativeSetupDialogs.cs', 'tests/installed.py']:
            code = (HERE / leaf).read_text(encoding='utf-8')
            self.assertIn('Windows QA7', code)
            self.assertNotIn('Windows QA6', code)
        self.assertEqual(kit.MACHINE, {'win-x64': 0x8664, 'win-arm64': 0xAA64})
        ns = {'a': 'urn:schemas-microsoft-com:asm.v1'}
        manifest = ElementTree.parse(HERE / 'vm.manifest')
        self.assertEqual(manifest.find('a:assemblyIdentity', ns).get('version'), '0.4.3.7')
        for path in [*HERE.glob('*.py'), *(HERE / 'tests').glob('*.py')]:
            ast.parse(path.read_text(encoding='utf-8'), filename=str(path))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true',
                        help='Explicitly omit the final pinned-catalog acceptance; no payload or Windows execution is performed either way.')
    args = parser.parse_args()
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(CatalogSourceChecks))
    if not result.wasSuccessful():
        return 1
    if args.source_only:
        print('SOURCE CONTROLS ONLY. No payload, C# runtime, native dialog or VM acceptance.')
        return 0
    try:
        kit.reviewed_guests(kit.manifest(HERE / 'supply.json', kit.SUPPLY_SHA))
    except (KeyError, ValueError) as error:
        print('Real reviewed five-release catalog is missing or inconsistent: ' + str(error), file=sys.stderr)
        return 2
    print('Real pinned five-release catalog codec matched. No payload bytes or Windows execution tested.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
