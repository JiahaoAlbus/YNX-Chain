"""Publisher input checks. No VM execution or trust is inferred from a test disk."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import common
import package


class PublisherTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.image = self.root / 'image.qcow2'
        self.deb = self.root / 'ynx-browser-guest_0.4.3+linux81.21_arm64.deb'
        self.template = self.root / 'empty'
        self.record = self.root / 'image.json'
        self.out = self.root / 'output'
        for f in [self.image, self.deb, self.template]:
            f.write_bytes(b'unit test:' + f.name.encode())
        self.info = {'format': 'qcow2', 'virtual-size': 12 * 1024**3}
        self.emit()
        self.inputs = (common.digest(self.image), common.digest(self.deb))
        profile = mock.patch.object(package, 'PROFILE_SHA', common.digest(self.template))
        disk = mock.patch.object(package, 'check_qcow', return_value=self.info.copy())
        self.addCleanup(profile.stop)
        self.addCleanup(disk.stop)
        profile.start()
        self.check_disk = disk.start()

    def emit(self):
        self.record.write_text(json.dumps({'debSHA256': common.digest(self.deb),
                                          'imageSHA256': common.digest(self.image), 'info': self.info}))
        self.pin = common.digest(self.record)

    def build(self, version='81.21.1.1'):
        return package.from_sealed(self.root, self.deb, self.template, self.out, version, self.pin,
                                   *self.inputs, '/tools/qemu-img')

    def test_binds_exact_disk_deb_and_receipt_without_mac(self):
        receipt = self.build()
        self.assertEqual(self.check_disk.call_args_list,
                         [mock.call(self.image, '/tools/qemu-img'), mock.call(self.template, '/tools/qemu-img')])
        path = self.out / 'YNX-Browser-Linux-Host-81.21.1.1' / 'release.json'
        self.assertEqual(common.digest(path), receipt['releaseSHA256'])
        meta = common.read_json(path)
        self.assertEqual(meta['sourceRecordType'], 'ynx-sealed-image-v1')
        self.assertNotIn('originalMacLauncher', meta)
        self.assertEqual(meta['sourceBuildRecordSHA256'], self.pin)
        self.assertEqual((meta['imageSHA256'], meta['applicationDebSHA256']), self.inputs)
        self.assertEqual(meta['guest'], '81.21')

    def test_mismatch_never_emits_release(self):
        for f in (self.image, self.template, self.deb, self.record):
            with self.subTest(file=f.name):
                data = f.read_bytes()
                f.write_bytes(data + b'\n')
                with self.assertRaises(ValueError):
                    self.build()
                f.write_bytes(data)
                self.assertFalse(self.out.exists())
        for bad in ('81.2.1.1', '81.20.1.1', '81.21', '81.21.1.0', '../../81.21.1.1'):
            with self.subTest(version=bad), self.assertRaises(ValueError):
                self.build(bad)
        self.check_disk.assert_not_called()

    def test_damaged_or_external_image_even_with_new_receipt(self):
        for k, v in [('dirty-flag', True), ('encrypted', True), ('backing-filename', '/unrelated'),
                     ('format-specific', {'data': {'corrupt': True}}),
                     ('format-specific', {'data': {'data-file': '/other'}}), ('virtual-size', 4096)]:
            self.info[k] = v
            self.emit()
            with self.subTest(field=k), self.assertRaises(ValueError):
                self.build()
            self.info.pop(k)
        self.check_disk.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_qcow_failure_and_mismatched_capacity_propagate(self):
        self.check_disk.return_value = {'virtual-size': 1}
        with self.assertRaises(ValueError):
            self.build()
        self.check_disk.side_effect = OSError('operator needs to inspect qemu-img output')
        with self.assertRaises(OSError):
            self.build()
        self.assertFalse(self.out.exists())


if __name__ == '__main__':
    unittest.main()
