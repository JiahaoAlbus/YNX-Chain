#!/usr/bin/env python3
"""Read-only cgroup v2 DATA; no process admission, placement or authority.

The caller supplies open child and direct-parent directory FDs. All cgroup
files are read relative to those FDs. This is a point-in-time observation;
there is no process-birth binding, exclusive lease or proof of containment.
"""
import ctypes
import os
import stat
import sys


class CgroupDataError(RuntimeError):
    pass


def _require(condition, message):
    if not condition:
        raise CgroupDataError(message)


def _require_runtime():
    # BaseException.add_note is part of the first-cause contract below.
    _require(sys.version_info >= (3, 11), 'Python 3.11 or newer required')


def _note_cleanup_failure(original, prefix, close_error):
    try:
        original.add_note(prefix + type(close_error).__name__)
    except BaseException:
        # Reporting a cleanup problem must not replace the original failure.
        # If note creation fails, the cleanup detail itself is not assured.
        pass


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)


def _bounded_bytes(fd, limit):
    _require_runtime()
    chunks, length = [], 0
    while True:
        piece = os.read(fd, min(4096, limit + 1 - length))
        if not piece:
            break
        length += len(piece)
        _require(length <= limit, 'cgroup input exceeds bound')
        chunks.append(piece)
    return b''.join(chunks)


def _bounded(fd, limit):
    try:
        return _bounded_bytes(fd, limit).decode('ascii')
    except UnicodeDecodeError as error:
        raise CgroupDataError('cgroup input is not ASCII') from error


def _read_at(directory_fd, name, mount_id, limit=65536):
    _require_runtime()
    _require('/' not in name and name not in ('', '.', '..'), 'invalid cgroup leaf')
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory_fd)
    original = None
    try:
        info = os.fstat(fd)
        parent = os.fstat(directory_fd)
        _require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                 not info.st_mode & 0o022 and info.st_dev == parent.st_dev and
                 _identity(info) == _identity(os.stat(name, dir_fd=directory_fd, follow_symlinks=False)) and
                 _fd_mount_id(fd) == mount_id, 'cgroup leaf owner, mount or identity differs')
        raw = _bounded(fd, limit)
        _require(_identity(info) == _identity(os.fstat(fd)) ==
                 _identity(os.stat(name, dir_fd=directory_fd, follow_symlinks=False)) and
                 _fd_mount_id(fd) == mount_id, 'cgroup leaf changed while reading')
        return raw
    except BaseException as error:
        original = error
        raise
    finally:
        try:
            os.close(fd)
        except BaseException as close_error:
            if original is None:
                raise
            _note_cleanup_failure(original, 'cgroup leaf close failed: ', close_error)


def _read_proc(path, limit):
    _require_runtime()
    # The open-to-ownership asynchronous interruption window remains UNKNOWN.
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    original = None
    try:
        return _bounded_bytes(fd, limit)
    except BaseException as error:
        original = error
        raise
    finally:
        try:
            os.close(fd)
        except BaseException as close_error:
            if original is None:
                raise
            _note_cleanup_failure(original, 'proc FD close failed: ', close_error)


def _fd_mount_id(fd):
    raw = _read_proc('/proc/self/fdinfo/%d' % fd, 65536)
    rows = [line.split(b':', 1)[1].strip() for line in raw.splitlines() if line.startswith(b'mnt_id:')]
    _require(len(rows) == 1 and rows[0].isdigit() and int(rows[0]) > 0, 'original mount id unavailable')
    return int(rows[0])


def _mountinfo_check(raw, mount_id):
    _require(len(raw) <= 4 << 20, 'mountinfo exceeds bound')
    matches = []
    for line in raw.splitlines():
        left, sep, right = line.partition(b' - ')
        fields, mount = left.split(), right.split()
        if sep and len(fields) >= 6 and len(mount) >= 3 and fields[0].isdigit() and int(fields[0]) == mount_id:
            matches.append(mount[0])
    _require(matches == [b'cgroup2'], 'original cgroup2 mount not uniquely observed')


def _cgroup2_fs(fd):
    _require_runtime()
    # Linux struct statfs has f_type as its first machine word. Reserve a
    # sufficiently aligned output buffer; no remaining fields are interpreted.
    libc = ctypes.CDLL(None, use_errno=True)
    libc.fstatfs.argtypes = (ctypes.c_int, ctypes.c_void_p)
    libc.fstatfs.restype = ctypes.c_int
    result = (ctypes.c_long * 64)()
    _require(libc.fstatfs(fd, ctypes.byref(result)) == 0 and result[0] == 0x63677270,
             'original FD is not on cgroup2 filesystem')


def _mount_evidence(child_fd, parent_fd):
    _require_runtime()
    _require(sys.platform == 'linux', 'Linux cgroup v2 required')
    for fd in (child_fd, parent_fd):
        _cgroup2_fs(fd)
    child_id, parent_id = _fd_mount_id(child_fd), _fd_mount_id(parent_fd)
    _require(child_id == parent_id, 'cgroup FDs cross mounts')
    raw = _read_proc('/proc/self/mountinfo', 4 << 20)
    _mountinfo_check(raw, child_id)
    return child_id


def _number(raw, name):
    text = raw.strip()
    _require(text.isascii() and text.isdigit() and (text == '0' or not text.startswith('0')),
             name + ' must be a canonical nonnegative integer')
    value = int(text)
    _require(value < 1 << 64, name + ' exceeds bound')
    return value


def _pairs(raw, name):
    result = {}
    for line in raw.splitlines():
        row = line.split()
        _require(len(row) == 2 and row[0] not in result, name + ' malformed or duplicate')
        result[row[0]] = _number(row[1], name)
    return result


def _tokens(raw, name):
    values = raw.split()
    _require(len(values) == len(set(values)), name + ' duplicate controller')
    return set(values)


def observe(child_fd, parent_fd, *, expected_memory_max, expected_cpu_quota,
            expected_cpu_period, expected_direct_pids):
    """Check held FDs and return bounded cgroup configuration/measurement DATA.

    expected_direct_pids is a snapshot check, not child-birth or subtree proof.
    No caller-provided value establishes exclusive process-domain ownership.
    """
    _require_runtime()
    _require(all(type(fd) is int and fd >= 0 for fd in (child_fd, parent_fd)) and
             child_fd != parent_fd, 'distinct held directory FDs required')
    _require(all(type(v) is int and 0 < v < 1 << 64 for v in
                 (expected_memory_max, expected_cpu_quota, expected_cpu_period)), 'finite limits required')
    _require(type(expected_direct_pids) is set and all(type(p) is int and 0 < p < 1 << 31
             for p in expected_direct_pids), 'explicit direct PID set required')
    child, parent = os.fstat(child_fd), os.fstat(parent_fd)
    for info in (child, parent):
        _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o022,
                 'owned non-writable cgroup directory required')
    _require(child.st_dev == parent.st_dev and _identity(child) != _identity(parent), 'distinct same-device cgroups required')
    _require(_identity(os.stat('..', dir_fd=child_fd, follow_symlinks=False)) == _identity(parent),
             'held parent is not direct parent')
    mount_id = _mount_evidence(child_fd, parent_fd)

    def configuration():
        controllers = _tokens(_read_at(parent_fd, 'cgroup.controllers', mount_id), 'controllers')
        enabled = _tokens(_read_at(parent_fd, 'cgroup.subtree_control', mount_id), 'subtree control')
        _require({'cpu', 'memory'} <= controllers and {'cpu', 'memory'} <= enabled,
                 'cpu and memory controllers must be available and enabled')
        _require(_read_at(child_fd, 'cgroup.type', mount_id).strip() == 'domain', 'domain cgroup required')
        memory_max = _number(_read_at(child_fd, 'memory.max', mount_id), 'memory.max')
        cpu = _read_at(child_fd, 'cpu.max', mount_id).split()
        _require(len(cpu) == 2, 'cpu.max malformed')
        quota, period = _number(cpu[0], 'cpu.max quota'), _number(cpu[1], 'cpu.max period')
        _require((memory_max, quota, period) == (expected_memory_max, expected_cpu_quota, expected_cpu_period),
                 'original cgroup limits differ')
        return (tuple(sorted(controllers)), tuple(sorted(enabled)), memory_max, quota, period)

    before = configuration()
    pids_raw = _read_at(child_fd, 'cgroup.procs', mount_id)
    pids_list = [_number(line, 'cgroup.procs PID') for line in pids_raw.splitlines()]
    _require(all(0 < pid < 1 << 31 for pid in pids_list) and len(pids_list) == len(set(pids_list)),
             'invalid or duplicate direct PID')
    _require(set(pids_list) == expected_direct_pids, 'direct cgroup membership differs')
    events = _pairs(_read_at(child_fd, 'cgroup.events', mount_id), 'cgroup.events')
    _require(events.get('populated') in (0, 1), 'cgroup populated status missing')
    _require(not pids_list or events['populated'] == 1, 'direct membership/populated observations differ')
    current = _number(_read_at(child_fd, 'memory.current', mount_id), 'memory.current')
    peak = _number(_read_at(child_fd, 'memory.peak', mount_id), 'memory.peak')
    cpu_stat = _pairs(_read_at(child_fd, 'cpu.stat', mount_id), 'cpu.stat')
    _require('usage_usec' in cpu_stat, 'cpu usage missing')
    _require(configuration() == before and _identity(os.fstat(child_fd)) == _identity(child) and
             _identity(os.fstat(parent_fd)) == _identity(parent) and
             _identity(os.stat('..', dir_fd=child_fd, follow_symlinks=False)) == _identity(parent) and
             _mount_evidence(child_fd, parent_fd) == mount_id, 'original cgroup identity/config changed')
    return dict(version='YNX-PQ-BUSINESS-CGROUP-DATA/v1', classification='DATA_ONLY',
                mountId=mount_id, childIdentity=list(_identity(child)), parentIdentity=list(_identity(parent)),
                configuredMemoryMaxBytes=before[2], configuredCpuQuotaUsec=before[3], configuredCpuPeriodUsec=before[4],
                directPids=sorted(pids_list), populated=events['populated'],
                cgroupMemoryCurrentBytes=current, cgroupMemoryPeakBytes=peak,
                cgroupCpuUsageUsec=cpu_stat['usage_usec'], cgroupCpuStat=dict(cpu_stat),
                perProcessRSSBytes='NOT_SUPPLIED',
                exclusiveOwnership='NOT_SUPPLIED', processBirthBinding='NOT_SUPPLIED',
                descendantMembership='NOT_SUPPLIED', continuousObservation='NOT_SUPPLIED',
                measurementWindow='NOT_SUPPLIED', sampleAtomic=False, leafFDCustody='NOT_SUPPLIED',
                fdAcquisitionInterruption='UNKNOWN',
                cgroupDomainAdmission='NOT_SUPPLIED', hardEnforcementQualification='NOT_SUPPLIED',
                executionAuthorized=False)


def require_domain_admission():
    """Do not authorize process launch without an independent owning capability."""
    raise CgroupDataError('original exclusive cgroup process-domain capability NOT_SUPPLIED')
