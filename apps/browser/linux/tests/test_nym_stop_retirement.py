"""Owned harmless process cleanup. No SDK, IP sockets, VM or private profile.

Dual pipe EOF and reaping prove transport retirement, not graceful SDK cleanup.
A SIGKILL terminal status must retain the existing UNKNOWN reconnect fence.
"""
import importlib.util
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'nym_session.py'
spec = importlib.util.spec_from_file_location('nym_stop_under_test', SOURCE)
nym = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nym)


class LateKillProcess:
    """The last wait expires just before the next poll reaps SIGKILL."""
    returncode = None
    pid = 12345  # DATA-only marker; this fake never calls an OS signal API.
    def __init__(self):
        self.polls = 0
        self.signals = []
    def poll(self):
        self.polls += 1
        if self.polls >= 4:
            self.returncode = -signal.SIGKILL
        return self.returncode
    def send_signal(self, number):
        self.signals.append(number)
    def wait(self, timeout):
        raise subprocess.TimeoutExpired('owned-fixture', timeout)


class StopRetirement(unittest.TestCase):
    def child(self, process):
        child = object.__new__(nym.Child)
        child.process = process
        child.eof = [True, True]
        child.threads = []
        child.lock = threading.Lock()
        return child

    def owned_process(self):
        # SIGINT may arrive as soon as the parent reads READY, even before
        # print has released the stdout lock. Collect the signal synchronously
        # so its acknowledgement cannot reenter that buffered writer.
        code = """import signal
owned = {signal.SIGINT}
signal.pthread_sigmask(signal.SIG_BLOCK, owned)
print('READY', flush=True)
if signal.sigwait(owned) != signal.SIGINT:
    raise SystemExit(2)
print('STOPPED', flush=True)
"""
        process = subprocess.Popen([sys.executable, '-I', '-c', code], stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   env={'PATH': '/usr/bin:/bin'})
        child = self.child(process)
        def finish():
            if process.poll() is None:
                process.kill()
            process.wait(timeout=3)
            for worker in child.threads:
                if worker.ident is not None:
                    worker.join(timeout=3)
            self.assertFalse(any(worker.is_alive() for worker in child.threads))
        self.addCleanup(finish)
        # The only pipe data is the fixed fixture readiness token.
        ready = threading.Event()
        child.eof = [False, False]
        child.output = [bytearray(), bytearray()]
        def drain(index, stream):
            try:
                for line in iter(stream.readline, b''):
                    child.output[index].extend(line)
                    if index == 0 and line == b'READY\n':
                        ready.set()
            finally:
                stream.close()
                with child.lock:
                    child.eof[index] = True
        child.threads = [threading.Thread(target=drain, args=(index, stream))
                         for index, stream in enumerate((process.stdout, process.stderr))]
        for worker in child.threads:
            worker.start()
        self.assertTrue(ready.wait(3), 'owned fixture did not become ready')
        return child

    def temporary(self):
        value = tempfile.TemporaryDirectory(prefix='owned-nym-stop-', dir=SOURCE.parent)
        self.addCleanup(value.cleanup)
        root = Path(value.name)
        root.chmod(0o700)
        return root

    def test_last_wait_timeout_then_reaped_kill_is_not_clean(self):
        process = LateKillProcess()
        child = self.child(process)
        self.assertFalse(child.stop(), 'reaped SIGKILL was misreported as clean')
        self.assertEqual(process.signals, [signal.SIGINT, signal.SIGTERM, signal.SIGKILL])
        self.assertEqual(process.returncode, -signal.SIGKILL)
        self.assertEqual(child.eof, [True, True])

    def test_actual_externally_killed_owned_child_with_both_eof_is_not_clean(self):
        child = self.owned_process()
        child.process.kill()
        child.process.wait(timeout=3)
        for worker in child.threads:
            worker.join(timeout=3)
        self.assertTrue(all(child.eof))
        self.assertFalse(any(worker.is_alive() for worker in child.threads))
        self.assertEqual(child.process.returncode, -signal.SIGKILL)
        self.assertFalse(child.stop(), 'pipe EOF cannot confirm graceful SDK cleanup')

    def test_killed_cleanup_retains_unknown_before_unlock_and_reconnect_is_fenced(self):
        root = self.temporary()
        process = LateKillProcess()
        session = nym.Session(root, 60)
        session.lock = nym.lock_runtime(root)
        session.child = self.child(process)
        with patch.object(session, 'run', side_effect=nym.Blocked('runtime_fixture_exit')), \
                patch.object(session, 'notify') as notify:
            self.assertEqual(session.supervise(), 2)
            self.assertEqual([call.args for call in notify.call_args_list],
                             [('blocked', 'runtime_fixture_exit'), ('blocked', 'runtime_fixture_exit')])
        self.assertIsNone(session.lock)
        self.assertTrue((root / 'cleanup-unknown.json').is_file())
        next_session = nym.Session(root, 60)
        with patch.object(nym, 'Supply') as supply:
            try:
                with self.assertRaisesRegex(nym.Blocked, '^cleanup_unconfirmed$'):
                    next_session.run()
            finally:
                next_session.cleanup()
            supply.assert_not_called()

    def test_normal_cancel_drains_owned_child_and_does_not_permanently_fence_reconnect(self):
        root = self.temporary()
        session = nym.Session(root, 60)
        session.lock = nym.lock_runtime(root)
        child = session.child = self.owned_process()
        with patch.object(session, 'run', side_effect=nym.Cancelled), \
                patch.object(session, 'notify') as notify:
            self.assertEqual(session.supervise(), 0)
            notify.assert_called_once_with('stopped', 'cancelled')
        self.assertEqual(child.process.returncode, 0)
        self.assertTrue(all(child.eof))
        self.assertIn(b'STOPPED\n', child.output[0])
        self.assertFalse((root / 'cleanup-unknown.json').exists())
        next_session = nym.Session(root, 60)
        with patch.object(nym, 'Supply', side_effect=RuntimeError('stop before any supply')) as supply:
            try:
                with self.assertRaisesRegex(RuntimeError, '^stop before any supply$'):
                    next_session.run()
            finally:
                next_session.cleanup()
            supply.assert_called_once_with()

    def test_preexisting_reaped_zero_and_term_rules_remain_unchanged(self):
        for code in (0, -signal.SIGTERM):
            with self.subTest(code=code):
                class Process:
                    returncode = code
                    def poll(self): return self.returncode
                self.assertTrue(self.child(Process()).stop())


if __name__ == '__main__':
    unittest.main()
