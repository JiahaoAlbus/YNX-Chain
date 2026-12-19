"""Consume the Mac launcher's one-way network notifications.

There is no RPC, guest-controlled host request, clock setting or network
configuration on this channel. Failures invalidate a connection generation.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import secrets
import select
import stat
import time

STATE = Path("/run/ynx-host-link/state")
MAX_GAP = 2.0
STREAM = re.compile(rb"YNX1 ([1-9]\d{0,19}) ([1-9]\d{0,19}) ([1-9]\d{0,19}) ([01])")
RECORD = re.compile(rb"([0-9a-f]{32}) ([1-9]\d{0,18})\n")


def clock():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


class LinkState:
    def __init__(self):
        self.reset()

    def reset(self):
        self.previous = None
        self.key = None

    def ingest(self, frame, now):
        match = STREAM.fullmatch(frame)
        if match is None or match[4] != b'1':
            self.reset()
            return None
        seq, generation, host_ms = (int(match[i]) for i in (1, 2, 3))
        previous = self.previous
        self.previous = seq, generation, host_ms, now
        if previous is not None:
            oldseq, oldgen, old_ms, oldtime = previous
            gap = now - oldtime
            increment = (host_ms - old_ms) / 1000
            if (oldgen == generation and oldseq + 1 == seq
                    and 0 < increment <= MAX_GAP and 0 <= gap <= MAX_GAP
                    and abs(increment - gap) <= 1.0):
                # A queue of pre-suspend frames drained in one read cannot
                # grant a new connection. Require two live spaced samples.
                if self.key is None and min(gap, increment) >= 0.12:
                    self.key = secrets.token_hex(16)
                return self.key
        self.key = None
        return None


def publish(path, token, now):
    if token is None:
        path.unlink(missing_ok=True)
        return
    tmp = path.with_name(".new")
    tmp.unlink(missing_ok=True)
    with tmp.open("xb") as stream:
        stream.write(f"{token} {int(now * 1000)}\n".encode("ascii"))
        os.fchmod(stream.fileno(), 0o644)
    os.replace(tmp, path)


def snapshot(path=STATE, now=None):
    """The state file is in systemd's private writer directory under /run."""
    try:
        root = path.parent.lstat()
        if not stat.S_ISDIR(root.st_mode) or root.st_mode & 0o022:
            return None
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            data = os.fstat(fd)
            if (not stat.S_ISREG(data.st_mode) or root.st_uid != data.st_uid
                    or data.st_nlink > 1 or data.st_mode & 0o022):
                return None
            item = RECORD.fullmatch(os.read(fd, 90))
        finally:
            os.close(fd)
        if item:
            gap = (clock() if now is None else now) - int(item[2]) / 1000
            if 0 <= gap < MAX_GAP:
                return item[1]
    except OSError:
        pass
    return None


def required():
    # A bare developer Debian VM has no Mac launcher. The sealed appliance
    # has a distinct profile drive and a mandatory system service.
    return (Path("/etc/ynx-browser/host-link-required").exists()
            or Path("/etc/systemd/system/ynx-profiles.service").exists()
            or Path("/dev/disk/by-id/virtio-YNXPROFILES1").is_block_device())


def monitor(fd):
    state = LinkState()
    data = b""
    publish(STATE, None, 0)
    try:
        while True:
            readable, _, _ = select.select([fd], [], [], MAX_GAP)
            if not readable:
                state.reset()
                publish(STATE, None, 0)
                data = b""
                continue
            buf = os.read(fd, 4096)
            if not buf:
                break
            frames = (data + buf).split(b"\n")
            data = frames.pop()
            if len(data) > 96:
                raise ValueError("Unexpected network notification length")
            if frames:
                now = clock()
                for frame in frames:
                    token = state.ingest(frame, now)
                publish(STATE, token, now)
    finally:
        publish(STATE, None, 0)


if __name__ == "__main__":
    if os.geteuid() == 0 or not stat.S_ISCHR(os.fstat(0).st_mode):
        raise SystemExit("Expected unprivileged virtio-serial input")
    monitor(0)
