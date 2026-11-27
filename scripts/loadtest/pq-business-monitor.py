#!/usr/bin/env python3
"""Bounded observer for the original Window; not a resource qualification.

The original Window is not thread-safe. All calls here share the lifecycle
RLock provided by the owned Window adapter. A blocked launch therefore blocks
sampling: the launch interval, unobserved short-lived descendants, and any
peaks between samples remain UNKNOWN. This module never enables a business
operation or claims a hard resource limit.

The ce009 Window uses Python preexec_fn and cannot safely launch after a
monitor thread starts. A caller must bind an independently verified original
Window that supports the Perf thread_safe=True launch contract. Merely having
that keyword does not prove source identity or qualify a production process.
"""
import copy
import sys
import threading
import time
import weakref


class MonitorError(RuntimeError):
    """The original observation or cleanup did not complete."""


def _detail(action, error):
    try:
        message = str(error)
    except BaseException:
        message = '<unavailable>'
    return {'action': action, 'errorType': type(error).__name__, 'message': message}


def _freeze_failure(value):
    return tuple((key, type(value[key]), value[key]) for key in sorted(value))


class BusinessMonitor:
    """Serialize one original Window and retain first failure/cleanup debt."""

    def __init__(self, window, *, interval=0.2):
        if not all(callable(getattr(window, name, None)) for name in ('sample', 'launch', 'request_stop', 'stop')):
            raise TypeError('owned adapter sample/launch/request_stop/stop required')
        shared_lock = getattr(window, 'lifecycle_lock', None)
        if type(shared_lock) is not type(threading.RLock()):
            raise TypeError('owned adapter lifecycle RLock required')
        stop_event = getattr(window, 'stop_requested', None)
        if type(stop_event) is not threading.Event:
            raise TypeError('owned adapter stop Event required')
        if type(interval) not in (int, float) or not 0 < interval <= 1:
            raise ValueError('bounded sample interval required')
        self.window = window
        self.interval = interval
        self._window_lock = shared_lock
        self._stop_event = stop_event
        self._state_lock = threading.Lock()
        self._finish = threading.Event()
        self._initial = threading.Event()
        self._started = False
        self._start_pending = False
        self._start_confirmed = False
        self._initial_success = False
        self._closing = False
        self._closed = False
        self._first = None
        self._first_error = None
        self._first_pending = None
        self._failure_token = object()
        self._issued_failures = weakref.WeakKeyDictionary()
        self._debt = []
        self._failure_fence = 'NOT_OBSERVED'
        self._receipt = None
        self._request_thread = None
        self._stop_thread = None
        self._thread = threading.Thread(target=self._loop, name='business-original-window-monitor', daemon=True)

    def _first_locked(self, action, error):
        if self._first is None and self._first_pending is None:
            # Retain the original exception before sampling the clock or
            # publishing its formatted record. A later interruption must not
            # let a subsequent error replace this one.
            self._first_pending = (action, error)
            value = _detail(action, error)
            try:
                tick = time.monotonic_ns()
                value['observedMonotonicNs'] = tick if type(tick) is int and tick >= 0 else None
            except BaseException:
                value['observedMonotonicNs'] = None
            self._publish_first(value, error)
            self._first_pending = None

    def _publish_first(self, value, error):
        self._first = value
        self._first_error = error

    def _view_first_locked(self):
        if self._first_pending is not None:
            action, error = self._first_pending
            value = _detail(action, error)
            value['observedMonotonicNs'] = None
            return value, error
        return (None if self._first is None else dict(self._first)), self._first_error

    def _fail(self, action, error):
        with self._state_lock:
            self._first_locked(action, error)
        self._finish.set()
        self._initial.set()
        # Best-effort notification on the adapter's captured Event. This is
        # not atomic with a concurrent Popen or the adapter's final check; the
        # child may already have executed and its outcome remains UNKNOWN.
        try:
            self._stop_event.set()
            with self._state_lock:
                if self._failure_fence != 'UNKNOWN':
                    self._failure_fence = 'EVENT_SET_RETURNED'
        except BaseException as error:
            with self._state_lock:
                self._failure_fence = 'UNKNOWN'
                self._debt.append(_detail('failure-stop-event', error))

    def _loop(self):
        while not self._finish.is_set():
            try:
                if self._stop_event.is_set():
                    self._fail('adapter-stop-requested', InterruptedError('original adapter stop requested'))
                    return
                # Serializing against launch/stop protects the original Window,
                # but cannot observe a launch blocked while holding this lock.
                with self._window_lock:
                    if self._finish.is_set():
                        return
                    if getattr(self.window, 'lifecycle_lock', None) is not self._window_lock:
                        raise RuntimeError('original lifecycle lock changed')
                    if getattr(self.window, 'stop_requested', None) is not self._stop_event:
                        raise RuntimeError('original stop Event changed')
                    if self._stop_event.is_set():
                        self._fail('adapter-stop-requested', InterruptedError('original adapter stop requested'))
                        return
                    try:
                        self.window.sample()
                    except BaseException as error:
                        # Latch the observed sample failure while still holding
                        # the shared lifecycle lock. A competing launch must
                        # see that original failure before entering the adapter.
                        self._fail('sample', error)
                        return
                if self._stop_event.is_set() and not self._finish.is_set():
                    self._fail('adapter-stop-requested', InterruptedError('original adapter stop requested'))
                    return
                with self._state_lock:
                    if self._first is None and self._first_pending is None and not self._closing:
                        self._initial_success = True
                self._initial.set()
            except BaseException as error:
                self._fail('sample', error)
                return
            try:
                self._finish.wait(self.interval)
            except BaseException as error:
                self._fail('sample-wait', error)
                return

    @staticmethod
    def _timeout(timeout):
        if type(timeout) not in (int, float) or not 0 < timeout <= 30:
            raise ValueError('bounded positive timeout required')
        return float(timeout)

    def start(self, *, timeout):
        timeout = self._timeout(timeout)
        with self._state_lock:
            if self._started or self._closing:
                raise MonitorError('monitor already started or closing')
            self._started = True
            self._start_pending = True
        try:
            self._thread.start()
            with self._state_lock:
                self._start_confirmed = True
        except BaseException as error:
            self._fail('monitor-start', error)
            raise
        finally:
            with self._state_lock:
                self._start_pending = False
        try:
            ready = self._initial.wait(timeout)
        except BaseException as error:
            self._fail('monitor-start-wait', error)
            raise
        if not ready:
            error = TimeoutError('first original Window sample did not complete')
            self._fail('first-sample-timeout', error)
            raise error
        self.check()

    def check(self):
        inactive = None
        inactive_action = None
        with self._state_lock:
            first, first_error = self._view_first_locked()
            ready = self._initial_success and self._started and not self._closing
            # Read closing and thread state under the same metadata lock. A
            # normal concurrent close must not be recorded as an observer fault.
            if first is None and ready and self._stop_event.is_set():
                inactive_action = 'adapter-stop-requested'
                inactive = InterruptedError('original adapter stop requested')
                self._first_locked(inactive_action, inactive)
                first, first_error = self._view_first_locked()
            elif first is None and ready and (self._finish.is_set() or not self._thread.is_alive()):
                inactive_action = 'monitor-retired'
                inactive = RuntimeError('original monitor unexpectedly inactive')
                self._first_locked(inactive_action, inactive)
                first, first_error = self._view_first_locked()
        if inactive is not None:
            self._fail(inactive_action, inactive)
        if first is not None:
            try:
                wrapped = MonitorError(first['action'] + ': ' + first['errorType'] + ': ' + first['message'])
                wrapped._monitor_token = self._failure_token
                wrapped._original_error = first_error
                wrapped._first_snapshot = _freeze_failure(first)
                with self._state_lock:
                    self._issued_failures[wrapped] = (self._failure_token, first_error, wrapped._first_snapshot)
            except BaseException as error:
                # An evidence bookkeeping failure must not replace the
                # original observer failure in the caller's first cause.
                if first_error is None:
                    raise
                first_error.add_note('monitor wrapper registration failed: ' + type(error).__name__)
                raise first_error from error
            raise wrapped from first_error
        if not ready:
            raise MonitorError('first original sample has not succeeded or monitor is closing')

    def observed_failure(self):
        """Copy this instance's first observed failure, if any.

        Its monotonic timestamp identifies a local observation point only;
        it does not establish physical ordering or which actor set stop.
        """
        with self._state_lock:
            first, _ = self._view_first_locked()
            return copy.deepcopy(first)

    def original_failure(self, error):
        """Resolve only an unchanged check wrapper from this monitor instance.

        The timestamp is when this monitor first observed the event; it does not
        establish physical order relative to child process exit or other events.
        """
        with self._state_lock:
            first, first_error = self._view_first_locked()
            issued = self._issued_failures.get(error) if type(error) is MonitorError else None
            if (type(error) is not MonitorError or
                    issued is None or issued[0] is not self._failure_token or
                    issued[1] is not first_error or issued[2] != _freeze_failure(first or {}) or
                    getattr(error, '_monitor_token', None) is not self._failure_token or
                    first is None or
                    getattr(error, '_original_error', None) is not first_error or
                    error.__cause__ is not first_error or
                    getattr(error, '_first_snapshot', None) != _freeze_failure(first)):
                return None
            return copy.deepcopy(first)

    def _acquire_launch(self, timeout):
        return self._window_lock.acquire(timeout=timeout)

    def _release_launch(self):
        self._window_lock.release()

    def launch(self, *args, monitor_timeout=1, **kwargs):
        self.check()
        # The lock prevents the existing non-thread-safe Window.sample/launch
        # from racing. It deliberately does NOT promise sampling during Popen.
        timeout = self._timeout(monitor_timeout)
        if 'thread_safe' in kwargs:
            raise ValueError('monitor owns the thread-safe original launch mode')
        confirmed = False
        not_acquired = False
        try:
            acquired = self._acquire_launch(timeout)
            if acquired is False:
                not_acquired = True
                error = TimeoutError('original Window lock unavailable before launch')
                self._fail('launch-lock', error)
                raise error
            if acquired is not True:
                raise RuntimeError('original Window lock acquisition result UNKNOWN')
            confirmed = True
            if getattr(self.window, 'lifecycle_lock', None) is not self._window_lock:
                error = RuntimeError('original lifecycle lock changed')
                self._fail('launch-lock', error)
                raise error
            if getattr(self.window, 'stop_requested', None) is not self._stop_event:
                error = RuntimeError('original stop Event changed')
                self._fail('launch-fence', error)
                raise error
            self.check()
            try:
                # No Python preexec_fn is safe after another thread exists.
                # The ce009 Window lacks this keyword and therefore refuses
                # before it enters its Popen implementation.
                child = self.window.launch(*args, thread_safe=True, **kwargs)
            except BaseException as error:
                self._fail('launch', error)
                raise
        except BaseException as error:
            if not confirmed and not not_acquired:
                with self._state_lock:
                    self._debt.append('launch lock acquisition ownership UNKNOWN')
                self._fail('launch-lock', error)
            raise
        finally:
            if confirmed:
                original = sys.exc_info()[1]
                try:
                    self._release_launch()
                except BaseException as error:
                    with self._state_lock:
                        self._debt.append(_detail('launch-lock-release', error))
                    self._fail('launch-lock-release', error)
                    if original is None:
                        raise
                    original.add_note('original lifecycle lock release failed: ' + type(error).__name__)
        self.check()
        return child

    def close(self, *, timeout):
        """Stop once with best-effort timed joins; thread start is not bounded."""
        timeout = self._timeout(timeout)
        deadline = time.monotonic() + timeout
        with self._state_lock:
            if self._closed:
                return copy.deepcopy(self._receipt)
            if self._closing:
                raise MonitorError('monitor close already in progress')
            self._closing = True
        self._finish.set()
        # A concurrent start must wake even if its thread never reaches loop.
        self._initial.set()
        # The adapter contract makes request_stop a lock-free event fence.
        # Invoke it before waiting on the shared lifecycle lock, so an in-flight
        # Popen cannot publish after close. A bounded worker prevents a broken
        # adapter from indefinitely blocking this caller. The caller must verify
        # the exact adapter implementation; a method name is not evidence.
        request = {}
        def request_stop():
            try:
                self.window.request_stop()
                request['complete'] = True
            except BaseException as error:
                request['error'] = _detail('request-stop', error)
                request['error_object'] = error
        request_worker = threading.Thread(target=request_stop, name='business-original-request-stop', daemon=True)
        self._request_thread = request_worker
        request_start_confirmed = False
        try:
            request_worker.start()
            request_start_confirmed = True
            request_worker.join(max(0, deadline - time.monotonic()))
            if request_worker.is_alive():
                self._debt.append('original request-stop timed out; admission state UNKNOWN')
                self._fail('request-stop', TimeoutError('original request-stop timed out'))
            elif 'error' in request:
                self._debt.append(request['error'])
                with self._state_lock:
                    self._first_locked('request-stop', request['error_object'])
            elif not request.get('complete', False):
                self._debt.append('original request-stop incomplete')
                self._fail('request-stop', MonitorError('original request-stop incomplete'))
        except BaseException as error:
            self._debt.append(_detail('request-stop-thread', error))
            self._fail('request-stop-thread', error)
        try:
            with self._state_lock:
                start_confirmed = self._start_confirmed
            if start_confirmed and self._thread.ident is not None:
                self._thread.join(max(0, deadline - time.monotonic()))
        except BaseException as error:
            self._debt.append(_detail('monitor-join', error))
            self._fail('monitor-join', error)
        with self._state_lock:
            start_pending = self._start_pending
            start_unconfirmed = self._started and not self._start_confirmed
        # Thread.start may be interrupted before its return while an OS thread
        # is still being created. is_alive()==False is not retirement proof.
        monitor_retired = not start_pending and not start_unconfirmed and not self._thread.is_alive()
        monitor_retirement = 'UNKNOWN' if start_pending or start_unconfirmed else monitor_retired
        if not monitor_retired:
            reason = ('monitor start pending or unconfirmed' if start_pending or start_unconfirmed
                      else 'monitor retirement timed out')
            self._debt.append(reason + '; original Window stop NOT_ATTEMPTED')
            self._fail('monitor-retirement', TimeoutError(reason))
        else:
            outcome = {}
            def stop():
                try:
                    with self._window_lock:
                        if getattr(self.window, 'lifecycle_lock', None) is not self._window_lock:
                            raise RuntimeError('original lifecycle lock changed')
                        outcome['complete'] = self.window.stop() is True
                except BaseException as error:
                    outcome['error'] = _detail('window-stop', error)
                    outcome['error_object'] = error
            worker = threading.Thread(target=stop, name='business-original-window-stop', daemon=True)
            self._stop_thread = worker
            stop_start_confirmed = False
            try:
                worker.start()
                stop_start_confirmed = True
                worker.join(max(0, deadline - time.monotonic()))
                if worker.is_alive():
                    self._debt.append('original Window stop timed out; cleanup UNKNOWN')
                    self._fail('window-stop', TimeoutError('original Window stop timed out'))
                elif 'error' in outcome:
                    self._debt.append(outcome['error'])
                    with self._state_lock:
                        self._first_locked('window-stop', outcome['error_object'])
                elif not outcome.get('complete', False):
                    self._debt.append('original Window stop incomplete')
                    self._fail('window-stop', MonitorError('original Window stop incomplete'))
            except BaseException as error:
                self._debt.append(_detail('window-stop-thread', error))
                self._fail('window-stop-thread', error)
        with self._state_lock:
            first, _ = self._view_first_locked()
            first_pending = self._first_pending is not None
            if first_pending:
                self._debt.append('original monitor failure publication UNKNOWN')
            self._receipt = dict(firstCause=first,
                firstObservationInProgress=first_pending,
                firstCauseBasis='FIRST_OBSERVED_BY_MONITOR',
                concurrentUnlatchedFailureOrder='UNKNOWN',
                cleanupDebt=list(self._debt), monitorRetired=monitor_retirement,
                cleanupComplete=monitor_retired and not self._debt,
                initialSampleObserved=self._initial_success,
                requestStopReturned=(request.get('complete', False) if request_start_confirmed and not request_worker.is_alive() else None), admissionFence='NOT_SUPPLIED',
                failureFence=self._failure_fence,
                requestWorkerRetired=(not request_worker.is_alive()) if request_start_confirmed else None,
                stopWorkerRetired=(None if self._stop_thread is None or not stop_start_confirmed
                                   else not self._stop_thread.is_alive()),
                launchIntervalSampling='NOT_SUPPLIED', childIdentityCompleteness='NOT_SUPPLIED',
                threadSafeLaunchRequired=True, lifecycleLockProvided=True,
                adapterLockUsage='NOT_SUPPLIED', originalLaunchIdentity='NOT_SUPPLIED',
                closeThreadStartHardBound='NOT_SUPPLIED', samplingIsHardLimit=False,
                executionAuthorized=False, operationsClassification='NOT_SUPPLIED')
            self._closed = True
            return copy.deepcopy(self._receipt)
