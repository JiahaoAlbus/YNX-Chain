"""Browser-local libproc fallback for a failed process/RSS sample.

SDK libproc.h proc_listpids/proc_listchildpids and sys/proc_info.h
PROC_PGRP_ONLY=2, PROC_PIDTASKINFO=4, struct proc_taskinfo.
No system process table is collected. Existing original identity pins remain authority.
"""
import ctypes
import errno
import os
import time


class SampleUnknown(RuntimeError):
    pass


class SampleChanged(SampleUnknown):
    pass


class TaskInfo(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint64) for name in [
        'virtual_size', 'resident_size', 'total_user', 'total_system', 'threads_user', 'threads_system'
    ]] + [(name, ctypes.c_int32) for name in [
        'policy', 'faults', 'pageins', 'cow_faults', 'messages_sent', 'messages_received',
        'syscalls_mach', 'syscalls_unix', 'csw', 'threadnum', 'numrunning', 'priority'
    ]]


class NativeAPI:
    def __init__(self, monitor):
        self.identity = monitor['identity']
        self.lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
        self.lib.proc_listpids.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]
        self.lib.proc_listchildpids.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
        self.lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]

    def _list(self, function, *arguments):
        # A bounded private producer cannot require more than 4096 concurrent PIDs.
        capacity = 4096
        buffer = (ctypes.c_int * capacity)()
        ctypes.set_errno(0)
        size = function(*arguments, buffer, ctypes.sizeof(buffer))
        error = ctypes.get_errno()
        if size < 0 or size == 0 and error != 0:
            raise SampleUnknown('libproc-list-error-' + str(error))
        if size >= ctypes.sizeof(buffer) or size % ctypes.sizeof(ctypes.c_int):
            raise SampleUnknown('libproc-list-truncated-or-misaligned')
        return {int(buffer[i]) for i in range(size // ctypes.sizeof(ctypes.c_int)) if buffer[i] > 0}

    def group(self, pgid):
        return self._list(self.lib.proc_listpids, 2, pgid)

    def children(self, pid):
        return self._list(self.lib.proc_listpids, 6, pid)

    def rss(self, pid):
        info = TaskInfo()
        ctypes.set_errno(0)
        size = self.lib.proc_pidinfo(pid, 4, 0, ctypes.byref(info), ctypes.sizeof(info))
        if size != ctypes.sizeof(info):
            # A disappearing child requires another full snapshot, not zero RSS.
            if self.identity(pid) is None:
                raise SampleChanged('task-exited-during-rss')
            raise SampleUnknown('task-rss-unavailable-' + str(ctypes.get_errno()))
        return int(info.resident_size)


def same(first, second):
    return first is not None and second is not None and all(first[k] == second[k] for k in ['pid', 'uid', 'start'])


def stable(first, second):
    return same(first, second) and first['ppid'] == second['ppid'] and first['pgid'] == second['pgid']


class OwnedSampler:
    def __init__(self, monitor, api=None):
        self.monitor = monitor
        self.api = api or NativeAPI(monitor)
        self.known = monitor['known']

    def pinned_identity(self, pid):
        current = self.api.identity(pid)
        if current is not None and (not same(current, self.known[pid]) or current['uid'] != os.getuid()):
            raise SampleUnknown('pinned-pid-reused-or-owner-changed-' + str(pid))
        return current

    def snapshot(self, group):
        before_group = self.api.group(group)
        live = {}
        for pid in list(self.known):
            current = self.pinned_identity(pid)
            if current is not None:
                live[pid] = current
        if group not in self.known:
            raise SampleUnknown('producer-not-adopted')
        # Discover descendants only under twice-verified original live parents,
        # including children that moved out of the original PGID.
        queue = list(live)
        visited = set()
        while queue:
            pid = queue.pop()
            if pid in visited:
                continue
            visited.add(pid)
            parent_before = self.pinned_identity(pid)
            if parent_before is None:
                raise SampleChanged('parent-exited-during-discovery')
            children = self.api.children(pid)
            for child_pid in children:
                if child_pid in self.known:
                    child = self.pinned_identity(child_pid)
                    if child is not None:
                        live[child_pid] = child
                        queue.append(child_pid)
                    continue
                child = self.api.identity(child_pid)
                parent_after = self.pinned_identity(pid)
                child_after = self.api.identity(child_pid)
                if child is None or child_after is None:
                    raise SampleChanged('child-exited-during-discovery')
                if (not stable(parent_before, parent_after) or not stable(child, child_after)
                        or child['ppid'] != pid or child['uid'] != os.getuid()):
                    raise SampleUnknown('child-ancestry-or-identity-unproved')
                self.known[child_pid] = child
                live[child_pid] = child
                queue.append(child_pid)
            if not stable(parent_before, self.pinned_identity(pid)) or self.api.children(pid) != children:
                raise SampleChanged('parent-or-child-list-changed')
        rows = []
        for pid in sorted(live):
            before = self.pinned_identity(pid)
            if before is None:
                raise SampleChanged('member-exited-before-rss')
            rss = self.api.rss(pid)
            after = self.pinned_identity(pid)
            if after is None:
                raise SampleChanged('member-exited-after-rss')
            if not stable(before, after):
                raise SampleUnknown('member-identity-group-or-parent-changed')
            rows.append(dict(after, rssBytes=rss, identityState='ALIVE', RSSUnknown=False))
        after_group = self.api.group(group)
        if before_group != after_group:
            raise SampleChanged('group-membership-changed')
        missing = after_group - {row['pid'] for row in rows}
        if missing:
            if all(pid in self.known and self.pinned_identity(pid) is None for pid in missing):
                raise SampleChanged('known-exited-pid-still-listed')
            raise SampleUnknown('group-has-unproved-member')
        # A missing original PID is only absent after a fresh kernel lookup AND
        # absence from the second membership list. PID reuse is never absence.
        for pid in self.known:
            current = self.pinned_identity(pid)
            if current is None and pid in after_group:
                raise SampleChanged('exited-pid-still-in-membership')
            if current is not None and pid not in {row['pid'] for row in rows}:
                raise SampleChanged('known-live-member-not-sampled')
        return rows

    def sample(self, group):
        # One bounded re-collection is only for demonstrable membership movement.
        # Still-alive identity/RSS failures do not gain permission through retry.
        for attempt in range(2):
            try:
                return self.snapshot(group)
            except SampleChanged:
                if attempt:
                    raise
                time.sleep(0.02)
        raise SampleUnknown('unreachable')


def install(monitor, diagnostic, api=None):
    original = monitor['group_members']
    sampler = OwnedSampler(monitor, api=api)

    def members(group):
        rows = original(group)
        # The original sampler omits a cached PID if its incarnation changed.
        # A replacement is not an exited original process and cannot be accepted.
        for pid, pin in list(sampler.known.items()):
            try:
                current = sampler.api.identity(pid)
                if current is not None and not same(current, pin):
                    raise SampleUnknown('original-known-pid-reused')
            except Exception as error:
                blocked = [dict(pin, rssBytes=0, identityState='UNKNOWN')]
                diagnostic('pinned-original-identity-blocked-' + str(error), blocked, None)
                return blocked
        if all(row.get('identityState') == 'ALIVE' and not row.get('RSSUnknown') for row in rows):
            return rows
        # Only known pinned UNKNOWN members can enter this fallback. An unknown
        # newly discovered PID remains blocked rather than being silently adopted.
        for row in rows:
            if row['pid'] not in sampler.known:
                diagnostic('blocked-unpinned-original-unknown', rows, None)
                return rows
        try:
            fresh = sampler.sample(group)
        except Exception as error:
            diagnostic('native-sample-blocked-' + type(error).__name__ + ':' + str(error), rows, None)
            return rows
        diagnostic('native-sample-revalidated', rows, fresh)
        return fresh

    monitor['group_members'] = members
    return monitor
