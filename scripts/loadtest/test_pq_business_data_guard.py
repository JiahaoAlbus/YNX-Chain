#!/usr/bin/env python3
"""Small synthetic supervision controls, never a real DATA intake."""
import importlib.util
import ctypes
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('business_guard', Path(__file__).with_name('pq-business-data-guard.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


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
        self.root = Path(self.temp.name)
        self.window = FakeWindow(self.root)
        self.command = [sys.executable, '-c', 'print("SYNTHETIC ONLY")']

    def test_synthetic_child_scope_and_cleanup(self):
        record = guard.supervise(self.window, self.command)
        self.assertEqual(record['firstCause'], guard.NOT_SUPPLIED); self.assertTrue(record['cleanupComplete'])
        self.assertEqual(len(record['processReceipts']), 1); self.assertTrue(self.window.stopped)
        self.assertEqual(record['goChildIdentity'], 'NOT_SUPPLIED'); self.assertFalse(record['cpuTimeComplete'])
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

    def test_fixed_argv_never_executes_client(self):
        args = SimpleNamespace(mode='seal', signed_root='/job/signed', binding='/job/binding', capsule='/job/capsule',
                               capsule_sha256='a'*64, contract='/job/contract')
        command = guard.fixed_invocation(args, Path('/checkout'), Path('/job/operation'))
        self.assertEqual(command[:4], [sys.executable, '-B', '/checkout/scripts/verify/pq_fresh_business_data_v2.py', 'seal'])
        self.assertNotIn('/job/capsule/client/ynx-consensus-perf-client', command)
        self.assertIn('/job/operation/.private/supply', command)

    def test_multi_device_is_rejected_without_assuming_path_layout(self):
        class Device:
            def __init__(self, number): self.number = number
            def stat(self): return SimpleNamespace(st_dev=self.number)
        guard.same_device([Device(1), Device(1)], 1)
        with self.assertRaisesRegex(RuntimeError, 'share monitored volume'):
            guard.same_device([Device(1), Device(2)], 1)

    def test_post_window_setup_failure_cleans_and_retains_partial(self):
        for mode in ('normal', 'cleanup', 'replacement'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve(); operation = root/'operation'; source = root/'source'; source.mkdir()
                window = FakeWindow(root); window.env = {}; window.storage_roots = [root]
                if mode == 'cleanup': window.fault = 'cleanup'
                fake_guard = SimpleNamespace(proc_inventory=lambda: ({}, []), memory_available=lambda: 10)
                lab = SimpleNamespace(CAPS={'cpus': 2}, guard=fake_guard,
                    check_source=lambda *_: {'tree': 'b'*40}, heavy_processes=lambda _: [],
                    admit=lambda *_: None, Window=lambda *_args, **_kwargs: window)
                def bad_roots(_):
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
                args = SimpleNamespace(source_commit='a'*40, operation=str(operation))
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
                self.assertEqual(result['cleanupComplete'], mode != 'cleanup')
                self.assertEqual(result['directoryCustody'], 'NOT_SUPPLIED')
                self.assertEqual(result['cleanupScope'], 'PROCESS_ONLY')
                self.assertEqual(result['receiptWrite'], 'NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED')
                if mode == 'cleanup': self.assertIn('synthetic cleanup debt', result['cleanupDebt'][0])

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
                args = SimpleNamespace(source_commit='a'*40, operation=str(operation))
                env = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted', GITHUB_RUN_ATTEMPT='1',
                           GITHUB_EVENT_NAME='push', GITHUB_SHA='a'*40, GITHUB_RUN_ID='123')
                original_mkdir = Path.mkdir
                def inject(path, *pos, **kw):
                    if path == operation and failed_name == 'fileexists':
                        original_mkdir(path, *pos, **kw)
                        original_mkdir(path/'public')
                        (path/'public/foreign').write_bytes(b'foreign original')
                        raise FileExistsError('original operation path already exists')
                    if path == operation and failed_name == 'operation':
                        original_mkdir(path, *pos, **kw)
                        raise InterruptedError('original mkdir interrupted after creation')
                    if path.parent == operation and path.name == failed_name:
                        raise OSError('original mkdir failed: '+failed_name)
                    return original_mkdir(path, *pos, **kw)
                with ExitStack() as stack:
                    stack.enter_context(mock.patch.object(guard.sys, 'platform', 'linux'))
                    stack.enter_context(mock.patch.object(guard, 'LIVE_EXECUTION_READY', True))
                    stack.enter_context(mock.patch.dict(os.environ, env))
                    stack.enter_context(mock.patch.object(guard, 'checked_inputs', return_value=(source, root, [root])))
                    stack.enter_context(mock.patch.object(guard, 'exact_source', return_value='b'*40))
                    stack.enter_context(mock.patch.object(guard, 'load_intake', return_value=intake))
                    stack.enter_context(mock.patch.object(guard.os, 'sched_getaffinity', return_value={0, 1}, create=True))
                    stack.enter_context(mock.patch.object(guard.ctypes, 'CDLL', return_value=SimpleNamespace(prctl=prctl)))
                    stack.enter_context(mock.patch.object(Path, 'mkdir', autospec=True, side_effect=inject))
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
                self.assertTrue(result['cleanupComplete']); self.assertEqual(result['cleanupDebt'], [])
                self.assertEqual(result['receiptWrite'], 'NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED')
                self.assertEqual(result['directoryCustody'], 'NOT_SUPPLIED')
                self.assertFalse(result['executionAuthorized']); self.assertEqual(result['goChildIdentity'], 'NOT_SUPPLIED')


if __name__ == '__main__':
    unittest.main(verbosity=2)
