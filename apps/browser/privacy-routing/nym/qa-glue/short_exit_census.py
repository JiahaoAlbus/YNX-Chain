"""QA-only exact-child snapshot reconciliation; no new ownership or signal authority."""
import hashlib
from pathlib import Path
import subprocess
import sys
import threading
import types

GUARD_SHA256 = 'b66d0f7e39649885d38281ad44edec5720e2105dff87f052309779653414cb05'
SUBPROCESS_SHA256 = 'd2f73c7128a3931f74411b46352146ba85322a8dc8f12a721d4801dc43d9766e'


def adapt(guard):
    if (hashlib.sha256(Path(guard.__file__).read_bytes()).hexdigest() != GUARD_SHA256
            or sys.version_info[:3] != (3, 9, 6)
            or hashlib.sha256(Path(subprocess.__file__).read_bytes()).hexdigest() != SUBPROCESS_SHA256):
        raise RuntimeError('Unreviewed short-exit census implementation')
    original = guard.Build.owned

    class ExactChildBuild(guard.Build):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._adopted = threading.Event()
            self._sampling = threading.Lock()
            self._birth = None
            self._original_child = None
            self._latest = None
            self._observed = set()
            self._recovery_used = False
            namespace = dict(original.__globals__, processes=self._snapshot)
            self._original_owned = types.FunctionType(original.__code__, namespace,
                                                       original.__name__, original.__defaults__, original.__closure__)

        def adopt_original(self, child):
            # Called only after durable local Popen adoption, before getpgid,
            # poll/wait, output readers or any child-specific fallible setup.
            try:
                if (self._original_child is not None or self.children != [child]
                        or self.groups != {child.pid} or child.pid <= 1):
                    raise RuntimeError('Short-exit census adoption conflict')
                self._original_child = child
                lock = getattr(child, '_waitpid_lock', None)
                if lock is None or not lock.acquire(timeout=0.1):
                    raise RuntimeError('Original wait identity is unavailable')
                try:
                    # No poll/wait/original-owned call while holding this
                    # non-reentrant lock. It prevents a concurrent reap/reuse.
                    if child.returncode is not None:
                        raise RuntimeError('Original birth was not observed before reap')
                    rows = guard.processes()
                    row = rows.get(child.pid)
                    if not row or row['pid'] != child.pid or row['pgid'] != child.pid or not row['start']:
                        raise RuntimeError('Original birth observation is UNKNOWN')
                    self._birth = (row['pid'], row['pgid'], row['start'])
                    self._remember(rows)
                finally:
                    lock.release()
            finally:
                # Even a failed adoption retains the original child for the
                # unchanged cleanup algorithm; it never enables reconciliation.
                self._adopted.set()

        def _remember(self, rows):
            ids = {row['pid'] for row in rows.values() if row['pgid'] in self.groups}
            if self._original_child is not None:
                ids.add(self._original_child.pid)
            while True:
                descendants = {pid for pid, row in rows.items() if row['ppid'] in ids}
                if descendants <= ids:
                    break
                ids.update(descendants)
            self._observed.update(pid for pid in ids if pid in rows)

        def _snapshot(self):
            rows = guard.processes()
            self._latest = rows
            self._remember(rows)
            if self._birth is not None:
                row = rows.get(self._birth[0])
                if row is not None and (row['pid'], row['pgid'], row['start']) != self._birth:
                    raise RuntimeError('Owned original PID identity changed')
            return rows

        def owned(self):
            if not self._adopted.wait(timeout=3.2) or not self._sampling.acquire(timeout=3.2):
                raise RuntimeError('Original child census is busy or not adopted')
            try:
                try:
                    return self._original_owned(self)
                except RuntimeError as error:
                    child = self._original_child
                    allowed = {'Owned original process observation is UNKNOWN'}
                    if child is not None:
                        allowed.add('Owned process group has no live original identity anchor: ' + str(child.pid))
                    if (str(error) not in allowed or self._birth is None or self._recovery_used
                            or self.children != [child] or self.groups != {child.pid}):
                        raise
                    self._recovery_used = True
                    code = child.poll()
                    if code is None or child.wait(timeout=0) != code or child.returncode != code:
                        raise error
                    # Preserve groups/identities and invoke the ORIGINAL complete
                    # census twice. Never convert a live/unknown row into [].
                    result = None
                    for _ in range(2):
                        result = self._original_owned(self)
                        rows = self._latest
                        if (rows is None or result or any(row['pgid'] in self.groups for row in rows.values())
                                or any(pid in rows for pid in self._observed | set(self.identities) | {child.pid})):
                            raise error
                    return result
            finally:
                self._sampling.release()

    result = types.SimpleNamespace(**guard.__dict__)
    result.Build = ExactChildBuild
    return result
