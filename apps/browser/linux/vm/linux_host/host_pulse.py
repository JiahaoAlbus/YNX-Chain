"""Linux -> guest YNX1 only. No guest RPC or host address/interface disclosure."""
import errno
import fcntl
import os
from pathlib import Path
import select
import socket
import stat
import struct
import time

INTERVAL = 0.4
MAX_GAP = 2.0
MAX_DRIFT = 0.15
_COUNTERS = ('sent', 'offline', 'generationChanges', 'hostGaps', 'clockShifts',
             'interruptedSamples', 'netlinkErrors', 'routeErrors', 'fifoUnavailable',
             'linkChanges', 'addressChanges', 'routeChanges', 'ruleChanges',
             'otherChanges', 'maxIntervalMs')
# Classify only the first revoking notification in a bounded batch.
_NOTICE_KIND = {16: 'linkChanges', 17: 'linkChanges', 20: 'addressChanges', 21: 'addressChanges',
                24: 'routeChanges', 25: 'routeChanges', 32: 'ruleChanges', 33: 'ruleChanges'}
# Linux rtnetlink: link, IPv4/IPv6 addresses and routes, and rule changes.
GROUPS = 1 | 0x10 | 0x40 | 0x100 | 0x400 | 0x80 | 0x40000
RTM_NEWADDR, RTM_GETADDR = 20, 22
RTMGRP_IPV6_IFADDR = 0x100
NLMSG_DONE = 3
NLM_F_MULTI = 2


def _messages(data):
    offset = 0
    while offset < len(data):
        if len(data) - offset < 16:
            raise OSError('Malformed network notification')
        length, kind, flags, seq, pid = struct.unpack_from('=IHHII', data, offset)
        end = offset + length
        if length < 16 or end > len(data) or kind in (2, 4):
            raise OSError('Unknown/error network notification')
        yield kind, flags, seq, pid, data[offset+16:end]
        offset += (length + 3) & ~3
        if offset > len(data):
            raise OSError('Incomplete network alignment')


def _slaac(payload):
    """Only the known Linux SLAAC shape. No addresses leave this process."""
    if len(payload) < 8:
        return None
    family, prefix, flags, scope, interface = struct.unpack_from('=BBBBI', payload)
    # AF_INET6, global/site scope, /64, no pending DAD, temporary,
    # permanent or deprecated flags. Do not accept optional unknown attributes.
    if family != 10 or prefix != 64 or flags or scope not in (0, 200) or not interface:
        return None
    parts = {}
    offset = 8
    while offset < len(payload):
        if len(payload) - offset < 4:
            return None
        size, attr = struct.unpack_from('=HH', payload, offset)
        if (attr in parts or offset + size > len(payload)
                or size != {1: 20, 6: 20, 8: 8}.get(attr)):
            return None
        parts[attr] = payload[offset + 4:offset + size]
        offset += size
    # IFA_ADDRESS, IFA_CACHEINFO, IFA_FLAGS (MANAGETEMPADDR | NOPREFIXROUTE).
    if parts.keys() != {1, 6, 8} or struct.unpack('=I', parts[8])[0] != 0x300:
        return None
    preferred, valid, created, updated = struct.unpack('=4I', parts[6])
    if not (0 < preferred <= valid < 0xffffffff and 0 < created <= updated):
        return None
    return (payload[:8], parts[1], created), (preferred, valid, updated, time.monotonic())


def _snapshot():
    """Seed only after subscribing. Failed or partial dumps never grant an exception."""
    records = {}
    end = time.monotonic() + 0.12
    try:
        with socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0) as channel:
            channel.bind((0, 0))
            port = channel.getsockname()[0]
            request = struct.pack('=IHHIIBBBBI', 24, RTM_GETADDR, 0x301, 1, 0, 10, 0, 0, 0, 0)
            channel.sendto(request, (0, 0))
            for _ in range(32):
                remaining = end - time.monotonic()
                if remaining <= 0:
                    break
                channel.settimeout(remaining)
                data, ancillary, flags, address = channel.recvmsg(65536)
                if not data or ancillary or flags or address != (0, 0):
                    break
                complete = False
                for kind, mode, seq, pid, body in _messages(data):
                    if complete or (mode, seq, pid) != (NLM_F_MULTI, 1, port):
                        return {}
                    if kind == NLMSG_DONE and body == bytes(4):
                        complete = True
                    elif kind == RTM_NEWADDR:
                        record = _slaac(body)
                        if record:
                            key, lease = record
                            if key in records or len(records) >= 128:
                                return {}
                            records[key] = lease
                    else:
                        return {}
                if complete:
                    return records
    except (OSError, AttributeError):
        pass
    return {}


def _renewed(records, payload):
    record = _slaac(payload)
    if record is None or record[0] not in records:
        return False
    key, lease = record
    pref, valid, updated, now = lease
    old_pref, old_valid, old_updated, seen = records[key]
    # Linux reports remaining seconds on dump. Require both deadlines to
    # advance unambiguously, at least a second away from rounding/expiry.
    if (not 1 < now - seen < old_pref - 1 or updated <= old_updated
            or pref < old_pref or valid < old_valid):
        return False
    records[key] = lease
    return True


def _clocks():
    # A scheduling pause between these two unlike clocks can look like
    # suspend on one frame and the opposite shift on the next.
    left = time.monotonic()
    boot = time.clock_gettime(time.CLOCK_BOOTTIME)
    right = time.monotonic()
    return (boot, right), 0 <= right - left <= MAX_DRIFT


def _clock_fault(previous, current, *, within=False):
    if previous is None:
        return None
    elapsed = current[0] - previous[0]
    awake = current[1] - previous[1]
    if (elapsed < 0 or (not within and elapsed == 0) or awake < 0
            or abs(elapsed - awake) > MAX_DRIFT):
        return 'clockShifts'
    if elapsed >= MAX_GAP:
        return 'hostGaps'
    return None


class PulseState:
    def __init__(self):
        self.serial = 0
        self.generation = 1
        self.previous = None
        self.previous_online = None

    def frame(self, boot, mono, online, changed=False):
        delayed = _clock_fault(self.previous, (boot, mono))
        if changed or delayed or (self.previous_online is not None and online != self.previous_online):
            self.generation += 1
        self.previous = boot, mono
        self.previous_online = online
        self.serial += 1
        return f'YNX1 {self.serial} {self.generation} {max(1, int(boot * 1000))} {int(online)}\n'.encode('ascii')


def _interface_flags(name):
    # sysfs flags exposes dev->flags, not the synthesized IFF_RUNNING bit.
    # Linux SIOCGIFFLAGS returns the latter without binding, sending or
    # resolving anything. Both supported 64-bit hosts use a 40-byte ifreq.
    raw = os.fsencode(name)
    if not 0 < len(raw) < 16 or any(c in raw for c in (b'/', b':', b'\0')):
        raise ValueError('Invalid interface name')
    request = struct.pack('=16s24x', raw)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        reply = fcntl.ioctl(sock.fileno(), 0x8913, request)  # SIOCGIFFLAGS
    if len(reply) != len(request) or reply[:16] != request[:16]:
        raise ValueError('Interface changed during flag lookup')
    return struct.unpack_from('=H', reply, 16)[0]


def route_online(proc=Path('/proc/net'), sysnet=Path('/sys/class/net')):
    """A usable local default route, not proof that any Internet site works."""
    devices = set()
    ipv4 = (proc / 'route').read_text().splitlines()
    if not ipv4 or not ipv4[0].startswith('Iface'):
        raise ValueError('IPv4 route table unavailable')
    for line in ipv4[1:]:
        row = line.split()
        if len(row) < 11:
            raise ValueError('Malformed route table')
        flags = int(row[3], 16)
        if row[1] == row[7] == '00000000' and flags & 1 and not flags & 0x200:
            devices.add(row[0])
    for line in (proc / 'ipv6_route').read_text().splitlines():
        row = line.split()
        if len(row) != 10:
            raise ValueError('Malformed IPv6 route table')
        flags = int(row[8], 16)
        if row[0] == '0' * 32 and row[1] == '00' and flags & 1 and not flags & 0x200:
            devices.add(row[9])
    for name in devices:
        if name == 'lo' or '/' in name or name in ('.', '..'):
            continue
        interface = sysnet / name
        state = (interface / 'operstate').read_text().strip()
        flags = _interface_flags(name)
        # IFF_UP + IFF_RUNNING; virtual/tunnel interfaces may report 'unknown'.
        if flags & 1 and flags & 0x40 and state in ('up', 'unknown'):
            return True
    return False


class HostPulse:
    def __init__(self, base):
        self.base = Path(base)
        self.fd = None
        self.netlink = None
        self.state = PulseState()
        self.next_time = 0.0
        self.force_change = False
        self.leases = None
        self._last_sent = None
        self._counts = dict.fromkeys(_COUNTERS, 0)
        self._change_kind = 'otherChanges'
        for suffix in ('.in', '.out'):
            os.mkfifo(str(self.base) + suffix, 0o600)
        self._subscribe()

    def _subscribe(self):
        try:
            channel = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
            channel.bind((0, GROUPS))
            channel.setblocking(False)
            self.netlink = channel
            self.leases = _snapshot()
        except (OSError, AttributeError):
            if 'channel' in locals():
                channel.close()
            self.netlink = None

    def _changed(self):
        if self.netlink is None:
            self._subscribe()
            return True, False
        # Never wait for an address dump before sending a revocation.
        if self.leases is None:
            self.leases = _snapshot()
        changed = False
        try:
            # Bounded draining; overload/ENOBUFS makes this pulse offline.
            for _ in range(64):
                if not select.select([self.netlink], [], [], 0)[0]:
                    if changed:
                        self.leases = None
                    return changed, True
                data, ancillary, flags, address = self.netlink.recvmsg(65536)
                if not data or ancillary or flags or address[0] != 0:
                    raise OSError('Unknown netlink sender or truncated notification')
                for kind, mode, seq, pid, body in _messages(data):
                    if not (not changed and address == (0, RTMGRP_IPV6_IFADDR)
                            and (kind, mode, seq, pid) == (RTM_NEWADDR, 0, 0, 0)
                            and _renewed(self.leases, body)):
                        if not changed:
                            self._change_kind = _NOTICE_KIND.get(kind, 'otherChanges')
                        changed = True
            raise OSError('Network notifications overflowed')
        except OSError:
            self.netlink.close()
            self.netlink = None
            self.leases = None
            return True, False

    def _count(self, key):
        self._counts[key] = min(65535, self._counts[key] + 1)

    def summary(self):
        # Aggregate after the child exits. No raw clocks, paths, events,
        # interfaces, network identities or values from earlier sessions.
        return {key: self._counts[key] for key in _COUNTERS}

    def tick(self):
        start, steady = _clocks()
        previous = self.state.previous
        # A short suspend can end before the 400 ms interval. Revoke
        # immediately on a clock discontinuity, but never busy-retry a FIFO.
        initial_fault = _clock_fault(previous, start, within=True) if steady else 'clockShifts'
        if start[0] < self.next_time and (self.force_change or not initial_fault):
            return
        self.next_time = start[0] + INTERVAL

        # Drain the subscribed queue *after* reading the route. Otherwise a
        # change during a slow lookup is missed until the following heartbeat.
        route_error = False
        try:
            online = self.netlink is not None and route_online()
        except (OSError, ValueError):
            self._count('routeErrors')
            route_error = True
            online = False
        changed, observed = self._changed()
        if not observed:
            self._count('netlinkErrors')
        elif changed:
            self._count(self._change_kind)

        try:
            if self.fd is None:
                self.fd = os.open(str(self.base) + '.in', os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
                info = os.fstat(self.fd)
                if (not stat.S_ISFIFO(info.st_mode) or info.st_uid != os.getuid()
                        or info.st_mode & 0o077 or info.st_nlink != 1):
                    raise OSError('Unexpected host-pulse FIFO')

            # A suspend or scheduling stall can occur inside the observation
            # itself. Recheck both clocks immediately before dispatch. Never
            # send a pre-suspend online sample or catch up a backlog of ticks.
            end, stable = _clocks()
            self.next_time = end[0] + INTERVAL
            interrupted = (_clock_fault(start, end, within=True)
                           if steady and stable else 'clockShifts')
            fault = interrupted or _clock_fault(previous, end) or initial_fault
            if fault:
                self._count(fault)
                self.leases = None
            if interrupted:
                self._count('interruptedSamples')
            # A pre-change route result cannot be the first positive
            # sample of a new generation. Wait for two clean live samples.
            online = online and observed and not changed and not interrupted
            frame = self.state.frame(*end, online, changed or route_error or self.force_change or bool(fault))
            if os.write(self.fd, frame) != len(frame):
                raise OSError('Incomplete host pulse')
            self.force_change = False
            self._count('sent')
            if not online:
                self._count('offline')
            if self._last_sent is not None:
                last, generation = self._last_sent
                if self.state.generation != generation:
                    self._count('generationChanges')
                gap = min(60000, round((end[0] - last) * 1000))
                self._counts['maxIntervalMs'] = max(self._counts['maxIntervalMs'], gap)
            self._last_sent = end[0], self.state.generation
        except OSError as error:
            if self.fd is not None:
                os.close(self.fd)
                self.fd = None
            self.force_change = True
            self._count('fifoUnavailable')
            if error.errno not in (errno.ENXIO, errno.EPIPE, errno.EAGAIN, None):
                raise

    def close(self):
        # EOF / expiry revokes the guest's generation; never emit a final online pulse.
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None
        if self.netlink is not None:
            self.netlink.close()
            self.netlink = None
