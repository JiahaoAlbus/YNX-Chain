#!/usr/bin/env python3
import contextlib
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location('pq_business_cgroup_v2', Path(__file__).with_name('pq-business-cgroup-v2.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Controls(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.parent = Path(self.temp.name)
        self.child = self.parent / 'group'
        self.child.mkdir(mode=0o700)
        self.write(self.parent, 'cgroup.controllers', 'cpu memory io\n')
        self.write(self.parent, 'cgroup.subtree_control', 'cpu memory\n')
        for name, data in {'cgroup.type': 'domain\n', 'memory.max': '4194304\n',
                           'cpu.max': '200000 100000\n', 'cgroup.procs': '121\n122\n',
                           'cgroup.events': 'populated 1\nfrozen 0\n', 'memory.current': '1000\n',
                           'memory.peak': '4000\n', 'cpu.stat': 'usage_usec 123\nuser_usec 23\n'}.items():
            self.write(self.child, name, data)
        self.parent_fd = os.open(self.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.child_fd = os.open(self.child, os.O_RDONLY | os.O_DIRECTORY)
        self.actual_mount = module._mount_evidence
        self.mount = mock.patch.object(module, '_mount_evidence', return_value=91)
        self.mount_mock = self.mount.start()
        self.fd_mount = mock.patch.object(module, '_fd_mount_id', return_value=91)
        self.fd_mount_mock = self.fd_mount.start()

    def tearDown(self):
        self.mount.stop()
        self.fd_mount.stop()
        os.close(self.child_fd); os.close(self.parent_fd)
        self.temp.cleanup()

    @staticmethod
    def write(root, name, value):
        (root / name).write_text(value, encoding='ascii')

    def observe(self, **changes):
        args = dict(expected_memory_max=4194304, expected_cpu_quota=200000,
                    expected_cpu_period=100000, expected_direct_pids={121, 122})
        args.update(changes)
        return module.observe(self.child_fd, self.parent_fd, **args)

    def test_valid_returns_cgroup_data_without_authority_or_rss_claim(self):
        result = self.observe()
        self.assertEqual(result['directPids'], [121, 122])
        self.assertEqual((result['cgroupMemoryCurrentBytes'], result['cgroupMemoryPeakBytes']), (1000, 4000))
        self.assertEqual(result['cgroupCpuUsageUsec'], 123)
        self.assertEqual(result['cgroupCpuStat'], {'usage_usec': 123, 'user_usec': 23})
        self.assertEqual(result['perProcessRSSBytes'], 'NOT_SUPPLIED')
        self.assertEqual(result['exclusiveOwnership'], 'NOT_SUPPLIED')
        self.assertEqual(result['cgroupDomainAdmission'], 'NOT_SUPPLIED')
        self.assertEqual(result['hardEnforcementQualification'], 'NOT_SUPPLIED')
        self.assertEqual(result['fdAcquisitionInterruption'], 'UNKNOWN')
        self.assertFalse(result['executionAuthorized'])
        with self.assertRaisesRegex(module.CgroupDataError, 'NOT_SUPPLIED'):
            module.require_domain_admission()

    def test_missing_controller_or_disabled_subtree_refused(self):
        for leaf, content in (('cgroup.controllers', 'memory\n'), ('cgroup.subtree_control', 'cpu\n')):
            with self.subTest(leaf=leaf):
                original = (self.parent / leaf).read_text()
                self.write(self.parent, leaf, content)
                with self.assertRaises(module.CgroupDataError): self.observe()
                self.write(self.parent, leaf, original)

    def test_unlimited_or_mismatched_limits_refused(self):
        for leaf, content in (('memory.max', 'max\n'), ('cpu.max', 'max 100000\n'),
                              ('cpu.max', '200001 100000\n')):
            with self.subTest(leaf=leaf, content=content):
                original = (self.child / leaf).read_text()
                self.write(self.child, leaf, content)
                with self.assertRaises(module.CgroupDataError): self.observe()
                self.write(self.child, leaf, original)

    def test_non_domain_and_unexpected_members_refused(self):
        self.write(self.child, 'cgroup.type', 'threaded\n')
        with self.assertRaises(module.CgroupDataError): self.observe()
        self.write(self.child, 'cgroup.type', 'domain\n')
        with self.assertRaises(module.CgroupDataError): self.observe(expected_direct_pids={121})
        self.write(self.child, 'cgroup.procs', '121\n121\n')
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_missing_peak_and_duplicate_stats_refused(self):
        (self.child / 'memory.peak').unlink()
        with self.assertRaises(FileNotFoundError): self.observe()
        self.write(self.child, 'memory.peak', '4000\n')
        self.write(self.child, 'cpu.stat', 'usage_usec 1\nusage_usec 2\n')
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_inconsistent_populated_snapshot_refused(self):
        self.write(self.child, 'cgroup.events', 'populated 0\n')
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_mountinfo_unique_original_id_and_filesystem(self):
        valid = b'91 8 0:28 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n'
        module._mountinfo_check(valid, 91)
        for value in (valid + valid, valid.replace(b'cgroup2', b'tmpfs'), valid.replace(b'91 ', b'92 ', 1)):
            with self.subTest(value=value), self.assertRaises(module.CgroupDataError):
                module._mountinfo_check(value, 91)

    def test_symlink_and_oversized_input_refused(self):
        (self.child / 'memory.peak').unlink()
        (self.child / 'memory.peak').symlink_to('memory.current')
        with self.assertRaises(OSError): self.observe()
        (self.child / 'memory.peak').unlink()
        self.write(self.child, 'memory.peak', '1' * 65537)
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_configuration_change_during_read_refused(self):
        original = module._read_at
        def mutate(fd, name, mount_id, limit=65536):
            result = original(fd, name, mount_id, limit)
            if name == 'memory.peak': self.write(self.child, 'memory.max', '4194305\n')
            return result
        with mock.patch.object(module, '_read_at', side_effect=mutate):
            with self.assertRaises(module.CgroupDataError): self.observe()

    def test_mount_change_and_bad_parent_refused(self):
        self.mount_mock.side_effect = [91, 92]
        with self.assertRaises(module.CgroupDataError): self.observe()
        with self.assertRaises(module.CgroupDataError):
            module.observe(self.child_fd, self.child_fd, expected_memory_max=1,
                           expected_cpu_quota=1, expected_cpu_period=1, expected_direct_pids=set())

    def test_writable_or_foreign_directory_refused(self):
        os.chmod(self.child, 0o777)
        try:
            with self.assertRaises(module.CgroupDataError): self.observe()
        finally:
            os.chmod(self.child, 0o700)
        with mock.patch.object(module.os, 'geteuid', return_value=os.geteuid() + 1):
            with self.assertRaises(module.CgroupDataError): self.observe()

    def test_leaf_mount_and_writable_mode_refused(self):
        self.fd_mount_mock.return_value = 92
        with self.assertRaises(module.CgroupDataError): self.observe()
        self.fd_mount_mock.return_value = 91
        os.chmod(self.child / 'memory.max', 0o666)
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_leaf_read_failure_preserves_first_if_close_fails(self):
        original_close = os.close
        def close_then_fail(fd):
            original_close(fd)
            raise OSError('synthetic close failure')
        with mock.patch.object(module, '_bounded', side_effect=ValueError('original read failure')):
            with mock.patch.object(module.os, 'close', side_effect=close_then_fail):
                with self.assertRaisesRegex(ValueError, 'original read failure') as caught:
                    module._read_at(self.child_fd, 'memory.max', 91)
        self.assertEqual(caught.exception.__notes__, ['cgroup leaf close failed: OSError'])

    def test_note_failure_does_not_replace_original_read_failure(self):
        class NoteFailure(ValueError):
            def add_note(self, note):
                raise RuntimeError('synthetic note failure')
        original_close = os.close
        def close_then_fail(fd):
            original_close(fd)
            raise OSError('synthetic close failure')
        fixture = self.parent / 'proc-original'
        fixture.write_bytes(b'data')
        for kind in ('leaf', 'proc'):
            with self.subTest(kind=kind), mock.patch.object(module.os, 'close', side_effect=close_then_fail):
                if kind == 'leaf':
                    with mock.patch.object(module, '_bounded', side_effect=NoteFailure('original read failure')):
                        with self.assertRaisesRegex(NoteFailure, 'original read failure'):
                            module._read_at(self.child_fd, 'memory.max', 91)
                else:
                    with mock.patch.object(module, '_bounded_bytes', side_effect=NoteFailure('original read failure')):
                        with self.assertRaisesRegex(NoteFailure, 'original read failure'):
                            module._read_proc(str(fixture), 100)

    def test_unsupported_python_refuses_before_any_fd_or_linux_call(self):
        args = dict(expected_memory_max=1, expected_cpu_quota=1, expected_cpu_period=1,
                    expected_direct_pids=set())
        with mock.patch.object(module.sys, 'version_info', (3, 10, 14)), \
             mock.patch.object(module.os, 'open') as opened, \
             mock.patch.object(module.os, 'read') as read, \
             mock.patch.object(module.os, 'fstat') as fstat, \
             mock.patch.object(module.ctypes, 'CDLL') as library:
            calls = (lambda: module.observe(self.child_fd, self.parent_fd, **args),
                     lambda: module._read_at(self.child_fd, 'memory.max', 91),
                     lambda: module._read_proc('/proc/self/mountinfo', 100),
                     lambda: module._bounded_bytes(self.child_fd, 100),
                     lambda: module._cgroup2_fs(self.child_fd),
                     lambda: self.actual_mount(self.child_fd, self.parent_fd))
            for call in calls:
                with self.assertRaisesRegex(module.CgroupDataError, 'Python 3.11 or newer required'):
                    call()
            opened.assert_not_called(); read.assert_not_called(); fstat.assert_not_called(); library.assert_not_called()

    def test_successful_leaf_read_still_fails_on_close_error_once(self):
        original_close = os.close
        calls = []
        def close_then_fail(fd):
            calls.append(fd)
            original_close(fd)
            raise OSError('close failed')
        with mock.patch.object(module.os, 'close', side_effect=close_then_fail):
            with self.assertRaisesRegex(OSError, 'close failed'):
                module._read_at(self.child_fd, 'memory.max', 91)
        self.assertEqual(len(calls), 1)

    def test_each_proc_read_and_close_failure_preserves_read_first(self):
        self.fd_mount.stop()
        original_open, original_close = os.open, os.close
        for kind in ('fdinfo', 'mountinfo'):
            with self.subTest(kind=kind):
                fixture = self.parent / ('proc-' + kind)
                fixture.write_bytes(b'mnt_id:\t91\n' if kind == 'fdinfo' else
                                    b'91 8 0:28 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n')
                expected_path = '/proc/self/fdinfo/123' if kind == 'fdinfo' else '/proc/self/mountinfo'
                calls = []
                def open_fixture(path, flags):
                    self.assertEqual(path, expected_path)
                    return original_open(fixture, flags)
                def close_then_fail(fd):
                    calls.append(fd); original_close(fd); raise OSError('original close failed')
                with mock.patch.object(module.os, 'open', side_effect=open_fixture), \
                     mock.patch.object(module.os, 'close', side_effect=close_then_fail), \
                     mock.patch.object(module, '_bounded_bytes', side_effect=ValueError('original proc read failed')), \
                     mock.patch.object(module.sys, 'platform', 'linux'), \
                     mock.patch.object(module, '_cgroup2_fs'), \
                     (mock.patch.object(module, '_fd_mount_id', return_value=91) if kind == 'mountinfo' else contextlib.nullcontext()):
                    with self.assertRaisesRegex(ValueError, 'original proc read failed') as caught:
                        if kind == 'fdinfo': module._fd_mount_id(123)
                        else: self.actual_mount(self.child_fd, self.parent_fd)
                self.assertEqual(caught.exception.__notes__, ['proc FD close failed: OSError'])
                self.assertEqual(len(calls), 1)

    def test_each_proc_close_only_failure_is_reported_once(self):
        self.fd_mount.stop()
        original_open, original_close = os.open, os.close
        for kind in ('fdinfo', 'mountinfo'):
            with self.subTest(kind=kind):
                fixture = self.parent / ('proc-' + kind)
                fixture.write_bytes(b'mnt_id:\t91\n' if kind == 'fdinfo' else
                                    b'91 8 0:28 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n')
                expected_path = '/proc/self/fdinfo/123' if kind == 'fdinfo' else '/proc/self/mountinfo'
                calls = []
                def open_fixture(path, flags):
                    self.assertEqual(path, expected_path)
                    return original_open(fixture, flags)
                def close_then_fail(fd):
                    calls.append(fd); original_close(fd); raise OSError('original close failed')
                with mock.patch.object(module.os, 'open', side_effect=open_fixture), \
                     mock.patch.object(module.os, 'close', side_effect=close_then_fail), \
                     mock.patch.object(module.sys, 'platform', 'linux'), \
                     mock.patch.object(module, '_cgroup2_fs'), \
                     (mock.patch.object(module, '_fd_mount_id', return_value=91) if kind == 'mountinfo' else contextlib.nullcontext()):
                    with self.assertRaisesRegex(OSError, 'original close failed'):
                        if kind == 'fdinfo': module._fd_mount_id(123)
                        else: self.actual_mount(self.child_fd, self.parent_fd)
                self.assertEqual(len(calls), 1)

    def test_invalid_expected_values_and_canonical_number_refused(self):
        for changes in (dict(expected_memory_max=True), dict(expected_cpu_quota=0),
                        dict(expected_direct_pids={True}), dict(expected_direct_pids=[121, 122])):
            with self.subTest(changes=changes), self.assertRaises(module.CgroupDataError): self.observe(**changes)
        self.write(self.child, 'memory.current', '01\n')
        with self.assertRaises(module.CgroupDataError): self.observe()

    def test_non_linux_real_mount_probe_fails_closed(self):
        with mock.patch.object(module.sys, 'platform', 'darwin'):
            with self.assertRaises(module.CgroupDataError):
                self.actual_mount(self.child_fd, self.parent_fd)


if __name__ == '__main__':
    unittest.main(verbosity=2)
