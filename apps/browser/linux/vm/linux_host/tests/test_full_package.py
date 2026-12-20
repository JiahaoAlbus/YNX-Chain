"""Small fake payloads only; real archives, shell entry and validator, no VM."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import common
import full_package
import offline

TEMP = HERE / 'tests/.runtime-full'
TEMP.mkdir(mode=0o700, exist_ok=True)


class OfflinePackageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=TEMP)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.tools = self.root / 'tools-input'
        self.tools.mkdir(mode=0o700)
        self.image = self.root / 'Browser.qcow2'
        self.template = self.root / 'EmptyProfiles.qcow2'
        self.image.write_bytes(b'NOT-A-REAL-VM; harmless pinned image fixture')
        self.template.write_bytes(b'NOT-A-REAL-PROFILE; empty template fixture')
        for name in common.FILES + full_package.SUPPORT:
            target = self.tools / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            target.write_bytes((HERE / name).read_bytes())
        self.metadata = {'schema': 'ynx-linux-host-v1', 'version': '81.12.1.1',
            'profileSchema': 1, 'guestArchitecture': 'aarch64', 'guest': 'fixture-only',
            'imageSHA256': common.digest(self.image), 'templateSHA256': common.digest(self.template),
            'files': {name: common.digest(self.tools / name) for name in common.FILES},
            'supportFiles': {name: common.digest(self.tools / name) for name in full_package.SUPPORT},
            'runtimeAcceptance': {'linuxArm64KVM': 'NOT TESTED', 'linuxX86_64TCG': 'NOT TESTED'}}
        self.metadata['externalFiles'] = {'Browser.qcow2': self.metadata['imageSHA256'],
                                         'EmptyProfiles.qcow2': self.metadata['templateSHA256']}
        common.atomic_json(self.tools / 'release.json', self.metadata)
        self.pin = common.digest(self.tools / 'release.json')
        self.output = self.root / 'output'

    def build(self, gzip=False):
        return full_package.prepare(self.tools, self.pin, self.image, self.template, self.output, gzip)

    def extract(self, receipt, name='解压 空格'):
        # data_filter deliberately discards directory modes. Match the documented
        # private extraction mask in this single-threaded test, never repair an
        # existing directory or change the invoking shell's mask.
        previous = os.umask(0o077)
        try:
            destination = self.root / name
            destination.mkdir(mode=0o700)
            with tarfile.open(self.output / receipt['archive']) as tar:
                members = tar.getmembers()
                self.assertTrue(all((item.isfile() or item.isdir()) and not Path(item.name).is_absolute()
                                    and '..' not in Path(item.name).parts for item in members))
                tar.extractall(destination, filter='data')
            return destination / 'YNX-Browser-Linux-Offline-81.12.1.1'
        finally:
            os.umask(previous)

    def test_full_tar_is_closed_exact_preserves_release_and_excludes_extra_data(self):
        (self.tools / 'PersonalProfiles.qcow2').write_bytes(b'NEVER-PACK-PERSONAL-DATA')
        receipt = self.build()
        root = self.extract(receipt)
        self.assertEqual(common.digest(self.output / receipt['archive']), receipt['archiveSHA256'])
        self.assertEqual((root / 'tools/release.json').read_bytes(), (self.tools / 'release.json').read_bytes())
        self.assertEqual((root / 'payload/Browser.qcow2').read_bytes(), self.image.read_bytes())
        self.assertEqual((root / 'payload/EmptyProfiles.qcow2').read_bytes(), self.template.read_bytes())
        manifest = offline.verify_bundle(root, payload=True)
        self.assertEqual(len(manifest['files']), 13)
        self.assertEqual(receipt['runtimeAcceptanceInheritedUnchanged'], self.metadata['runtimeAcceptance'])
        self.assertNotIn('PersonalProfiles.qcow2', str(list(root.rglob('*'))))
        self.assertEqual(self.image.read_bytes(), b'NOT-A-REAL-VM; harmless pinned image fixture')

    def test_private_extraction_handles_common_umasks_without_changing_caller(self):
        receipt = self.build()
        for mask in (0o000, 0o002, 0o022, 0o027, 0o077):
            with self.subTest(mask=oct(mask)):
                previous = os.umask(mask)
                try:
                    root = self.extract(receipt, '提取-' + oct(mask))
                    self.assertEqual(os.umask(mask), mask)
                    for relative in ('', 'tools', 'payload', 'tools/tests', 'tools/tests/fixtures'):
                        self.assertEqual((root / relative).stat().st_mode & 0o777, 0o700)
                    offline.verify_bundle(root, payload=True)
                finally:
                    os.umask(previous)

    def test_private_extraction_restores_mask_when_extraction_fails(self):
        receipt = self.build()
        previous = os.umask(0o002)
        try:
            with mock.patch.object(tarfile.TarFile, 'extractall', side_effect=OSError('controlled extraction failure')):
                with self.assertRaisesRegex(OSError, 'controlled extraction failure'):
                    self.extract(receipt)
            self.assertEqual(os.umask(0o002), 0o002)
        finally:
            os.umask(previous)

    def test_data_filter_under_open_mask_still_fails_strict_bundle_validation(self):
        receipt = self.build()
        destination = self.root / 'unsafe-extraction-fixture'
        destination.mkdir(mode=0o700)
        previous = os.umask(0o002)
        try:
            with tarfile.open(self.output / receipt['archive']) as tar:
                self.assertTrue(all(item.mode == 0o700 for item in tar.getmembers() if item.isdir()))
                tar.extractall(destination, filter='data')
        finally:
            os.umask(previous)
        root = destination / 'YNX-Browser-Linux-Offline-81.12.1.1'
        self.assertTrue(root.stat().st_mode & 0o020)
        with self.assertRaises(ValueError):
            offline.verify_bundle(root, payload=True)
        self.assertTrue(root.stat().st_mode & 0o020)  # No permission repair.

    def test_documented_shell_extraction_is_private_and_refuses_existing_destination(self):
        receipt = self.build()
        archive = self.output / receipt['archive']
        script = ('umask "$3"\n'
                  'original=$(umask)\n'
                  'mkdir -m 700 "$2" &&\n'
                  '(umask 077; tar --no-same-owner -xf "$1" -C "$2") &&\n'
                  'test "$(umask)" = "$original"\n')
        for mask in ('0000', '0002', '0022', '0027', '0077'):
            with self.subTest(mask=mask):
                destination = self.root / ('shell-private-' + mask)
                command = ['/bin/sh', '-ec', script, 'ynx-extract-test', str(archive), str(destination), mask]
                result = subprocess.run(command, capture_output=True, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                root = destination / 'YNX-Browser-Linux-Offline-81.12.1.1'
                self.assertEqual(root.stat().st_mode & 0o777, 0o700)
                verified = subprocess.run([str(root / 'ynx-browser'), 'verify'], capture_output=True, timeout=15)
                self.assertEqual(verified.returncode, 0, verified.stderr.decode())
                sentinel = destination / 'UNKNOWN-MUST-STAY'
                sentinel.write_bytes(b'unknown user-owned data')
                repeated = subprocess.run(command, capture_output=True, timeout=15)
                self.assertNotEqual(repeated.returncode, 0)
                self.assertEqual(sentinel.read_bytes(), b'unknown user-owned data')

    def test_optional_gzip_uses_only_fixture_bytes(self):
        receipt = self.build(gzip=True)
        self.assertTrue(receipt['archive'].endswith('.tar.gz'))
        offline.verify_bundle(self.extract(receipt), payload=True)

    def test_wrong_release_or_modified_tools_rejects_before_output(self):
        with self.assertRaises(ValueError):
            full_package.prepare(self.tools, '0' * 64, self.image, self.template, self.output)
        self.assertFalse(self.output.exists())
        (self.tools / 'launcher.py').write_text('tampered')
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_wrong_or_private_profile_payload_not_archived_even_as_partial(self):
        self.template.write_bytes(b'WRONG-PERSONAL-DATA')
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_existing_output_and_unexpected_permissions_are_preserved(self):
        self.output.mkdir()
        marker = self.output / 'keep'
        marker.write_text('original result')
        with self.assertRaises(FileExistsError):
            self.build()
        self.assertEqual(marker.read_text(), 'original result')
        other = self.root / 'public-parent'
        other.mkdir(mode=0o777)
        other.chmod(0o777)
        with self.assertRaises(ValueError):
            full_package.prepare(self.tools, self.pin, self.image, self.template, other / 'new')
        self.assertEqual(other.stat().st_mode & 0o777, 0o777)

    def test_symbolic_payload_and_path_traversal_contract_are_rejected(self):
        link = self.root / 'link'
        link.symlink_to(self.image)
        with self.assertRaises(ValueError):
            full_package.prepare(self.tools, self.pin, link, self.template, self.output)
        self.metadata['supportFiles']['../../private'] = '0' * 64
        common.atomic_json(self.tools / 'release.json', self.metadata)
        with self.assertRaises(ValueError):
            full_package.prepare(self.tools, common.digest(self.tools / 'release.json'),
                                 self.image, self.template, self.output)
        self.assertFalse(self.output.exists())

    def test_interrupted_build_keeps_partial_failure_and_no_final_archive(self):
        original = full_package.add_verified
        def interrupted(tar, source, name, expected, mode):
            if name.endswith('/payload/EmptyProfiles.qcow2'):
                raise OSError('controlled interruption')
            return original(tar, source, name, expected, mode)
        with mock.patch.object(full_package, 'add_verified', side_effect=interrupted):
            with self.assertRaises(OSError):
                self.build()
        self.assertTrue(common.read_json(self.output / 'FAILED.json')['partialRetained'])
        self.assertFalse(list(self.output.glob('*.tar')))
        self.assertTrue(list(self.output.glob('*.partial')))

    def test_failure_receipt_disk_error_never_masks_original_producer_failure(self):
        with mock.patch.object(full_package, 'add_verified', side_effect=OSError('first producer failure')), \
             mock.patch.object(full_package, 'atomic_json', side_effect=OSError('receipt volume full')):
            with self.assertRaisesRegex(OSError, 'first producer failure'):
                self.build()
        self.assertFalse(list(self.output.glob('*.tar')))
        self.assertTrue(list(self.output.glob('*.partial')))

    def test_streaming_rejects_changed_payload_after_preflight(self):
        add = full_package.add_verified
        def replace_before_read(tar, source, name, expected, mode):
            if source == self.image:
                source.write_bytes(b'changed after preflight')
            return add(tar, source, name, expected, mode)
        with mock.patch.object(full_package, 'add_verified', side_effect=replace_before_read):
            with self.assertRaises((ValueError, OSError)):
                self.build()
        self.assertFalse(list(self.output.glob('*.tar')))


    def test_streaming_rejects_same_bytes_with_changed_file_identity_time(self):
        original = full_package.HashedReader.read
        mutated = [False]
        def mutate(reader, length):
            data = original(reader, length)
            if not mutated[0] and os.path.samestat(os.fstat(reader.stream.fileno()), self.image.stat()):
                changed = self.image.stat()
                os.utime(self.image, ns=(changed.st_atime_ns, changed.st_mtime_ns + 2_000_000_000))
                mutated[0] = True
            return data
        with mock.patch.object(full_package.HashedReader, 'read', side_effect=None, autospec=True) as read:
            read.side_effect = mutate
            with self.assertRaises(ValueError):
                self.build()
        self.assertTrue(mutated[0])
        self.assertFalse(list(self.output.glob('*.tar')))

    def test_fifo_manifest_and_payload_fail_without_blocking_or_writing(self):
        root = self.extract(self.build())
        metadata = root / 'OFFLINE.json'
        metadata.unlink()
        os.mkfifo(metadata, 0o600)
        with self.assertRaises(ValueError):
            offline.verify_bundle(root, payload=True)
        with self.assertRaises(ValueError):
            offline.digest(metadata)

    def test_group_writable_bundle_directory_is_rejected_without_permission_repair(self):
        root = self.extract(self.build())
        root.chmod(0o777)
        with self.assertRaises(ValueError):
            offline.verify_bundle(root)
        self.assertEqual(root.stat().st_mode & 0o777, 0o777)

    def test_shell_verify_runs_from_unicode_space_path_and_no_vm_is_started(self):
        root = self.extract(self.build())
        result = subprocess.run([str(root / 'ynx-browser'), 'verify'], capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertIn('不表示虚拟机已启动', result.stdout.decode())
        help_result = subprocess.run([str(root / 'ynx-browser'), '--help'], capture_output=True, timeout=15)
        self.assertEqual(help_result.returncode, 0)
        self.assertIn(b'--root', help_result.stdout)

    def test_runtime_tamper_or_symlink_is_rejected(self):
        root = self.extract(self.build())
        tool = root / 'tools/launcher.py'
        tool.chmod(0o600)
        tool.write_text('tampered')
        with self.assertRaises(ValueError):
            offline.verify_bundle(root)
        tool.unlink()
        tool.symlink_to(self.tools / 'launcher.py')
        with self.assertRaises((OSError, ValueError)):
            offline.verify_bundle(root)


class EntryArgumentTests(unittest.TestCase):
    def args(self):
        return argparse.Namespace(root=None, qemu_img='qemu-img', action='start', qemu='qemu-system-aarch64',
                                  firmware_code=None, firmware_vars=None, allow_tcg=False)

    def test_no_tcg_fallback_is_added_without_explicit_choice(self):
        with mock.patch.object(offline, 'firmware', return_value=('/code', '/vars')):
            args = self.args()
            self.assertNotIn('--allow-tcg', offline.launcher_arguments(args, Path('/bundle')))
            args.allow_tcg = True
            self.assertIn('--allow-tcg', offline.launcher_arguments(args, Path('/bundle')))

    def test_install_and_stop_delegate_to_original_launcher_exact_files(self):
        args = self.args()
        args.action = 'install'
        values = offline.launcher_arguments(args, Path('/bundle'))
        self.assertEqual(values, ['--qemu-img', 'qemu-img', 'install', '--package', '/bundle/tools',
                        '--image', '/bundle/payload/Browser.qcow2', '--template', '/bundle/payload/EmptyProfiles.qcow2'])
        args.action = 'stop'
        self.assertEqual(offline.launcher_arguments(args, Path('/bundle')), ['--qemu-img', 'qemu-img', 'stop'])
        args.action = 'upgrade'
        self.assertIn('install', offline.launcher_arguments(args, Path('/bundle')))

    def test_missing_firmware_is_explicit_error_not_download_or_platform_change(self):
        with mock.patch.object(Path, 'is_file', return_value=False):
            with self.assertRaises(ValueError):
                offline.firmware(None, None)
        with self.assertRaises(ValueError):
            offline.firmware('/code', None)

    def test_menu_retains_explicit_execution_options(self):
        args = self.args()
        args.action = 'menu'
        with mock.patch.object(offline, 'firmware', return_value=('/code', '/vars')):
            command = offline.launcher_arguments(args, Path('/bundle'))
            self.assertEqual(command[2], 'menu')
            self.assertNotIn('--allow-tcg', command)
            args.allow_tcg = True
            self.assertEqual(offline.launcher_arguments(args, Path('/bundle')), command + ['--allow-tcg'])
        args.action = 'remove-menu'
        self.assertEqual(offline.launcher_arguments(args, Path('/bundle')), ['--qemu-img', 'qemu-img', 'remove-menu'])

    def test_exec_environment_drops_injection_not_display_configuration(self):
        with mock.patch.dict(os.environ, {'PYTHONPATH': '/untrusted', 'LD_PRELOAD': '/untrusted', 'DISPLAY': ':9'}):
            env = offline.clean_environment()
            self.assertNotIn('PYTHONPATH', env)
            self.assertNotIn('LD_PRELOAD', env)
            self.assertEqual(env['DISPLAY'], ':9')


if __name__ == '__main__':
    unittest.main()
