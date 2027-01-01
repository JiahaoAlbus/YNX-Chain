"""Consume the host launcher's one-way network notifications.

There is no RPC, guest-controlled host request, clock setting or network
configuration on this channel. Failures invalidate a connection generation.
"""
from __future__ import annotations

from contextlib import suppress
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
# Optional /run-only diagnostics. These never grant or extend a lease.
FAULTS = frozenset({
    "host_notifications_starting", "host_reported_unavailable", "host_notification_invalid",
    "host_generation_changed", "host_sequence_gap", "host_clock_gap", "host_guest_gap",
    "host_clock_mismatch", "host_notification_timeout", "host_channel_closed", "host_channel_error",
})
_TIMED_LOSSES = frozenset({"host_clock_gap", "host_guest_gap", "host_clock_mismatch"})
RECORD = re.compile(rb"([0-9a-f]{32}) ([1-9]\d{0,18})\n")


def clock():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


class LinkState:
    def __init__(self):
        self.reset()

    def reset(self, reason="host_notifications_starting"):
        self.previous = None
        self.key = None
        self.reason = reason

    def ingest(self, frame, now):
        match = STREAM.fullmatch(frame)
        if match is None:
            self.reset("host_notification_invalid")
            return None
        if match[4] != b'1':
            self.reset("host_reported_unavailable")
            return None
        seq, generation, host_ms = (int(match[i]) for i in (1, 2, 3))
        previous = self.previous
        self.previous = seq, generation, host_ms, now
        if previous is not None:
            oldseq, oldgen, old_ms, oldtime = previous
            gap = now - oldtime
            increment = (host_ms - old_ms) / 1000
            # The broker rejects age >= MAX_GAP using the whole-millisecond
            # timestamp in the file. A frame at that boundary cannot extend
            # an expired key, even when the reader missed the gap.
            timely = 0 <= gap and now - int(oldtime * 1000) / 1000 < MAX_GAP
            if (oldgen == generation and oldseq + 1 == seq
                    and 0 < increment <= MAX_GAP and timely
                    and abs(increment - gap) <= 1.0):
                # A queue of pre-suspend frames drained in one read cannot
                # grant a new connection. Require two live spaced samples.
                if self.key is None and min(gap, increment) >= 0.12:
                    self.key = secrets.token_hex(16)
                if self.key is not None:
                    self.reason = None
                return self.key
            # Linux also rotates the generation after a stalled sampling
            # interval. Consecutive frames expose that gap directly. Retire
            # the same key either way, without inferring an interface change.
            if oldseq + 1 == seq and increment > MAX_GAP:
                self.reason = "host_clock_gap"
            elif oldgen != generation:
                self.reason = "host_generation_changed"
            elif oldseq + 1 != seq:
                self.reason = "host_sequence_gap"
            elif not 0 < increment <= MAX_GAP:
                self.reason = "host_clock_gap"
            elif not timely:
                self.reason = "host_guest_gap"
            else:
                self.reason = "host_clock_mismatch"
        self.key = None
        return None


def publish(path, token, now, reason=None):
    note = path.with_name("reason")
    if token is None:
        # Revocation comes first. A diagnostic write must never delay it or
        # make an invalid state usable, even when this optional write fails.
        path.unlink(missing_ok=True)
        if reason in FAULTS:
            with suppress(OSError):
                tmp = path.with_name(".reason-new")
                tmp.unlink(missing_ok=True)
                with tmp.open("xb") as stream:
                    stream.write((reason + "\n").encode("ascii"))
                    os.fchmod(stream.fileno(), 0o644)
                os.replace(tmp, note)
                return True
        else:
            with suppress(OSError):
                note.unlink(missing_ok=True)
        return False
    _publish_sample(path, token, now)
    try:
        note.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def _publish_sample(path, token, now):
    # This service is the sole writer. Successful replacement consumes .new.
    # Only a leftover requires unlink; never open an existing file or symlink.
    tmp = path.with_name(".new")
    try:
        stream = tmp.open("xb", buffering=0)
    except FileExistsError:
        tmp.unlink(missing_ok=True)
        stream = tmp.open("xb", buffering=0)
    with stream:
        line = f"{token} {int(now * 1000)}\n".encode("ascii")
        if stream.write(line) != len(line):
            raise OSError("incomplete host notification")
        os.fchmod(stream.fileno(), 0o644)
    os.replace(tmp, path)


def _read_record(path, limit):
    """Apply the same ownership/mode checks to state and optional diagnostics."""
    try:
        root = path.parent.lstat()
        if not stat.S_ISDIR(root.st_mode) or root.st_mode & 0o022:
            return None, "host_state_untrusted"
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            data = os.fstat(fd)
            if (not stat.S_ISREG(data.st_mode) or root.st_uid != data.st_uid
                    or data.st_nlink > 1 or data.st_mode & 0o022):
                return None, "host_state_untrusted"
            return os.read(fd, limit), None
        finally:
            os.close(fd)
    except FileNotFoundError:
        return None, "host_state_missing"
    except OSError:
        return None, "host_state_unreadable"


def snapshot_status(path=STATE, now=None):
    raw, failure = _read_record(path, 90)
    if failure:
        return None, failure
    item = RECORD.fullmatch(raw)
    if item is None:
        return None, "host_state_invalid"
    try:
        gap = (clock() if now is None else now) - int(item[2]) / 1000
    except OSError:
        return None, "host_state_clock"
    if 0 <= gap < MAX_GAP:
        return item[1], None
    return None, "host_state_expired" if gap >= MAX_GAP else "host_state_clock"


def snapshot(path=STATE, now=None):
    """The state file is in systemd's private writer directory under /run."""
    return snapshot_status(path, now)[0]


def revocation_note(path=STATE):
    """Read only the optional fixed reason, never a replacement lease."""
    raw, error = _read_record(path.with_name("reason"), 64)
    if error is None:
        try:
            note = raw.decode("ascii").removesuffix("\n")
        except UnicodeError:
            return None
        if note in FAULTS:
            return note
    return None


def failure_reason(path=STATE, now=None):
    """Best-effort explanation after revocation; never used to authorize."""
    token, failure = snapshot_status(path, now)
    if token is not None:
        # The format cannot say whether this was NWPath, sleep or a queue
        # interruption. Do not invent a more specific host-side cause.
        return "host_state_changed"
    if failure == "host_state_missing":
        return revocation_note(path) or failure
    return failure


def _record_revocation(reason, written, *, timing=None):
    # Only after unlink. A broker may have observed the gap before the note
    # was committed, or the service may lose its /run directory on restart.
    # One bounded local journal event per lost key. Never log a frame or key.
    if reason not in FAULTS:
        return
    with suppress(OSError, ValueError):
        if select.select([], [2], [], 0)[1]:
            flag = "true" if written else "false"
            extra = ""
            if (reason in _TIMED_LOSSES
                    and isinstance(timing, tuple) and len(timing) in (3, 6)
                    and all(type(n) is int and 0 <= n <= 60000 for n in timing)):
                extra = (f',"host_interval_ms":{timing[0]},"guest_interval_ms":{timing[1]}'
                         f',"batch_frames":{timing[2]}')
                if len(timing) == 6:
                    extra += (f',"handle_ms":{timing[3]},"wait_ms":{timing[4]}'
                              f',"read_ms":{timing[5]}')
            os.write(2, ('{"event":"host_link_revoked","reason":"' + reason +
                         '","note_written":' + flag + extra + '}\n').encode("ascii"))


def required():
    # A bare developer Debian VM has no Mac launcher. The sealed appliance
    # has a distinct profile drive and a mandatory system service.
    return (Path("/etc/ynx-browser/host-link-required").exists()
            or Path("/etc/systemd/system/ynx-profiles.service").exists()
            or Path("/dev/disk/by-id/virtio-YNXPROFILES1").is_block_device())


def _observe_clock():
    # Optional phase boundaries only. Never supply an authorization timestamp.
    try:
        return time.clock_gettime(time.CLOCK_BOOTTIME)
    except (AttributeError, OSError, ValueError):
        return None


def monitor(fd):
    state = LinkState()
    data = b""
    live = note_cleared = False

    def commit(token, now, reason, gap=None):
        nonlocal live, note_cleared
        if token is not None and note_cleared:
            # Always replace the lease with this sample. No note can reappear
            # until we ourselves revoke it. Retry any failed cleanup instead.
            _publish_sample(STATE, token, now)
            return
        written = publish(STATE, token, now, reason)
        revoked = live and token is None
        live = token is not None
        note_cleared = live and written
        if revoked:
            if gap is None:
                _record_revocation(reason, written)
            else:
                # Derive bounded intervals only after revoking the lease.
                previous, current, count, waiting, reading = gap
                timing = (current[2] - previous[2],
                          min(60000, round(1000 * (current[3] - previous[3]))), count)
                # These are wall intervals including scheduling delays, not
                # CPU costs. Only split a whole single-frame interval.
                if (count == 1 and waiting is not None and reading is not None
                        and previous[3] <= waiting <= reading <= current[3]
                        and current[3] - previous[3] <= 60):
                    handle = round(1000 * (waiting - previous[3]))
                    wake = round(1000 * (reading - previous[3]))
                    timing += (handle, wake - handle, timing[1] - wake)
                _record_revocation(reason, written, timing=timing)

    commit(None, 0, state.reason)
    final_reason = "host_channel_closed"
    try:
        while True:
            waiting = _observe_clock() if live and not data else None
            readable, _, _ = select.select([fd], [], [], MAX_GAP)
            if not readable:
                state.reset("host_notification_timeout")
                commit(None, 0, state.reason)
                data = b""
                continue
            reading = _observe_clock() if waiting is not None else None
            buf = os.read(fd, 4096)
            if not buf:
                break
            frames = (data + buf).split(b"\n")
            data = frames.pop()
            if len(data) > 96:
                raise ValueError("Unexpected network notification length")
            if frames:
                now = clock()
                # A single read can contain multiple notices. Consume every
                # frame as before, but retain the cause that revoked a live key.
                first_loss = gap = None
                for frame in frames:
                    previous = state.previous
                    token = state.ingest(frame, now)
                    if live and token is None and first_loss is None:
                        first_loss = state.reason
                        if first_loss in _TIMED_LOSSES:
                            # Compare the sending and receiving intervals of
                            # the first loss. Later queued frames share now.
                            # Never export raw clocks, keys or frame contents.
                            gap = (previous, state.previous, len(frames), waiting, reading)
                commit(token, now, first_loss or state.reason, gap)
    except ValueError:
        final_reason = "host_notification_invalid"
        raise
    except OSError:
        final_reason = "host_channel_error"
        raise
    finally:
        commit(None, 0, final_reason)


if __name__ == "__main__":
    if os.geteuid() == 0 or not stat.S_ISCHR(os.fstat(0).st_mode):
        raise SystemExit("Expected unprivileged virtio-serial input")
    monitor(0)
