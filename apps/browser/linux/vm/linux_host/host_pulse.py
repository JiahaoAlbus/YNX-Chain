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
# Linux rtnetlink: link, IPv4/IPv6 addresses and routes, and rule changes.
GROUPS = 1 | 0x10 | 0x40 | 0x100 | 0x400 | 0x80 | 0x40000


class PulseState:
    def __init__(self):
        self.serial = 0
        self.generation = 1
        self.previous = None
        self.previous_online = None

    def frame(self, boot, mono, online, changed=False):
        previous = self.previous
        delayed = previous is not None and (
            boot <= previous[0] or mono < previous[1]
            or boot - previous[0] > 2.0
            or abs((boot - previous[0]) - (mono - previous[1])) > 0.15)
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
        for suffix in ('.in', '.out'):
            os.mkfifo(str(self.base) + suffix, 0o600)
        self._subscribe()

    def _subscribe(self):
        try:
            channel = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
            channel.bind((0, GROUPS))
            channel.setblocking(False)
            self.netlink = channel
        except (OSError, AttributeError):
            if 'channel' in locals():
                channel.close()
            self.netlink = None

    def _changed(self):
        if self.netlink is None:
            self._subscribe()
            return True, False
        changed = False
        try:
            # Bounded draining; overload/ENOBUFS makes this pulse offline.
            for _ in range(64):
                if not select.select([self.netlink], [], [], 0)[0]:
                    return changed, True
                data, ancillary, flags, address = self.netlink.recvmsg(65536)
                if not data or flags & socket.MSG_TRUNC or address[0] != 0:
                    raise OSError('Unknown netlink sender or truncated notification')
                offset = 0
                while offset < len(data):
                    if len(data) - offset < 16:
                        raise OSError('Malformed network notification')
                    length, kind, _, _, _ = struct.unpack_from('IHHII', data, offset)
                    if length < 16 or offset + length > len(data) or kind in (2, 4):
                        raise OSError('Unknown/error network notification')
                    offset += (length + 3) & ~3
                changed = True
            raise OSError('Network notifications overflowed')
        except OSError:
            self.netlink.close()
            self.netlink = None
            return True, False

    def tick(self):
        boot = time.clock_gettime(time.CLOCK_BOOTTIME)
        mono = time.monotonic()
        if boot < self.next_time:
            return
        self.next_time = boot + INTERVAL
        changed, observed = self._changed()
        try:
            online = observed and route_online()
        except (OSError, ValueError):
            online = False
            changed = True
        frame = self.state.frame(boot, mono, online, changed or self.force_change)
        self.force_change = False
        try:
            if self.fd is None:
                self.fd = os.open(str(self.base) + '.in', os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
                info = os.fstat(self.fd)
                if (not stat.S_ISFIFO(info.st_mode) or info.st_uid != os.getuid()
                        or info.st_mode & 0o077 or info.st_nlink != 1):
                    raise OSError('Unexpected host-pulse FIFO')
            if os.write(self.fd, frame) != len(frame):
                raise OSError('Incomplete host pulse')
        except OSError as error:
            if self.fd is not None:
                os.close(self.fd)
                self.fd = None
            self.force_change = True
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
