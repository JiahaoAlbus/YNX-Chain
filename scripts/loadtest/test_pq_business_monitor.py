"""Synthetic observer state-machine controls; no nodes or business data."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location('business_monitor', Path(__file__).with_name('pq-business-monitor.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Window:
    def __init__(self):
        self.calls = []
        self.stopped = threading.Event()
        self.stop_requested = threading.Event()
        self.lifecycle_lock = threading.RLock()
    def sample(self):
        self.calls.append('sample')
    def launch(self, name, *, thread_safe):
        if thread_safe is not True: raise AssertionError('thread-safe launch required')
        self.calls.append(('launch', name))
        return 'synthetic-child'
    def stop(self):
        self.calls.append('stop')
        self.stopped.set()
        return True
    def request_stop(self):
        self.stop_requested.set()


class Controls(unittest.TestCase):
    def monitor(self, window):
        return module.BusinessMonitor(window, interval=.01)

    def test_first_success_precedes_launch_and_receipt_is_detached(self):
        w = Window(); m = self.monitor(w)
        with self.assertRaises(module.MonitorError): m.launch('early')
        m.start(timeout=1)
        self.assertEqual(m.launch('allowed'), 'synthetic-child')
        r = m.close(timeout=1)
        self.assertEqual(w.calls[0], 'sample')
        self.assertTrue(r['initialSampleObserved']); self.assertTrue(r['cleanupComplete'])
        self.assertFalse(r['samplingIsHardLimit']); self.assertFalse(r['executionAuthorized'])
        self.assertTrue(r['requestStopReturned']); self.assertEqual(r['admissionFence'], 'NOT_SUPPLIED')
        self.assertEqual(r['operationsClassification'], 'NOT_SUPPLIED')
        self.assertTrue(r['threadSafeLaunchRequired'])
        self.assertTrue(r['lifecycleLockProvided'])
        self.assertEqual(r['adapterLockUsage'], 'NOT_SUPPLIED')
        self.assertEqual(r['originalLaunchIdentity'], 'NOT_SUPPLIED')
        self.assertEqual(r['launchIntervalSampling'], 'NOT_SUPPLIED')
        self.assertEqual(r['childIdentityCompleteness'], 'NOT_SUPPLIED')
        self.assertEqual(r['closeThreadStartHardBound'], 'NOT_SUPPLIED')
        r['cleanupDebt'].append('caller mutation')
        self.assertEqual(m.close(timeout=1)['cleanupDebt'], [])
        self.assertEqual(w.calls.count('stop'), 1)
        with self.assertRaises(module.MonitorError): m.launch('closed')

    def test_sample_error_is_first_and_stop_error_is_debt(self):
        w = Window()
        w.sample = mock.Mock(side_effect=ValueError('original sample'))
        w.stop = mock.Mock(side_effect=OSError('stop failed'))
        m = self.monitor(w)
        with self.assertRaisesRegex(module.MonitorError, 'original sample'): m.start(timeout=1)
        with self.assertRaises(module.MonitorError): m.launch('blocked')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'sample')
        self.assertEqual(r['firstCause']['message'], 'original sample')
        self.assertEqual(r['cleanupDebt'][0]['action'], 'window-stop')
        self.assertFalse(r['cleanupComplete'])
        self.assertNotIn(('launch', 'blocked'), w.calls)

    def test_only_same_monitor_unchanged_check_wrapper_resolves_original(self):
        w = Window(); original = OSError('original sampling error')
        w.sample = mock.Mock(side_effect=original)
        m = self.monitor(w)
        with self.assertRaises(module.MonitorError) as caught: m.start(timeout=1)
        wrapped = caught.exception
        self.assertIs(wrapped.__cause__, original)
        failure = m.original_failure(wrapped)
        self.assertEqual((failure['action'], failure['errorType'], failure['message']),
                         ('sample', 'OSError', 'original sampling error'))
        self.assertIsInstance(failure['observedMonotonicNs'], int)
        self.assertIsNone(self.monitor(Window()).original_failure(wrapped))
        self.assertIsNone(m.original_failure(module.MonitorError(str(wrapped))))
        forged = module.MonitorError(str(wrapped))
        forged._monitor_token = wrapped._monitor_token
        forged._original_error = wrapped._original_error
        forged._first_snapshot = wrapped._first_snapshot
        forged.__cause__ = original
        self.assertIsNone(m.original_failure(forged))
        failure['message'] = 'caller modification'
        self.assertEqual(m.original_failure(wrapped)['message'], 'original sampling error')
        wrapped._first_snapshot = ()
        self.assertIsNone(m.original_failure(wrapped))
        m.close(timeout=1)

    def test_original_failure_rejects_changed_cause(self):
        w = Window(); w.sample = mock.Mock(side_effect=ValueError('source'))
        m = self.monitor(w)
        with self.assertRaises(module.MonitorError) as caught: m.start(timeout=1)
        wrapped = caught.exception; wrapped.__cause__ = ValueError('source')
        self.assertIsNone(m.original_failure(wrapped)); m.close(timeout=1)

    def test_wrapper_bookkeeping_failure_does_not_replace_original_cause(self):
        w = Window(); original = OSError('original sample first')
        w.sample = mock.Mock(side_effect=original)
        m = self.monitor(w)
        class BrokenRegistry:
            def __setitem__(self, key, value): raise MemoryError('registry unavailable')
        m._issued_failures = BrokenRegistry()
        with self.assertRaises(OSError) as caught: m.start(timeout=1)
        self.assertIs(caught.exception, original)
        self.assertTrue(any('wrapper registration failed' in note for note in original.__notes__))
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['message'], 'original sample first')

    def test_first_sample_timeout_never_grants_launch_or_false_cleanup(self):
        w = Window(); entered = threading.Event(); release = threading.Event()
        def sample():
            entered.set(); release.wait(2)
        w.sample = sample; m = self.monitor(w)
        try:
            with self.assertRaises(TimeoutError): m.start(timeout=.05)
            self.assertTrue(entered.is_set())
            with self.assertRaises(module.MonitorError): m.launch('blocked')
            r = m.close(timeout=.05)
            self.assertEqual(r['firstCause']['action'], 'first-sample-timeout')
            self.assertFalse(r['monitorRetired']); self.assertFalse(r['cleanupComplete'])
            self.assertIn('stop NOT_ATTEMPTED', r['cleanupDebt'][0])
            self.assertTrue(w.stop_requested.is_set())
            self.assertFalse(w.stopped.is_set())
        finally:
            release.set(); m._thread.join(1)

    def test_failure_after_initial_success_stops_further_launch(self):
        w = Window(); failed = threading.Event(); allow_failure = threading.Event(); calls = [0]
        def sample():
            calls[0] += 1
            if calls[0] > 1:
                if not allow_failure.wait(1): raise TimeoutError('test did not release sample')
                failed.set(); raise OSError('later sample')
        w.sample = sample; m = self.monitor(w); m.start(timeout=1)
        allow_failure.set()
        self.assertTrue(failed.wait(1)); self.assertTrue(m._finish.wait(1))
        with self.assertRaisesRegex(module.MonitorError, 'later sample'): m.launch('blocked')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'sample')
        self.assertTrue(r['monitorRetired']); self.assertTrue(r['cleanupComplete'])

    def test_blocked_launch_is_not_claimed_as_observed(self):
        w = Window(); entered = threading.Event(); release = threading.Event(); errors = []
        def launch(name, *, thread_safe):
            self.assertTrue(thread_safe)
            entered.set(); release.wait(2); return 'synthetic-child'
        w.launch = launch; m = self.monitor(w); m.start(timeout=1)
        def execute():
            try: m.launch('held')
            except BaseException as e: errors.append(e)
        t = threading.Thread(target=execute); t.start()
        try:
            self.assertTrue(entered.wait(1))
            r = m.close(timeout=.05)
            self.assertFalse(r['cleanupComplete'])
            self.assertEqual(r['launchIntervalSampling'], 'NOT_SUPPLIED')
            self.assertTrue(r['cleanupDebt'])
            self.assertTrue(w.stop_requested.is_set(), 'stop request must not wait for blocked launch')
        finally:
            release.set(); t.join(1)
            # A stop worker may have been retained after its bounded wait.
            if m._stop_thread is not None: m._stop_thread.join(1)
        self.assertFalse(t.is_alive())
        self.assertTrue(errors)

    def test_launch_error_remains_first_even_if_stop_fails(self):
        w = Window(); w.launch = mock.Mock(side_effect=ValueError('launch failed'))
        w.stop = mock.Mock(side_effect=OSError('cleanup failed'))
        m = self.monitor(w); m.start(timeout=1)
        with self.assertRaisesRegex(ValueError, 'launch failed'): m.launch('x')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'launch')
        self.assertEqual(r['firstCause']['message'], 'launch failed')
        self.assertEqual(r['cleanupDebt'][0]['message'], 'cleanup failed')

    def test_launch_lock_timeout_does_not_start_child(self):
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        held = threading.Event(); release = threading.Event()
        def hold():
            with w.lifecycle_lock:
                held.set(); release.wait(2)
        holder = threading.Thread(target=hold); holder.start()
        try:
            self.assertTrue(held.wait(1))
            with self.assertRaises(TimeoutError): m.launch('blocked', monitor_timeout=.05)
        finally:
            release.set(); holder.join(1)
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'launch-lock')
        self.assertNotIn(('launch', 'blocked'), w.calls)

    def test_legacy_preexec_window_is_refused_before_launch(self):
        w = Window(); called = []
        def old_launch(name):
            called.append(name)
            return 'legacy-child'
        w.launch = old_launch
        m = self.monitor(w); m.start(timeout=1)
        with self.assertRaises(TypeError): m.launch('forbidden')
        r = m.close(timeout=1)
        self.assertEqual(called, [])
        self.assertEqual(r['firstCause']['action'], 'launch')
        self.assertEqual(r['originalLaunchIdentity'], 'NOT_SUPPLIED')

    def test_missing_or_replaced_original_lock_refuses_operations(self):
        w = Window(); w.lifecycle_lock = threading.Lock()
        with self.assertRaises(TypeError): self.monitor(w)
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        with w.lifecycle_lock:
            w.lifecycle_lock = threading.RLock()
            with self.assertRaisesRegex(RuntimeError, 'lock changed'): m.launch('forbidden')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'launch-lock')
        self.assertFalse(r['cleanupComplete'])
        self.assertNotIn(('launch', 'forbidden'), w.calls)

    def test_incomplete_stop_is_first_cause_when_no_earlier_error(self):
        w = Window(); w.stop = mock.Mock(return_value=False)
        m = self.monitor(w); m.start(timeout=1); r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'window-stop')
        self.assertFalse(r['cleanupComplete']); self.assertTrue(r['cleanupDebt'])

    def test_monitor_start_failure_does_not_grant_launch(self):
        w = Window(); m = self.monitor(w)
        with mock.patch.object(m._thread, 'start', side_effect=OSError('thread failure')):
            with self.assertRaisesRegex(OSError, 'thread failure'): m.start(timeout=1)
        with self.assertRaises(module.MonitorError): m.launch('blocked')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'monitor-start')
        self.assertFalse(r['cleanupComplete'])
        self.assertEqual(r['monitorRetired'], 'UNKNOWN')
        self.assertFalse(w.stopped.is_set())

    def test_close_while_original_thread_start_is_pending_is_unknown(self):
        w = Window(); m = self.monitor(w); entered = threading.Event(); release = threading.Event(); errors = []
        original = m._thread.start
        def delayed_start():
            entered.set(); release.wait(2); original()
        def start():
            try: m.start(timeout=1)
            except BaseException as e: errors.append(e)
        with mock.patch.object(m._thread, 'start', side_effect=delayed_start):
            t = threading.Thread(target=start); t.start()
            try:
                self.assertTrue(entered.wait(1))
                r = m.close(timeout=.05)
                self.assertEqual(r['monitorRetired'], 'UNKNOWN'); self.assertFalse(r['cleanupComplete'])
                self.assertIn('start pending or unconfirmed', r['cleanupDebt'][0])
                self.assertFalse(w.stopped.is_set())
            finally:
                release.set(); t.join(1)
                if m._thread.ident is not None: m._thread.join(1)
        self.assertFalse(t.is_alive()); self.assertTrue(errors)

    def test_thread_start_interrupted_after_real_start_remains_unknown(self):
        w = Window(); m = self.monitor(w); original = m._thread.start
        def interrupted():
            original()
            raise InterruptedError('start return unconfirmed')
        with mock.patch.object(m._thread, 'start', side_effect=interrupted):
            with self.assertRaises(InterruptedError): m.start(timeout=1)
        m._thread.join(1)
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'monitor-start')
        self.assertEqual(r['monitorRetired'], 'UNKNOWN'); self.assertFalse(r['cleanupComplete'])

    def test_sample_wait_failure_notifies_owner_during_held_launch(self):
        w = Window(); wait_entered = threading.Event(); fail_wait = threading.Event()
        launch_entered = threading.Event(); release_launch = threading.Event(); errors = []
        def sample_wait(_):
            wait_entered.set(); fail_wait.wait(2); raise OSError('original wait failed')
        def launch(name, *, thread_safe):
            launch_entered.set(); release_launch.wait(2)
            if w.stop_requested.is_set(): raise InterruptedError('owner saw stop')
            return 'synthetic-child'
        w.launch = launch; m = self.monitor(w); m._finish.wait = sample_wait
        m.start(timeout=1); self.assertTrue(wait_entered.wait(1))
        def run_launch():
            try: m.launch('held')
            except BaseException as e: errors.append(e)
        t = threading.Thread(target=run_launch); t.start()
        try:
            self.assertTrue(launch_entered.wait(1)); fail_wait.set()
            self.assertTrue(w.stop_requested.wait(1), 'observer failure must notify adapter while launch holds lock')
        finally:
            release_launch.set(); t.join(1)
        self.assertTrue(errors)
        self.assertIsInstance(errors[0], InterruptedError)
        self.assertEqual(str(errors[0]), 'owner saw stop')
        original = m.observed_failure()
        self.assertEqual(original['action'], 'sample-wait')
        self.assertEqual(original['errorType'], 'OSError')
        self.assertEqual(original['message'], 'original wait failed')
        self.assertIsInstance(original['observedMonotonicNs'], int)
        original['message'] = 'changed by caller'
        self.assertEqual(m.observed_failure()['message'], 'original wait failed')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'sample-wait')
        self.assertEqual(r['failureFence'], 'EVENT_SET_RETURNED')
        self.assertEqual(r['launchIntervalSampling'], 'NOT_SUPPLIED')

    def test_sample_failure_is_latched_before_competing_launch_enters_owner(self):
        w = Window(); allow_second = threading.Event(); before_latch = threading.Event()
        release_latch = threading.Event(); launch_done = threading.Event(); errors = []; calls = [0]
        original_error = OSError('original sample before launch')
        def sample():
            calls[0] += 1
            if calls[0] > 1:
                if not allow_second.wait(2): raise TimeoutError('test did not release sample')
                raise original_error
        w.sample = sample; m = self.monitor(w); original_fail = m._fail
        def pause_before_latch(action, error):
            if action == 'sample':
                before_latch.set(); release_latch.wait(2)
            return original_fail(action, error)
        m._fail = pause_before_latch
        m.start(timeout=1); allow_second.set()
        self.assertTrue(before_latch.wait(1))
        def launch():
            try: m.launch('must-not-enter')
            except BaseException as error: errors.append(error)
            finally: launch_done.set()
        worker = threading.Thread(target=launch); worker.start()
        try:
            self.assertFalse(launch_done.wait(.03))
            self.assertNotIn(('launch', 'must-not-enter'), w.calls)
        finally:
            release_latch.set(); worker.join(1)
        self.assertFalse(worker.is_alive()); self.assertEqual(len(errors), 1)
        restored = m.original_failure(errors[0])
        self.assertEqual(restored['action'], 'sample')
        self.assertEqual(restored['errorType'], 'OSError')
        self.assertEqual(restored['message'], 'original sample before launch')
        self.assertIs(errors[0].__cause__, original_error)
        self.assertNotIn(('launch', 'must-not-enter'), w.calls)
        self.assertEqual(m.close(timeout=1)['firstCause']['message'], 'original sample before launch')

    def test_sample_thrown_before_launch_timeout_but_observed_after_it(self):
        w = Window(); allow_second = threading.Event(); sample_thrown = threading.Event()
        release_latch = threading.Event(); calls = [0]
        original_error = OSError('sample physically raised before timeout')
        def sample():
            calls[0] += 1
            if calls[0] > 1:
                if not allow_second.wait(2): raise TimeoutError('test did not release sample')
                raise original_error
        w.sample = sample; m = self.monitor(w); original_fail = m._fail
        def pause_before_latch(action, error):
            if action == 'sample':
                self.assertIs(error, original_error)
                sample_thrown.set(); release_latch.wait(2)
            return original_fail(action, error)
        m._fail = pause_before_latch
        m.start(timeout=1); allow_second.set()
        self.assertTrue(sample_thrown.wait(1))
        try:
            with self.assertRaises(TimeoutError):
                m.launch('must-not-enter', monitor_timeout=.05)
        finally:
            release_latch.set()
        m._thread.join(1)
        self.assertFalse(m._thread.is_alive())
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'launch-lock')
        self.assertEqual(r['firstCauseBasis'], 'FIRST_OBSERVED_BY_MONITOR')
        self.assertEqual(r['concurrentUnlatchedFailureOrder'], 'UNKNOWN')
        self.assertNotIn(('launch', 'must-not-enter'), w.calls)

    def test_unexpected_monitor_retirement_is_not_launch_admission(self):
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        with mock.patch.object(m._thread, 'is_alive', return_value=False):
            with self.assertRaisesRegex(module.MonitorError, 'unexpectedly inactive'): m.check()
        self.assertTrue(w.stop_requested.is_set())
        self.assertEqual(m.close(timeout=1)['firstCause']['action'], 'monitor-retired')

    def test_original_adapter_stop_blocks_later_launch(self):
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        w.request_stop()
        with self.assertRaises(module.MonitorError): m.launch('forbidden')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'adapter-stop-requested')
        self.assertNotIn(('launch', 'forbidden'), w.calls)

    def test_concurrent_normal_close_is_not_recorded_as_monitor_failure(self):
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        entered = threading.Event(); release = threading.Event(); done = threading.Event()
        original = m._finish.is_set; errors = []; result = []
        def inspect_state():
            if threading.current_thread().name == 'original-check-control':
                entered.set(); release.wait(2)
            return original()
        def check():
            try: m.check()
            except BaseException as e: errors.append(e)
        def close():
            try: result.append(m.close(timeout=1))
            finally: done.set()
        with mock.patch.object(m._finish, 'is_set', side_effect=inspect_state):
            a = threading.Thread(target=check, name='original-check-control'); a.start()
            try:
                self.assertTrue(entered.wait(1))
                b = threading.Thread(target=close); b.start()
                self.assertFalse(done.wait(.03), 'close must wait for current metadata check')
            finally:
                release.set(); a.join(1)
                if 'b' in locals(): b.join(1)
        self.assertFalse(errors); self.assertEqual(len(result), 1)
        self.assertIsNone(result[0]['firstCause'])

    def test_launch_lock_interrupted_after_acquire_is_unknown(self):
        w = Window(); m = self.monitor(w); m.start(timeout=1)
        def interrupted(_):
            m._window_lock.acquire()
            raise InterruptedError('lock return interrupted')
        try:
            with mock.patch.object(m, '_acquire_launch', side_effect=interrupted):
                with self.assertRaises(InterruptedError): m.launch('forbidden')
        finally:
            m._window_lock.release()  # Test harness resolves the injected lock.
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['action'], 'launch-lock')
        self.assertIn('launch lock acquisition ownership UNKNOWN', r['cleanupDebt'])
        self.assertFalse(r['cleanupComplete'])

    def test_lock_release_failure_does_not_replace_launch_error(self):
        w = Window(); w.launch = mock.Mock(side_effect=ValueError('original launch'))
        m = self.monitor(w); m.start(timeout=1); original = m._release_launch
        def failed_release():
            original()
            raise OSError('release failure')
        with mock.patch.object(m, '_release_launch', side_effect=failed_release):
            with self.assertRaisesRegex(ValueError, 'original launch'): m.launch('x')
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['message'], 'original launch')
        self.assertEqual(r['cleanupDebt'][0]['action'], 'launch-lock-release')

    def test_interrupted_first_publication_preserves_original_and_unknown_time(self):
        for stage in ('before-value', 'after-value'):
            with self.subTest(stage=stage):
                w = Window(); m = self.monitor(w); original = OSError('original sample failure')
                def interrupted(value, error):
                    if stage == 'after-value':
                        m._first = value
                    raise InterruptedError('first publication interrupted')
                with mock.patch.object(m, '_publish_first', side_effect=interrupted):
                    with self.assertRaises(InterruptedError):
                        m._fail('sample', original)
                m._fail('sample-wait', ValueError('later failure'))
                snapshot = m.observed_failure()
                self.assertEqual(snapshot['action'], 'sample')
                self.assertEqual(snapshot['message'], 'original sample failure')
                self.assertIsNone(snapshot['observedMonotonicNs'])
                with self.assertRaises(module.MonitorError) as caught:
                    m.check()
                self.assertIs(caught.exception.__cause__, original)
                self.assertEqual(m.original_failure(caught.exception), snapshot)
                receipt = m.close(timeout=1)
                self.assertEqual(receipt['firstCause'], snapshot)
                self.assertTrue(receipt['firstObservationInProgress'])
                self.assertIn('original monitor failure publication UNKNOWN', receipt['cleanupDebt'])
                self.assertFalse(receipt['cleanupComplete'])

    def test_monitor_join_failure_preserves_earlier_sample_error(self):
        w = Window(); w.sample = mock.Mock(side_effect=ValueError('first'))
        m = self.monitor(w)
        with self.assertRaises(module.MonitorError): m.start(timeout=1)
        m._thread.join(1)
        with mock.patch.object(m._thread, 'join', side_effect=OSError('join failed')):
            r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['message'], 'first')
        self.assertEqual(r['cleanupDebt'][0]['action'], 'monitor-join')
        self.assertFalse(r['cleanupComplete'])

    def test_request_stop_failure_preserves_prior_sample_failure(self):
        w = Window(); w.sample = mock.Mock(side_effect=ValueError('sample first'))
        w.request_stop = mock.Mock(side_effect=OSError('request failed'))
        m = self.monitor(w)
        with self.assertRaises(module.MonitorError): m.start(timeout=1)
        r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['message'], 'sample first')
        self.assertEqual(r['cleanupDebt'][0]['action'], 'request-stop')
        self.assertFalse(r['requestStopReturned']); self.assertFalse(r['cleanupComplete'])

    def test_request_stop_timeout_is_bounded_and_unknown(self):
        w = Window(); entered = threading.Event(); release = threading.Event()
        def blocked(): entered.set(); release.wait(2)
        w.request_stop = blocked; m = self.monitor(w); m.start(timeout=1)
        try:
            r = m.close(timeout=.05)
            self.assertTrue(entered.is_set())
            self.assertEqual(r['firstCause']['action'], 'request-stop')
            self.assertIsNone(r['requestStopReturned']); self.assertFalse(r['cleanupComplete'])
            self.assertEqual(r['admissionFence'], 'NOT_SUPPLIED')
        finally:
            release.set()
            if m._request_thread is not None: m._request_thread.join(1)

    def test_unconfirmed_worker_start_is_not_claimed_retired(self):
        for name, field in (('business-original-request-stop', 'requestWorkerRetired'),
                            ('business-original-window-stop', 'stopWorkerRetired')):
            with self.subTest(worker=name):
                w = Window(); m = self.monitor(w); m.start(timeout=1)
                original = threading.Thread.start
                def interrupted(thread):
                    original(thread)
                    if thread.name == name:
                        raise InterruptedError('original thread start return UNKNOWN')
                with mock.patch.object(threading.Thread, 'start', new=interrupted):
                    r = m.close(timeout=1)
                if m._request_thread is not None and m._request_thread.ident is not None: m._request_thread.join(1)
                if m._stop_thread is not None and m._stop_thread.ident is not None: m._stop_thread.join(1)
                self.assertIsNone(r[field]); self.assertFalse(r['cleanupComplete'])
                self.assertEqual(r['firstCause']['errorType'], 'InterruptedError')

    def test_stop_event_failure_is_retained_without_replacing_sample_cause(self):
        w = Window(); w.sample = mock.Mock(side_effect=ValueError('original sample'))
        m = self.monitor(w)
        with mock.patch.object(w.stop_requested, 'set', side_effect=OSError('stop event failed')):
            with self.assertRaises(module.MonitorError): m.start(timeout=1)
            r = m.close(timeout=1)
        self.assertEqual(r['firstCause']['message'], 'original sample')
        self.assertEqual(r['failureFence'], 'UNKNOWN')
        self.assertTrue(any(isinstance(x, dict) and x.get('action') == 'failure-stop-event'
                            for x in r['cleanupDebt']))

    def test_limits_and_unstarted_close(self):
        w = Window(); m = self.monitor(w)
        for value in (0, -1, True, 31, float('nan')):
            with self.assertRaises(ValueError): m.start(timeout=value)
        r = m.close(timeout=1)
        self.assertFalse(r['initialSampleObserved']); self.assertTrue(r['cleanupComplete'])
        with self.assertRaises(module.MonitorError): m.start(timeout=1)

    def test_original_pending_and_monitor_share_lock_and_original_fd_inputs(self):
        owner_spec = importlib.util.spec_from_file_location('original_business_controls', Path(__file__).with_name('test_pq_business_data_guard.py'))
        owner_tests = importlib.util.module_from_spec(owner_spec); owner_spec.loader.exec_module(owner_tests)
        guard = owner_tests.guard
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); (root / 'public').mkdir()
            window = owner_tests.FakeWindow(root)
            window.work = window.source = root; window.env = dict(os.environ)
            window.known = {}; window.logs = []
            first = os.open(root, os.O_RDONLY); second = os.open(root, os.O_RDONLY)
            self.addCleanup(os.close, first); self.addCleanup(os.close, second)
            anchors = []; children = []
            def bind(process):
                value = owner_tests.PendingLaunchControls.Anchor(process); anchors.append(value); return value
            def launch(*args, **kwargs):
                process = subprocess.Popen(*args, **kwargs); children.append(process); return process
            command = [sys.executable, '-c',
                       'import os,stat,sys; assert all(stat.S_ISDIR(os.fstat(int(x)).st_mode) for x in sys.argv[1:])',
                       str(first), str(second)]
            try:
                record = guard.supervise_pending(window, command, 1 << 20, module.BusinessMonitor,
                    root_fds=(first, second), _popen=launch, _bind=bind,
                    _command=lambda argv, cpus, limit: argv)
                self.assertEqual(record['directChild']['rawReturnCode'], 0)
                self.assertEqual(record['directChild']['descendants'], 'NOT_SUPPLIED')
                self.assertTrue(record['monitor']['initialSampleObserved'])
                self.assertEqual(record['monitor']['adapterLockUsage'], 'NOT_SUPPLIED')
                self.assertEqual(record['monitor']['launchIntervalSampling'], 'NOT_SUPPLIED')
                self.assertFalse(record['cleanupComplete'])
                self.assertFalse(record['executionAuthorized'])
                self.assertEqual(len(anchors), 1); self.assertEqual(anchors[0].closes, 1)
                os.fstat(first); os.fstat(second)  # Parent still owns original FDs.
            finally:
                for child in children:
                    if child.poll() is None: child.terminate(); child.wait(timeout=1)

    def test_original_pending_preserves_nonzero_child_result_before_cleanup(self):
        owner_spec = importlib.util.spec_from_file_location('original_business_error_controls', Path(__file__).with_name('test_pq_business_data_guard.py'))
        owner_tests = importlib.util.module_from_spec(owner_spec); owner_spec.loader.exec_module(owner_tests)
        guard = owner_tests.guard
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); (root / 'public').mkdir()
            window = owner_tests.FakeWindow(root)
            window.work = window.source = root; window.env = dict(os.environ)
            window.known = {}; window.logs = []; children = []
            def launch(*args, **kwargs):
                process = subprocess.Popen(*args, **kwargs); children.append(process); return process
            try:
                record = guard.supervise_pending(window, [sys.executable, '-c', 'raise SystemExit(7)'], 1 << 20,
                    module.BusinessMonitor, _popen=launch, _bind=owner_tests.PendingLaunchControls.Anchor,
                    _command=lambda argv, cpus, limit: argv)
                self.assertIn('raw return code 7', record['firstCause'])
                self.assertEqual(record['directChild']['rawReturnCode'], 7)
                self.assertFalse(record['cleanupComplete']); self.assertFalse(record['executionAuthorized'])
            finally:
                for child in children:
                    if child.poll() is None: child.terminate(); child.wait(timeout=1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
