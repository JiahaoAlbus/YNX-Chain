#!/usr/bin/env python3
"""Small synthetic supervision controls, never a real DATA intake."""
import importlib.util
import builtins
import ctypes
import io
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import sys
import stat
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('business_guard', Path(__file__).with_name('pq-business-data-guard.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
monitor_spec = importlib.util.spec_from_file_location('business_monitor_for_guard_test', Path(__file__).with_name('pq-business-monitor.py'))
business_monitor = importlib.util.module_from_spec(monitor_spec)
monitor_spec.loader.exec_module(business_monitor)


class FakeWindow:
    """Only exercises control flow; no /proc, real resource enforcement or claims."""
    def __init__(self, root):
        self.root = root; self.children = []; self.samples = []; self.peak_rss = self.peak_bytes = 0
        self.cpus = [0, 1]; self.fault = None; self.stopped = False

    def sample(self):
        if self.fault == 'sample': raise RuntimeError('synthetic RSS observation missing')
        self.samples.append({'synthetic': True})

    def launch(self, name, command):
        if self.fault == 'launch': raise OSError('synthetic launch failure')
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.children.append(dict(process=process, startTicks=None if self.fault == 'birth' else 9))
        return process

    def wait(self, process):
        if self.fault == 'timeout': raise TimeoutError('synthetic deadline')
        out, err = process.communicate(timeout=3)
        if process.returncode: raise RuntimeError('synthetic child failed')
        return out, err

    def stop(self):
        self.stopped = True
        for row in self.children:
            proc = row['process']
            if proc.poll() is None: proc.terminate()
            proc.communicate(timeout=3)
        if self.fault == 'cleanup': raise OSError('synthetic cleanup debt')
        if self.fault == 'incomplete': return False
        return True

    def process_receipt(self):
        if self.fault == 'receipt': raise OSError('synthetic receipt failure')
        return [dict(pid=x['process'].pid, startTicks=x['startTicks'], rawReturnCode=x['process'].returncode) for x in self.children]


class Controls(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.capsule = self.root/'capsule'; self.capsule.mkdir(mode=0o700)
        self.capsule_fd = self.borrowed_fd(self.capsule)
        self.window = FakeWindow(self.root)
        self.command = [sys.executable, '-c', 'print("SYNTHETIC ONLY")']

    def root_pair(self, protocol, signed):
        pair = (os.open(protocol, os.O_RDONLY), os.open(signed, os.O_RDONLY))
        for fd in pair: self.addCleanup(os.close, fd)
        return pair

    def borrowed_fd(self, path):
        fd = os.open(path, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        return fd

    def test_synthetic_child_scope_and_cleanup(self):
        record = guard.supervise(self.window, self.command)
        self.assertEqual(record['firstCause'], guard.NOT_SUPPLIED); self.assertTrue(record['cleanupComplete'])
        self.assertEqual(len(record['processReceipts']), 1); self.assertTrue(self.window.stopped)
        self.assertEqual(record['goChildIdentity'], 'NOT_SUPPLIED'); self.assertFalse(record['cpuTimeComplete'])
        self.assertEqual(record['initializationSubprocesses'], 'NOT_SUPPLIED')
        self.assertEqual(record['monitorPrelaunchScope'], 'BUSINESS_CHILD_ONLY')
        for field in ('executionAuthorized', 'authorityGranted', 'nodeStarted', 'runtimeExecuted', 'independentFinality'):
            self.assertFalse(record[field])

    def test_sample_failure_never_launches(self):
        self.window.fault = 'sample'; record = guard.supervise(self.window, self.command)
        self.assertIn('RSS observation missing', record['firstCause'])
        self.assertEqual(record['processReceipts'], []); self.assertTrue(self.window.stopped)

    def test_missing_birth_identity_refused_and_child_cleaned(self):
        self.window.fault = 'birth'
        record = guard.supervise(self.window, [sys.executable, '-c', 'import time; time.sleep(3)'])
        self.assertIn('birth identity not observed', record['firstCause'])
        self.assertTrue(record['cleanupComplete']); self.assertTrue(self.window.stopped)
        self.assertIsNotNone(self.window.children[0]['process'].returncode)

    def test_timeout_retains_partial_and_first_cause(self):
        partial = self.root/'original-partial'; partial.write_bytes(b'original')
        self.window.fault = 'timeout'
        record = guard.supervise(self.window, [sys.executable, '-c', 'import time; time.sleep(3)'])
        self.assertIn('synthetic deadline', record['firstCause'])
        self.assertEqual(partial.read_bytes(), b'original'); self.assertTrue(record['cleanupComplete'])

    def test_child_failure_does_not_claim_success(self):
        record = guard.supervise(self.window, [sys.executable, '-c', 'raise SystemExit(7)'])
        self.assertIn('child failed', record['firstCause']); self.assertEqual(record['processReceipts'][0]['rawReturnCode'], 7)

    def test_cleanup_failures_are_debt_and_not_success(self):
        for fault in ('cleanup', 'incomplete', 'receipt'):
            with self.subTest(fault=fault):
                window = FakeWindow(self.root); window.fault = fault
                record = guard.supervise(window, self.command)
                self.assertIsNotNone(record['firstCause']); self.assertFalse(record['cleanupComplete'])
                self.assertTrue(record['cleanupDebt'])
                if fault == 'receipt':
                    self.assertEqual(record['firstCause'], 'process receipt: OSError: synthetic receipt failure')
                    self.assertEqual(record['cleanupDebt'], [record['firstCause']])

    def test_original_first_cause_wins_over_cleanup(self):
        window = FakeWindow(self.root)
        def wait(_): raise TimeoutError('original timeout')
        def stop(): raise OSError('later close error')
        def receipt(): raise OSError('later receipt error')
        window.wait = wait; window.stop = stop; window.process_receipt = receipt
        # Child exits immediately and is explicitly reaped by this test harness.
        record = guard.supervise(window, self.command)
        for row in window.children: row['process'].communicate(timeout=3)
        self.assertIn('original timeout', record['firstCause'])
        self.assertIn('later close error', record['cleanupDebt'][0])
        self.assertIn('OSError: later receipt error', record['cleanupDebt'][1])
        self.assertFalse(record['cleanupComplete'])

    def test_live_entry_nonlinux_refused_before_io(self):
        with mock.patch.object(guard.sys, 'platform', 'darwin'):
            with self.assertRaisesRegex(RuntimeError, 'Linux /proc'): guard.run(SimpleNamespace())

    def test_linux_hosted_entry_still_refuses_unobserved_go(self):
        env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                   GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40)
        with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.dict(os.environ, env, clear=False), \
             mock.patch.object(guard, 'checked_inputs') as access:
            with self.assertRaisesRegex(RuntimeError, guard.NOT_SUPPLIED): guard.run(SimpleNamespace(source_commit='a'*40))
            access.assert_not_called()

    def test_caller_root_pair_is_required_and_borrowed_not_authority(self):
        protocol = self.root/'protocol'; protocol.mkdir(mode=0o700)
        signed = self.root/'signed'; signed.mkdir(mode=0o700)
        protocol_fd, signed_fd = self.root_pair(protocol, signed)
        duplicate = guard._open_root(protocol, protocol_fd)
        try:
            self.assertNotEqual(duplicate, protocol_fd)
            self.assertEqual(os.fstat(duplicate).st_ino, os.fstat(protocol_fd).st_ino)
        finally:
            os.close(duplicate)
        self.assertTrue(stat.S_ISDIR(os.fstat(protocol_fd).st_mode))
        with self.assertRaisesRegex(RuntimeError, 'root FD identity'):
            guard._open_root(protocol, signed_fd)
        env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted',
                   GITHUB_RUN_ATTEMPT='1', GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40)
        with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
             mock.patch.dict(os.environ, env), mock.patch.object(guard, 'checked_inputs') as access:
            for pair in ((None, signed_fd), (protocol_fd, None), (protocol_fd, protocol_fd), (-1, signed_fd)):
                with self.subTest(pair=pair), self.assertRaises(RuntimeError):
                    guard.run(SimpleNamespace(source_commit='a'*40, protocol_root_fd=pair[0], signed_root_fd=pair[1]))
            access.assert_not_called()
        # Real borrowed handles are bound before any path-based Git/import.
        # A later pathname replacement is detected before the next stage, but
        # the pathname-based Git call itself remains outside FD custody.
        args = SimpleNamespace(mode='seal', source=str(protocol), signed_root=str(signed), source_commit='a'*40,
                               operation=str(self.root/'operation'),
                               protocol_root_fd=signed_fd, signed_root_fd=protocol_fd,
                               operation_parent_fd=self.borrowed_fd(self.root),
                               capsule=str(self.capsule), capsule_root_fd=self.capsule_fd)
        with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
             mock.patch.dict(os.environ, env), mock.patch.object(guard, 'checked_inputs') as checked, \
             mock.patch.object(guard, 'exact_source') as git, mock.patch.object(guard, 'load_intake') as importer:
            with self.assertRaisesRegex(RuntimeError, 'root FD identity differs'):
                guard.run(args)
            checked.assert_not_called(); git.assert_not_called(); importer.assert_not_called()
        self.assertTrue(stat.S_ISDIR(os.fstat(protocol_fd).st_mode))
        self.assertTrue(stat.S_ISDIR(os.fstat(signed_fd).st_mode))
        args.protocol_root_fd, args.signed_root_fd = protocol_fd, signed_fd
        operation_parent = args.operation_parent_fd
        wrong_operation = self.borrowed_fd(signed)
        supply_parent = self.root/'supply-parent'; supply_parent.mkdir(mode=0o700)
        supply = supply_parent/'supply'; supply.mkdir(mode=0o700)
        supply_fd = self.borrowed_fd(supply_parent)
        wrong_supply = self.borrowed_fd(protocol)
        scenarios = (
            ('missing-operation', 'seal', None, None, 'operation parent FD required'),
            ('duplicate-operation', 'seal', protocol_fd, None, 'operation parent FD required'),
            ('wrong-operation', 'seal', wrong_operation, None, 'root FD identity differs'),
            ('unexpected-supply', 'seal', operation_parent, supply_fd, 'seal cannot take supply parent FD'),
            ('missing-supply', 'inspect', operation_parent, None, 'supply parent FD required'),
            ('duplicate-supply', 'inspect', operation_parent, operation_parent, 'supply parent FD required'),
            ('wrong-supply', 'inspect', operation_parent, wrong_supply, 'root FD identity differs'),
        )
        for name, mode, operation_fd, supplied_fd, expected in scenarios:
            with self.subTest(name=name):
                args.mode = mode; args.operation_parent_fd = operation_fd
                args.supply = str(supply); args.supply_parent_fd = supplied_fd
                with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
                     mock.patch.dict(os.environ, env), mock.patch.object(guard, 'checked_inputs') as checked, \
                     mock.patch.object(guard, 'exact_source') as git, mock.patch.object(guard, 'load_intake') as importer:
                    with self.assertRaisesRegex(RuntimeError, expected): guard.run(args)
                    checked.assert_not_called(); git.assert_not_called(); importer.assert_not_called()
        for fd in (protocol_fd, signed_fd, operation_parent, wrong_operation, supply_fd, wrong_supply):
            self.assertTrue(stat.S_ISDIR(os.fstat(fd).st_mode))
        args.mode = 'seal'; args.operation_parent_fd = operation_parent; args.supply_parent_fd = None
        for bad, expected in ((None, 'capsule'), (protocol_fd, 'capsule'), (signed_fd, 'capsule'),
                              (operation_parent, 'operation parent FD'), (self.borrowed_fd(protocol), 'root FD identity differs')):
            with self.subTest(capsule_fd=bad), mock.patch.object(guard.sys, 'platform', 'linux'), \
                 mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), mock.patch.dict(os.environ, env), \
                 mock.patch.object(guard, 'checked_inputs') as checked, \
                 mock.patch.object(guard, 'exact_source') as git, mock.patch.object(guard, 'load_intake') as importer:
                args.capsule_root_fd = bad
                with self.assertRaisesRegex(RuntimeError, expected): guard.run(args)
                checked.assert_not_called(); git.assert_not_called(); importer.assert_not_called()
        args.capsule_root_fd = self.capsule_fd
        args.mode = 'seal'; args.operation_parent_fd = operation_parent; args.supply_parent_fd = None
        # The duplicate must be retired on the private-mode rejection without
        # taking ownership of the caller's original directory handle.
        duplicated, closed = [], []
        real_dup, real_close = os.dup, os.close
        def track_dup(fd):
            result = real_dup(fd)
            if fd == self.capsule_fd:
                duplicated.append(result)
            return result
        def track_close(fd):
            closed.append(fd)
            return real_close(fd)
        os.chmod(self.capsule, 0o755)
        try:
            with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
                 mock.patch.dict(os.environ, env), mock.patch.object(guard.os, 'dup', side_effect=track_dup), \
                 mock.patch.object(guard.os, 'close', side_effect=track_close), \
                 mock.patch.object(guard, 'checked_inputs') as checked, \
                 mock.patch.object(guard, 'exact_source') as git, mock.patch.object(guard, 'load_intake') as importer:
                with self.assertRaisesRegex(RuntimeError, 'capsule root must be private'):
                    guard.run(args)
                checked.assert_not_called(); git.assert_not_called(); importer.assert_not_called()
            self.assertEqual(len(duplicated), 1)
            self.assertEqual(closed.count(duplicated[0]), 1)
            self.assertTrue(stat.S_ISDIR(os.fstat(self.capsule_fd).st_mode))
        finally:
            os.chmod(self.capsule, 0o700)
        moved = self.root/'original-protocol'
        def replace_during_git(*_):
            protocol.rename(moved); protocol.mkdir(mode=0o700)
            return 'b'*40
        try:
            with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
                 mock.patch.dict(os.environ, env), \
                 mock.patch.object(guard, 'checked_inputs', return_value=(protocol, self.root, [self.root])), \
                 mock.patch.object(guard, 'exact_source', side_effect=replace_during_git) as git, \
                 mock.patch.object(guard, 'load_intake') as importer:
                with self.assertRaisesRegex(RuntimeError, 'root FD identity differs'):
                    guard.run(args)
                git.assert_called_once(); importer.assert_not_called()
            self.assertTrue(stat.S_ISDIR(os.fstat(protocol_fd).st_mode))
            self.assertTrue(stat.S_ISDIR(os.fstat(signed_fd).st_mode))
        finally:
            if moved.exists():
                protocol.rmdir(); moved.rename(protocol)
        # The capsule root is checked again after path-based Git, before import.
        moved_capsule = self.root/'original-capsule'
        def replace_capsule_during_git(*_):
            self.capsule.rename(moved_capsule); self.capsule.mkdir(mode=0o700)
            return 'b'*40
        try:
            with mock.patch.object(guard.sys, 'platform', 'linux'), mock.patch.object(guard, 'LIVE_EXECUTION_READY', True), \
                 mock.patch.dict(os.environ, env), \
                 mock.patch.object(guard, 'checked_inputs', return_value=(protocol, self.root, [self.root])), \
                 mock.patch.object(guard, 'exact_source', side_effect=replace_capsule_during_git) as git, \
                 mock.patch.object(guard, 'load_intake') as importer:
                with self.assertRaisesRegex(RuntimeError, 'root FD identity differs'):
                    guard.run(args)
                git.assert_called_once(); importer.assert_not_called()
            self.assertTrue(stat.S_ISDIR(os.fstat(self.capsule_fd).st_mode))
        finally:
            if moved_capsule.exists():
                self.capsule.rmdir(); moved_capsule.rename(self.capsule)

    def test_fixed_argv_never_executes_client(self):
        args = SimpleNamespace(mode='seal', signed_root='/job/signed', binding='/job/binding', capsule='/job/capsule',
                               capsule_sha256='a'*64, contract='/job/contract')
        first, second, scratch, output, capsule = (self.borrowed_fd(self.root) for _ in range(5))
        command = guard.fixed_invocation(args, Path('/checkout'), Path('/job/operation'), (first, second, scratch, output, capsule))
        self.assertEqual(command[:4], [sys.executable, '-B', '/checkout/scripts/verify/pq_fresh_business_data_v2.py', 'seal'])
        self.assertNotIn('/job/capsule/client/ynx-consensus-perf-client', command)
        self.assertIn('/job/operation/.private/supply', command)
        self.assertEqual(command[command.index('--protocol-root-fd') + 1], str(first))
        self.assertEqual(command[command.index('--signed-root-fd') + 1], str(second))
        self.assertEqual(command[command.index('--scratch-parent-fd') + 1], str(scratch))
        self.assertEqual(command[command.index('--output-parent-fd') + 1], str(output))
        self.assertEqual(command[command.index('--capsule-root-fd') + 1], str(capsule))
        for bad in ((), (first,), (first, second), (first, second, scratch, output), (first, second, scratch, output, output)):
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):
                guard.fixed_invocation(args, Path('/checkout'), Path('/job/operation'), bad)

    def test_root_fd_close_errors_preserve_original_and_all_attempts(self):
        record = {'firstCause': 'original processing error', 'cleanupDebt': [], 'cleanupComplete': True}
        states = {'protocol': 'CAPTURED', 'signed': 'CAPTURED'}
        with mock.patch.object(guard.os, 'close', side_effect=[OSError('second root'), OSError('first root')]) as close:
            guard._close_root_handles([11, 12], record, names=['protocol', 'signed'], states=states)
        self.assertEqual(close.call_args_list, [mock.call(12), mock.call(11)])
        self.assertEqual(record['firstCause'], 'original processing error')
        self.assertEqual(len(record['cleanupDebt']), 2); self.assertFalse(record['cleanupComplete'])
        self.assertEqual(states, {'protocol': 'UNKNOWN', 'signed': 'UNKNOWN'})
        record = {'firstCause': guard.NOT_SUPPLIED, 'cleanupDebt': [], 'cleanupComplete': True}
        with mock.patch.object(guard.os, 'close', side_effect=OSError('first close failure')):
            guard._close_root_handles([11], record)
        self.assertIn('first close failure', record['firstCause'])
        class BrokenNoteError(OSError):
            def add_note(self, _note):
                raise RuntimeError('original note publication failed')
        class SilentNoteError(OSError):
            def add_note(self, _note): pass
        for kind in (BrokenNoteError, SilentNoteError):
            with self.subTest(note=kind.__name__):
                original = kind('original processing failure')
                states = {'protocol': 'CAPTURED'}
                with mock.patch.object(guard.os, 'close', side_effect=OSError('original close failure')) as close:
                    guard._close_root_handles([11], None, original, names=['protocol'], states=states)
                close.assert_called_once_with(11)
                self.assertEqual(str(original), 'original processing failure')
                self.assertEqual(states['protocol'], 'UNKNOWN')
                self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')

    def test_created_child_fd_faults_and_parent_replacement_preserve_originals(self):
        # Real temporary directories and held FDs, no process launch. A
        # returned-after-open interruption is intentionally UNKNOWN.
        class BrokenNoteError(OSError):
            def add_note(self, _note):
                raise RuntimeError('original note publication failed')
        for fault in ('interrupted-open', 'read-and-close', 'note-fails', 'replace-parent'):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                parent = root/'private'; parent.mkdir(mode=0o700)
                parent_fd = self.borrowed_fd(parent)
                real_open, real_fstat, real_close = os.open, os.fstat, os.close
                captured, attempts = [], []
                old = root/'original-private'
                def inject_open(path, flags, *args, **kwargs):
                    fd = real_open(path, flags, *args, **kwargs)
                    if path == 'scratch' and kwargs.get('dir_fd') == parent_fd:
                        captured.append(fd)
                        if fault == 'interrupted-open':
                            raise InterruptedError('original child FD acquisition interrupted')
                        if fault == 'replace-parent':
                            parent.rename(old); parent.mkdir(mode=0o700)
                    return fd
                def inject_fstat(fd):
                    if fault in ('read-and-close', 'note-fails') and fd in captured:
                        error = BrokenNoteError if fault == 'note-fails' else OSError
                        raise error('original child FD stat failure')
                    return real_fstat(fd)
                def inject_close(fd):
                    attempts.append(fd)
                    real_close(fd)
                    if fault in ('read-and-close', 'note-fails') and fd in captured:
                        raise OSError('original child FD close failure')
                try:
                    with mock.patch.object(guard.os, 'open', side_effect=inject_open), \
                         mock.patch.object(guard.os, 'fstat', side_effect=inject_fstat), \
                         mock.patch.object(guard.os, 'close', side_effect=inject_close):
                        with self.assertRaises((InterruptedError, OSError, RuntimeError)) as caught:
                            guard._create_child(parent_fd, parent, 'scratch')
                    self.assertEqual(len(captured), 1)
                    if fault == 'interrupted-open':
                        self.assertIn('original child FD acquisition interrupted', str(caught.exception))
                        self.assertTrue(any('child FD acquisition/handle status UNKNOWN' in n
                                            for n in caught.exception.__notes__))
                        self.assertNotIn(captured[0], attempts)
                        self.assertTrue(stat.S_ISDIR(real_fstat(captured[0]).st_mode))
                    else:
                        self.assertEqual(attempts.count(captured[0]), 1)
                        if fault in ('read-and-close', 'note-fails'):
                            self.assertIn('original child FD stat failure', str(caught.exception))
                            if fault == 'read-and-close':
                                self.assertTrue(any('original child FD close failure' in n
                                                    for n in caught.exception.__notes__))
                            else:
                                self.assertIsInstance(caught.exception, BrokenNoteError)
                        else:
                            self.assertIn('root FD identity differs', str(caught.exception))
                            self.assertTrue((old/'scratch').is_dir())
                            self.assertFalse((parent/'scratch').exists())
                    self.assertTrue(stat.S_ISDIR(real_fstat(parent_fd).st_mode))
                finally:
                    if fault == 'interrupted-open' and captured:
                        real_close(captured[0])  # synthetic injected unknown handle only
    def test_multi_device_is_rejected_without_assuming_path_layout(self):
        class Device:
            def __init__(self, number): self.number = number
            def stat(self): return SimpleNamespace(st_dev=self.number)
        guard.same_device([Device(1), Device(1)], 1)
        with self.assertRaisesRegex(RuntimeError, 'share monitored volume'):
            guard.same_device([Device(1), Device(2)], 1)

    def test_post_window_setup_failure_cleans_and_retains_partial(self):
        for mode in ('normal', 'cleanup', 'replacement', 'note-raise', 'note-silent', 'note-no-attributes'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve(); operation = root/'operation'; source = root/'source'; source.mkdir()
                window = FakeWindow(root); window.env = {}; window.storage_roots = [root]
                if mode == 'cleanup': window.fault = 'cleanup'
                fake_guard = SimpleNamespace(proc_inventory=lambda: ({}, []), memory_available=lambda: 10)
                lab = SimpleNamespace(CAPS={'cpus': 2}, guard=fake_guard,
                    check_source=lambda *_: {'tree': 'b'*40}, heavy_processes=lambda _: [],
                    admit=lambda *_: None, Window=lambda *_args, **_kwargs: window)
                def bad_roots(_):
                    if mode in ('note-raise', 'note-silent', 'note-no-attributes'):
                        class NoteError(RuntimeError):
                            def add_note(self, _note):
                                if mode != 'note-silent': raise RuntimeError('original note failure')
                            def __getattribute__(self, name):
                                if name == '__dict__' and mode == 'note-no-attributes':
                                    raise RuntimeError('original marker access refused')
                                return super().__getattribute__(name)
                        error = NoteError('original storage setup failed')
                        guard._note(error, 'original cleanup note')
                        raise error
                    if mode == 'replacement':
                        operation.rename(root/'original-operation')
                        operation.mkdir(); (operation/'public').mkdir()
                        (operation/'public/foreign').write_bytes(b'foreign original')
                    raise RuntimeError('original storage setup failed')
                persist = mock.Mock(side_effect=AssertionError('receipt write is forbidden'))
                intake = SimpleNamespace(original_lab=lambda *_: lab, nonoverlapping_roots=bad_roots, write_new=persist)
                def prctl(command, *args):
                    if command == 37: ctypes.cast(args[0], ctypes.POINTER(ctypes.c_int))[0] = 1
                    return 0
                protocol_fd, signed_fd = self.root_pair(source, root)
                args = SimpleNamespace(mode='seal', source=str(source), signed_root=str(root), source_commit='a'*40, operation=str(operation),
                                       protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
                                       operation_parent_fd=self.borrowed_fd(root), capsule=str(self.capsule),
                                       capsule_root_fd=self.capsule_fd)
                env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                           GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40, GITHUB_RUN_ID='123')
                with ExitStack() as stack:
                    stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                    stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                    stack.enter_context(mock.patch.dict(os.environ, env))
                    stack.enter_context(mock.patch.object(guard, 'checked_inputs', return_value=(source, root, [root])))
                    stack.enter_context(mock.patch.object(guard, 'exact_source', return_value='b'*40))
                    stack.enter_context(mock.patch.object(guard, 'load_intake', return_value=intake))
                    stack.enter_context(mock.patch.object(guard.os, 'sched_getaffinity', return_value={0, 1}, create=True))
                    stack.enter_context(mock.patch.object(guard.ctypes, 'CDLL', return_value=SimpleNamespace(prctl=prctl)))
                    result = guard.run(args)
                self.assertIn('original storage setup failed', result['firstCause'])
                self.assertTrue(window.stopped); self.assertEqual(result['operationPath'], str(operation))
                self.assertTrue(operation.is_dir()); self.assertFalse((operation/'public/GUARD-RESULT.json').exists())
                persist.assert_not_called()
                if mode == 'replacement':
                    self.assertTrue((root/'original-operation/.private').is_dir())
                    self.assertEqual((operation/'public/foreign').read_bytes(), b'foreign original')
                self.assertFalse((operation/'.private/supply').exists())
                self.assertEqual(result['cleanupComplete'], mode not in ('cleanup', 'note-raise', 'note-silent', 'note-no-attributes'))
                self.assertEqual(result['directoryCustody'], 'NOT_SUPPLIED')
                self.assertEqual(result['cleanupScope'], 'PROCESS_ONLY')
                self.assertEqual(result['receiptWrite'], 'NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED')
                if mode == 'cleanup': self.assertIn('synthetic cleanup debt', result['cleanupDebt'][0])
                if mode in ('note-raise', 'note-silent', 'note-no-attributes'):
                    self.assertIn('original cleanup annotation status UNKNOWN', result['cleanupDebt'])

    def test_pre_window_mkdir_failure_and_interruption_preserve_state(self):
        for failed_name in ('operation', 'fileexists', '.private', 'public'):
            with self.subTest(failed_name=failed_name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve(); operation = root/'operation'; source = root/'source'; source.mkdir()
                construct = mock.Mock(side_effect=AssertionError('Window must not start'))
                fake_guard = SimpleNamespace(proc_inventory=lambda: ({}, []), memory_available=lambda: 10)
                lab = SimpleNamespace(CAPS={'cpus': 2}, guard=fake_guard,
                    check_source=lambda *_: {'tree': 'b'*40}, heavy_processes=lambda _: [],
                    admit=lambda *_: None, Window=construct)
                intake = SimpleNamespace(original_lab=lambda *_: lab, write_new=lambda p,v: p.write_text(json.dumps(v)))
                def prctl(command, *args):
                    if command == 37: ctypes.cast(args[0], ctypes.POINTER(ctypes.c_int))[0] = 1
                    return 0
                protocol_fd, signed_fd = self.root_pair(source, root)
                args = SimpleNamespace(mode='seal', source=str(source), signed_root=str(root), source_commit='a'*40, operation=str(operation),
                                       protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
                                       operation_parent_fd=self.borrowed_fd(root), capsule=str(self.capsule),
                                       capsule_root_fd=self.capsule_fd)
                env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                           GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40, GITHUB_RUN_ID='123')
                original_mkdir = os.mkdir
                def inject(path, mode=0o777, *, dir_fd=None):
                    if path == 'operation' and dir_fd is not None and failed_name == 'fileexists':
                        original_mkdir(path, mode, dir_fd=dir_fd)
                        original_mkdir(operation/'public', 0o700)
                        (operation/'public/foreign').write_bytes(b'foreign original')
                        raise FileExistsError('original operation path already exists')
                    if path == 'operation' and dir_fd is not None and failed_name == 'operation':
                        original_mkdir(path, mode, dir_fd=dir_fd)
                        raise InterruptedError('original mkdir interrupted after creation')
                    if path == failed_name and dir_fd is not None:
                        raise OSError('original mkdir failed: '+failed_name)
                    return original_mkdir(path, mode, dir_fd=dir_fd)
                with ExitStack() as stack:
                    stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                    stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                    stack.enter_context(mock.patch.dict(os.environ, env))
                    stack.enter_context(mock.patch.object(guard, 'checked_inputs', return_value=(source, root, [root])))
                    stack.enter_context(mock.patch.object(guard, 'exact_source', return_value='b'*40))
                    stack.enter_context(mock.patch.object(guard, 'load_intake', return_value=intake))
                    stack.enter_context(mock.patch.object(guard.os, 'sched_getaffinity', return_value={0, 1}, create=True))
                    stack.enter_context(mock.patch.object(guard.ctypes, 'CDLL', return_value=SimpleNamespace(prctl=prctl)))
                    stack.enter_context(mock.patch.object(guard.os, 'mkdir', side_effect=inject))
                    result = guard.run(args)
                if failed_name in ('operation', 'fileexists'):
                    self.assertIn('original mkdir interrupted after creation' if failed_name == 'operation' else
                                  'original operation path already exists', result['firstCause'])
                    self.assertEqual(result['operationStatus'], 'UNKNOWN'); self.assertIsNone(result['operationCreated'])
                else:
                    self.assertIn('original mkdir failed: '+failed_name, result['firstCause'])
                    self.assertEqual(result['operationStatus'], 'PARTIAL'); self.assertTrue(result['operationCreated'])
                self.assertEqual(result['operationPath'], str(operation)); self.assertTrue(operation.is_dir())
                self.assertEqual((operation/'.private').exists(), failed_name == 'public')
                self.assertEqual((operation/'public').exists(), failed_name == 'fileexists'); construct.assert_not_called()
                if failed_name == 'fileexists':
                    self.assertEqual((operation/'public/foreign').read_bytes(), b'foreign original')
                self.assertFalse((operation/'public/GUARD-RESULT.json').exists())
                if failed_name in ('operation', 'fileexists', '.private'):
                    self.assertFalse(result['cleanupComplete'])
                    self.assertTrue(any('root FD acquisition/close UNKNOWN' in x for x in result['cleanupDebt']))
                else:
                    self.assertTrue(result['cleanupComplete']); self.assertEqual(result['cleanupDebt'], [])
                self.assertEqual(result['receiptWrite'], 'NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED')
                self.assertEqual(result['directoryCustody'], 'NOT_SUPPLIED')
                self.assertFalse(result['executionAuthorized']); self.assertEqual(result['goChildIdentity'], 'NOT_SUPPLIED')


class PendingLaunchControls(unittest.TestCase):
    """Synthetic handle/race controls; no claim of real Linux pidfd coverage."""
    class Process:
        def __init__(self):
            self.pid = 32123
            self.returncode = None

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            if self.returncode is None:
                raise subprocess.TimeoutExpired('synthetic', timeout)
            return self.returncode

        def terminate(self):
            raise AssertionError('numeric termination forbidden')

        def kill(self):
            raise AssertionError('numeric termination forbidden')

    class Anchor:
        def __init__(self, process):
            self.process = process
            self.start_ticks = 19
            # Synthetic test handle, not evidence of a Linux birth binding.
            self.original_birth_bound = True
            self.signals = []
            self.closes = 0
            self.failure = None

        def send(self, number):
            self.signals.append(number)
            if self.failure:
                raise self.failure
            self.process.returncode = -number

        def close(self):
            self.closes += 1

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        (self.root / 'public').mkdir()
        self.capsule = self.root/'capsule'; self.capsule.mkdir(mode=0o700)
        self.capsule_fd = self.borrowed_fd(self.capsule)
        self.window = FakeWindow(self.root)
        self.window.work = self.window.source = self.root
        self.window.env = dict(os.environ)
        self.window.known = {}
        self.window.logs = []
        self.anchors = []

    def root_pair(self, protocol, signed):
        pair = (os.open(protocol, os.O_RDONLY), os.open(signed, os.O_RDONLY))
        for fd in pair: self.addCleanup(os.close, fd)
        return pair

    def borrowed_fd(self, path):
        fd = os.open(path, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        return fd

    def bind(self, process):
        anchor = self.Anchor(process)
        self.anchors.append(anchor)
        return anchor

    def make_owner(self, popen):
        return guard.PendingDirectChild(self.window, 1024 * 1024, _popen=popen,
            _bind=self.bind, _command=lambda command, cpus, limit: command)

    def test_default_pidfd_binding_refuses_before_popen(self):
        popen = mock.Mock()
        owner = guard.PendingDirectChild(self.window, 1024, _popen=popen)
        with self.assertRaisesRegex(RuntimeError, 'spawn to pidfd binding NOT_SUPPLIED'):
            owner.launch('business-data', ['synthetic'], thread_safe=True)
        popen.assert_not_called(); self.assertEqual(self.window.samples, [])
        self.assertIsNone(owner.snapshot()['pendingState'])

    def test_real_small_direct_child_completes_without_descendant_claim(self):
        owner = self.make_owner(subprocess.Popen)
        process = owner.launch('business-data', [sys.executable, '-c', 'print("SYNTHETIC")'], thread_safe=True)
        self.assertEqual(owner.wait(), 0)
        self.assertFalse(owner.stop())  # Full descendant cleanup is not supplied.
        self.assertEqual(process.returncode, 0)
        self.assertEqual(self.anchors[0].signals, [])
        self.assertEqual(self.anchors[0].closes, 1)
        state = owner.snapshot()
        self.assertEqual(state['pendingState'], 'DIRECT_CHILD_RETIRED')
        self.assertEqual(state['descendants'], 'NOT_SUPPLIED')
        self.assertEqual(state['popenConstructionGap'], 'NOT_SUPPLIED')

    def test_real_small_child_inherits_both_directory_fds(self):
        paths = [self.root/name for name in ('protocol', 'signed', 'scratch', 'output', 'capsule-child')]
        for path in paths: path.mkdir(mode=0o700)
        fds = tuple(self.borrowed_fd(path) for path in paths)
        owner = self.make_owner(subprocess.Popen)
        command = [sys.executable, '-c',
                   'import os,stat,sys; p=sys.argv[1:]; '
                   'assert all(stat.S_ISDIR(os.fstat(int(p[i])).st_mode) and '
                   '(os.fstat(int(p[i])).st_dev,os.fstat(int(p[i])).st_ino)=='
                   '(os.stat(p[i+1]).st_dev,os.stat(p[i+1]).st_ino) for i in range(0,len(p),2))',
                   *[item for fd, path in zip(fds, paths) for item in (str(fd), str(path))]]
        with self.assertRaises(RuntimeError):
            owner.launch('business-data', command, thread_safe=True, pass_fds=fds[:4])
        process = owner.launch('business-data', command, thread_safe=True, pass_fds=fds)
        self.assertEqual(owner.wait(), 0); self.assertFalse(owner.stop())
        self.assertEqual(process.returncode, 0)
        self.assertTrue(all(stat.S_ISDIR(os.fstat(fd).st_mode) for fd in fds))

    def test_real_small_child_failure_retains_observed_return_code(self):
        owner = self.make_owner(subprocess.Popen)
        owner.launch('business-data', [sys.executable, '-c', 'raise SystemExit(7)'], thread_safe=True)
        with self.assertRaisesRegex(RuntimeError, 'raw return code 7'):
            owner.wait()
        self.assertFalse(owner.stop())
        result = owner.snapshot()
        self.assertEqual(result['rawReturnCode'], 7)
        self.assertEqual(result['exitCode'], 7)
        self.assertIsNone(result['signal'])
        self.assertTrue(result['exitObserved'])
        self.assertEqual(result['descendants'], 'NOT_SUPPLIED')

    def test_stop_during_popen_retains_pending_then_retires_original(self):
        entered = threading.Event(); release = threading.Event()
        process = self.Process(); errors = []
        def popen(*args, **kwargs):
            entered.set()
            if not release.wait(3): raise TimeoutError('test release missing')
            return process
        owner = self.make_owner(popen)
        def launch():
            try: owner.launch('business-data', ['synthetic'], thread_safe=True)
            except BaseException as error: errors.append(error)
        worker = threading.Thread(target=launch)
        worker.start(); self.assertTrue(entered.wait(3))
        try:
            self.assertFalse(owner.stop())
            self.assertEqual(owner.snapshot()['pendingState'], 'POPEN_IN_PROGRESS')
        finally:
            release.set(); worker.join(3)
        self.assertFalse(worker.is_alive()); self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], InterruptedError)
        self.assertEqual(self.anchors[0].signals, [guard.signal.SIGTERM])
        self.assertEqual(self.anchors[0].closes, 1)
        self.assertIn('Popen construction identity NOT_SUPPLIED', owner.snapshot()['cleanupDebt'])

    def test_constructor_failure_keeps_unknown_and_never_signals(self):
        def popen(*args, **kwargs): raise OSError('original Popen failure')
        owner = self.make_owner(popen)
        with self.assertRaisesRegex(OSError, 'original Popen failure'):
            owner.launch('business-data', ['synthetic'], thread_safe=True)
        self.assertFalse(owner.stop())
        state = owner.snapshot()
        self.assertEqual(state['pendingState'], 'UNKNOWN_POPEN')
        self.assertIn('original Popen failure', state['firstCause'])
        self.assertIsNone(state['pid']); self.assertEqual(self.anchors, [])
        # Test-only cleanup; production retains the unresolved original log.
        owner.log.close()

    def test_interrupted_log_open_preserves_unknown_and_original_handle(self):
        opened = []
        def open_then_interrupt(*args, **kwargs):
            opened.append(builtins.open(*args, **kwargs))
            raise InterruptedError('original log open interrupted')
        owner = self.make_owner(mock.Mock())
        try:
            with mock.patch.object(guard, 'open', create=True, side_effect=open_then_interrupt):
                with self.assertRaisesRegex(InterruptedError, 'original log open interrupted'):
                    owner.launch('business-data', ['synthetic'], thread_safe=True)
            state = owner.snapshot()
            self.assertEqual(state['pendingState'], 'UNKNOWN_LOG_OPEN')
            self.assertIn('original log open interrupted', state['firstCause'])
            self.assertIn('original log open/handle NOT_SUPPLIED', state['cleanupDebt'])
            self.assertFalse(owner.stop()); self.assertFalse(opened[0].closed)
        finally:
            for handle in opened: handle.close()

    def test_pidfd_binding_rejects_reused_or_foreign_pid(self):
        process = self.Process()
        for starts, fdinfo in (([7, 8], b'Pid:\t32123\n'), ([7, 7], b'Pid:\t98765\n')):
            with self.subTest(starts=starts, fdinfo=fdinfo), \
                 mock.patch.object(guard.os, 'pidfd_open', create=True, return_value=77), \
                 mock.patch.object(guard.signal, 'pidfd_send_signal', create=True) as send, \
                 mock.patch.object(guard, '_proc_start_ticks', side_effect=starts), \
                 mock.patch.object(guard.os, 'close') as close, \
                 mock.patch.object(guard, 'open', create=True, new=mock.mock_open(read_data=fdinfo)):
                with self.assertRaisesRegex(RuntimeError, 'identity changed'):
                    guard._OriginalPidfd(process)
                send.assert_not_called(); close.assert_called_once_with(77)

    def test_identity_failure_never_falls_back_to_numeric_signal(self):
        process = self.Process()
        owner = guard.PendingDirectChild(self.window, 1024, _popen=lambda *a, **k: process,
            _bind=mock.Mock(side_effect=OSError('original pidfd failed')),
            _command=lambda command, cpus, limit: command)
        with (mock.patch.object(guard.os, 'kill', side_effect=AssertionError('numeric signal')),
              mock.patch.object(guard.os, 'killpg', side_effect=AssertionError('numeric group signal'))):
            with self.assertRaisesRegex(OSError, 'original pidfd failed'):
                owner.launch('business-data', ['synthetic'], thread_safe=True)
            self.assertFalse(owner.stop())
        self.assertEqual(owner.snapshot()['pendingState'], 'UNKNOWN_IDENTITY')
        self.assertEqual(owner.snapshot()['pid'], process.pid)
        self.assertEqual(owner.snapshot()['pidfdHandleStatus'], 'UNKNOWN')
        self.assertIn('pidfd handle/close status UNKNOWN', owner.snapshot()['cleanupDebt'])
        owner.log.close()

    def test_returned_handle_is_retained_when_registration_interrupted(self):
        process = self.Process()
        process.poll = mock.Mock(side_effect=AssertionError('unbound child poll forbidden'))
        def after_popen(_): raise InterruptedError('original registration interrupted')
        owner = guard.PendingDirectChild(self.window, 1024, _popen=lambda *a, **k: process,
            _bind=self.bind, _command=lambda command, cpus, limit: command, _after_popen=after_popen)
        with self.assertRaisesRegex(InterruptedError, 'original registration interrupted'):
            owner.launch('business-data', ['synthetic'], thread_safe=True)
        self.assertIs(owner.process, process)
        self.assertIs(owner.pending['process'], process)
        self.assertEqual(owner.snapshot()['pid'], process.pid)
        self.assertEqual(owner.snapshot()['pendingState'], 'UNKNOWN_IDENTITY')
        self.assertEqual(owner.snapshot()['pidfdHandleStatus'], 'NOT_ATTEMPTED')
        self.assertFalse(owner.stop()); process.poll.assert_not_called()
        self.assertEqual(self.anchors, [])
        owner.log.close()

    def test_unbound_observed_pidfd_never_polls_or_signals(self):
        process = self.Process()
        process.poll = mock.Mock(side_effect=AssertionError('unbound child poll forbidden'))
        anchor = self.Anchor(process); anchor.original_birth_bound = False
        owner = guard.PendingDirectChild(self.window, 1024, _popen=lambda *a, **k: process,
            _bind=lambda _: anchor, _command=lambda command, cpus, limit: command)
        with self.assertRaisesRegex(RuntimeError, 'spawn to pidfd binding NOT_SUPPLIED'):
            owner.launch('business-data', ['synthetic'], thread_safe=True)
        self.assertFalse(owner.stop())
        process.poll.assert_not_called(); self.assertEqual(anchor.signals, [])
        self.assertEqual(anchor.closes, 1)
        state = owner.snapshot()
        self.assertEqual(state['pendingState'], 'UNKNOWN_SPAWN_BINDING')
        self.assertEqual(state['pidfdCloseStatus'], 'CLOSED')
        self.assertEqual(state['originalSpawnBinding'], 'NOT_SUPPLIED')
        owner.log.close()  # fake process only; real child identity remains unknown

    def test_pidfd_detach_interruption_never_claims_closed_or_retries(self):
        process = self.Process(); process.returncode = 0; detached = []
        def interrupted(anchor):
            detached.append(anchor)
            raise KeyboardInterrupt('original pidfd detach interrupted')
        owner = guard.PendingDirectChild(self.window, 1024, _popen=lambda *a, **k: process,
            _bind=self.bind, _command=lambda command, cpus, limit: command,
            _after_pidfd_detach=interrupted)
        owner.launch('business-data', ['synthetic'], thread_safe=True)
        with owner.lifecycle_lock:
            owner._failure('child', RuntimeError('original child failure'))
        self.assertFalse(owner.stop()); self.assertFalse(owner.stop())
        state = owner.snapshot()
        self.assertEqual(state['pendingState'], 'DIRECT_CHILD_RETIRED')
        self.assertEqual(state['pidfdHandleStatus'], 'UNKNOWN')
        self.assertEqual(state['pidfdCloseStatus'], 'UNKNOWN')
        self.assertIn('original child failure', state['firstCause'])
        self.assertTrue(any('pidfd detach interrupted' in item for item in state['cleanupDebt']))
        self.assertEqual(detached, [self.anchors[0]])
        self.assertEqual(self.anchors[0].closes, 0)
        self.assertEqual(self.anchors[0].signals, [])
        owner.log.close()  # fake fd only; an actual ambiguous fd is not retried

    def test_interrupted_pidfd_install_retains_unknown_handle(self):
        process = self.Process(); anchor = self.Anchor(process); acquired = []
        def interrupted_bind(_):
            # Simulate acquisition completing before the caller receives it.
            acquired.append(anchor)
            raise InterruptedError('original pidfd install interrupted')
        owner = guard.PendingDirectChild(self.window, 1024, _popen=lambda *a, **k: process,
            _bind=interrupted_bind, _command=lambda command, cpus, limit: command)
        with self.assertRaisesRegex(InterruptedError, 'pidfd install interrupted'):
            owner.launch('business-data', ['synthetic'], thread_safe=True)
        self.assertFalse(owner.stop())
        self.assertEqual(owner.snapshot()['pidfdHandleStatus'], 'UNKNOWN')
        self.assertIn('pidfd handle/close status UNKNOWN', owner.snapshot()['cleanupDebt'])
        self.assertEqual(acquired, [anchor]); self.assertEqual(anchor.closes, 0); self.assertEqual(anchor.signals, [])
        owner.log.close()

    def test_signal_failure_keeps_first_cause_and_never_retries_numeric(self):
        process = self.Process()
        owner = self.make_owner(lambda *a, **k: process)
        owner.launch('business-data', ['synthetic'], thread_safe=True)
        self.anchors[0].failure = OSError('original pidfd send failed')
        with owner.lock:
            owner._failure('business execution', TimeoutError('original timeout'))
        with mock.patch.object(guard.os, 'kill', side_effect=AssertionError('numeric signal')):
            self.assertFalse(owner.stop())
        state = owner.snapshot()
        self.assertIn('original timeout', state['firstCause'])
        self.assertTrue(any('pidfd send failed' in item for item in state['cleanupDebt']))
        self.assertEqual(self.anchors[0].signals, [guard.signal.SIGTERM])
        owner.log.close()

    def test_pidfd_close_failure_is_not_retried(self):
        process = self.Process(); process.returncode = 0
        owner = self.make_owner(lambda *a, **k: process)
        owner.launch('business-data', ['synthetic'], thread_safe=True)
        anchor = self.anchors[0]
        def close():
            anchor.closes += 1
            raise OSError('original close failed')
        anchor.close = close
        self.assertFalse(owner.stop()); self.assertFalse(owner.stop())
        self.assertEqual(anchor.closes, 1)
        self.assertIn('original close failed', owner.snapshot()['firstCause'])
        owner.log.close()

    def test_monitor_start_timeout_with_held_lock_preserves_original(self):
        held = threading.Event(); release = threading.Event(); workers = []
        class BlockedMonitor:
            def __init__(self, owner): self.owner = owner
            def start(self, *, timeout):
                def hold():
                    with self.owner.lifecycle_lock:
                        held.set(); release.wait(5)
                worker = threading.Thread(target=hold); workers.append(worker); worker.start()
                if not held.wait(2): raise RuntimeError('synthetic lock not held')
                raise TimeoutError('original initial sample timeout')
            def close(self, *, timeout):
                return {'firstCause': {'action': 'sample'}, 'cleanupDebt': ['sample still active']}
        try:
            record = guard.supervise_pending(self.window, ['never launched'], 1024,
                                             BlockedMonitor, _popen=mock.Mock())
        finally:
            release.set()
            for worker in workers: worker.join(3)
        self.assertIn('original initial sample timeout', record['firstCause'])
        self.assertEqual(record['directChild']['pendingState'], 'UNKNOWN_LOCK_UNAVAILABLE')
        self.assertFalse(record['cleanupComplete'])
        self.assertIn('sample still active', record['cleanupDebt'])

    def test_monitor_close_failure_cannot_replace_original_launch_error(self):
        class FailedMonitor:
            def __init__(self, owner): self.owner = owner
            def start(self, *, timeout): return None
            def launch(self, *args, **kwargs): raise OSError('original launch error')
            def close(self, *, timeout): raise OSError('later monitor close error')
        record = guard.supervise_pending(self.window, ['never launched'], 1024, FailedMonitor)
        self.assertIn('original launch error', record['firstCause'])
        self.assertTrue(any('later monitor close error' in value for value in record['cleanupDebt']))
        self.assertFalse(record['cleanupComplete'])

    def test_monitor_check_restores_its_authenticated_original_sample_error(self):
        class FailedSample(business_monitor.BusinessMonitor):
            def launch(self, *args, **kwargs):
                process = super().launch(*args, **kwargs)
                def failed_sample(): raise OSError('original sample read failed')
                self.window.window.sample = failed_sample
                if not self._finish.wait(3): raise TimeoutError('synthetic monitor did not observe sample')
                self.check()
                return process
        process = self.Process()
        record = guard.supervise_pending(self.window, ['synthetic'], 1024, FailedSample,
            _popen=lambda *a, **k: process, _bind=self.bind,
            _command=lambda command, cpus, limit: command)
        self.assertEqual(record['firstCause'], 'OSError: original sample read failed')
        self.assertEqual(record['originalMonitorFailure']['action'], 'sample')
        self.assertEqual(record['originalMonitorFailure']['errorType'], 'OSError')
        self.assertEqual(record['monitor']['firstCause']['message'], 'original sample read failed')
        self.assertEqual(record['failureOrderMeaning'], 'first observed; physical ordering NOT_SUPPLIED')
        self.assertFalse(record['cleanupComplete'])

    def test_already_observed_child_error_is_not_replaced_by_later_monitor(self):
        class LaterSample(business_monitor.BusinessMonitor):
            def launch(self, *args, **kwargs):
                process = super().launch(*args, **kwargs)
                try:
                    self.window.wait()
                except BaseException as error:
                    self.window._failure('business execution', error)
                self._fail('sample', OSError('later sample failure'))
                self.check()
                return process
        record = guard.supervise_pending(self.window, [sys.executable, '-c', 'raise SystemExit(7)'],
            1024, LaterSample, _popen=subprocess.Popen, _bind=self.bind,
            _command=lambda command, cpus, limit: command)
        self.assertIn('raw return code 7', record['firstCause'])
        self.assertEqual(record['processReceipts'][0]['rawReturnCode'], 7)
        self.assertEqual(record['originalMonitorFailure']['message'], 'later sample failure')
        self.assertEqual(record['monitor']['firstCause']['message'], 'later sample failure')
        self.assertEqual(record['crossSourceFailureOrder'], 'OWNER_OBSERVED_FIRST')
        self.assertFalse(record['cleanupComplete'])

    def test_authenticated_monitor_first_is_not_hidden_by_later_owner_failure(self):
        class FirstMonitor(business_monitor.BusinessMonitor):
            def launch(self, *args, **kwargs):
                self._fail('sample-wait', OSError('original earlier monitor error'))
                with self.window.lifecycle_lock:
                    self.window._failure('child', InterruptedError('later child cancellation'))
                self.check()
        record = guard.supervise_pending(self.window, ['synthetic'], 1024, FirstMonitor)
        self.assertEqual(record['crossSourceFailureOrder'], 'MONITOR_OBSERVED_FIRST')
        self.assertEqual(record['firstCause'], 'OSError: original earlier monitor error')
        self.assertIn('later child cancellation', record['directChild']['firstCause'])
        self.assertEqual(record['originalMonitorFailure']['message'], 'original earlier monitor error')

    def test_monitor_wait_failure_before_popen_return_preserves_both_observations(self):
        for clock_mode in ('available', 'missing', 'equal'):
            with self.subTest(clock_mode=clock_mode):
                # Fresh operation directory per synthetic attempt; no real child.
                log = self.root / 'public' / 'business-data.log'
                if log.exists(): log.unlink()
                entered = threading.Event(); failed = threading.Event(); release = threading.Event()
                process = self.Process(); results = []; errors = []; monitor_tick = []
                class WaitFailure(business_monitor.BusinessMonitor):
                    def __init__(self, owner):
                        super().__init__(owner)
                        def fail_wait(_timeout):
                            if not entered.wait(3): raise TimeoutError('Popen barrier not reached')
                            raise OSError('original monitor wait failure')
                        self._finish.wait = fail_wait
                    def _fail(self, action, error):
                        super()._fail(action, error)
                        if action == 'sample-wait':
                            monitor_tick.append(self.observed_failure()['observedMonotonicNs'])
                            failed.set()
                def popen(*args, **kwargs):
                    entered.set()
                    if not release.wait(3): raise TimeoutError('Popen release missing')
                    return process
                def run():
                    try:
                        results.append(guard.supervise_pending(self.window, ['synthetic'], 1024, WaitFailure,
                            _popen=popen, _bind=self.bind, _command=lambda command, cpus, limit: command))
                    except BaseException as error:
                        errors.append(error)
                with ExitStack() as stack:
                    if clock_mode == 'missing':
                        stack.enter_context(mock.patch.object(guard, '_observation_tick', return_value=None))
                    elif clock_mode == 'equal':
                        stack.enter_context(mock.patch.object(guard, '_observation_tick', side_effect=lambda: monitor_tick[0]))
                    worker = threading.Thread(target=run); worker.start()
                    self.assertTrue(entered.wait(3)); self.assertTrue(failed.wait(3))
                    release.set(); worker.join(6)
                self.assertFalse(worker.is_alive()); self.assertEqual(errors, [])
                record = results[0]
                self.assertIn('InterruptedError', record['executionObservedError'])
                self.assertIn('cancelled before publication', record['directChild']['firstCause'])
                self.assertEqual(record['monitorObservedFailure']['message'], 'original monitor wait failure')
                self.assertEqual(record['monitor']['firstCause']['message'], 'original monitor wait failure')
                if clock_mode == 'available':
                    self.assertEqual(record['crossSourceFailureOrder'], 'MONITOR_OBSERVED_FIRST')
                    self.assertEqual(record['firstCause'], 'OSError: original monitor wait failure')
                else:
                    self.assertEqual(record['crossSourceFailureOrder'], 'UNKNOWN_CONCURRENT')
                    self.assertEqual(record['firstCause'], 'UNKNOWN_CONCURRENT')
                self.assertFalse(record['cleanupComplete'])

    def test_owner_observation_point_precedes_publication_under_interleaving(self):
        sampled = threading.Event(); resume = threading.Event(); recorded = []; ticks = []
        original_tick = guard._observation_tick
        def paused_tick():
            tick = original_tick()
            if not ticks:
                ticks.append(tick); sampled.set()
                if not resume.wait(3): raise TimeoutError('owner observation barrier')
            return tick
        class InterleavedMonitor(business_monitor.BusinessMonitor):
            def launch(self, *args, **kwargs):
                def monitor_after_owner_tick():
                    if not sampled.wait(3): return
                    recorded.append(self.window.first)
                    self._fail('sample-wait', OSError('later monitor error'))
                    resume.set()
                worker = threading.Thread(target=monitor_after_owner_tick)
                worker.start()
                with self.window.lifecycle_lock:
                    self.window._failure('child', RuntimeError('original child error'))
                worker.join(3)
                if worker.is_alive(): raise TimeoutError('monitor barrier')
                self.check()
        with mock.patch.object(guard, '_observation_tick', side_effect=paused_tick):
            record = guard.supervise_pending(self.window, ['synthetic'], 1024, InterleavedMonitor)
        self.assertEqual(recorded, [None])
        self.assertIn('original child error', record['firstCause'])
        self.assertEqual(record['directChild']['firstObservedMonotonicNs'], ticks[0])
        self.assertLess(ticks[0], record['monitorObservedFailure']['observedMonotonicNs'])
        self.assertEqual(record['monitorObservedFailure']['message'], 'later monitor error')

    def test_interrupted_owner_observation_cannot_use_later_supervisor_tick(self):
        original_tick = guard._observation_tick
        calls = []
        def interrupted_tick():
            calls.append(True)
            if len(calls) == 1: raise KeyboardInterrupt('original observation interrupted')
            return original_tick()
        class InterruptedMonitor(business_monitor.BusinessMonitor):
            def launch(self, *args, **kwargs):
                with self.window.lifecycle_lock:
                    self.window._failure('child', RuntimeError('original child error'))
        with mock.patch.object(guard, '_observation_tick', side_effect=interrupted_tick):
            record = guard.supervise_pending(self.window, ['synthetic'], 1024, InterruptedMonitor)
        self.assertEqual(record['firstCause'], 'UNKNOWN_CONCURRENT')
        self.assertEqual(record['crossSourceFailureOrder'], 'UNKNOWN_CONCURRENT')
        self.assertIn('original child error', record['directChild']['firstObservationInProgress'])
        self.assertIn('original observation interrupted', record['executionObservedError'])
        self.assertIsNone(record['directChild']['firstObservedMonotonicNs'])

    def test_wait_rechecks_sample_failure_under_shared_lock_before_poll(self):
        process = self.Process()
        process.poll = mock.Mock(side_effect=AssertionError('poll must not precede sample failure'))
        owner = self.make_owner(lambda *a, **k: process)
        owner.launch('business-data', ['synthetic'], thread_safe=True)
        checked = threading.Event(); failed = threading.Event(); errors = []
        def check():
            checked.set()
            if failed.is_set(): raise OSError('original sample failed while wait was blocked')
        def wait():
            try: owner.wait(check=check)
            except BaseException as error: errors.append(error)
        worker = threading.Thread(target=wait)
        with owner.lifecycle_lock:
            worker.start(); self.assertTrue(checked.wait(3)); failed.set()
        worker.join(3)
        self.assertFalse(worker.is_alive()); self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], OSError)
        self.assertIn('original sample failed', str(errors[0])); process.poll.assert_not_called()
        owner.log.close()  # fake process/anchor only

    def test_exact_source_binds_monitor_leaf_to_git_object(self):
        root = self.root.resolve() / 'git-source'; root.mkdir()
        leaves = ('scripts/loadtest/pq-business-data-guard.py',
                  'scripts/loadtest/pq-business-monitor.py',
                  'scripts/loadtest/pq-source-artifact-intake.py',
                  'scripts/verify/pq_fresh_business_data_v2.py',
                  'scripts/verify/pq_fresh_client_data_v2.py',
                  'scripts/verify/pq_fresh_client_same_run.py')
        for name in leaves:
            path = root / name; path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((name + '\n').encode())
        subprocess.run(['git', 'init', '-q', str(root)], check=True)
        subprocess.run(['git', '-C', str(root), 'add', '--', 'scripts'], check=True)
        subprocess.run(['git', '-C', str(root), '-c', 'user.name=Synthetic',
                        '-c', 'user.email=synthetic.invalid', '-c', 'commit.gpgsign=false',
                        'commit', '-q', '-m', 'synthetic'], check=True)
        commit = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
        tree = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD^{tree}'], text=True).strip()
        self.assertEqual(guard.exact_source(root, commit), tree)
        (root / 'scripts/loadtest/pq-business-monitor.py').write_bytes(b'changed monitor\n')
        with self.assertRaisesRegex(RuntimeError, 'clean exact source required'):
            guard.exact_source(root, commit)

    def test_run_inherits_original_root_pair_and_closes_parent_handles(self):
        source = self.root / 'source'; source.mkdir(mode=0o700)
        signed = self.root / 'signed'; signed.mkdir(mode=0o700)
        operation = self.root / 'operation'
        output_parent = operation / '.private'
        protocol_fd, signed_fd = self.root_pair(source, signed)
        args = SimpleNamespace(mode='seal', source=str(source), source_commit='a'*40, signed_root=str(signed),
            operation=str(operation), binding='/public/binding', capsule=str(self.capsule),
            capsule_sha256='b'*64, contract='/public/contract',
            protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
            operation_parent_fd=self.borrowed_fd(self.root), capsule_root_fd=self.capsule_fd)
        captured = []
        fake_guard = SimpleNamespace(proc_inventory=lambda: ({}, []), memory_available=lambda: 10)
        def create_window(src, work, **kwargs):
            window = FakeWindow(work); window.work = work; window.source = src
            window.env = dict(os.environ); window.known = {}; window.logs = []
            return window
        lab = SimpleNamespace(CAPS={'cpus': 2, 'newBytes': 1024 * 1024}, guard=fake_guard,
            check_source=lambda *_: {'tree': 'c'*40}, heavy_processes=lambda _: [],
            admit=lambda *_: None, Window=create_window)
        intake = SimpleNamespace(original_lab=lambda *_: lab, nonoverlapping_roots=lambda roots: roots)
        class SyntheticMonitor:
            def __init__(self, owner): self.owner = owner
            def start(self, *, timeout): self.owner.sample()
            def launch(self, name, command, *, monitor_timeout, pass_fds):
                captured.extend(pass_fds)
                self.assert_pair(command, pass_fds)
                return self.owner.launch(name, command, thread_safe=True, pass_fds=pass_fds)
            @staticmethod
            def assert_pair(command, pair):
                names = ('--protocol-root-fd', '--signed-root-fd', '--scratch-parent-fd', '--output-parent-fd', '--capsule-root-fd')
                assert len(pair) == 5 and len(set(pair)) == 5
                assert all(command[command.index(name) + 1] == str(fd) for name, fd in zip(names, pair))
            def check(self): return None
            def close(self, *, timeout):
                self.owner.stop()
                return {'firstCause': None, 'cleanupDebt': [], 'cleanupComplete': False}
        original_owner = guard.PendingDirectChild
        def make_owner(window, limit, **kwargs):
            def synthetic_command(command, cpus, cap):
                names = ('--protocol-root-fd', '--signed-root-fd', '--scratch-parent-fd', '--output-parent-fd', '--capsule-root-fd')
                paths = (source, signed, operation/'.private/scratch', output_parent, self.capsule)
                args = [item for name, path in zip(names, paths)
                        for item in (command[command.index(name) + 1], str(path))]
                return [sys.executable, '-c',
                    'import os,stat,sys; p=sys.argv[1:]; '
                    'assert all(stat.S_ISDIR(os.fstat(int(p[i])).st_mode) and '
                    '(os.fstat(int(p[i])).st_dev,os.fstat(int(p[i])).st_ino)=='
                    '(os.stat(p[i+1]).st_dev,os.stat(p[i+1]).st_ino) for i in range(0,len(p),2))', *args]
            return original_owner(window, limit, _popen=subprocess.Popen, _bind=self.bind,
                                  _command=synthetic_command)
        def prctl(option, pointer, *rest):
            if option == 37: ctypes.cast(pointer, ctypes.POINTER(ctypes.c_int))[0] = 1
            return 0
        env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                   GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40, GITHUB_RUN_ID='123')
        def execute(supervisor=None, close=None):
            with ExitStack() as stack:
                stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                stack.enter_context(mock.patch.dict(os.environ, env))
                stack.enter_context(mock.patch.object(guard, 'checked_inputs', return_value=(source, self.root, [self.root])))
                stack.enter_context(mock.patch.object(guard, 'exact_source', return_value='c'*40))
                stack.enter_context(mock.patch.object(guard, 'load_intake', return_value=intake))
                stack.enter_context(mock.patch.object(guard, 'load_monitor', return_value=SimpleNamespace(BusinessMonitor=SyntheticMonitor)))
                stack.enter_context(mock.patch.object(guard, 'PendingDirectChild', side_effect=make_owner))
                if supervisor is not None:
                    stack.enter_context(mock.patch.object(guard, 'supervise_pending', side_effect=supervisor))
                if close is not None:
                    stack.enter_context(mock.patch.object(guard.os, 'close', side_effect=close))
                stack.enter_context(mock.patch.object(guard.os, 'sched_getaffinity', return_value={0, 1}, create=True))
                stack.enter_context(mock.patch.object(guard.ctypes, 'CDLL', return_value=SimpleNamespace(prctl=prctl)))
                return guard.run(args)
        result = execute()
        self.assertEqual(len(captured), 5)
        self.assertEqual(result['processReceipts'][0]['rawReturnCode'], 0)
        self.assertEqual(result['firstCause'], guard.NOT_SUPPLIED)
        self.assertFalse(result['cleanupComplete']); self.assertFalse(result['executionAuthorized'])
        self.assertTrue(all(state == 'CLOSED' for state in result['rootFDStates'].values()))
        self.assertTrue({'protocol', 'signed', 'capsule', 'operationParent', 'operation', 'private', 'scratch'}
                        <= result['rootFDStates'].keys())
        self.assertEqual(result['rootFDCustody'], 'NOT_SUPPLIED')
        self.assertEqual(result['capsuleFDCustody'], 'NOT_SUPPLIED')
        self.assertEqual(result['capsuleFirstCapture'], 'UNKNOWN')
        self.assertTrue(stat.S_ISDIR(os.fstat(protocol_fd).st_mode))
        self.assertTrue(stat.S_ISDIR(os.fstat(signed_fd).st_mode))
        self.assertTrue(stat.S_ISDIR(os.fstat(self.capsule_fd).st_mode))
        self.assertTrue(stat.S_ISDIR(os.fstat(args.operation_parent_fd).st_mode))
        for fd in captured:
            with self.assertRaises(OSError): os.fstat(fd)

        # The downstream callback stands in for the completed child and only
        # replaces test directories; post-return checks must record replacement
        # without erasing an earlier observed child failure.
        for target_name in ('scratch', 'private', 'supplyParent', 'capsule'):
            for previous in ('original child failure', guard.NOT_SUPPLIED):
                with self.subTest(target=target_name, previous=previous):
                    operation = self.root/('post-' + target_name + ('-failed' if previous != guard.NOT_SUPPLIED else '-unknown'))
                    args.operation = str(operation)
                    if target_name == 'supplyParent':
                        args.mode = 'inspect'
                        output_parent = self.root/(operation.name + '-supply')
                        output_parent.mkdir(mode=0o700)
                        supply = output_parent/'supply'; supply.mkdir(mode=0o700)
                        args.supply = str(supply); args.source_sha256 = 'd'*64
                        args.supply_parent_fd = self.borrowed_fd(output_parent)
                        target = output_parent
                    else:
                        args.mode = 'seal'; args.supply_parent_fd = None
                        output_parent = operation/'.private'
                        target = (operation/'.private/scratch' if target_name == 'scratch' else
                                  self.capsule if target_name == 'capsule' else output_parent)
                    original = target.with_name(target.name + '-original')
                    def replace_after_child(_window, command, _limit, _monitor, fds):
                        SyntheticMonitor.assert_pair(command, fds)
                        (target/'original-marker').write_bytes(b'original')
                        target.rename(original); target.mkdir(mode=0o700)
                        (target/'replacement-marker').write_bytes(b'replacement')
                        return dict(firstCause=previous, cleanupDebt=[], cleanupComplete=True, **guard.FLAGS)
                    replaced = execute(replace_after_child)
                    self.assertFalse(replaced['cleanupComplete'])
                    self.assertTrue(any('post-child original directory check' in debt and
                                        'root FD identity differs' in debt for debt in replaced['cleanupDebt']))
                    if previous == guard.NOT_SUPPLIED:
                        self.assertIn('post-child original directory check', replaced['firstCause'])
                    else:
                        self.assertEqual(replaced['firstCause'], previous)
                    self.assertEqual((original/'original-marker').read_bytes(), b'original')
                    self.assertEqual((target/'replacement-marker').read_bytes(), b'replacement')
                    self.assertFalse(replaced['executionAuthorized'])
                    self.assertEqual(replaced['outputFDCustody'], 'NOT_SUPPLIED')
                    if target_name == 'capsule':
                        (target/'replacement-marker').unlink(); target.rmdir(); original.rename(target)

        # The guard owns the passed duplicate/derived FD, while the caller's
        # original stays borrowed. An ambiguous close is not repeated even if
        # the synthetic underlying close completed before its error surfaced.
        for target_name in ('scratch', 'private', 'supplyParent', 'capsule'):
            with self.subTest(close=target_name):
                operation = self.root/('close-' + target_name)
                args.operation = str(operation)
                if target_name == 'supplyParent':
                    args.mode = 'inspect'
                    output_parent = self.root/'close-supply-parent'; output_parent.mkdir(mode=0o700)
                    supply = output_parent/'supply'; supply.mkdir(mode=0o700)
                    args.supply = str(supply); args.source_sha256 = 'd'*64
                    args.supply_parent_fd = self.borrowed_fd(output_parent)
                else:
                    args.mode = 'seal'; args.supply_parent_fd = None
                    output_parent = operation/'.private'
                target_fd = []
                attempts = []
                real_close = os.close
                def child_failure(_window, command, _limit, _monitor, fds):
                    SyntheticMonitor.assert_pair(command, fds)
                    target_fd.append(fds[2 if target_name == 'scratch' else 4 if target_name == 'capsule' else 3])
                    return dict(firstCause='original child failure', cleanupDebt=[], cleanupComplete=True, **guard.FLAGS)
                def ambiguous_close(fd):
                    if target_fd and fd == target_fd[0]:
                        attempts.append(fd)
                        real_close(fd)
                        raise OSError('original ' + target_name + ' close failure')
                    return real_close(fd)
                closed = execute(child_failure, ambiguous_close)
                self.assertEqual(closed['firstCause'], 'original child failure')
                self.assertFalse(closed['cleanupComplete'])
                self.assertTrue(any('original ' + target_name + ' close failure' in debt for debt in closed['cleanupDebt']))
                self.assertEqual(closed['rootFDStates'][target_name], 'UNKNOWN')
                self.assertEqual(attempts, target_fd)
                self.assertTrue(stat.S_ISDIR(os.fstat(args.operation_parent_fd).st_mode))
                if target_name == 'supplyParent':
                    self.assertTrue(stat.S_ISDIR(os.fstat(args.supply_parent_fd).st_mode))
                if target_name == 'capsule':
                    self.assertTrue(stat.S_ISDIR(os.fstat(self.capsule_fd).st_mode))

        # Inspect receives its original existing supply parent rather than the
        # seal operation's private output directory.  Both are real held FDs;
        # the child here remains synthetic and does not run the DATA helper.
        captured.clear()
        operation = self.root/'inspect-operation'
        output_parent = self.root/'supply-parent'; output_parent.mkdir(mode=0o700)
        supply = output_parent/'supply'; supply.mkdir(mode=0o700)
        args.mode = 'inspect'; args.operation = str(operation); args.supply = str(supply)
        args.source_sha256 = 'd'*64; args.supply_parent_fd = self.borrowed_fd(output_parent)
        result = execute()
        self.assertEqual(len(captured), 5)
        self.assertEqual(result['processReceipts'][0]['rawReturnCode'], 0)
        self.assertTrue(all(state == 'CLOSED' for state in result['rootFDStates'].values()))
        self.assertIn('supplyParent', result['rootFDStates'])
        self.assertFalse(result['executionAuthorized']); self.assertEqual(result['rootFDCustody'], 'NOT_SUPPLIED')
        self.assertTrue(stat.S_ISDIR(os.fstat(args.supply_parent_fd).st_mode))
        for fd in captured:
            with self.assertRaises(OSError): os.fstat(fd)

    def test_interrupted_root_fd_acquisition_stays_unknown(self):
        source = self.root / 'source'; source.mkdir(mode=0o700)
        signed = self.root / 'signed'; signed.mkdir(mode=0o700)
        operation = self.root / 'operation'
        protocol_fd, signed_fd = self.root_pair(source, signed)
        args = SimpleNamespace(mode='seal', source=str(source), source_commit='a'*40, operation=str(operation), signed_root=str(signed),
                               protocol_root_fd=protocol_fd, signed_root_fd=signed_fd,
                               operation_parent_fd=self.borrowed_fd(self.root), capsule=str(self.capsule),
                               capsule_root_fd=self.capsule_fd)
        window = FakeWindow(self.root); window.env = {}; window.storage_roots = [self.root]
        fake_guard = SimpleNamespace(proc_inventory=lambda: ({}, []), memory_available=lambda: 10)
        lab = SimpleNamespace(CAPS={'cpus': 2, 'newBytes': 1024}, guard=fake_guard,
            check_source=lambda *_: {'tree': 'c'*40}, heavy_processes=lambda _: [],
            admit=lambda *_: None, Window=lambda *_args, **_kwargs: window)
        intake = SimpleNamespace(original_lab=lambda *_: lab, nonoverlapping_roots=lambda roots: roots)
        acquired = []
        def interrupted_open(path, supplied_fd):
            acquired.append(os.open(path, os.O_RDONLY))
            raise InterruptedError('original root FD acquisition interrupted')
        def prctl(option, pointer, *rest):
            if option == 37: ctypes.cast(pointer, ctypes.POINTER(ctypes.c_int))[0] = 1
            return 0
        env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                   GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40, GITHUB_RUN_ID='123')
        try:
            with ExitStack() as stack:
                stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                stack.enter_context(mock.patch.dict(os.environ, env))
                stack.enter_context(mock.patch.object(guard, 'checked_inputs', return_value=(source, self.root, [self.root])))
                stack.enter_context(mock.patch.object(guard, 'exact_source', return_value='c'*40))
                stack.enter_context(mock.patch.object(guard, 'load_intake', return_value=intake))
                stack.enter_context(mock.patch.object(guard, '_open_root', side_effect=interrupted_open))
                stack.enter_context(mock.patch.object(guard.os, 'sched_getaffinity', return_value={0, 1}, create=True))
                stack.enter_context(mock.patch.object(guard.ctypes, 'CDLL', return_value=SimpleNamespace(prctl=prctl)))
                with self.assertRaisesRegex(InterruptedError, 'original root FD acquisition interrupted') as caught:
                    guard.run(args)
            self.assertTrue(any('original root FD acquisition UNKNOWN: protocol' in note
                                for note in caught.exception.__notes__))
            self.assertTrue(stat.S_ISDIR(os.fstat(acquired[0]).st_mode))
        finally:
            for fd in acquired: os.close(fd)  # synthetic injected handle only

        # A capsule acquisition interruption does not transfer or guess the
        # returned handle. Already captured duplicates close once; borrowed
        # caller FDs remain open, and the unknown synthetic handle is retained.
        real_open_root = guard._open_root
        captured_known, capsule_unknown = [], []
        def interrupted_capsule(path, supplied_fd):
            if path == self.capsule:
                capsule_unknown.append(os.open(path, os.O_RDONLY))
                raise InterruptedError('original capsule acquisition interrupted')
            fd = real_open_root(path, supplied_fd)
            captured_known.append(fd)
            return fd
        try:
            with ExitStack() as stack:
                stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                stack.enter_context(mock.patch.dict(os.environ, env))
                stack.enter_context(mock.patch.object(guard, '_open_root', side_effect=interrupted_capsule))
                git = stack.enter_context(mock.patch.object(guard, 'exact_source'))
                with self.assertRaisesRegex(InterruptedError, 'original capsule acquisition interrupted') as caught:
                    guard.run(args)
                git.assert_not_called()
            self.assertTrue(any('original root FD acquisition UNKNOWN: capsule' in note
                                for note in caught.exception.__notes__))
            self.assertEqual(len(capsule_unknown), 1)
            self.assertTrue(stat.S_ISDIR(os.fstat(capsule_unknown[0]).st_mode))
            for fd in captured_known:
                with self.assertRaises(OSError): os.fstat(fd)
            for fd in (protocol_fd, signed_fd, self.capsule_fd, args.operation_parent_fd):
                self.assertTrue(stat.S_ISDIR(os.fstat(fd).st_mode))
        finally:
            for fd in capsule_unknown: os.close(fd)  # only this synthetic injection

        # Actual CLI result must retain the original interrupted acquisition
        # and the separately failing close of the previously acquired dup.
        real_open_root, real_close = guard._open_root, os.close
        captured = []
        def second_interrupted(path, supplied_fd):
            if path == source:
                duplicate = real_open_root(path, supplied_fd)
                captured.append(duplicate)
                return duplicate
            raise InterruptedError('original signed acquisition interrupted')
        def close_then_fail(fd):
            real_close(fd)
            if fd in captured:
                raise OSError('original protocol close failure')
        argv = ['guard', 'seal', '--source', str(source), '--source-commit', 'a'*40,
                '--operation', str(operation), '--signed-root', str(signed), '--binding', '/public/binding',
                '--capsule', str(self.capsule), '--capsule-sha256', 'b'*64, '--contract', '/public/contract',
                '--protocol-root-fd', str(protocol_fd), '--signed-root-fd', str(signed_fd),
                '--operation-parent-fd', str(args.operation_parent_fd), '--capsule-root-fd', str(self.capsule_fd)]
        output = io.StringIO()
        with ExitStack() as stack:
            stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
            stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
            stack.enter_context(mock.patch.dict(os.environ, env))
            stack.enter_context(mock.patch.object(guard.sys, 'argv', argv))
            stack.enter_context(mock.patch.object(guard.sys, 'stdout', output))
            stack.enter_context(mock.patch.object(guard.signal, 'signal'))
            stack.enter_context(mock.patch.object(guard, '_open_root', side_effect=second_interrupted))
            stack.enter_context(mock.patch.object(guard.os, 'close', side_effect=close_then_fail))
            git = stack.enter_context(mock.patch.object(guard, 'exact_source'))
            self.assertEqual(guard.main(), 1)
            git.assert_not_called()
        result = json.loads(output.getvalue())
        self.assertIn('original signed acquisition interrupted', result['firstCause'])
        self.assertTrue(any('root FD acquisition UNKNOWN: signed' in debt for debt in result['cleanupDebt']))
        self.assertTrue(any('original protocol close failure' in debt for debt in result['cleanupDebt']))
        self.assertFalse(result['cleanupComplete'])
        self.assertFalse(result['executionAuthorized'])
        self.assertTrue(stat.S_ISDIR(os.fstat(protocol_fd).st_mode))
        self.assertTrue(stat.S_ISDIR(os.fstat(signed_fd).st_mode))

        # CLI serialization must not erase failed/silently dropped cleanup
        # annotations, nor replace the original acquisition failure.
        for kind in ('raise', 'silent', 'no-attributes'):
            class NoteError(InterruptedError):
                def add_note(self, _note):
                    if kind != 'silent': raise RuntimeError('original note publication failed')
                def __getattribute__(self, name):
                    if name == '__dict__' and kind == 'no-attributes':
                        raise RuntimeError('original marker access refused')
                    return super().__getattribute__(name)
            original = NoteError('original acquisition failure')
            guard._note(original, 'original cleanup note')
            if kind != 'no-attributes':
                self.assertEqual(original.__dict__.get('ynxCleanupNoteStatus'), 'UNKNOWN')
            else:
                self.assertTrue(guard._note_unknown(original))
            output = io.StringIO()
            with ExitStack() as stack:
                stack.enter_context(mock.patch.object(guard.sys, 'argv', argv))
                stack.enter_context(mock.patch.object(guard.sys, 'stdout', output))
                stack.enter_context(mock.patch.object(guard.signal, 'signal'))
                stack.enter_context(mock.patch.object(guard, 'run', side_effect=original))
                self.assertEqual(guard.main(), 1)
            value = json.loads(output.getvalue())
            self.assertIn('original acquisition failure', value['firstCause'])
            self.assertIn('original cleanup annotation status UNKNOWN', value['cleanupDebt'])
            self.assertFalse(value['cleanupComplete']); self.assertFalse(value['executionAuthorized'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
