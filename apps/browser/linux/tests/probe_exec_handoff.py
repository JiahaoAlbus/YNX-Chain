#!/usr/bin/python3
"""One harmless ELF snapshot using the launch flags of the Nym controller.

Linux ARM64 only. No Nym, supply/config/profile, approval, networking or command retry.
It is an OS exec/procfs observation, never Nym acceptance or a route test.
"""
import importlib.util
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time


def main():
    if len(sys.argv) != 1 or not sys.platform.startswith('linux'):
        print(json.dumps(dict(probe='YNX_EXEC_FD_BOUND_HANDOFF_2', status='unsupported', nymRuntimeVerified=False)))
        return 2
    source = Path(__file__).resolve().parents[1] / 'nym_session.py'
    spec = importlib.util.spec_from_file_location('nym_identity_probe_source', source)
    code = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(code)
    fd = None
    child = None
    directory = None
    result = dict(probe='YNX_EXEC_FD_BOUND_HANDOFF_2', initialSnapshots=0, confirmationAttempted=False,
                  status='unavailable', nymRuntimeVerified=False, cleanupConfirmed=False)
    try:
        # Fixed public OS utility only, never a caller-selected executable.
        fd = os.open('/usr/bin/sleep', os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
        expected = os.fstat(fd)
        head = os.pread(fd, 64, 0)
        if (not stat.S_ISREG(expected.st_mode) or expected.st_uid != 0
                or expected.st_mode & (0o022 | stat.S_ISUID | stat.S_ISGID)
                or head[:6] != b'\x7fELF\x02\x01' or len(head) != 64
                or struct.unpack_from('<H', head, 18)[0] != 183):
            raise ValueError('unsupported-public-ELF')
        directory = tempfile.TemporaryDirectory(prefix='ynx-exec-snapshot-')
        started = time.monotonic()
        child = subprocess.Popen(['/usr/bin/sleep', '2'], executable='/proc/self/fd/' + str(fd),
            pass_fds=(fd,), env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}, cwd=directory.name,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            close_fds=True, umask=0o077, start_new_session=False, bufsize=0)
        birth = code.process_birth(child.pid)
        observed = (Path('/proc') / str(child.pid) / 'exe').stat()
        result['initialSnapshots'] = 1
        result['status'] = ('matched' if (observed.st_dev, observed.st_ino) ==
                            (expected.st_dev, expected.st_ino) else 'mismatched')
        result['execIdentity'] = code.exec_identity_observation(child, expected, fd, observed,
                                                               birth, started, 'unknown')
        if result['status'] == 'mismatched':
            # The same production confirmation primitive, never a command replay.
            result['confirmationAttempted'] = True
            def current():
                if time.monotonic() >= started + 2:
                    raise code.Blocked('probe_deadline')
            code.confirm_exec_handoff(child, expected, fd, birth, observed, result['execIdentity'],
                                      current, threading.Event(), started)
            result['status'] = 'confirmed_controller_transition'
    except (OSError, ValueError, IndexError, code.Blocked, code.Cancelled) as error:
        result['failureClass'] = type(error).__name__  # No paths, raw errors or identity values.
    finally:
        if child is not None:
            forced = False
            if child.poll() is None:
                child.terminate()
            try:
                out, err = child.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                forced = True
                child.kill()
                out, err = child.communicate(timeout=2)
            result['cleanupConfirmed'] = child.returncode is not None and not forced
            result['stdoutEmpty'], result['stderrEmpty'] = not out, not err
        if fd is not None:
            os.close(fd)
        if directory is not None:
            directory.cleanup()
    print(json.dumps(result, sort_keys=True))
    return 0 if result['status'] in ('matched', 'confirmed_controller_transition') and result['cleanupConfirmed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
