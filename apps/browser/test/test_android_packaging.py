import hashlib
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/package-android-native.py'
SOURCE = SCRIPT.parents[1] / 'android/app/src/main/AndroidManifest.xml'
spec = importlib.util.spec_from_file_location('android_packager', SCRIPT)
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)
A = packager.ANDROID


class AndroidPackagingBoundaries(unittest.TestCase):
    def test_debug_namespace_does_not_register_product_callback_or_rewrite_source(self):
        original = hashlib.sha256(SOURCE.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'qa.xml'
            result = packager.stage_manifest(SOURCE, output, True)
            self.assertEqual(result['applicationId'], 'com.ynxweb4.browser.qa')
            root = ET.parse(output).getroot()
            app = root.find('application')
            self.assertEqual(app.get(A + 'debuggable'), 'true')
            self.assertEqual(app.get(A + 'allowBackup'), 'false')
            self.assertTrue(all(activity.get(A + 'name').startswith('com.ynxweb4.browser.') for activity in app.findall('activity')))
            self.assertEqual(app.find('activity-alias').get(A + 'enabled'), 'false')
            self.assertFalse(any(item.get(A + 'scheme') == 'ynxbrowser' for item in root.iter('data')))
        self.assertEqual(hashlib.sha256(SOURCE.read_bytes()).hexdigest(), original)

    def test_pixel_qa_namespace_requires_debug_and_disables_callback(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'qa.xml'
            result = packager.stage_manifest(SOURCE, output, True, 'com.ynxweb4.browser.qa.pixel9')
            self.assertEqual(result['applicationId'], 'com.ynxweb4.browser.qa.pixel9')
            app = ET.parse(output).getroot().find('application')
            self.assertEqual(app.find('activity-alias').get(A + 'enabled'), 'false')
            for debug, package in [(False, 'com.ynxweb4.browser.qa.pixel9'), (True, 'com.ynxweb4.browser'), (True, 'other.package.qa')]:
                with self.assertRaises(ValueError):
                    packager.stage_manifest(SOURCE, output, debug, package)

    def test_testnet_preserves_original_exact_wallet_callback_and_nonexported_private_process(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'preview.xml'
            packager.stage_manifest(SOURCE, output, False)
            app = ET.parse(output).getroot().find('application')
            self.assertEqual(app.get(A + 'debuggable'), 'false')
            alias = app.find('activity-alias')
            self.assertEqual(alias.get(A + 'enabled'), 'true')
            data = alias.find('intent-filter/data')
            self.assertEqual((data.get(A + 'scheme'), data.get(A + 'host'), data.get(A + 'path')), ('ynxbrowser', 'com.ynxweb4.browser', '/auth/callback'))
            private = next(item for item in app.findall('activity') if item.get(A + 'name').endswith('PrivateActivity'))
            self.assertEqual(private.get(A + 'exported'), 'false')
            self.assertEqual(private.get(A + 'process'), ':private')

    def test_unresolved_manifest_variable_is_not_silently_packaged(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / 'source.xml'
            source.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:name="${unreviewed}"><activity android:name=".MainActivity"/></application></manifest>')
            output = Path(temp) / 'output.xml'
            with self.assertRaisesRegex(ValueError, 'Unresolved'):
                packager.stage_manifest(source, output, True)
            self.assertFalse(output.exists())

    def test_unsigned_mode_is_never_allowed_for_production_before_any_io(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            work = root / 'build'
            result = subprocess.run([sys.executable, str(SCRIPT), '--sdk', str(root / 'absent-sdk'),
                '--build-root', str(work), '--output-dir', str(root / 'out'), '--unsigned-qa'], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('--unsigned-qa requires --debug-qa', result.stderr)
            self.assertFalse(work.exists())
            self.assertFalse((root / 'out').exists())

    def test_existing_build_is_preserved_before_any_sdk_or_signing_operation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            work = root / 'build'
            work.mkdir()
            sentinel = work / 'first-failure.txt'
            sentinel.write_text('Preserve original unknown result')
            result = subprocess.run([sys.executable, str(SCRIPT), '--sdk', str(root / 'not-installed'), '--build-root', str(work), '--output-dir', str(root / 'out')], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('fresh absolute build directory', result.stderr)
            self.assertEqual(sentinel.read_text(), 'Preserve original unknown result')
            self.assertFalse((root / 'out').exists())


if __name__ == '__main__':
    unittest.main()
