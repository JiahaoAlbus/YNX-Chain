"""Offline QA30 source/selector checks; default requires the real pinned catalog.

No substitute payload hashes, guest execution or native dialogs are used here.
"""
import argparse
import ast
from copy import deepcopy
import hashlib
import io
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
            "81.21.1.1": "81.21", "81.23.1.1": "81.23", "81.24.1.1": "81.24", "81.25.1.1": "81.25", "81.27.1.1": "81.27", "81.28.1.1": "81.28", "81.29.1.1": "81.29",
            "81.30.1.1": "81.30", "81.31.1.1": "81.31", "81.32.1.1": "81.32",
            "81.33.1.1": "81.33", "81.34.1.1": "81.34", "81.35.1.1": "81.35", "81.36.1.1": "81.36", "81.37.1.1": "81.37", "81.38.1.1": "81.38", "81.39.1.1": "81.39", "81.40.1.1": "81.40"}
ORIGINAL_ROWS = {
    '81.19.1.1': '3c58d76f8e96589b7cbab2e3da624a409d1722dd920e38d4c4a1df9542034fbc',
    '81.19.1.3': '01e639746600746c737faf258440f514de971c8025b10396bcbf75eb15f5e254',
    '81.20.1.1': '85e83450ab79e374e130c608ad5f6514e6b731af57fb0bf78e11794a16204471',
    '81.21.1.1': 'ca81788b05970520713d500857ed4cc51075bbf077f69bc716d77b2583afc35d',
    '81.23.1.1': '17cb73df23da9de9fa4d9e8b7cc57417570841e9b6d4961df87738dd88efa974',
    '81.24.1.1': '086fd7171fa346230622827832ceb1e1e7c0824b3bcf6efb28b79ed22c1c0721',
}
QA8_PINS = {
    'archiveSHA256': 'e199ffbe2db0580072189c5e75eb20bf696808771a8b7ba1d2cc3c4a3bb9589a',
    'imageSHA256': 'f2da664062e64d9acaee50b4710b7ef053fc35d9db373d62291cd8f8e3396e90',
    'sourceBuildRecordSHA256': '7c073ac82d9badee1ac17040e8a997d86c3b9c2be445b31b9d105eddd21f2483',
    'applicationDebSHA256': 'c2317ad70f950b1b299823e326794f91725e6ed29f778b9e13837501c2ad0a9f',
    'templateSHA256': '8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b',
}


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


kit = load('qa30_prepare_checks', HERE / 'prepare.py')
installed = load('qa30_installed_checks', HERE / 'tests/installed.py')
offline = load('qa30_offline_checks', HERE / 'tests/check_offline.py')
measure = load('qa30_measure', HERE / 'tests/measure_release.py')


class CatalogSourceChecks(unittest.TestCase):
    def catalog(self):
        return json.loads((HERE / 'supply.json').read_bytes())

    def test_debian_ar_is_bounded_and_data_must_be_last(self):
        def header(name, size):
            return name.ljust(16) + b' ' * 32 + str(size).encode('ascii').ljust(10) + b'\x60\n'
        prefix = (b'!<arch>\n' + header(b'debian-binary', 4) + b'2.0\n' +
                  header(b'control.tar', 3) + b'abc\n' + header(b'data.tar', 512))
        stream = lambda data: offline.Measured(io.BytesIO(data))
        self.assertEqual(offline.debian_offset(stream(prefix), len(prefix) + 512), len(prefix))
        for malformed in (prefix[:-1], prefix.replace(b'data.tar ', b'data.tar/'),
                          prefix.replace(b'2.0\n', b'1.0\n'), prefix.replace(b'abc\n', b'abc!'),
                          prefix.replace(b'control.tar', b'invalid.tar'),
                          prefix.replace(b'512 ', b'513 '), prefix.replace(b'512 ', b'0   ')):
            with self.assertRaises(ValueError):
                offline.debian_offset(stream(malformed), len(prefix) + 512)
        with self.assertRaises(ValueError):
            offline.debian_offset(stream(prefix), len(prefix) + 1024)

    def test_remeasure_tar_of_paired_guest_and_refuse_mixed_receipts(self):
        data = self.catalog()
        for release, original in kit.reviewed_guests(data).items():
            if 'debianInstaller' not in original:
                continue
            row = dict(original)
            deb = row.pop('debianInstaller')
            measure.verify_row(data, row, row['guestVersion'], release, row)
            with self.assertRaises(ValueError):
                measure.verify_row(data, row, row['guestVersion'], release, original)
            info = dict(file=deb['name'], architecture='all', built=True, diskBodiesVerified=True,
                        sha256=deb['sha256'], bytes=deb['bytes'], sourceBytesRead=row['bytes'],
                        release=release, guest=row['guestVersion'], guestApplicationDebSHA256=row['applicationDebSHA256'],
                        archiveSHA256=row['archiveSHA256'], releaseSHA256=row['toolReleaseSHA256'],
                        systemImagePin=row['imageSHA256'], emptyProfilesPin=row['templateSHA256'])
            self.assertEqual(measure.debian_source(info, row, deb['sha256']),
                             {**deb, 'dataTarOffset': None})
            for key, value in (('file', '../' + deb['name']), ('built', 1), ('diskBodiesVerified', False),
                               ('sourceBytesRead', row['bytes'] - 1), ('sha256', row['archiveSHA256']),
                               ('architecture', 'amd64'), ('bytes', float(deb['bytes'])),
                               ('guestApplicationDebSHA256', deb['sha256']), ('archiveSHA256', deb['sha256']),
                               ('systemImagePin', row['templateSHA256']), ('emptyProfilesPin', row['imageSHA256'])):
                with self.subTest(release=release, field=key), self.assertRaises(ValueError):
                    measure.debian_source({**info, key: value}, row, deb['sha256'])
        with self.assertRaises(ValueError):
            measure.unique([('digest', 'a'), ('digest', 'b')])

    def test_exact_twenty_one_version_bindings(self):
        self.assertEqual(kit.SUPPORTED_GUESTS, EXPECTED)
        code = (HERE / 'GuestRelease.cs').read_text(encoding='utf-8')
        for version, release in [('81.21', '81.21.1.1'), ('81.23', '81.23.1.1'), ('81.24', '81.24.1.1'), ('81.25', '81.25.1.1'), ('81.27', '81.27.1.1'), ('81.28', '81.28.1.1'), ('81.29', '81.29.1.1'), ('81.30', '81.30.1.1'), ('81.31', '81.31.1.1'), ('81.32', '81.32.1.1'), ('81.33', '81.33.1.1'), ('81.34', '81.34.1.1'), ('81.35', '81.35.1.1'), ('81.36', '81.36.1.1'), ('81.37', '81.37.1.1'), ('81.38', '81.38.1.1'), ('81.39', '81.39.1.1'), ('81.40', '81.40.1.1')]:
            self.assertIn(f'("{version}", "{release}")', code)
        self.assertIn('items.Count == 21', code)
        self.assertIn('items[3].Release == "81.21.1.1"', code)
        self.assertIn('items[4].Release == "81.23.1.1"', code)
        self.assertIn('items[5].Release == "81.24.1.1"', code)
        self.assertIn('items[6].Release == "81.25.1.1"', code)
        self.assertIn('items[7].Release == "81.27.1.1"', code)
        self.assertIn('items[8].Release == "81.28.1.1"', code)
        self.assertIn('items[9].Release == "81.29.1.1"', code)
        self.assertIn('items[10].Release == "81.30.1.1"', code)
        self.assertIn('items[11].Release == "81.31.1.1"', code)
        self.assertIn('items[12].Release == "81.32.1.1"', code)
        self.assertIn('items[13].Release == "81.33.1.1"', code)
        self.assertIn('items[14].Release == "81.34.1.1"', code)
        self.assertIn('items[15].Release == "81.35.1.1"', code)
        self.assertIn('items[16].Release == "81.36.1.1"', code)
        self.assertIn('items[17].Release == "81.37.1.1"', code)
        self.assertIn('items[18].Release == "81.38.1.1"', code)
        self.assertIn('items[19].Release == "81.39.1.1"', code)
        self.assertIn('items[20].Release == "81.40.1.1"', code)

    def test_resolver_only_narrows_names_and_never_falls_back(self):
        names = {release: {'guestVersion': version} for release, version in EXPECTED.items()}
        for release in EXPECTED:
            self.assertEqual(kit.resolve_release(names, release), release)
        for version in ('81.20', '81.21', '81.23', '81.24', '81.25', '81.27', '81.28', '81.29', '81.30', '81.31', '81.32', '81.33', '81.34', '81.35', '81.36', '81.37', '81.38', '81.39', '81.40'):
            self.assertEqual(kit.resolve_release(names, version), version + '.1.1')
        for value in (None, '', '81.19', 'latest', '81.21.1.2', '81.23.1.2', '../81.23.1.1', '81.24.1.2', '../81.24.1.1', '81.25.1.2', '../81.25.1.1', '81.26', '81.26.1.1', '81.27.1.2', '../81.27.1.1', '81.28.1.2', '../81.28.1.1', '81.29.1.2', '../81.29.1.1', '81.30.1.2', '../81.30.1.1', '81.31.1.2', '../81.31.1.1', '81.32.1.2', '../81.32.1.1', '81.33.1.2', '../81.33.1.1', '81.34.1.2', '../81.34.1.1', '81.35.1.2', '../81.35.1.1', '81.36.1.2', '../81.36.1.1', '81.37.1.2', '../81.37.1.1', '81.38.1.2', '../81.38.1.1', '81.39.1.2', '../81.39.1.1', '81.40.1.2', '../81.40.1.1'):
            with self.assertRaises(ValueError):
                kit.resolve_release(names, value)
        del names['81.25.1.1']
        with self.assertRaises(ValueError):
            kit.resolve_release(names, '81.25')

    def test_original_six_release_rows_are_preserved(self):
        data = self.catalog()
        for release, expected in ORIGINAL_ROWS.items():
            raw = json.dumps(data['releases'][release], sort_keys=True, separators=(',', ':')).encode()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), expected)

    def test_qa8_archive_bindings_remain_exact(self):
        data = self.catalog()
        old, new = (data['releases'][key] for key in ('81.23.1.1', '81.24.1.1'))
        for key, value in QA8_PINS.items():
            self.assertEqual(new[key], value)
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(old[key], new[key])
        for key in ('profileSchema', 'guestArchitecture', 'templateSHA256', 'templateBytes'):
            self.assertEqual(old[key], new[key])
        self.assertEqual((new['bytes'], new['imageBytes'], new['templateBytes'],
                          new['releaseBytes'], new['offlineManifestBytes']),
                         (794511360, 789708800, 4653056, 1610, 1703))

    def test_qa9_matches_measured_archive_and_preserves_profile(self):
        data = self.catalog()
        old = data['releases']['81.24.1.1']
        new = data['releases']['81.25.1.1']
        row = json.dumps(new, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), 'd361cae08be55176a092658d93ca95bfa7df8537117f5515cf09eb2032cfbb21')
        self.assertEqual((new['bytes'], new['imageBytes']), (794388480, 789577728))
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(new[key], old[key])
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])

    def test_qa10_matches_measured_archive_and_preserves_profile(self):
        data = self.catalog()
        old = data['releases']['81.25.1.1']
        new = data['releases']['81.27.1.1']
        row = json.dumps(new, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), 'd78eeab5b39c647b8f39f40529945eae03070342f8b6fc024b9e744f5526c623')
        self.assertEqual((new['bytes'], new['imageBytes']), (794849280, 790036480))
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(new[key], old[key])
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])

    def test_qa11_matches_measured_archive_and_preserves_profile(self):
        data = self.catalog()
        old = data['releases']['81.27.1.1']
        new = data['releases']['81.28.1.1']
        row = json.dumps(new, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), 'a1d99bbde26f421dd3861dd3ca9a90b9fe0e7cad8523c5b587fbf581c7c39bcd')
        self.assertEqual((new['bytes'], new['imageBytes']), (795310080, 790495232))
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(new[key], old[key])
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])

    def test_qa12_matches_measured_archive_and_preserves_profile(self):
        data = self.catalog()
        old = data['releases']['81.28.1.1']
        new = data['releases']['81.29.1.1']
        row = json.dumps(new, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), '08ea117b57529a2319d1d72a767db100f6cb3b285f4a127b6d4920137f4ec581')
        self.assertEqual((new['bytes'], new['imageBytes']), (794787840, 789970944))
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            self.assertNotEqual(new[key], old[key])
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])

    def test_qa13_matches_measured_archive_and_preserves_profile(self):
        releases = kit.reviewed_guests(self.catalog())
        old, new = releases['81.29.1.1'], releases['81.30.1.1']
        row = json.dumps(new, sort_keys=True, separators=(',', ':')).encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), '459633fa7e2a9630fd5c6aeb7289ea218cf9ab38b8eb9864008211d40b152764')
        self.assertEqual((new['bytes'], new['imageBytes']), (794460160, 789643264))
        self.assertEqual(new['archiveSHA256'], '4229583e155c0695540debaec8b1c5bfd85cb1000f8cccad1e702514d1e85012')
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])
        for key in ('archiveSHA256', 'toolReleaseSHA256', 'offlineManifestSHA256', 'imageSHA256',
                    'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            with self.subTest(field=key):
                self.assertNotEqual(new[key], old[key])
                mixed = self.catalog()
                mixed['releases']['81.30.1.1'][key] = old[key]
                with self.assertRaises(ValueError):
                    kit.reviewed_guests(mixed)

    def test_qa14_matches_reviewed_8131_record_and_preserves_all_qa13_pins(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        new = releases['81.31.1.1']
        self.assertEqual(new['guestVersion'], '81.31')
        # Exact LF output of measure_release.py for the approved 81.31.1.1 package.
        row = (json.dumps(new, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), 'cc78cf79b55638d6f34a19758e4c21eb69eba9760d112ddd9c469d0928913ec1')
        self.assertEqual((new['bytes'], new['imageBytes']), (795043840, 790233088))
        self.assertEqual(new['archiveSHA256'], 'da989a446521863a6d8c4403bed60a256ee6c8cbcd0fc181d894cc5164ca94fe')
        previous = deepcopy(data)
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        del previous['releases']['81.35.1.1']
        del previous['releases']['81.34.1.1']
        del previous['releases']['81.33.1.1']
        del previous['releases']['81.32.1.1']
        del previous['releases']['81.31.1.1']
        previous['guest'] = '81.30'
        # The former catalog includes every prior release, the firmware and both host tool sets.
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '0e12d95930e99054350578f7ab563e9771f9a2f8e1ea0289403e5521e78906e8')
        old = releases['81.30.1.1']
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])
        for key in ('archiveSHA256', 'toolReleaseSHA256', 'offlineManifestSHA256', 'imageSHA256',
                    'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            with self.subTest(field=key):
                mixed = deepcopy(data)
                mixed['releases']['81.31.1.1'][key] = old[key]
                with self.assertRaises(ValueError):
                    kit.reviewed_guests(mixed)

    def test_qa15_matches_reviewed_8132_record_and_preserves_all_qa14_pins(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        new = releases['81.32.1.1']
        self.assertEqual(new['guestVersion'], '81.32')
        # Exact LF output of measure_release.py for the approved 81.32.1.1 package.
        row = (json.dumps(new, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), '2a3daddf56cebc3cbf1e1e51555c25f3c72019e32e83781c8d816cda6f4ef0cf')
        self.assertEqual((new['bytes'], new['imageBytes']), (794849280, 790036480))
        self.assertEqual(new['archiveSHA256'], 'ea91f23845cffc25b622b2896664fc64a5315d6022ca471cf76b1cd9969c71e1')
        previous = deepcopy(data)
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        del previous['releases']['81.35.1.1']
        del previous['releases']['81.34.1.1']
        del previous['releases']['81.33.1.1']
        del previous['releases']['81.32.1.1']
        previous['guest'] = '81.31'
        # The former catalog includes every prior release, the firmware and both host tool sets.
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '42a342030be220c88381aa771366951e6e6f9dab6ed6691451f29e4bdd510eb5')
        old = releases['81.31.1.1']
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], old[key])
        for key in ('archiveSHA256', 'toolReleaseSHA256', 'offlineManifestSHA256', 'imageSHA256',
                    'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            with self.subTest(field=key):
                mixed = deepcopy(data)
                mixed['releases']['81.32.1.1'][key] = old[key]
                with self.assertRaises(ValueError):
                    kit.reviewed_guests(mixed)

    def test_qa16_measurement_and_exact_qa15_catalog_preserved(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        self.assertEqual(data['guest'], '81.40')
        new, prior = releases['81.33.1.1'], releases['81.32.1.1']
        self.assertEqual(new['archiveSHA256'], '867a402b40d2f838168658bc1eac8b45bf7f350e98125f3751267173c3996a7c')
        self.assertEqual((new['bytes'], new['imageBytes']), (795176960, 790364160))
        row = (json.dumps(new, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), '371ffb185a465d0602a12639f5399b6359a6eaff1772c43b3881c36acaafdaa0')
        original = deepcopy(data)
        original['guest'] = '81.33'
        del original['releases']['81.40.1.1']
        del original['releases']['81.39.1.1']
        del original['releases']['81.38.1.1']
        del original['releases']['81.37.1.1']
        del original['releases']['81.36.1.1']
        del original['releases']['81.35.1.1']
        del original['releases']['81.34.1.1']
        original['releases']['81.33.1.1'].pop('debianInstaller')
        row = (json.dumps(original['releases']['81.33.1.1'], indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(row).hexdigest(), '027ef4c0e2e8158b8cb16483e0251985cb8750626b4cff199edb634009579604')
        raw = (json.dumps(original, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '16a415d059a2d95254ec9250476e138545ebb426c309f635f2e82a18cceb259b')
        with self.assertRaises(ValueError):
            kit.reviewed_guests(original)
        for field, value in (('bytes', new['bytes']), ('name', new['archive']),
                             ('sha256', new['applicationDebSHA256']), ('dataTarOffset', 0)):
            with self.subTest(debian_field=field):
                altered = deepcopy(data)
                altered['releases']['81.33.1.1']['debianInstaller'][field] = value
                with self.assertRaises(ValueError):
                    kit.reviewed_guests(altered)
        altered = deepcopy(data)
        altered['releases']['81.32.1.1']['debianInstaller'] = new['debianInstaller']
        with self.assertRaises(ValueError):
            kit.reviewed_guests(altered)
        previous = deepcopy(data)
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        del previous['releases']['81.35.1.1']
        del previous['releases']['81.34.1.1']
        del previous['releases']['81.33.1.1']
        previous['guest'] = '81.32'
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '9b477bc0964ae2dc493363626f5f805dd5791108bf3a7c3c4e5daedf8f85a1b5')
        for key in ('templateSHA256', 'templateBytes', 'profileSchema', 'guestArchitecture'):
            self.assertEqual(new[key], prior[key])
        for key in ('archiveSHA256', 'toolReleaseSHA256', 'offlineManifestSHA256', 'imageSHA256',
                    'sourceBuildRecordSHA256', 'applicationDebSHA256'):
            with self.subTest(field=key):
                mixed = deepcopy(data)
                mixed['releases']['81.33.1.1'][key] = prior[key]
                with self.assertRaises(ValueError):
                    kit.reviewed_guests(mixed)
        self.check_summary(new, prior)
        self.assertEqual(installed.picker_radio_id(releases, '81.32.1.1'), 1012)
        self.assertEqual(installed.picker_radio_id(releases, '81.33.1.1'), 1013)

    def test_8134_new_media_and_exact_previous_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.34.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.34.1.1'), 1014)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), 'cd45485053cf73c737a2e047fbc346c93eeb16d55177df79a589b08257e5fd82')
        self.assertEqual([k for k, v in releases.items() if 'debianInstaller' in v], ['81.33.1.1', '81.34.1.1', '81.35.1.1', '81.36.1.1', '81.37.1.1', '81.38.1.1', '81.39.1.1', '81.40.1.1'])
        previous = deepcopy(data)
        previous['guest'] = '81.33'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        del previous['releases']['81.35.1.1']
        del previous['releases']['81.34.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '642715386f9a1eb8e6a2ab0cc3a8deaed2b86bcef3aeb5a30307f5738db824e1')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.34.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)

    def test_8135_new_media_and_exact_vm20_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.35.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.35.1.1'), 1015)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), 'ae3e5272924b9068911c2934a615b3437cc08a2ce3a824576c0511bc700f2945')
        previous = deepcopy(data)
        previous['guest'] = '81.34'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        del previous['releases']['81.35.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '2e40ea93ed7d2561e844cefccb50713250aeee270a843aff95e22df9dc3e01dc')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.35.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.35.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8136_new_media_and_exact_vm21_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.36.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.36.1.1'), 1016)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), 'ecb94c22c1ae2656fbed943194d6e7566f93e07367d60246298b2749b0f2b05b')
        previous = deepcopy(data)
        previous['guest'] = '81.35'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        del previous['releases']['81.36.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '21faeb689f819a1d7c1cd8e112f891c649abf3431683720945703202c7fa37d6')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.36.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.35.1.1', '81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.36.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8137_new_media_and_exact_vm23_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.37.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.37.1.1'), 1017)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), '00f8fa3960931c94de0b29042f01c05144c2bb302e68858c552903886494c298')
        previous = deepcopy(data)
        previous['guest'] = '81.36'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        del previous['releases']['81.37.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '4b82cff4b04e427f4cbf85a3698dd30df97255b04daa94f1e6dea56ea1beff42')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.37.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.36.1.1', '81.35.1.1', '81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.37.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8138_new_media_and_exact_vm24_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.38.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.38.1.1'), 1018)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), '68265da1adda4008e2422480bb6b28464c796bd91175bc965c086005ac87753e')
        previous = deepcopy(data)
        previous['guest'] = '81.37'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        del previous['releases']['81.38.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '09fa57ac0404db41808712db9c0e2593f72006b588ead9dcc9f9daac20641cca')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.38.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.37.1.1', '81.36.1.1', '81.35.1.1', '81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.38.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8139_new_media_and_exact_vm26_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.39.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.39.1.1'), 1019)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), '2281fcce08212fc2b5275f887bd42ab66bf891473bdd5583e19697872d354e07')
        previous = deepcopy(data)
        previous['guest'] = '81.38'
        del previous['releases']['81.40.1.1']
        del previous['releases']['81.39.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), '4a34f2b07c33c19ef03750445e1be15a70c1ab0ac90ba42ac33d086ea25f2c32')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.39.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.38.1.1', '81.37.1.1', '81.36.1.1', '81.35.1.1', '81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.39.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8140_new_media_and_exact_vm27_catalog(self):
        data = self.catalog()
        releases = kit.reviewed_guests(data)
        row = releases['81.40.1.1']
        self.assertEqual(installed.picker_radio_id(releases, '81.40.1.1'), 1020)
        self.assertEqual(hashlib.sha256((json.dumps(row, indent=2) + '\n').encode()).hexdigest(), 'fea320898af390e51b93749d80b90317afac664633971a5d65bc33a90f6610fa')
        previous = deepcopy(data)
        previous['guest'] = '81.39'
        del previous['releases']['81.40.1.1']
        raw = (json.dumps(previous, ensure_ascii=False, indent=2) + '\n').encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), 'ef0858fc053a8ea7274ef1e0583b308caf3924e1c8ed2e08e0ea2ddbf7a3951d')
        for field in ('name', 'sha256', 'bytes', 'dataTarOffset'):
            altered = deepcopy(data)
            changed = altered['releases']['81.40.1.1']['debianInstaller']
            changed[field] = 'wrong' if field in ('name', 'sha256') else changed[field] + 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                kit.reviewed_guests(altered)
        for old in ('81.39.1.1', '81.38.1.1', '81.37.1.1', '81.36.1.1', '81.35.1.1', '81.34.1.1', '81.33.1.1'):
            mixed = deepcopy(data)
            mixed['releases']['81.40.1.1']['debianInstaller'] = releases[old]['debianInstaller']
            with self.subTest(version=old), self.assertRaises(ValueError):
                kit.reviewed_guests(mixed)

    def test_8132_distinguishes_same_size_8127(self):
        releases = kit.reviewed_guests(self.catalog())
        old, new = releases['81.27.1.1'], releases['81.32.1.1']
        for key in ('bytes', 'imageBytes'):
            self.assertEqual(old[key], new[key])
        for key in ('archiveSHA256', 'imageSHA256', 'sourceBuildRecordSHA256'):
            self.assertNotEqual(old[key], new[key])
        self.check_summary(old, new)
        self.check_summary(new, old)

    def test_offline_summary_cannot_mix_previous_guest_components(self):
        # Field-level contract only. The standalone checker hashes the real tar and both records.
        releases = self.catalog()['releases']
        for old, new in (('81.29.1.1', '81.30.1.1'), ('81.30.1.1', '81.31.1.1'), ('81.31.1.1', '81.32.1.1'), ('81.32.1.1', '81.33.1.1'), ('81.33.1.1', '81.34.1.1'), ('81.34.1.1', '81.35.1.1'), ('81.35.1.1', '81.36.1.1'), ('81.36.1.1', '81.37.1.1'), ('81.37.1.1', '81.38.1.1'), ('81.38.1.1', '81.39.1.1'), ('81.39.1.1', '81.40.1.1')):
            with self.subTest(release=new):
                self.check_summary(releases[old], releases[new])

    def check_summary(self, old, pin):
        release = dict(pin, guest=pin['guestVersion'], schema='ynx-linux-host-v1')
        files = {'tools/release.json': pin['toolReleaseSHA256'],
                 'payload/Browser.qcow2': pin['imageSHA256'],
                 'payload/EmptyProfiles.qcow2': pin['templateSHA256']}
        summary = dict(schema='ynx-linux-offline-v1', version=pin['version'], guestArchitecture='aarch64',
                       profileSchema=1, personalProfilesIncluded=False,
                       releaseSHA256=pin['toolReleaseSHA256'], files=files)
        offline.validate_records(pin, release, summary)
        for leaf, digest in (('tools/release.json', old['toolReleaseSHA256']),
                             ('payload/Browser.qcow2', old['imageSHA256']),
                             ('payload/EmptyProfiles.qcow2', old['imageSHA256'])):
            changed = deepcopy(summary)
            changed['files'][leaf] = digest
            with self.subTest(member=leaf), self.assertRaises(ValueError):
                offline.validate_records(pin, release, changed)
        for key, value in (('version', old['version']), ('profileSchema', True),
                           ('guestArchitecture', 'x64'), ('personalProfilesIncluded', True)):
            with self.subTest(field=key), self.assertRaises(ValueError):
                offline.validate_records(pin, release, {**summary, key: value})

    def test_latest_and_previous_desktop_proofs_require_the_mode_picker(self):
        previous = installed.desktop_frames('81.29')
        self.assertEqual(previous[0], 'startup-picker')
        self.assertEqual(installed.desktop_frames('81.30'), previous)
        self.assertEqual(installed.desktop_frames('81.31'), previous)
        self.assertEqual(installed.desktop_frames('81.32'), previous)
        self.assertEqual(installed.desktop_frames('81.33'), previous)
        self.assertEqual(installed.desktop_frames('81.34'), previous)
        self.assertEqual(installed.desktop_frames('81.35'), previous)
        self.assertEqual(installed.desktop_frames('81.36'), previous)
        self.assertEqual(installed.desktop_frames('81.37'), previous)
        self.assertEqual(installed.desktop_frames('81.38'), previous)
        self.assertEqual(installed.desktop_frames('81.39'), previous)
        self.assertEqual(installed.desktop_frames('81.40'), previous)
        self.assertNotIn('startup-picker', installed.desktop_frames('81.25'))

    def test_missing_or_relabelled_release_cannot_pass_reviewed_set(self):
        data = self.catalog()
        for release in EXPECTED:
            missing = deepcopy(data)
            del missing['releases'][release]
            with self.assertRaises(ValueError):
                kit.reviewed_guests(missing)
        for key in ('imageSHA256', 'archiveSHA256', 'toolReleaseSHA256'):
            wrong = deepcopy(data)
            wrong['releases']['81.25.1.1'][key] = data['releases']['81.24.1.1'][key]
            with self.assertRaises(ValueError):
                kit.reviewed_guests(wrong)
        for key, value in [('profileSchema', 2), ('guestArchitecture', 'x64'),
                           ('templateSHA256', QA8_PINS['imageSHA256'])]:
            wrong = deepcopy(data)
            wrong['releases']['81.25.1.1'][key] = value
            with self.assertRaises(ValueError):
                kit.reviewed_guests(wrong)

    def test_altered_catalog_is_rejected_before_its_metadata_is_used(self):
        data = self.catalog()
        data['releases']['81.25.1.1']['applicationDebSHA256'] = '1' * 63 + '2'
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
        self.assertIn('(release.Version == "81.21" || release.Version == "81.23" || release.Version == "81.24" || release.Version == "81.25" || release.Version == "81.27" || release.Version == "81.28" || release.Version == "81.29" || release.Version == "81.30" || release.Version == "81.31" || release.Version == "81.32" || release.Version == "81.33" || release.Version == "81.34" || release.Version == "81.35" || release.Version == "81.36" || release.Version == "81.37" || release.Version == "81.38" || release.Version == "81.39" || release.Version == "81.40") &&', code)
        self.assertIn('Hash(receipt) == release.BuildHash', code)
        self.assertIn('release.Version == "81.19" ||', code)
        self.assertIn('!metadata.TryGetProperty("version", out _)', code)

    def test_compact_rule_remains_version_bound(self):
        code = (HERE / 'DesktopProbe.cs').read_text(encoding='utf-8')
        self.assertIn('"81.20" or "81.21" or "81.23" or "81.24" or "81.25" or "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40" => true', code)
        self.assertIn('"81.19" => false', code)
        self.assertIn('No reviewed layout for this guest.', code)
        self.assertIn('routeBanner < width', code)

    def test_dialog_indices_preserve_twenty_old_versions_and_new_last_entry(self):
        for index, release in enumerate(EXPECTED):
            self.assertEqual(installed.picker_radio_id(EXPECTED, release), 1000 + index)
        with self.assertRaises(ValueError):
            installed.picker_radio_id(EXPECTED, '81.25')

    def test_fresh_picker_reaches_every_release_by_its_own_page(self):
        self.assertEqual(installed.picker_steps(EXPECTED, max(EXPECTED)), [])
        releases = sorted(EXPECTED, reverse=True)
        total = (len(releases) + 5) // 6
        for index, release in enumerate(releases[1:], start=1):
            steps = installed.picker_steps(EXPECTED, release)
            self.assertEqual(steps[0][0], 201)
            page = 0
            for button, title in steps:
                page += {201: 1, 205: 1, 204: -1}[button]
                self.assertTrue(1 <= page <= total)
                self.assertTrue(title.endswith(f"({page}/{total})"))
            self.assertEqual(page, index // 6 + 1)
        self.assertIn(204, [button for button, _ in installed.picker_steps(EXPECTED, min(EXPECTED))])
        with self.assertRaises(ValueError):
            installed.picker_steps(EXPECTED, "81.35")

    def test_included_launcher_and_standalone_instructions_share_the_reviewed_archive(self):
        readme = (HERE / 'README.md').read_text(encoding='utf-8')
        supply = (HERE / 'SUPPLY.md').read_text(encoding='utf-8')
        current = self.catalog()['releases'][max(EXPECTED)]
        for doc in (readme, supply):
            self.assertIn('Windows QA26', doc)
            self.assertIn('Windows QA27', doc)
            self.assertIn('Windows QA31', doc)
            self.assertIn('Windows QA32', doc)
            self.assertIn('Windows QA33', doc)
            self.assertIn('Windows QA34', doc)
            self.assertIn('Windows QA35', doc)
            self.assertIn('Windows QA37 至 QA39 配套 VM-QA23', doc)
            self.assertIn('Windows QA40 配套 VM-QA24', doc)
            self.assertIn('Windows QA41 配套 VM-QA25', doc)
            self.assertIn('Windows QA42', doc)
            self.assertIn('Windows QA43', doc)
            self.assertIn('Windows QA44 配套 VM-QA26', doc)
            self.assertIn('Windows QA45', doc)
            self.assertIn('Windows QA46 配套 VM-QA27', doc)
            self.assertIn('Windows QA47 配套 VM-QA28', doc)
            self.assertIn('Windows QA48 配套 VM-QA29', doc)
            self.assertIn('Windows QA49', doc)
            self.assertIn(current['debianInstaller']['name'], doc)
            self.assertIn(current['debianInstaller']['sha256'], doc)
            self.assertIn('仅核对安装包…', doc)
            self.assertIn('打开 Tor / Nym 独立窗口…', doc)
            self.assertIn('Ctrl+Shift+P', doc)
            self.assertIn(current['archive'], doc)
            self.assertIn(current['archiveSHA256'], doc)
        for rid in kit.MACHINE:
            self.assertIn(f'YNX-Browser-VM-{kit.VERSION}-{rid}.zip', readme)
            self.assertIn(self.catalog()['winget']['packages'][rid][0]['name'], supply)
        self.assertIn(kit.SUPPLY_SHA, supply)
        for option in ('--expect-guest ', '--expect-release '):
            self.assertIn(option + current['version'], supply)

    def test_all_versions_keep_one_profile_lock_and_unresolved_session_marker(self):
        code = (HERE / 'Program.cs').read_text(encoding='utf-8')
        self.assertIn('var root = Storage.Folder(Setup.LocalData, "YNXBrowserVM");', code)
        self.assertIn('using var gate = Storage.Lock(root);', code)
        self.assertIn('string profiles = Path.Combine(root, "Profiles-v1.qcow2");', code)
        storage = (HERE / 'Storage.cs').read_text(encoding='utf-8')
        self.assertIn('string path = Path.Combine(root, "Session.lock");', storage)
        self.assertIn('FileAccess.ReadWrite, FileShare.None', storage)
        self.assertIn('string Marker => Path.Combine(Root, "Active.json");', storage)
        self.assertIn('Always hold Session.lock.', storage)
        self.assertIn('Path.Combine(root, "Active.json")', storage)

    def test_qa29_versions_architectures_and_python_syntax(self):
        project = ElementTree.parse(HERE / 'YNXBrowser.VM.csproj')
        self.assertEqual(kit.VERSION, '0.4.3-windows-vm-qa30')
        self.assertEqual(project.findtext('./PropertyGroup/Version'), kit.VERSION)
        for leaf in ['Program.cs', 'Setup.cs', 'NativeSetupDialogs.cs', 'tests/installed.py']:
            code = (HERE / leaf).read_text(encoding='utf-8')
            self.assertIn('Windows QA30', code)
            self.assertNotIn('Windows QA29', code)
            self.assertNotIn('Windows QA28', code)
            self.assertNotIn('Windows QA27', code)
            self.assertNotIn('Windows QA26', code)
            self.assertNotIn('Windows QA25', code)
            self.assertNotIn('Windows QA24', code)
            self.assertNotIn('Windows QA23', code)
            self.assertNotIn('Windows QA22', code)
            self.assertNotIn('Windows QA21', code)
            self.assertNotIn('Windows QA20', code)
            self.assertNotIn('Windows QA19', code)
            self.assertNotIn('Windows QA18', code)
            self.assertNotIn('Windows QA17', code)
            self.assertNotIn('Windows QA16', code)
            self.assertNotIn('Windows QA15', code)
            self.assertNotIn('Windows QA14', code)
            self.assertNotIn('Windows QA13', code)
            self.assertNotIn('Windows QA12', code)
            self.assertNotIn('Windows QA11', code)
        self.assertEqual(kit.MACHINE, {'win-x64': 0x8664, 'win-arm64': 0xAA64})
        ns = {'a': 'urn:schemas-microsoft-com:asm.v1'}
        manifest = ElementTree.parse(HERE / 'vm.manifest')
        self.assertEqual(manifest.find('a:assemblyIdentity', ns).get('version'), '0.4.3.28')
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
        print('Real reviewed twenty-one-release catalog is missing or inconsistent: ' + str(error), file=sys.stderr)
        return 2
    print('Real pinned twenty-one-release catalog codec matched. No payload bytes or Windows execution tested.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
