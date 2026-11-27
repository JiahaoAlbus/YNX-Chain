#!/usr/bin/env python3
"""Fail-closed prototype for a Linux-owned business DATA operation.

The original sampled Window cannot prove every helper-reaped short-lived Go
child was observed.  The live entry is deliberately disabled until an owned,
reviewed process-birth/exit mechanism closes that gap.  No caller input or
environment variable can enable it.  This module grants no runtime authority.
"""
import argparse
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import threading
import time

LIVE_EXECUTION_READY = False
NOT_SUPPLIED = 'GO_SUBPROCESS_IDENTITY_NOT_SUPPLIED'
FLAGS = dict(sourceOnly=True, executionAuthorized=False, authorityGranted=False,
             publicDeployment=False, nodeStarted=False, runtimeExecuted=False,
             independentFinality=False, normalRunCompletion='NOT_SUPPLIED',
             clientSecurityQualification='NOT_SUPPLIED', cleanupScope='PROCESS_ONLY', directoryCustody='NOT_SUPPLIED',
             receiptWrite='NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED',
             initializationSubprocesses='NOT_SUPPLIED', monitorPrelaunchScope='BUSINESS_CHILD_ONLY')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def _error_detail(action, error):
    try:
        message = str(error)
    except BaseException as formatting:
        message = '<message unavailable: ' + type(formatting).__name__ + '>'
    return action + ': ' + type(error).__name__ + ': ' + message


def _note(error, detail):
    incomplete = False
    try:
        before = getattr(error, '__notes__', None)
        if before is not None and type(before) is not list:
            raise TypeError('original exception notes are not a list')
        count = 0 if before is None else len(before)
        error.add_note(detail)
        after = getattr(error, '__notes__', None)
        if type(after) is not list or len(after) != count + 1 or after[-1] != detail:
            incomplete = True
    except BaseException:
        incomplete = True
    if incomplete:
        try:
            error.__dict__['ynxCleanupNoteStatus'] = 'UNKNOWN'
        except BaseException:
            # Exceptions that refuse both notes and attributes cannot report
            # this debt; the original failure remains authoritative.
            pass


def _note_unknown(error):
    try:
        return error.__dict__.get('ynxCleanupNoteStatus') == 'UNKNOWN'
    except BaseException:
        # An uninspectable exception cannot establish cleanup reporting.
        return True


def canonical(path, directory):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path, 'canonical original path required')
    info = path.lstat()
    require((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)) and
            info.st_uid == os.geteuid() and not (info.st_mode & 0o022), 'protected original path required')
    if not directory:
        require(info.st_nlink == 1, 'original file must have one link')
    return path


def same_device(paths, device):
    require(all(path.stat().st_dev == device for path in paths), 'all read/write paths must share monitored volume')


def exact_source(root, commit):
    require(re.fullmatch('[0-9a-f]{40}', commit) is not None, 'exact source SHA required')
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], timeout=30).decode().strip()
    require(git('rev-parse', 'HEAD') == commit and
            git('status', '--porcelain', '--untracked-files=all') == '' and
            git('ls-files', '--others', '--ignored', '--exclude-standard') == '',
            'clean exact source required')
    paths = ('scripts/loadtest/pq-business-data-guard.py',
             'scripts/loadtest/pq-business-monitor.py',
             'scripts/loadtest/pq-source-artifact-intake.py',
             'scripts/verify/pq_fresh_business_data_v2.py',
             'scripts/verify/pq_fresh_client_data_v2.py',
             'scripts/verify/pq_fresh_client_same_run.py')
    for name in paths:
        path = canonical(root / name, False)
        raw = path.read_bytes()
        original = subprocess.check_output(['git', '-C', str(root), 'show', commit + ':' + name], timeout=30)
        require(raw == original, 'original guarded source bytes differ')
    return git('rev-parse', 'HEAD^{tree}')


def _root_fds_pair(root_fds):
    require(type(root_fds) is tuple and len(root_fds) == 2 and
            all(type(fd) is int and fd >= 0 for fd in root_fds) and root_fds[0] != root_fds[1],
            'two original root FDs required')
    for fd in root_fds:
        require(stat.S_ISDIR(os.fstat(fd).st_mode), 'original root FD must be a directory')


def _business_fds(fds):
    require(type(fds) is tuple and len(fds) == 5 and
            all(type(fd) is int and fd >= 0 for fd in fds) and len(set(fds)) == 5,
            'five original business directory FDs required')
    for fd in fds:
        require(stat.S_ISDIR(os.fstat(fd).st_mode), 'original business FD must be a directory')


def _open_root(path, supplied_fd):
    """Duplicate the caller's directory FD; matching bytes do not grant authority."""
    require(type(supplied_fd) is int and supplied_fd >= 0, 'original caller root FD required')
    fd = None
    duplication_attempted = False
    try:
        original = os.fstat(supplied_fd)
        duplication_attempted = True
        fd = os.dup(supplied_fd)
        opened, current = os.fstat(fd), path.lstat()
        require(stat.S_ISDIR(opened.st_mode) and opened.st_uid == os.geteuid() and
                not opened.st_mode & 0o022 and
                (opened.st_dev, opened.st_ino, opened.st_mode, opened.st_uid) ==
                (current.st_dev, current.st_ino, current.st_mode, current.st_uid) ==
                (original.st_dev, original.st_ino, original.st_mode, original.st_uid),
                'original root FD identity differs')
    except BaseException as original:
        if fd is None and duplication_attempted:
            _note(original, 'root FD duplication/handle status UNKNOWN')
        elif fd is not None:
            try:
                os.close(fd)
            except BaseException as close_error:
                _note(original, _error_detail('root FD close failed', close_error))
        raise
    return fd


def _check_root(path, fd):
    opened, current = os.fstat(fd), path.lstat()
    require(stat.S_ISDIR(opened.st_mode) and opened.st_uid == os.geteuid() and
            not opened.st_mode & 0o022 and
            (opened.st_dev, opened.st_ino, opened.st_mode, opened.st_uid) ==
            (current.st_dev, current.st_ino, current.st_mode, current.st_uid),
            'original root FD identity differs')


def _create_child(parent_fd, parent_path, name):
    """Create and hold a child below a borrowed parent; first-open custody is unknown."""
    require(name not in ('', '.', '..') and '/' not in name, 'single child name required')
    _check_root(parent_path, parent_fd)
    os.mkdir(name, 0o700, dir_fd=parent_fd)
    fd = None
    try:
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
        current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        opened = os.fstat(fd)
        require(stat.S_ISDIR(opened.st_mode) and opened.st_uid == os.geteuid() and
                stat.S_IMODE(opened.st_mode) == 0o700 and opened.st_dev == os.fstat(parent_fd).st_dev and
                (opened.st_dev, opened.st_ino, opened.st_mode, opened.st_uid) ==
                (current.st_dev, current.st_ino, current.st_mode, current.st_uid),
                'original child FD identity differs')
        _check_root(parent_path, parent_fd)
        _check_root(parent_path / name, fd)
    except BaseException as original:
        if fd is None:
            _note(original, 'child FD acquisition/handle status UNKNOWN')
        else:
            try:
                os.close(fd)
            except BaseException as close_error:
                _note(original, _error_detail('child FD close failed', close_error))
        raise
    return fd


def _close_root_handles(root_fds, record, inflight=None, *, names=None, states=None):
    """Attempt each original close once; never let cleanup replace a first cause."""
    require((names is None and states is None) or
            (type(names) is list and len(names) == len(root_fds) and type(states) is dict),
            'original root FD close identity required')
    close_first = None
    for index in reversed(range(len(root_fds))):
        fd = root_fds[index]
        if states is not None:
            # A signal after close and before acknowledgement leaves the
            # descriptor's state unknown; it must never be closed twice.
            states[names[index]] = 'UNKNOWN'
        try:
            os.close(fd)
            if states is not None:
                states[names[index]] = 'CLOSED'
        except BaseException as error:
            detail = _error_detail('original root FD close', error)
            if record is None:
                if inflight is not None:
                    _note(inflight, detail)
                elif close_first is None:
                    close_first = error
                else:
                    _note(close_first, detail)
            else:
                record['cleanupDebt'].append(detail)
                record['cleanupComplete'] = False
                if record['firstCause'] is None or record['firstCause'] == NOT_SUPPLIED:
                    record['firstCause'] = detail
    if close_first is not None:
        raise close_first


def fixed_invocation(args, source, operation, root_fds):
    _business_fds(root_fds)
    helper = source / 'scripts/verify/pq_fresh_business_data_v2.py'
    command = [sys.executable, '-B', str(helper), args.mode,
               '--protocol-root', str(source), '--signed-root', str(args.signed_root),
               '--binding', str(args.binding), '--capsule', str(args.capsule),
               '--capsule-sha256', args.capsule_sha256, '--contract', str(args.contract),
               '--scratch-parent', str(operation / '.private/scratch'),
               '--protocol-root-fd', str(root_fds[0]), '--signed-root-fd', str(root_fds[1]),
               '--scratch-parent-fd', str(root_fds[2]), '--output-parent-fd', str(root_fds[3]),
               '--capsule-root-fd', str(root_fds[4])]
    if args.mode == 'seal':
        command += ['--output', str(operation / '.private/supply')]
    else:
        command += ['--output', str(args.supply), '--source-sha256', args.source_sha256]
    return command


def checked_inputs(args):
    source = canonical(args.source, True)
    workspace = canonical(os.environ['GITHUB_WORKSPACE'], True)
    temp = canonical(os.environ['RUNNER_TEMP'], True)
    signed = canonical(args.signed_root, True)
    cap = canonical(args.capsule, True)
    binding = canonical(args.binding, False)
    contract = canonical(args.contract, False)
    operation = Path(args.operation)
    require(source == workspace and operation.is_absolute() and operation.parent == temp and
            not operation.exists() and not operation.is_symlink(), 'exact source and fresh job-owned operation required')
    require(re.fullmatch('[0-9a-f]{64}', args.capsule_sha256) is not None, 'independent capsule SHA required')
    paths = [source, temp, signed, cap, binding.parent, contract.parent]
    if args.mode == 'inspect':
        require(args.supply and args.source_sha256 and re.fullmatch('[0-9a-f]{64}', args.source_sha256),
                'inspect requires original supply and independent SHA')
        paths.append(canonical(args.supply, True))
    else:
        require(args.supply is None and args.source_sha256 is None, 'seal cannot take prior supply')
    for name in ('go', 'git'):
        executable = shutil.which(name)
        require(executable is not None, 'original tool executable required')
        paths.append(Path(executable).resolve(strict=True))
    paths.append(Path(sys.executable).resolve(strict=True))
    device = temp.stat().st_dev
    same_device(paths, device)
    require(all(path != operation and operation not in path.parents for path in paths), 'original input cannot be output')
    return source, temp, paths


def receipt(window, first, cleanup_debt):
    try:
        children = window.process_receipt()
    except BaseException as error:
        children = []
        detail = 'process receipt: ' + type(error).__name__ + ': ' + str(error)
        cleanup_debt.append(detail)
        if first is None:
            first = detail
    if first is None:
        first = NOT_SUPPLIED
    return dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=first,
                cleanupComplete=not cleanup_debt, cleanupDebt=cleanup_debt,
                processReceipts=children, sampleCount=len(window.samples),
                sampledPeakRSSBytes=window.peak_rss, sampledStorageBytes=window.peak_bytes,
                cpuAffinity=list(window.cpus), cpuTimeComplete=False,
                goChildIdentity='NOT_SUPPLIED', samplingIsHardLimit=False,
                receiptDurability='NOT_SUPPLIED', **FLAGS)


def supervise(window, command):
    """Orchestration shared with synthetic tests; no caller-chosen live entry."""
    first, cleanup_debt = None, []
    try:
        window.sample()
        child = window.launch('business-data', command)
        rows = [r for r in window.children if r['process'] is child]
        require(len(rows) == 1 and rows[0].get('startTicks') is not None,
                'original child process birth identity not observed')
        window.wait(child)
        window.sample()
    except BaseException as error:
        first = type(error).__name__ + ': ' + str(error)
    finally:
        try:
            if not window.stop():
                cleanup_debt.append('original Window cleanup incomplete')
        except BaseException as error:
            cleanup_debt.append('original Window cleanup: ' + type(error).__name__ + ': ' + str(error))
        if first is None and cleanup_debt:
            first = cleanup_debt[0]
    return receipt(window, first, cleanup_debt)


def setup_failure(window, error):
    """Retain a post-construction setup first cause and original cleanup debt."""
    first = type(error).__name__ + ': ' + str(error)
    debt = []
    try:
        if not window.stop():
            debt.append('original Window cleanup incomplete')
    except BaseException as cleanup_error:
        debt.append('original Window cleanup: ' + type(cleanup_error).__name__ + ': ' + str(cleanup_error))
    return receipt(window, first, debt)


def _proc_start_ticks(pid):
    """Read the observed Linux birth marker; absence is never an exit proof."""
    with open('/proc/%d/stat' % pid, 'rb') as source:
        raw = source.read(8193)
    require(0 < len(raw) <= 8192, 'bounded original proc stat required')
    end = raw.rfind(b')')
    require(end >= 0, 'original proc stat malformed')
    fields = raw[end + 2:].split()
    require(len(fields) > 19 and fields[19].isdigit(), 'original process start ticks missing')
    return int(fields[19])


class _OriginalPidfd:
    """A kernel handle to the observed PID; never signal a numeric PID."""
    def __init__(self, process):
        require(hasattr(os, 'pidfd_open') and hasattr(signal, 'pidfd_send_signal'),
                'original pidfd signal unavailable')
        pid = process.pid
        require(type(pid) is int and pid > 0, 'original child PID unavailable')
        before = _proc_start_ticks(pid)
        fd = os.pidfd_open(pid, 0)
        try:
            after = _proc_start_ticks(pid)
            with open('/proc/self/fdinfo/%d' % fd, 'rb') as source:
                raw = source.read(8193)
            require(len(raw) <= 8192, 'bounded original pidfd info required')
            rows = [line.split(b':', 1)[1].strip() for line in raw.splitlines()
                    if line.startswith(b'Pid:')]
            require(before == after and rows == [str(pid).encode()], 'original child identity changed')
        except BaseException as original:
            try:
                os.close(fd)
            except BaseException as close_error:
                _note(original, _error_detail('pidfd close failed', close_error))
            raise
        self.fd = fd
        self.start_ticks = before
        # Popen does not return a birth-bound pidfd. Another same-process
        # waiter could have reaped the original before this later observation.
        # The observed PID/fdinfo alone cannot authorize wait or signal.
        self.original_birth_bound = False

    def send(self, signum):
        signal.pidfd_send_signal(self.fd, signum, None, 0)

    def close(self):
        os.close(self.fd)


def _restricted_command(command, cpus, file_limit):
    # A monitor may already own threads: no Python preexec_fn in the child.
    # The shim applies the original Window limits before requesting target exec;
    # the Popen return alone does not prove that target exec succeeded.
    shim = ('import json,os,resource,sys\n'
            'os.sched_setaffinity(0,json.loads(sys.argv[1]))\n'
            'n=int(sys.argv[2]);resource.setrlimit(resource.RLIMIT_FSIZE,(n,n))\n'
            'os.execvpe(sys.argv[3],sys.argv[3:],os.environ)\n')
    return [sys.executable, '-I', '-c', shim, json.dumps(cpus), str(file_limit), *command]


class PendingDirectChild:
    """Own one direct handle while launch/stop race; no numeric PID signalling.

    This does not establish the unobservable Popen construction gap, the
    identity of grandchildren, hard resource limits, or directory custody.
    The normal business entry remains closed independently of this class.
    """
    def __init__(self, window, file_limit, *, _popen=None, _bind=None, _command=None, _after_popen=None,
                 _after_pidfd_detach=None):
        self.window = window
        self.file_limit = file_limit
        self._popen = subprocess.Popen if _popen is None else _popen
        self._default_binding = _bind is None
        self._bind = _OriginalPidfd if _bind is None else _bind
        self._command = _restricted_command if _command is None else _command
        self._after_popen = _after_popen
        self._after_pidfd_detach = _after_pidfd_detach
        self.lock = threading.RLock()
        self.lifecycle_lock = self.lock
        self.stop_requested = threading.Event()
        self.stop_lock_unavailable = threading.Event()
        self.closed = False
        self.pending = None
        self.process = None
        self.anchor = None
        self.pidfd_acquisition_attempted = False
        self.pidfd_close_status = 'NOT_ATTEMPTED'
        self.log = None
        self.log_close_attempted = False
        self.observed_start_ticks = None
        self.first = None
        self.first_observed_ns = None
        # An interrupted first-event publication cannot be reconstructed from
        # the supervisor's later observation of that interruption.
        self.first_in_progress = None
        self.debt = []

    def _failure(self, label, error):
        detail = _error_detail(label, error)
        if self.first is None and self.first_in_progress is None:
            self.first_in_progress = detail
            tick = _observation_tick()
            self.first_observed_ns = tick
            self.first = detail
            self.first_in_progress = None
        else:
            self.debt.append(detail)

    def sample(self):
        with self.lock:
            return self.window.sample()

    def launch(self, name, command, *, thread_safe=False, pass_fds=()):
        require(name == 'business-data' and thread_safe is True,
                'one thread-safe business direct launch required')
        require(type(command) is list and command and all(type(value) is str for value in command),
                'original direct command required')
        require(not self._default_binding, 'original spawn to pidfd binding NOT_SUPPLIED')
        require(pass_fds == () or type(pass_fds) is tuple, 'original inherited FD tuple required')
        if pass_fds:
            _business_fds(pass_fds)
        with self.lock:
            require(not self.closed and not self.stop_requested.is_set() and self.pending is None,
                    'business launch admission closed')
            self.window.sample()
            self.pending = {'state': 'PREPARING', 'process': None}
        process = None
        log = None
        log_attempted = False
        attempted = False
        try:
            log_path = self.window.work / 'public' / 'business-data.log'
            log_attempted = True
            log = open(log_path, 'xb', buffering=0)
            with self.lock:
                self.log = log
                self.window.logs.append(('business-data', log))
                os.fchmod(log.fileno(), 0o600)
                require(not self.closed and not self.stop_requested.is_set(), 'business launch cancelled before Popen')
                self.pending['state'] = 'POPEN_IN_PROGRESS'
                attempted = True
            actual = self._command(command, list(self.window.cpus), self.file_limit)
            process = self._popen(actual, cwd=self.window.source, env=self.window.env,
                                  stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                  start_new_session=True, preexec_fn=None, pass_fds=pass_fds)
            if self._after_popen is not None:
                self._after_popen(process)
            with self.lock:
                # Keep the exact returned handle before any identity or stop check.
                self.process = process
                self.pending['process'] = process
                row = dict(name='business-data', process=process, persistent=False,
                           command=list(command), startedNs=time.monotonic_ns(), startTicks=None)
                self.window.children.append(row)
                self.pending['state'] = 'BINDING'
                self.pidfd_acquisition_attempted = True
                self.anchor = self._bind(process)
                row['startTicks'] = self.anchor.start_ticks
                require(type(row['startTicks']) is int and row['startTicks'] >= 0,
                        'original direct child birth marker missing')
                self.observed_start_ticks = row['startTicks']
                require(getattr(self.anchor, 'original_birth_bound', False) is True,
                        'original spawn to pidfd binding NOT_SUPPLIED')
                self.window.known[process.pid] = row['startTicks']
                self.pending['state'] = 'BOUND'
                if self.closed or self.stop_requested.is_set():
                    raise InterruptedError('business launch cancelled before publication')
                self.window.sample()
                self.pending['state'] = 'PUBLISHED'
                return process
        except BaseException as error:
            with self.lock:
                if process is not None and self.process is None:
                    # Preserve the actual returned handle even if registration
                    # was interrupted before publication. It is not safe to
                    # wait or signal until its original identity is bound.
                    self.process = process
                    if self.pending is not None:
                        self.pending['process'] = process
                self._failure('business launch', error)
                self.closed = True
                if self.log is None and log is not None:
                    # open returned its original handle before a later failure;
                    # retain it so this operation can close it exactly once.
                    self.log = log
                if self.pending is not None and process is None and attempted:
                    # Popen may have created a child before raising/interrupting.
                    self.pending['state'] = 'UNKNOWN_POPEN'
                    self.debt.append('Popen construction identity NOT_SUPPLIED')
                elif self.pending is not None and process is None:
                    if log_attempted and log is None:
                        # open may have succeeded before asynchronous interruption
                        # prevented Python from receiving its handle.
                        self.pending['state'] = 'UNKNOWN_LOG_OPEN'
                        self.debt.append('original log open/handle NOT_SUPPLIED')
                    else:
                        self.pending['state'] = 'NOT_LAUNCHED'
                elif self.pending is not None and self.anchor is None:
                    self.pending['state'] = 'UNKNOWN_IDENTITY'
                    self.debt.append('original direct child identity NOT_SUPPLIED')
                    if self.pidfd_acquisition_attempted:
                        self.debt.append('pidfd handle/close status UNKNOWN')
                if self.anchor is not None:
                    self._retire_locked()
                elif not attempted:
                    self._close_log_locked()
            raise

    def _close_log_locked(self):
        if self.log is not None and not self.log_close_attempted:
            self.log_close_attempted = True
            try:
                self.log.close()
            except BaseException as error:
                self._failure('business log close', error)

    def _retire_locked(self):
        """Retire only the owned handle, serializing poll/wait and pidfd signal."""
        process, anchor = self.process, self.anchor
        if process is None or anchor is None:
            return False
        if getattr(anchor, 'original_birth_bound', False) is not True:
            if self.pending is not None:
                self.pending['state'] = 'UNKNOWN_SPAWN_BINDING'
            if 'original spawn to pidfd binding NOT_SUPPLIED' not in self.debt:
                self.debt.append('original spawn to pidfd binding NOT_SUPPLIED')
            # The descriptor itself is owned even though it cannot authorize
            # a poll or signal against the unbound child.
            self._close_anchor_locked()
            return False
        try:
            if process.poll() is None:
                try:
                    anchor.send(signal.SIGTERM)
                except ProcessLookupError:
                    if process.poll() is None:
                        raise
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    anchor.send(signal.SIGKILL)
                    process.wait(timeout=1)
            if self.pending is not None:
                self.pending['state'] = 'DIRECT_CHILD_RETIRED'
        except BaseException as error:
            self._failure('business direct-child cleanup', error)
            return False
        if not self._close_anchor_locked():
            return False
        self._close_log_locked()
        return True

    def _close_anchor_locked(self):
        anchor = self.anchor
        if anchor is None or self.pidfd_close_status != 'NOT_ATTEMPTED':
            return False
        # Record UNKNOWN before detaching or calling close. Interruption at
        # either boundary cannot make an ambiguous fd safe to close again.
        self.pidfd_close_status = 'UNKNOWN'
        self.anchor = None
        try:
            if self._after_pidfd_detach is not None:
                self._after_pidfd_detach(anchor)
            anchor.close()
        except BaseException as error:
            self._failure('business pidfd close', error)
            return False
        self.pidfd_close_status = 'CLOSED'
        return True

    def wait(self, *, check=None):
        while True:
            if check is not None:
                check()
            with self.lock:
                # The sampler uses this same lifecycle lock. Recheck after
                # acquiring it so a sample error observed while waiting for
                # the lock cannot be hidden by a subsequent child poll.
                if check is not None:
                    check()
                require(self.process is not None and self.anchor is not None, 'original child identity missing')
                require(getattr(self.anchor, 'original_birth_bound', False) is True,
                        'original spawn to pidfd binding NOT_SUPPLIED')
                if self.closed or self.stop_requested.is_set():
                    raise InterruptedError('business stop requested')
                status = self.process.poll()
                if status is not None:
                    require(status == 0, 'original business child raw return code ' + str(status))
                    return status
            time.sleep(.05)

    def request_stop(self):
        """Nonblocking fence even when the original launch lock is held."""
        self.stop_requested.set()

    def stop(self):
        self.request_stop()
        if not self.lock.acquire(timeout=1):
            self.stop_lock_unavailable.set()
            return False
        try:
            self.closed = True
            if self.pending is not None and self.pending['state'] == 'POPEN_IN_PROGRESS' and self.process is None:
                if 'Popen construction identity NOT_SUPPLIED' not in self.debt:
                    self.debt.append('Popen construction identity NOT_SUPPLIED')
                return False
            if self.pending is not None and self.pending['state'] == 'DIRECT_CHILD_RETIRED':
                # Direct child retirement does not prove subtree cleanup.
                return False
            if self.pending is not None and self.pending['state'] == 'UNKNOWN_PIDFD_CLOSE':
                return False  # Never retry an ambiguously closed fd.
            if self.process is not None and self.anchor is None:
                if 'original direct child identity NOT_SUPPLIED' not in self.debt:
                    self.debt.append('original direct child identity NOT_SUPPLIED')
                return False
            if self.anchor is not None:
                self._retire_locked()
                return False
            if self.pending is None or self.pending['state'] == 'NOT_LAUNCHED':
                self._close_log_locked()
            # Even if no direct child exists, the original Window's full
            # process-tree cleanup is not established by this adapter.
            return False
        finally:
            self.lock.release()

    def snapshot(self):
        if not self.lock.acquire(timeout=1):
            return dict(pendingState='UNKNOWN_LOCK_UNAVAILABLE', pid=None,
                        startTicks=None, firstCause='original lifecycle lock unavailable',
                        cleanupDebt=['original lifecycle lock unavailable'],
                        pidfdHandleStatus='UNKNOWN', directChildIdentity='NOT_SUPPLIED',
                        originalSpawnBinding='NOT_SUPPLIED', targetExec='NOT_SUPPLIED', descendants='NOT_SUPPLIED',
                        popenConstructionGap='NOT_SUPPLIED')
        try:
            debt = list(self.debt)
            if self.stop_lock_unavailable.is_set():
                debt.append('original lifecycle stop lock unavailable')
            raw_status = None if self.process is None else vars(self.process).get('returncode')
            if type(raw_status) is not int:
                raw_status = None
            state = None if self.pending is None else self.pending['state']
            fd_status = ('NOT_ATTEMPTED' if not self.pidfd_acquisition_attempted else
                         'UNKNOWN' if self.pidfd_close_status == 'UNKNOWN' else
                         'CLOSED' if self.pidfd_close_status == 'CLOSED' else
                         'UNKNOWN' if self.anchor is None else 'OBSERVED_OPEN')
            return dict(pendingState=None if self.pending is None else self.pending['state'],
                        pid=None if self.process is None else self.process.pid,
                        firstCause=self.first, firstObservedMonotonicNs=self.first_observed_ns, cleanupDebt=debt,
                        firstObservationInProgress=self.first_in_progress,
                        startTicks=self.observed_start_ticks,
                        pidfdHandleStatus=fd_status,
                        pidfdCloseStatus=self.pidfd_close_status,
                        rawReturnCode=raw_status,
                        exitCode=raw_status if raw_status is not None and raw_status >= 0 else None,
                        signal=-raw_status if raw_status is not None and raw_status < 0 else None,
                        exitObserved=True if raw_status is not None else 'UNKNOWN',
                        directChildIdentity='PIDFD_OBSERVED_ONLY' if self.observed_start_ticks is not None else 'NOT_SUPPLIED',
                        originalSpawnBinding='NOT_SUPPLIED', targetExec='NOT_SUPPLIED',
                        descendants='NOT_SUPPLIED', popenConstructionGap='NOT_SUPPLIED')
        finally:
            self.lock.release()


def _observation_tick():
    try:
        value = time.monotonic_ns()
        return value if type(value) is int and value >= 0 else None
    except BaseException:
        return None


def supervise_pending(window, command, file_limit, monitor_class, root_fds=(), **test_hooks):
    """Use the original sampler before launch, without granting resource status."""
    owner = PendingDirectChild(window, file_limit, **test_hooks)
    monitor = monitor_class(owner)
    monitor_receipt = None
    execution_error = None
    original_execution_error = None
    execution_observed_ns = None
    original_monitor_failure = None
    separate_owner_failure = False
    supervisor_debt = []
    try:
        monitor.start(timeout=2)
        monitor.launch('business-data', command, monitor_timeout=1, pass_fds=root_fds)
        owner.wait(check=monitor.check)
    except BaseException as error:
        execution_observed_ns = _observation_tick()
        execution_error = _error_detail('business execution', error)
        original_execution_error = execution_error
        # Restore a monitor's underlying failure only when that exact monitor
        # authenticates this very check() wrapper. A later monitor error must
        # never replace an already observed child/launch failure.
        resolver = getattr(monitor, 'original_failure', None)
        if callable(resolver):
            try:
                resolved = resolver(error)
                if (type(resolved) is dict and set(resolved) ==
                    {'action', 'errorType', 'message', 'observedMonotonicNs'} and
                    all(type(resolved[k]) is str for k in ('action', 'errorType', 'message')) and
                    (resolved['observedMonotonicNs'] is None or
                     (type(resolved['observedMonotonicNs']) is int and resolved['observedMonotonicNs'] >= 0))):
                    original_monitor_failure = resolved
                    execution_error = resolved['errorType'] + ': ' + resolved['message']
            except BaseException as recognition_error:
                supervisor_debt.append(_error_detail('monitor original failure lookup', recognition_error))
        owner.request_stop()
        if owner.lock.acquire(timeout=1):
            try:
                separate_owner_failure = owner.first is not None or owner.first_in_progress is not None
                if owner.first is None and owner.first_in_progress is None:
                    owner.first_in_progress = execution_error
                    owner.first_observed_ns = execution_observed_ns
                    owner.first = execution_error
                    owner.first_in_progress = None
            finally:
                owner.lock.release()
        else:
            owner.stop_lock_unavailable.set()
    finally:
        try:
            monitor_receipt = monitor.close(timeout=3)
        except BaseException as error:
            owner.request_stop()
            if owner.lock.acquire(timeout=1):
                try:
                    owner._failure('business monitor close', error)
                finally:
                    owner.lock.release()
            # No direct PID fallback if the original lifecycle lock is held.
            owner.stop()
    observed = owner.snapshot()
    monitor_observation = None
    observation_reader = getattr(monitor, 'observed_failure', None)
    if callable(observation_reader):
        try:
            candidate = observation_reader()
            if (type(candidate) is dict and set(candidate) ==
                {'action', 'errorType', 'message', 'observedMonotonicNs'} and
                all(type(candidate[k]) is str for k in ('action', 'errorType', 'message')) and
                (candidate['observedMonotonicNs'] is None or
                 (type(candidate['observedMonotonicNs']) is int and candidate['observedMonotonicNs'] >= 0))):
                monitor_observation = candidate
        except BaseException as error:
            supervisor_debt.append(_error_detail('monitor observation lookup', error))
    monitor_first = None if monitor_receipt is None else monitor_receipt.get('firstCause')
    if monitor_first is not None:
        monitor_first = 'original monitor: ' + json.dumps(monitor_first, sort_keys=True)
    first = (execution_error if observed['pendingState'] == 'UNKNOWN_LOCK_UNAVAILABLE' else
             observed['firstCause'] or execution_error) or monitor_first or NOT_SUPPLIED
    order = 'NOT_SUPPLIED'
    if observed.get('firstObservationInProgress') is not None:
        # The original first event began publication but its tick/record pair
        # did not complete. A later catch cannot supply its observation point.
        first = 'UNKNOWN_CONCURRENT'
        order = 'UNKNOWN_CONCURRENT'
    elif (monitor_observation is not None and execution_error is not None and
          (original_monitor_failure is None or separate_owner_failure)):
        owner_tick = observed.get('firstObservedMonotonicNs')
        if observed['firstCause'] is None:
            owner_tick = execution_observed_ns
        monitor_tick = monitor_observation['observedMonotonicNs']
        if type(owner_tick) is int and type(monitor_tick) is int and owner_tick != monitor_tick:
            if monitor_tick < owner_tick:
                order = 'MONITOR_OBSERVED_FIRST'
                first = monitor_observation['errorType'] + ': ' + monitor_observation['message']
            else:
                order = 'OWNER_OBSERVED_FIRST'
        else:
            order = 'UNKNOWN_CONCURRENT'
            first = 'UNKNOWN_CONCURRENT'
    debt = observed['cleanupDebt'] + supervisor_debt + ['original descendant cleanup NOT_SUPPLIED']
    if monitor_receipt is None:
        debt.append('original monitor receipt NOT_SUPPLIED')
    else:
        debt.extend(monitor_receipt.get('cleanupDebt', []))
    return dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=first,
                cleanupComplete=False, cleanupDebt=debt, directChild=observed,
                monitor=monitor_receipt, originalMonitorFailure=original_monitor_failure,
                monitorObservedFailure=monitor_observation, crossSourceFailureOrder=order,
                executionObservedError=original_execution_error,
                executionObservedMonotonicNs=execution_observed_ns,
                failureOrderMeaning='first observed; physical ordering NOT_SUPPLIED',
                processReceipts=[] if observed['pid'] is None else [dict(
                    pid=observed['pid'], startTicks=observed['startTicks'],
                    rawReturnCode=observed.get('rawReturnCode'), exitCode=observed.get('exitCode'),
                    signal=observed.get('signal'), exitObserved=observed.get('exitObserved', 'UNKNOWN'))],
                sampleCount=len(window.samples),
                sampledPeakRSSBytes=window.peak_rss, sampledStorageBytes=window.peak_bytes,
                cpuAffinity=list(window.cpus), cpuTimeComplete=False,
                goChildIdentity='NOT_SUPPLIED', samplingIsHardLimit=False,
                receiptDurability='NOT_SUPPLIED', **FLAGS)


def load_intake(source):
    path = source / 'scripts/loadtest/pq-source-artifact-intake.py'
    spec = importlib.util.spec_from_file_location('original_pq_intake', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_monitor(source):
    path = source / 'scripts/loadtest/pq-business-monitor.py'
    spec = importlib.util.spec_from_file_location('original_business_monitor', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(args):
    require(sys.platform == 'linux', 'Linux /proc and subreaper required')
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and
            os.environ.get('GITHUB_RUN_ATTEMPT') == '1' and os.environ.get('GITHUB_EVENT_NAME') == 'push' and
            os.environ.get('GITHUB_SHA') == args.source_commit, 'original hosted source push attempt required')
    # Hard gate, not an environment/config flag: sampled Window alone cannot
    # establish all Go subprocess identities or complete CPU/RSS observations.
    require(LIVE_EXECUTION_READY, NOT_SUPPLIED)
    require(sys.version_info >= (3, 11), 'Python 3.11 or newer required')
    supplied_roots = (getattr(args, 'protocol_root_fd', None), getattr(args, 'signed_root_fd', None))
    _root_fds_pair(supplied_roots)
    capsule_root_fd = getattr(args, 'capsule_root_fd', None)
    operation_parent_fd = getattr(args, 'operation_parent_fd', None)
    supply_parent_fd = getattr(args, 'supply_parent_fd', None)
    require(type(capsule_root_fd) is int and capsule_root_fd >= 0 and capsule_root_fd not in supplied_roots,
            'original capsule root FD required')
    require(type(operation_parent_fd) is int and operation_parent_fd >= 0 and
            operation_parent_fd not in (*supplied_roots, capsule_root_fd), 'original operation parent FD required')
    if args.mode == 'inspect':
        require(type(supply_parent_fd) is int and supply_parent_fd >= 0 and
                supply_parent_fd not in (*supplied_roots, capsule_root_fd, operation_parent_fd),
                'original supply parent FD required')
    else:
        require(args.mode == 'seal' and supply_parent_fd is None, 'seal cannot take supply parent FD')
    root_handles = []
    states = {'protocol': 'NOT_ATTEMPTED', 'signed': 'NOT_ATTEMPTED', 'capsule': 'NOT_ATTEMPTED',
              'operationParent': 'NOT_ATTEMPTED', 'operation': 'NOT_ATTEMPTED',
              'private': 'NOT_ATTEMPTED', 'scratch': 'NOT_ATTEMPTED'}
    if args.mode == 'inspect':
        states['supplyParent'] = 'NOT_ATTEMPTED'
    record = None
    try:
        roots = [('protocol', Path(args.source), supplied_roots[0]),
                 ('signed', Path(args.signed_root), supplied_roots[1]),
                 ('capsule', Path(args.capsule), capsule_root_fd),
                 ('operationParent', Path(args.operation).parent, operation_parent_fd)]
        if args.mode == 'inspect':
            roots.append(('supplyParent', Path(args.supply).parent, supply_parent_fd))
        for name, path, borrowed in roots:
            path = canonical(path, True)
            states[name] = 'UNKNOWN'
            fd = _open_root(path, borrowed)
            root_handles.append((name, fd))
            states[name] = 'CAPTURED'
            if name == 'capsule':
                require(stat.S_IMODE(os.fstat(fd).st_mode) == 0o700,
                        'original capsule root must be private')
        record = _run_bound(args, root_handles, states)
    except BaseException as error:
        unknown = [name for name, state in states.items() if state == 'UNKNOWN']
        if unknown:
            _note(error, 'original root FD acquisition UNKNOWN: ' + ','.join(unknown))
        raise
    finally:
        _close_root_handles([fd for _, fd in root_handles], record, sys.exc_info()[1],
                            names=[name for name, _ in root_handles], states=states)
    record['rootFDStates'] = dict(states)
    unknown = [name for name, state in states.items() if state == 'UNKNOWN']
    if unknown:
        record['cleanupDebt'].append('original root FD acquisition/close UNKNOWN: ' + ','.join(unknown))
        record['cleanupComplete'] = False
    return record


def _run_bound(args, root_handles, states):
    source, temp, paths = checked_inputs(args)
    by_name = lambda name: next(fd for key, fd in root_handles if key == name)
    def check_roots():
        _check_root(source, by_name('protocol'))
        _check_root(Path(args.signed_root), by_name('signed'))
        _check_root(Path(args.capsule), by_name('capsule'))
        _check_root(temp, by_name('operationParent'))
        if args.mode == 'inspect':
            _check_root(Path(args.supply).parent, by_name('supplyParent'))
    def create(name, parent_fd, parent_path, leaf):
        states[name] = 'UNKNOWN'
        fd = _create_child(parent_fd, parent_path, leaf)
        root_handles.append((name, fd))
        states[name] = 'CAPTURED'
        return fd
    check_roots()
    tree = exact_source(source, args.source_commit)
    check_roots()
    intake = load_intake(source)
    check_roots()
    lab = intake.original_lab(source, args.source_commit)
    require(lab.check_source(source, args.source_commit)['tree'] == tree, 'original source tree differs')
    check_roots()
    require(len(os.sched_getaffinity(0)) >= lab.CAPS['cpus'], 'original CPU affinity admission failed')
    rows, _ = lab.guard.proc_inventory()
    lab.admit(lab.guard.memory_available(), shutil.disk_usage(temp).free, lab.heavy_processes(rows))
    libc = ctypes.CDLL(None, use_errno=True)
    require(libc.prctl(36, 1, 0, 0, 0) == 0, 'original Linux subreaper required')
    subreaper = ctypes.c_int(0)
    require(libc.prctl(37, ctypes.byref(subreaper), 0, 0, 0) == 0 and subreaper.value == 1,
            'original Linux subreaper readback required')
    operation = Path(args.operation)
    window = None
    record = None
    operation_created = False
    operation_attempted = False
    window_construction_started = False
    try:
        operation_attempted = True
        operation_fd = create('operation', by_name('operationParent'), temp, operation.name)
        operation_created = True
        private_fd = create('private', operation_fd, operation, '.private')
        os.mkdir('public', 0o700, dir_fd=operation_fd)
        _check_root(operation, operation_fd)
        _check_root(operation / '.private', private_fd)
        window_construction_started = True
        window = lab.Window(source, operation, additional_storage=(temp, source))
        # The original sampler counts complete covered roots (including existing
        # content), not just a guessed delta. Do not remove or reduce original caps.
        window.storage_roots = intake.nonoverlapping_roots([operation, temp, source] + [p for p in paths if p.is_dir()])
        window.env.pop('GH_TOKEN', None); window.env.pop('GITHUB_TOKEN', None)
        window.env['RUNNER_TEMP'] = str(operation)
        scratch_fd = create('scratch', private_fd, operation / '.private', 'scratch')
        def check_directories():
            check_roots()
            _check_root(operation, operation_fd)
            _check_root(operation / '.private', private_fd)
            _check_root(operation / '.private/scratch', scratch_fd)
        check_directories()
        inherited_roots = (by_name('protocol'), by_name('signed'), scratch_fd,
                           private_fd if args.mode == 'seal' else by_name('supplyParent'), by_name('capsule'))
        _business_fds(inherited_roots)
        record = supervise_pending(window, fixed_invocation(args, source, operation, inherited_roots),
                                   lab.CAPS['newBytes'], load_monitor(source).BusinessMonitor,
                                   inherited_roots)
        try:
            check_directories()
        except BaseException as error:
            detail = _error_detail('post-child original directory check', error)
            record['cleanupDebt'].append(detail)
            record['cleanupComplete'] = False
            if record['firstCause'] is None or record['firstCause'] == NOT_SUPPLIED:
                record['firstCause'] = detail
    except BaseException as error:
        if window is None:
            record = dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=type(error).__name__ + ': ' + str(error),
                          cleanupComplete=not window_construction_started,
                          cleanupDebt=['Window construction status NOT_SUPPLIED'] if window_construction_started else [],
                          operationStatus='PARTIAL' if operation_created else 'UNKNOWN' if operation_attempted else 'NOT_CREATED',
                          goChildIdentity='NOT_SUPPLIED',
                          receiptDurability='NOT_SUPPLIED', **FLAGS)
        else:
            record = setup_failure(window, error)
        for note in getattr(error, '__notes__', ()):
            record['cleanupDebt'].append('original exception note: ' + str(note))
            record['cleanupComplete'] = False
        if _note_unknown(error):
            record['cleanupDebt'].append('original cleanup annotation status UNKNOWN')
            record['cleanupComplete'] = False
    record.update(sourceCommit=args.source_commit, sourceTree=tree, sourceRunId=os.environ.get('GITHUB_RUN_ID'),
                  sourceRunAttempt=os.environ.get('GITHUB_RUN_ATTEMPT'),
                  operationPath=str(operation), operationCreated=True if operation_created else None if operation_attempted else False,
                  rootFDCustody='NOT_SUPPLIED', capsuleFDCustody='NOT_SUPPLIED',
                  capsuleFirstCapture='UNKNOWN', outputFDCustody='NOT_SUPPLIED',
                  derivedDirectoryFirstOpen='UNKNOWN',
                  storageRoots=[str(p) for p in getattr(window, 'storage_roots', [])], caps=lab.CAPS)
    # Neither a successful mkdir return nor a path lstat proves the original
    # directory is still present. Never write a receipt under this path until
    # the original parent/child FD custody contract is implemented. The caller
    # receives this result on stdout; original partials remain untouched.
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('seal', 'inspect'))
    for name in ('source', 'source-commit', 'operation', 'signed-root', 'binding', 'capsule', 'capsule-sha256', 'contract'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--supply'); parser.add_argument('--source-sha256')
    parser.add_argument('--protocol-root-fd', type=int); parser.add_argument('--signed-root-fd', type=int)
    parser.add_argument('--capsule-root-fd', type=int)
    parser.add_argument('--operation-parent-fd', type=int); parser.add_argument('--supply-parent-fd', type=int)
    args = parser.parse_args()
    def interrupted(signum, _frame):
        raise InterruptedError('original signal ' + str(signum))
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, interrupted)
    try:
        result = run(args)
    except BaseException as error:
        result = dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=type(error).__name__ + ': ' + str(error),
                      cleanupComplete=False, cleanupDebt=['operation start and cleanup state NOT_SUPPLIED'] +
                      ['original exception note: ' + str(note) for note in getattr(error, '__notes__', ())] +
                      (['original cleanup annotation status UNKNOWN'] if _note_unknown(error) else []),
                      operationStatus='UNKNOWN', goChildIdentity='NOT_SUPPLIED', **FLAGS)
    print(json.dumps(result, sort_keys=True))
    return 0 if result['firstCause'] is None else 1


if __name__ == '__main__':
    sys.exit(main())
