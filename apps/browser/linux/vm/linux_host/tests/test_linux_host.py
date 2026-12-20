"""Offline tests: real owner-scoped filesystem and UNIX QMP, no VM or Internet."""
import contextlib
import hashlib
import importlib.util
import json
import io
import os
from pathlib import Path
import socket
import select
import stat
import subprocess
import struct
import sys
import tempfile
import threading
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parents[1]
TEST_ROOT = HERE / 'tests' / '.runtime'
TEST_ROOT.mkdir(mode=0o700, exist_ok=True)
sys.path.insert(0, str(HERE))
import common
import host_pulse
import launcher

spec = importlib.util.spec_from_file_location('frozen_guest_host_link', HERE / 'tests/fixtures/host_link.py')
guest = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guest)


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=TEST_ROOT)
        self.root = Path(self.temporary.name).resolve()
        self.package = self.root / 'package'
        self.package.mkdir(mode=0o700)
        self.state = self.root / 'state'
        self.image = self.root / 'image.input'
        self.template = self.root / 'empty.input'
        self.image.write_bytes(b'controlled non-qcow fixture\0image')
        self.template.write_bytes(b'controlled non-qcow fixture\0empty')
        self.make_package('81.10.1.1')
        # The installation state machine is real. Disk format inspection is not a VM test.
        self.inspector = mock.patch.object(launcher, 'check_qcow', return_value={'format': 'qcow2'})
        self.inspector.start()
        self.addCleanup(self.inspector.stop)
        self.addCleanup(self.temporary.cleanup)

    def make_package(self, version):
        pins = {}
        for name in common.FILES:
            (self.package / name).write_bytes((HERE / name).read_bytes())
            pins[name] = common.digest(self.package / name)
        common.atomic_json(self.package / 'release.json', {
            'schema': 'ynx-linux-host-v1', 'version': version, 'profileSchema': 1,
            'guestArchitecture': 'aarch64', 'files': pins,
            'imageSHA256': common.digest(self.image), 'templateSHA256': common.digest(self.template)})

    def install(self):
        return launcher.install(self.package, self.image, self.template, self.state, Path('/unused/qemu-img'))

    def test_install_and_upgrade_preserve_profile_and_old_image(self):
        self.install()
        profile = self.state / 'Profiles-v1.qcow2'
        profile.write_bytes(b'actual owner data remains, not a blank template')
        profile.chmod(0o600)
        before = profile.read_bytes()
        self.make_package('81.11.1.1')
        self.install()
        self.assertEqual(profile.read_bytes(), before)
        self.assertTrue((self.state / 'releases/81.10.1.1/Browser.qcow2').is_file())
        self.assertEqual(common.read_json(self.state / 'selection.json')['previous'], '81.10.1.1')
        result = launcher.rollback(self.state)
        self.assertEqual(result['selected'], '81.10.1.1')
        self.assertEqual(profile.read_bytes(), before)
        self.assertFalse(result['profileRolledBack'])

    def test_same_version_cannot_overwrite(self):
        self.install()
        selection = (self.state / 'selection.json').read_bytes()
        with self.assertRaises(ValueError):
            self.install()
        self.assertEqual((self.state / 'selection.json').read_bytes(), selection)

    def test_tampered_tool_or_image_never_selects(self):
        (self.package / 'host_pulse.py').write_text('tampered')
        with self.assertRaises(ValueError):
            self.install()
        self.assertFalse((self.state / 'selection.json').exists())
        self.make_package('81.10.1.1')
        self.image.write_bytes(b'changed input')
        with self.assertRaises(ValueError):
            self.install()
        self.assertFalse((self.state / 'selection.json').exists())

    def test_interrupted_upgrade_keeps_old_selection_and_profiles(self):
        self.install()
        profile = self.state / 'Profiles-v1.qcow2'
        profile.write_bytes(b'user data')
        profile.chmod(0o600)
        previous = (self.state / 'selection.json').read_bytes()
        self.make_package('81.11.1.1')
        actual_copy = launcher.copy_verified
        def interrupted(source, target, expected, mode=0o444):
            if Path(target).name == 'Browser.qcow2':
                raise OSError('controlled interrupted copy')
            return actual_copy(source, target, expected, mode)
        with mock.patch.object(launcher, 'copy_verified', side_effect=interrupted):
            with self.assertRaises(OSError):
                self.install()
        self.assertEqual((self.state / 'selection.json').read_bytes(), previous)
        self.assertEqual(profile.read_bytes(), b'user data')
        self.assertFalse((self.state / 'releases/81.11.1.1').exists())

    def interrupted_first_install(self):
        original = launcher.atomic_json
        def fail_selection(path, value):
            if Path(path) == self.state / 'selection.json':
                raise OSError('controlled first selection interruption')
            return original(path, value)
        with mock.patch.object(launcher, 'atomic_json', side_effect=fail_selection):
            with self.assertRaisesRegex(OSError, 'first selection interruption'):
                self.install()
        release = self.state / 'releases/81.10.1.1'
        self.assertTrue((release / 'Browser.qcow2').is_file())
        self.assertFalse((self.state / 'selection.json').exists())
        return release

    def test_first_install_selection_interruption_can_resume_without_recopy_or_profile_change(self):
        release = self.interrupted_first_install()
        profile = self.state / 'Profiles-v1.qcow2'
        profile.write_bytes(b'owned restored profile must remain')
        profile.chmod(0o600)
        partial = self.state / '.selection.json-interrupted'
        partial.write_bytes(b'UNKNOWN-PARTIAL-MUST-STAY')
        before = {path.name: (path.stat().st_ino, common.digest(path)) for path in release.iterdir()}
        with mock.patch.object(launcher, 'copy_verified', side_effect=AssertionError('must not recopy')):
            result = self.install()
        self.assertTrue(result['resumed'])
        self.assertEqual(before, {path.name: (path.stat().st_ino, common.digest(path))
                                  for path in release.iterdir()})
        self.assertEqual(profile.read_bytes(), b'owned restored profile must remain')
        self.assertEqual(partial.read_bytes(), b'UNKNOWN-PARTIAL-MUST-STAY')
        selected, record = launcher.release_at(self.state)
        self.assertEqual(selected, release)
        self.assertEqual(record['version'], '81.10.1.1')
        self.assertEqual(common.read_json(self.state / 'selection.json')['previous'], None)

    def test_resume_requires_independently_matching_complete_release(self):
        release = self.interrupted_first_install()
        for name in ('launcher.py', 'release.json', 'Browser.qcow2', 'EmptyProfiles.qcow2'):
            with self.subTest(name=name):
                path = release / name
                before = path.read_bytes()
                path.chmod(0o600)
                path.write_bytes(b'unknown incomplete or tampered input')
                with self.assertRaises((ValueError, KeyError)):
                    self.install()
                self.assertFalse((self.state / 'selection.json').exists())
                self.assertEqual(path.read_bytes(), b'unknown incomplete or tampered input')
                path.write_bytes(before)
                path.chmod(0o444)

    def test_resume_rechecks_installed_disk_format_before_selection(self):
        release = self.interrupted_first_install()
        def inspect(path, *args):
            if Path(path) == release / 'Browser.qcow2':
                raise ValueError('controlled invalid installed qcow2')
        with mock.patch.object(launcher, 'check_qcow', side_effect=inspect) as checked:
            with self.assertRaisesRegex(ValueError, 'installed qcow2'):
                self.install()
        self.assertFalse((self.state / 'selection.json').exists())
        self.assertIn(mock.call(release / 'Browser.qcow2', Path('/unused/qemu-img')), checked.call_args_list)

    def test_resume_preserves_unknown_selection_and_never_replaces_selected_version(self):
        release = self.interrupted_first_install()
        selection = self.state / 'selection.json'
        selection.write_bytes(b'UNKNOWN-SELECTION-MUST-STAY')
        selection.chmod(0o600)
        with self.assertRaises(ValueError):
            self.install()
        self.assertEqual(selection.read_bytes(), b'UNKNOWN-SELECTION-MUST-STAY')
        selection.unlink()
        selection.symlink_to('missing-unknown-selection')
        with self.assertRaises(ValueError):
            self.install()
        self.assertTrue(selection.is_symlink())
        self.assertTrue((release / 'Browser.qcow2').is_file())

    def test_resume_preserves_selection_appearing_during_independent_validation(self):
        release = self.interrupted_first_install()
        selection = self.state / 'selection.json'
        def inspect(path, *args):
            if Path(path) == release / 'Browser.qcow2':
                selection.write_bytes(b'NEW-UNKNOWN-SELECTION-MUST-STAY')
                selection.chmod(0o600)
        with mock.patch.object(launcher, 'check_qcow', side_effect=inspect):
            with self.assertRaises(ValueError):
                self.install()
        self.assertEqual(selection.read_bytes(), b'NEW-UNKNOWN-SELECTION-MUST-STAY')

    def test_resume_rejects_symbolic_or_open_release_directory_without_repair(self):
        release = self.interrupted_first_install()
        saved = release.with_name('retained-original')
        release.rename(saved)
        release.symlink_to(saved.name, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.install()
        self.assertTrue(release.is_symlink())
        self.assertTrue((saved / 'Browser.qcow2').is_file())
        release.unlink()
        saved.rename(release)
        release.chmod(0o755)
        with self.assertRaises(ValueError):
            self.install()
        self.assertEqual(stat.S_IMODE(release.stat().st_mode), 0o755)
        self.assertFalse((self.state / 'selection.json').exists())

    def test_busy_profile_rejects_install_rollback_and_backup(self):
        self.install()
        with common.gate(self.state):
            self.make_package('81.11.1.1')
            with self.assertRaises(RuntimeError):
                self.install()
            with self.assertRaises(RuntimeError):
                launcher.rollback(self.state)
            with self.assertRaises(RuntimeError):
                launcher.backup(self.state, self.root / 'backup')

    def test_private_profile_backup_is_exact_and_no_overwrite(self):
        self.install()
        profile = self.state / 'Profiles-v1.qcow2'
        profile.write_bytes(b'profile fixture without user content')
        profile.chmod(0o600)
        destination = self.root / 'backup'
        result = launcher.backup(self.state, destination)
        self.assertEqual(common.digest(destination), result['sha256'])
        self.assertEqual(profile.read_bytes(), destination.read_bytes())
        self.assertEqual(stat.S_IMODE(destination.stat().st_mode), 0o600)
        with self.assertRaises(FileExistsError):
            launcher.backup(self.state, destination)
        self.assertEqual(profile.read_bytes(), destination.read_bytes())

    def test_symlinks_hardlinks_and_open_permissions_are_rejected(self):
        link = self.root / 'symbolic'
        link.symlink_to(self.image)
        with self.assertRaises(ValueError):
            common.digest(link)
        hard = self.root / 'hard'
        os.link(self.image, hard)
        with self.assertRaises(ValueError):
            common.digest(hard)
        directory = self.root / 'public'
        directory.mkdir(mode=0o755)
        # A restrictive packaging umask can otherwise silently create 0700.
        directory.chmod(0o755)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
        with self.assertRaises(ValueError):
            common.private_dir(directory)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)

    def test_copy_mismatch_preserves_source_and_removes_only_owned_partial(self):
        before = self.image.read_bytes()
        destination = self.root / 'output'
        with self.assertRaises(ValueError):
            common.copy_verified(self.image, destination, '0' * 64)
        self.assertFalse(destination.exists())
        self.assertEqual(self.image.read_bytes(), before)

    def test_bad_release_schema_preserves_original(self):
        record = common.read_json(self.package / 'release.json')
        record['profileSchema'] = 2
        common.atomic_json(self.package / 'release.json', record)
        with self.assertRaises(ValueError):
            self.install()
        self.assertFalse((self.state / 'selection.json').exists())


    def test_owned_child_retains_profile_gate_after_launcher_descriptor_closes(self):
        self.install()
        child = None
        try:
            with common.gate(self.state) as descriptor:
                child = subprocess.Popen(
                    [sys.executable, '-c', "import sys; print('ready',flush=True); sys.stdin.buffer.read(1)"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    pass_fds=(descriptor,))
                self.assertTrue(select.select([child.stdout], [], [], 5)[0], 'owned fixture startup timeout')
                self.assertEqual(child.stdout.readline().strip(), b'ready')
            with self.assertRaises(RuntimeError):
                with common.gate(self.state):
                    pass
            child.communicate(b'x', timeout=3)
            self.assertEqual(child.returncode, 0)
            with common.gate(self.state):
                pass
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                child.communicate(timeout=3)

    def test_real_owned_process_launch_transaction_without_qemu_or_gui(self):
        self.install()
        fake_img = self.root / 'fake-qemu-img'
        fake_vm = self.root / 'fake-qemu'
        fake_img.write_text('#!' + sys.executable + '\nimport os,sys\n'
                            "fd=os.open(sys.argv[-1],os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)\n"
                            "os.write(fd,b'owned overlay fixture');os.close(fd)\n")
        fake_vm.write_text('#!' + sys.executable + '\nimport time\ntime.sleep(.08)\n')
        fake_img.chmod(0o700)
        fake_vm.chmod(0o700)
        code = self.root / 'code.fd'
        variables = self.root / 'vars.fd'
        code.write_bytes(b'controlled firmware fixture')
        variables.write_bytes(b'controlled vars fixture')
        runtime = self.root / 'runtime'
        runtime.mkdir(mode=0o700)
        pulses = []
        class OwnPulse:
            def __init__(self, base):
                self.base = base
                self.closed = False
                self.ticks = 0
                pulses.append(self)
            def tick(self):
                self.ticks += 1
            def close(self):
                self.closed = True
        # This owned fake process creates no UNIX socket. Only its macOS external QA path
        # bypasses the length gate; the real gate has a separate strict regression.
        with mock.patch.object(launcher, 'HostPulse', OwnPulse), \
                mock.patch.object(launcher, 'memory_available', return_value=4 * 1024**3), \
                mock.patch.object(launcher, 'acceleration', return_value=('kvm', 'host')), \
                mock.patch.dict(os.environ, {'XDG_RUNTIME_DIR': str(runtime)}), \
                mock.patch.object(launcher, 'control_path', side_effect=lambda path: path / 'control.sock'), \
                contextlib.redirect_stdout(io.StringIO()):
            result = launcher.launch(self.state, fake_vm, fake_img, code, variables, False)
        self.assertEqual(result['exitCode'], 0)
        self.assertFalse(result['forced'])
        self.assertTrue(pulses[0].closed)
        # A fast-exiting owned child can finish before the first scheduled pulse.
        # Closing the pulse and reaping the exact child are the transaction guarantees.
        self.assertFalse((self.state / 'active.json').exists())
        self.assertEqual((self.state / 'Profiles-v1.qcow2').read_bytes(), self.template.read_bytes())
        self.assertTrue((Path(result['session']) / 'qemu-stderr.log').is_file())
        self.assertEqual(common.read_json(self.state / 'last-session.json')['exitCode'], 0)
        with common.gate(self.state):
            pass

    def test_stop_uses_exact_active_runtime_and_never_profile_session_path(self):
        self.install()
        session = self.state / 'sessions/Session-owned'
        session.mkdir(mode=0o700, parents=True)
        runtime = self.root / ('ynx-vm-' + str(os.getuid())) / 'run-owned'
        runtime.mkdir(mode=0o700, parents=True)
        common.atomic_json(self.state / 'active.json', {
            'pid': 123, 'session': session.name, 'runtime': str(runtime)})
        with mock.patch.object(launcher, 'qmp_powerdown', return_value={'shutdownRequested': True}) as request:
            launcher.stop(self.state)
        request.assert_called_once_with(runtime / 'control.sock', 123)


class HostPulseTests(unittest.TestCase):
    def test_exact_guest_contract_live_samples_and_generation(self):
        pulse = host_pulse.PulseState()
        consumer = guest.LinkState()
        first = pulse.frame(100, 100, True)
        second = pulse.frame(100.4, 100.4, True)
        self.assertIsNone(consumer.ingest(first.rstrip(b'\n'), 0))
        token = consumer.ingest(second.rstrip(b'\n'), .4)
        self.assertIsNotNone(token)
        changed = pulse.frame(100.8, 100.8, True, changed=True)
        self.assertIsNone(consumer.ingest(changed.rstrip(b'\n'), .8))
        self.assertIsNotNone(consumer.ingest(pulse.frame(101.2, 101.2, True).rstrip(b'\n'), 1.2))
        self.assertNotEqual(consumer.key, token)

    def test_suspend_and_long_gap_do_not_keep_prior_key(self):
        for resume_boot, resume_mono in ((150, 100.8), (103.2, 103.2)):
            pulse = host_pulse.PulseState()
            consumer = guest.LinkState()
            consumer.ingest(pulse.frame(100, 100, True).rstrip(b'\n'), 0)
            old = consumer.ingest(pulse.frame(100.4, 100.4, True).rstrip(b'\n'), .4)
            self.assertIsNotNone(old)
            frame = pulse.frame(resume_boot, resume_mono, True)
            self.assertIsNone(consumer.ingest(frame.rstrip(b'\n'), 50))
            self.assertEqual(pulse.generation, 2)

    def test_offline_unknown_and_recovery_require_fresh_samples(self):
        pulse = host_pulse.PulseState()
        consumer = guest.LinkState()
        consumer.ingest(pulse.frame(100, 100, True).rstrip(b'\n'), 0)
        consumer.ingest(pulse.frame(100.4, 100.4, True).rstrip(b'\n'), .4)
        self.assertIsNotNone(consumer.key)
        self.assertIsNone(consumer.ingest(pulse.frame(100.8, 100.8, False).rstrip(b'\n'), .8))
        self.assertIsNone(consumer.ingest(pulse.frame(101.2, 101.2, True).rstrip(b'\n'), 1.2))
        self.assertIsNotNone(consumer.ingest(pulse.frame(101.6, 101.6, True).rstrip(b'\n'), 1.6))

    def test_real_guest_state_file_expires_and_offline_unlinks_it(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as temporary:
            path = Path(temporary) / 'state'
            token = 'ab' * 16
            guest.publish(path, token, 100)
            self.assertEqual(guest.snapshot(path, now=101.999), token.encode())
            self.assertIsNone(guest.snapshot(path, now=102))
            guest.publish(path, None, 102)
            self.assertFalse(path.exists())
            self.assertIsNone(guest.snapshot(path, now=102.1))

    def test_queued_old_frames_cannot_restore_after_sleep(self):
        pulse = host_pulse.PulseState()
        consumer = guest.LinkState()
        first = pulse.frame(10, 10, True)
        second = pulse.frame(10.4, 10.4, True)
        self.assertIsNone(consumer.ingest(first.rstrip(b'\n'), 100))
        self.assertIsNone(consumer.ingest(second.rstrip(b'\n'), 100))
        self.assertIsNone(consumer.key)

    def test_frames_never_include_path_address_or_interface_data(self):
        data = host_pulse.PulseState().frame(1234.5, 1234.5, True)
        self.assertRegex(data, rb'^YNX1 [0-9]+ [0-9]+ [0-9]+ [01]\n$')
        self.assertLessEqual(len(data), 96)

    def test_interface_flags_reads_linux_ifreq_direction_only(self):
        request = struct.pack('=16s24x', b'eth-test')
        reply = struct.pack('=16sH22x', b'eth-test', 0x1043)
        with mock.patch.object(host_pulse.socket, 'socket') as socket_factory, \
                mock.patch.object(host_pulse.fcntl, 'ioctl', return_value=reply) as call:
            sock = socket_factory.return_value.__enter__.return_value
            sock.fileno.return_value = 7
            self.assertEqual(host_pulse._interface_flags('eth-test'), 0x1043)
            call.assert_called_once_with(7, 0x8913, request)
            self.assertEqual(sock.method_calls, [mock.call.fileno()])
            for bad in ('', 'a' * 16, 'eth:0', 'eth\0', 'a/b'):
                with self.assertRaises(ValueError):
                    host_pulse._interface_flags(bad)
            for bad in (reply[:16], b'x' + reply[1:]):
                call.return_value = bad
                with self.assertRaises(ValueError):
                    host_pulse._interface_flags('eth-test')

    @mock.patch.object(host_pulse, '_interface_flags', return_value=0x1043)
    def test_route_online_is_local_only_and_rejects_unknown(self, lookup):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as temporary:
            root = Path(temporary)
            proc = root / 'proc'
            network = root / 'net'
            proc.mkdir()
            (network / 'eth-test').mkdir(parents=True)
            (proc / 'route').write_text('Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\n'
                                      'eth-test 00000000 01020304 0003 0 0 100 00000000 0 0 0\n')
            (proc / 'ipv6_route').write_text('')
            (network / 'eth-test/flags').write_text('0x1003')
            (network / 'eth-test/operstate').write_text('up')
            self.assertTrue(host_pulse.route_online(proc, network))
            lookup.assert_called_once_with('eth-test')
            for down in (0, 0x1003, 0x1042):
                lookup.return_value = down
                self.assertFalse(host_pulse.route_online(proc, network))
            lookup.return_value = 0x1043
            lookup.side_effect = OSError('Device removed')
            with self.assertRaises(OSError):
                host_pulse.route_online(proc, network)
            lookup.side_effect = None
            table = (proc / 'route').read_text()
            (proc / 'route').write_text(table.replace('100 00000000', '100 00000080'))
            self.assertFalse(host_pulse.route_online(proc, network))
            (proc / 'ipv6_route').write_text('0'*32 + ' 00 ' + '0'*32 + ' 00 ' + '0'*32
                                             + ' 00000003 00000000 00000000 00000001 eth-test\n')
            self.assertTrue(host_pulse.route_online(proc, network))
            (network / 'eth-test/operstate').write_text('down')
            self.assertFalse(host_pulse.route_online(proc, network))
            (proc / 'route').write_text('unknown')
            with self.assertRaises(ValueError):
                host_pulse.route_online(proc, network)

    def test_netlink_error_is_offline_not_cached_success(self):
        pulse = host_pulse.HostPulse.__new__(host_pulse.HostPulse)
        pulse.netlink = mock.Mock()
        original = pulse.netlink
        original.recvmsg.return_value = (struct.pack('IHHII', 16, 2, 0, 0, 0), [], 0, (0, 0))
        with mock.patch.object(host_pulse.select, 'select', return_value=([original], [], [])):
            self.assertEqual(pulse._changed(), (True, False))
        self.assertIsNone(pulse.netlink)
        original.close.assert_called_once()

    def test_missing_netlink_does_not_grant_online(self):
        pulse = host_pulse.HostPulse.__new__(host_pulse.HostPulse)
        pulse.netlink = None
        with mock.patch.object(pulse, '_subscribe'):
            self.assertEqual(pulse._changed(), (True, False))


class CommandTests(unittest.TestCase):
    def test_missing_selection_has_an_install_action(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as directory:
            with self.assertRaisesRegex(ValueError, 'ynx-browser install'):
                launcher.release_at(Path(directory))

    def test_overlong_real_runtime_path_is_rejected(self):
        with self.assertRaises(ValueError):
            launcher.control_path(Path('/' + 'a' * 120))

    def test_memory_unknown_and_threshold_are_not_invented(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as temporary:
            path = Path(temporary) / 'meminfo'
            path.write_text('MemAvailable: 4194304 kB\n')
            self.assertEqual(launcher.memory_available(path), 4 * 1024**3)
            path.write_text('MemAvailable: unknown kB\n')
            with self.assertRaises(ValueError):
                launcher.memory_available(path)

    def test_explicit_distro_firmware_alias_resolves_without_changing_it(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as temporary:
            actual = Path(temporary) / 'actual.fd'
            alias = Path(temporary) / 'AAVMF_CODE.fd'
            actual.write_bytes(b'controlled firmware contents')
            alias.symlink_to(actual.name)
            self.assertEqual(launcher.firmware_path(alias), actual.resolve())
            self.assertTrue(alias.is_symlink())
            self.assertEqual(actual.read_bytes(), b'controlled firmware contents')

    def test_arm_kvm_cannot_silently_fallback(self):
        with mock.patch.object(launcher.os, 'open', side_effect=PermissionError):
            with self.assertRaises(RuntimeError):
                launcher.acceleration('aarch64', False)
            self.assertEqual(launcher.acceleration('aarch64', True)[1], 'max')
        with self.assertRaises(RuntimeError):
            launcher.acceleration('x86_64', False)
        self.assertTrue(launcher.acceleration('x86_64', True)[0].startswith('tcg'))

    def test_device_contract_and_no_host_shares_or_fallback(self):
        argv = launcher.command('/usr/bin/qemu-system-aarch64', 'kvm', 'host',
                                '/code', '/vars', '/overlay', '/profile', '/pulse', '/control')
        text = ' '.join(argv)
        self.assertIn('virtio-blk-pci,drive=system,addr=0x07,bootindex=1', argv)
        self.assertEqual(text.count('bootindex='), 1)
        self.assertIn('serial=YNXPROFILES1', text)
        self.assertIn('org.ynx.browser.link', text)
        self.assertIn('netdev=usernet,addr=0x04', text)
        self.assertIn('virtio-net-pci,netdev=usernet,addr=0x04,romfile=', argv)
        self.assertIn('virtio-gpu-pci,xres=1440,yres=900', argv)
        self.assertIn('zoom-to-fit=off', argv[argv.index('-display') + 1].split(','))
        self.assertIn('window-close=off', text)
        self.assertIn('readonly=on,file=/code', text)
        for forbidden in ('hostfwd=', '-virtfs', '-fsdev', '-spice', '-vnc', '-gdb', '-enable-kvm', 'accel=kvm:tcg'):
            self.assertNotIn(forbidden, text)
        self.assertEqual(argv[argv.index('-accel') + 1], 'kvm')
        self.assertNotIn('file=/base', text)

    def test_launch_failure_is_a_cli_error_but_does_not_poison_status(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as directory:
            record = {'session': directory, 'exitCode': 1}
            problem = b'failed to find romfile "efi-virtio.rom"\n\x1b[1mUNTRUSTED'
            (Path(directory) / 'qemu-stderr.log').write_bytes(problem)
            err, out = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                with self.assertRaises(SystemExit) as failure:
                    launcher.report('run', record)
                self.assertEqual(failure.exception.code, 1)
                self.assertEqual(json.loads(out.getvalue()), record)
                self.assertIn('ipxe-qemu', err.getvalue())
                self.assertNotIn('UNTRUSTED', err.getvalue())
                launcher.report('status', {'lastSession': record})
                launcher.report('run', {'session': directory, 'exitCode': 0})
                with self.assertRaises(SystemExit):
                    launcher.report('run', {'session': directory, 'exitCode': -9})

    def test_drive_paths_escape_commas_not_shell(self):
        argv = launcher.command('/qemu', 'kvm', 'host', '/code,1', '/vars', '/overlay', '/profile', '/pulse', '/control')
        self.assertIn('if=pflash,format=raw,readonly=on,file=/code,,1', argv)

    def test_qmp_real_unix_socket_only_requests_orderly_shutdown(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix='ynx-qmp-') as temporary:
            # Relative pathname allows a real UNIX socket in the long, owned external QA directory.
            previous_directory = Path.cwd()
            os.chdir(temporary)
            self.addCleanup(os.chdir, previous_directory)
            path = Path('qmp')
            channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            channel.bind(str(path))
            channel.listen(1)
            channel.settimeout(3)
            received = []
            errors = []
            def serve():
                try:
                    with channel.accept()[0] as connection, connection.makefile('rwb', buffering=0) as stream:
                        stream.write(b'{"QMP":{"version":{},"capabilities":[]}}\r\n')
                        for _ in range(2):
                            item = json.loads(stream.readline())
                            received.append(item['execute'])
                            stream.write((json.dumps({'return': {}, 'id': item['id']}) + '\r\n').encode())
                except BaseException as error:
                    errors.append(str(error))
                finally:
                    channel.close()
            worker = threading.Thread(target=serve)
            worker.start()
            result = launcher.qmp_powerdown(path, os.getpid())
            worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(errors, [])
            self.assertEqual(received, ['qmp_capabilities', 'system_powerdown'])
            self.assertFalse(result['forced'])
            os.chdir(previous_directory)

    def test_qmp_rejects_regular_file_instead_of_signalling_any_pid(self):
        with tempfile.TemporaryDirectory(dir=TEST_ROOT) as temporary:
            path = Path(temporary) / 'not-socket'
            path.write_text('not a control channel')
            with self.assertRaises(ValueError):
                launcher.qmp_powerdown(path, 999999)

    def test_external_environment_does_not_inject_qemu_plugins_or_python(self):
        with mock.patch.dict(os.environ, {'LD_PRELOAD': '/evil', 'QEMU_AUDIO_DRV': 'evil', 'PYTHONPATH': '/evil'}):
            result = launcher.safe_environment(Path('/private'))
            self.assertNotIn('LD_PRELOAD', result)
            self.assertNotIn('QEMU_AUDIO_DRV', result)
            self.assertNotIn('PYTHONPATH', result)


if __name__ == '__main__':
    unittest.main()
