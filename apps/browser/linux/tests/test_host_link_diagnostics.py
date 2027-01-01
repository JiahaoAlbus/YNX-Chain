"""Offline host notification diagnostics; no network, VM, service or identity data."""
import asyncio
import json
import os
from pathlib import Path
import sys
import subprocess
import time
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
# QA-only old-source selection, keeping the exact production imports together.
if os.environ.get("YNX_HOST_LINK_SOURCE"):
    sys.path.insert(0, os.environ["YNX_HOST_LINK_SOURCE"])
from guest import broker, host_link, route


class LinkDiagnostics(unittest.TestCase):
    def test_healthy_ticks_publish_every_sample_without_removing_absent_files(self):
        times = range(1000, 6200, 400)
        frames = [f"YNX1 {i} 1 {t} 1\n".encode() for i, t in enumerate(times, 1)] + [b""]
        for fail_cleanup in (False, True):
            with self.subTest(fail_cleanup=fail_cleanup), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "state"
                unlinks, samples = [], []
                unlink = Path.unlink

                def remove(target, **kwargs):
                    if target.name in (".new", "reason"):
                        unlinks.append(target.name)
                        if fail_cleanup and target.name == "reason" and unlinks.count("reason") == 1:
                            raise PermissionError("one failed cleanup")
                    return unlink(target, **kwargs)

                def select_ready(rd, *_):
                    if path.exists():
                        samples.append(int(path.read_bytes().split()[1]))
                    return rd, [], []

                with patch.object(host_link, "STATE", path), patch.object(Path, "unlink", new=remove), \
                     patch.object(host_link, "_record_revocation"), \
                     patch.object(host_link.select, "select", side_effect=select_ready), \
                     patch.object(host_link, "clock", side_effect=[t / 1000 for t in times]), \
                     patch.object(host_link.os, "read", side_effect=frames):
                    host_link.monitor(7)
                self.assertFalse(path.exists())
                self.assertEqual(samples, list(times)[1:])
                self.assertEqual(unlinks, ["reason"] * (2 if fail_cleanup else 1))

    def test_temporary_leftover_does_not_follow_links_or_restore_stale_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            outside = Path(tmp) / "other"
            outside.write_bytes(b"unchanged")
            path.with_name(".new").symlink_to(outside)
            host_link.publish(path, "a" * 32, 14)
            self.assertEqual(host_link.snapshot(path, 14), b"a" * 32)
            self.assertEqual(outside.read_bytes(), b"unchanged")
            self.assertFalse(path.is_symlink())

    def test_short_write_during_live_renewal_fails_closed_before_replacing_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            frames = [f"YNX1 {i} 1 {t} 1\n".encode() for i, t in enumerate((1000, 1400, 1800), 1)]
            opened, saved = Path.open, os.replace
            writes = []

            def open_sample(p, mode, *args, **kwargs):
                stream = opened(p, mode, *args, **kwargs)
                if p.name == ".new" and writes:
                    stream.write = Mock(return_value=1)
                return stream

            def record(src, dst):
                if dst == path:
                    writes.append(True)
                return saved(src, dst)

            with patch.object(host_link, "STATE", path), patch.object(Path, "open", new=open_sample), \
                 patch.object(host_link, "_record_revocation") as revoked, \
                 patch.object(host_link.os, "replace", side_effect=record), \
                 patch.object(host_link.select, "select", return_value=([7], [], [])), \
                 patch.object(host_link, "clock", side_effect=[9.6, 10., 10.4]), \
                 patch.object(host_link.os, "read", side_effect=frames):
                with self.assertRaises(OSError):
                    host_link.monitor(7)
            self.assertEqual(len(writes), 1)
            self.assertFalse(path.exists())
            revoked.assert_called_once_with("host_channel_error", True)

    def test_guest_gap_then_mismatch_revoke_before_bounded_timing(self):
        # Interval pairs from .40. These phase splits are synthetic, not measurements.
        frames = [f"YNX1 {i} 1 {t} 1\n".encode()
                  for i, t in enumerate((1000, 1400, 1839, 2250, 3685), 1)] + [b""]
        for valid in (True, False):
            with self.subTest(valid=valid), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "state"
                keys, events = [], []

                def select_ready(rd, wr, *_):
                    if rd and path.exists():
                        keys.append(path.read_bytes().split()[0])
                    return rd, wr, []

                def record(fd, data):
                    self.assertEqual(fd, 2)
                    self.assertFalse(path.exists())
                    events.append(json.loads(data))
                    return len(data)

                samples = [10.012, 13.210, 13.629, 13.633] if valid else [11., 9., 14., 15.]
                with patch.object(host_link, "STATE", path), \
                     patch.object(host_link.select, "select", side_effect=select_ready), \
                     patch.object(host_link, "clock", side_effect=[9.6, 10., 13.216, 13.627, 13.635]), \
                     patch.object(host_link, "_observe_clock", side_effect=samples, create=True), \
                     patch.object(host_link.os, "read", side_effect=frames), \
                     patch.object(host_link.os, "write", side_effect=record):
                    host_link.monitor(7)
                self.assertEqual(len(set(keys)), 2)
                self.assertFalse(path.exists())
                common = dict(event="host_link_revoked", note_written=True, batch_frames=1)
                first = dict(common, reason="host_guest_gap", host_interval_ms=439, guest_interval_ms=3216)
                second = dict(common, reason="host_clock_mismatch", host_interval_ms=1435, guest_interval_ms=8)
                if valid:
                    first.update(handle_ms=12, wait_ms=3198, read_ms=6)
                    second.update(handle_ms=2, wait_ms=4, read_ms=2)
                self.assertEqual(events, [first, second])

    def established(self):
        link = host_link.LinkState()
        link.ingest(b"YNX1 1 1 1000 1", 10)
        key = link.ingest(b"YNX1 2 1 1400 1", 10.4)
        self.assertIsNotNone(key)
        return link, key

    def test_fixed_causes_preserve_the_existing_revocation(self):
        for frame, now, reason in (
            (b"YNX1 3 2 1800 1", 10.8, "host_generation_changed"),
            (b"YNX1 4 1 1800 1", 10.8, "host_sequence_gap"),
            (b"YNX1 3 1 1800 0", 10.8, "host_reported_unavailable"),
            (b"YNX1 3 1 1800 1\x00", 10.8, "host_notification_invalid"),
            (b"YNX1 3 1 4500 1", 10.8, "host_clock_gap"),
            (b"YNX1 3 1 1800 1", 13, "host_guest_gap"),
            (b"YNX1 3 1 3000 1", 10.8, "host_clock_mismatch"),
        ):
            with self.subTest(reason=reason):
                link, key = self.established()
                self.assertIsNone(link.ingest(frame, now))
                self.assertIsNone(link.key)
                self.assertEqual(link.reason, reason)

    def test_expired_file_cannot_be_renewed_by_the_next_frame(self):
        # The file stores whole milliseconds. An exact two-second gap or
        # rounding at that boundary must not bring an expired key back.
        for prior in (11.0, 11.0009):
            link = host_link.LinkState()
            link.ingest(b"YNX1 1 1 1000 1", prior - 1)
            key = link.ingest(b"YNX1 2 1 2000 1", prior)
            self.assertIsNotNone(key)
            with tempfile.TemporaryDirectory() as tmp:
                file = Path(tmp) / "state"
                host_link.publish(file, key, prior)
                self.assertEqual(host_link.snapshot_status(file, 13), (None, "host_state_expired"))
            self.assertIsNone(link.ingest(b"YNX1 3 1 3400 1", 13))
            self.assertEqual(link.reason, "host_guest_gap")
            self.assertIsNone(link.ingest(b"YNX1 4 1 3800 1", 13))
            fresh = link.ingest(b"YNX1 5 1 4200 1", 13.4)
            self.assertIsNotNone(fresh)
            self.assertNotEqual(key, fresh)

    def test_gap_reports_first_intervals_after_revocation_and_never_replays_batch(self):
        frames = [b"YNX1 91 8 93100 1\n", b"YNX1 92 8 93500 1\n",
                  b"YNX1 93 8 93900 1\nYNX1 94 8 94300 1\n", b"YNX1 95 8 94700 1\n", b""]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            seen = []
            events = []

            def select_ready(rd, wr, _err, timeout):
                if wr:
                    self.assertFalse(path.exists())
                    return [], wr, []
                seen.append(path.read_bytes().split()[0] if path.exists() else None)
                return rd, [], []

            def record(fd, raw):
                self.assertEqual(fd, 2)
                self.assertFalse(path.exists())
                events.append(json.loads(raw))
                return len(raw)

            with patch.object(host_link, "STATE", path), \
                 patch.object(host_link.select, "select", side_effect=select_ready), \
                 patch.object(host_link, "clock", side_effect=[8, 8.4, 10.8, 11.2]), \
                 patch.object(host_link.os, "read", side_effect=frames), \
                 patch.object(host_link.os, "write", side_effect=record):
                host_link.monitor(7)
            self.assertIsNotNone(seen[2])
            self.assertIsNone(seen[3])
            self.assertIsNotNone(seen[4])
            self.assertNotEqual(seen[2], seen[4])
            self.assertEqual(events, [{"event": "host_link_revoked", "reason": "host_guest_gap",
                                       "note_written": True, "host_interval_ms": 400,
                                       "guest_interval_ms": 2400, "batch_frames": 2},
                                      {"event": "host_link_revoked", "reason": "host_channel_closed",
                                       "note_written": True}])
            self.assertFalse(path.exists())

    def test_new_generation_requires_live_samples_and_a_new_key(self):
        link, old = self.established()
        self.assertIsNone(link.ingest(b"YNX1 3 2 1800 1", 10.8))
        self.assertIsNone(link.ingest(b"YNX1 4 2 2200 1", 10.8))
        new = link.ingest(b"YNX1 5 2 2600 1", 11.2)
        self.assertIsNotNone(new)
        self.assertNotEqual(old, new)
        self.assertIsNone(link.reason)

    def test_mismatch_revokes_before_recording_bounded_intervals(self):
        frames = [b"YNX1 1 2 5000 1\n", b"YNX1 2 2 5400 1\n",
                  b"YNX1 3 2 5800 1\nYNX1 4 2 6200 1\n", b""]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'state'
            events = []
            def record(fd, raw):
                self.assertFalse(path.exists())
                events.append(json.loads(raw))
                return len(raw)
            with patch.object(host_link, 'STATE', path), \
                 patch.object(host_link.select, 'select', side_effect=lambda r,w,*_: (r,w,[])), \
                 patch.object(host_link, 'clock', side_effect=[8, 8.4, 10.0]), \
                 patch.object(host_link.os, 'read', side_effect=frames), \
                 patch.object(host_link.os, 'write', side_effect=record):
                host_link.monitor(7)
            self.assertEqual(events, [dict(event='host_link_revoked', reason='host_clock_mismatch',
                                          note_written=True, host_interval_ms=400, guest_interval_ms=1600,
                                          batch_frames=2)])
            self.assertFalse(path.exists())

    def test_late_host_tick_and_generation_change_do_not_imply_a_route_change(self):
        frames = [b"YNX1 1 7 4000 1\n", b"YNX1 2 7 4400 1\n",
                  b"YNX1 3 8 14722 1\nYNX1 4 8 15122 1\n", b""]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'state'
            events = []
            def record(fd, raw):
                self.assertFalse(path.exists())
                events.append(json.loads(raw))
                return len(raw)
            with patch.object(host_link, 'STATE', path), \
                 patch.object(host_link.select, 'select', side_effect=lambda r,w,*_: (r,w,[])), \
                 patch.object(host_link, 'clock', side_effect=[8, 8.4, 18.8]), \
                 patch.object(host_link.os, 'read', side_effect=frames), \
                 patch.object(host_link.os, 'write', side_effect=record):
                host_link.monitor(7)
            self.assertEqual(events, [dict(event='host_link_revoked', reason='host_clock_gap',
                                           note_written=True, host_interval_ms=10322,
                                           guest_interval_ms=10400, batch_frames=2)])
            self.assertFalse(path.exists())
        # Missing frames cannot tell us the interval between two host sends.
        link, _ = self.established()
        self.assertIsNone(link.ingest(b"YNX1 6 2 8900 1", 14))
        self.assertEqual(link.reason, 'host_generation_changed')
        self.assertIsNone(link.key)

    def test_optional_reason_never_grants_or_extends_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            host_link.publish(path, "1" * 32, 20)
            self.assertEqual(host_link.snapshot(path, 20.1), b"1" * 32)
            host_link.publish(path, None, 20.2, "host_reported_unavailable")
            self.assertIsNone(host_link.snapshot(path, 20.3))
            self.assertEqual(host_link.failure_reason(path, 20.3), "host_reported_unavailable")
            self.assertEqual((path.parent / "reason").read_bytes(), b"host_reported_unavailable\n")
            host_link.publish(path, "2" * 32, 20.4)
            self.assertFalse((path.parent / "reason").exists())
            self.assertEqual(host_link.failure_reason(path, 20.5), "host_state_changed")
            self.assertIsNone(host_link.snapshot(path, 22.4))
            self.assertEqual(host_link.failure_reason(path, 22.4), "host_state_expired")

    def test_reason_write_failure_cannot_prevent_revocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            host_link.publish(path, "3" * 32, 20)
            with patch.object(Path, "open", side_effect=PermissionError("not recorded")):
                host_link.publish(path, None, 20.1, "host_notification_timeout")
            self.assertFalse(path.exists())
            self.assertIsNone(host_link.snapshot(path, 20.2))

    def test_bad_missing_and_unsafe_records_never_become_valid(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            self.assertEqual(host_link.failure_reason(path, 20), "host_state_missing")
            path.write_bytes(b"not a state\n")
            self.assertEqual(host_link.failure_reason(path, 20), "host_state_invalid")
            path.chmod(0o666)
            self.assertEqual(host_link.failure_reason(path, 20), "host_state_untrusted")
            path.unlink()
            note = path.with_name("reason")
            for raw in (b"unknown\n", b"host_channel_closed\nextra", b"host_channel_closed\x00\n", b"\xff"):
                note.write_bytes(raw)
                self.assertEqual(host_link.failure_reason(path, 20), "host_state_missing")
            note.write_bytes(b"host_channel_closed\n")
            alias = note.with_name("alias")
            os.link(note, alias)
            self.assertEqual(host_link.failure_reason(path, 20), "host_state_missing")
            alias.unlink()
            note.unlink()
            note.symlink_to(path.with_name("outside"))
            self.assertEqual(host_link.failure_reason(path, 20), "host_state_missing")

    def test_actual_monitor_pipe_lease_timeout_and_eof(self):
        # Same monitor/read/select/publish path, on an owned pipe and /tmp.
        # CLOCK_BOOTTIME is unavailable on macOS; only this QA child's clock
        # is substituted with monotonic, without changing any deadline.
        code = """import sys,time
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from guest import host_link
host_link.STATE=Path(sys.argv[2])
host_link.clock=time.monotonic
host_link.monitor(0)
"""
        def wait_for(predicate):
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                try:
                    if predicate():
                        return
                except FileNotFoundError:
                    # Revocation intentionally precedes the optional note.
                    pass
                time.sleep(.01)
            self.fail("owned monitor did not reach the expected state")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state"
            note = path.with_name("reason")
            root = str(Path(host_link.__file__).resolve().parents[1])
            child = subprocess.Popen([sys.executable, "-I", "-B", "-c", code, root, str(path)],
                                     stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            try:
                wait_for(lambda: note.exists())
                before = note.stat().st_ino
                stamp = int(time.monotonic() * 1000)
                child.stdin.write(f"YNX1 1 1 {stamp} 1\n".encode())
                child.stdin.flush()
                wait_for(lambda: note.stat().st_ino != before)
                time.sleep(.16)
                stamp = int(time.monotonic() * 1000)
                child.stdin.write(f"YNX1 2 1 {stamp} 1\n".encode())
                child.stdin.flush()
                wait_for(lambda: path.exists())
                self.assertIsNotNone(host_link.snapshot(path, time.monotonic()))
                wait_for(lambda: not path.exists() and note.read_bytes() == b"host_notification_timeout\n")
                self.assertIsNone(host_link.snapshot(path, time.monotonic()))
                child.stdin.close()
                child.stdin = None
                _, error = child.communicate(timeout=3)
                self.assertEqual(child.returncode, 0, error.decode(errors="replace"))
                self.assertEqual([json.loads(line) for line in error.splitlines()], [{
                    "event": "host_link_revoked", "reason": "host_notification_timeout", "note_written": True}])
                self.assertEqual(note.read_bytes(), b"host_channel_closed\n")
                self.assertFalse(path.exists())
            finally:
                if child.poll() is None:
                    if child.stdin:
                        child.stdin.close()
                        child.stdin = None
                    child.communicate(timeout=3)
                if child.stderr:
                    child.stderr.close()

    def test_coalesced_notices_log_only_the_first_loss_after_unlink(self):
        # The generation change and an offline indication arrive in one read.
        frames = [b"YNX1 1 1 1000 1\n", b"YNX1 2 1 1400 1\n",
                  b"YNX1 3 2 1800 1\nYNX1 4 2 2200 0\n", b""]
        for fail_note in (False, True):
            with self.subTest(fail_note=fail_note), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "state"
                events = []
                replace = os.replace

                def commit_file(source, dest):
                    if fail_note and source.name == ".reason-new" and source.read_bytes() == b"host_generation_changed\n":
                        raise OSError("unavailable")
                    return replace(source, dest)

                def record(reason, written):
                    self.assertFalse(path.exists())
                    events.append((reason, written))

                with patch.object(host_link, "STATE", path), patch.object(host_link, "_record_revocation", side_effect=record), \
                        patch.object(host_link.select, "select", return_value=([7], [], [])), \
                        patch.object(host_link, "clock", side_effect=[10, 10.4, 10.8]), \
                        patch.object(host_link.os, "replace", side_effect=commit_file), \
                        patch.object(host_link.os, "read", side_effect=frames):
                    host_link.monitor(7)
                self.assertEqual(events, [("host_generation_changed", not fail_note)])
                self.assertIsNone(host_link.snapshot(path, 11))

    def test_unavailable_or_non_fixed_journal_data_is_ignored(self):
        with patch.object(host_link.select, "select", return_value=([], [], [])), \
                patch.object(host_link.os, "write") as writer:
            host_link._record_revocation("host_guest_gap", True)
            writer.assert_not_called()
        with patch.object(host_link.select, "select", return_value=([], [2], [])), \
                patch.object(host_link.os, "write", side_effect=BlockingIOError) as writer:
            host_link._record_revocation("not an allowed reason", False)
            writer.assert_not_called()
            host_link._record_revocation("host_guest_gap", False)
            writer.assert_called_once()
            self.assertEqual(json.loads(writer.call_args.args[1]), {
                "event": "host_link_revoked", "reason": "host_guest_gap", "note_written": False})

    def test_monitor_timeout_and_eof_are_not_guessed_network_changes(self):
        for waiting, reason in ((False, "host_notification_timeout"), (True, "host_channel_closed")):
            calls = []
            count = 0
            def publish(path, token, now, detail=None):
                nonlocal count
                calls.append((token, detail))
                count += 1
                if not waiting and count == 2:
                    raise RuntimeError("stop deterministic monitor")
            with patch.object(host_link, "publish", side_effect=publish), \
                    patch.object(host_link.select, "select", return_value=([7] if waiting else [], [], [])), \
                    patch.object(host_link.os, "read", return_value=b""):
                if waiting:
                    host_link.monitor(7)
                else:
                    with self.assertRaises(RuntimeError):
                        host_link.monitor(7)
            self.assertIn((None, reason), calls)


class BrokerDiagnostics(unittest.IsolatedAsyncioTestCase):
    def owner(self):
        with patch.object(broker, "uptime", return_value=100), patch.object(host_link, "required", return_value=True):
            owner = broker.Broker("tor", Mock())
        owner.channel.send.side_effect = lambda packet, flags: len(packet)
        owner.host_key = b"old"
        owner.last_link = 99
        owner.state = "ready"
        owner.last = owner.last_transport = 100
        owner.relay.stop = Mock(wraps=owner.relay.stop)
        return owner

    async def test_revoke_precedes_diagnostic_and_first_cause_is_latched(self):
        owner = self.owner()
        def detail():
            self.assertTrue(owner.end.is_set())
            self.assertEqual(owner.state, "stopping")
            owner.relay.stop.assert_called_once()
            return "host_notification_timeout"
        with patch.object(host_link, "failure_reason", side_effect=detail) as inspect, patch.object(broker, "log") as log:
            owner.stop("host_link_lost")
            owner.stop("transport_exit")
            owner.stop("cancelled")
        inspect.assert_called_once()
        self.assertEqual(owner.reason, "host_link_lost")
        self.assertEqual(owner.host_detail, "host_notification_timeout")
        self.assertEqual(log.call_args.kwargs["host_detail"], "host_notification_timeout")
        with patch.object(broker, "uptime", return_value=100):
            owner.emit()
        message = json.loads(owner.channel.send.call_args.args[0])
        self.assertEqual(message["host_detail"], "host_notification_timeout")
        self.assertNotIn("old", json.dumps(message))

    async def test_same_link_cannot_restore_itself_after_a_loss(self):
        owner = self.owner()
        with patch.object(broker, "uptime", return_value=100), \
                patch.object(host_link, "snapshot_status", side_effect=[
                    (None, "host_state_missing"), (b"old", None), (b"new", None)]) as reads, \
                patch.object(host_link, "revocation_note", return_value=None), patch.object(broker, "log"):
            self.assertFalse(owner.ready())
            self.assertIsNone(owner.host_key)
            self.assertFalse(owner.ready())
            self.assertFalse(owner.same_link())
            reads.assert_called_once()
            self.assertTrue(owner.end.is_set())
            self.assertEqual(owner.host_detail, "host_state_missing")

    async def test_relay_poll_latches_first_file_failure_before_next_publication(self):
        for code in ("host_state_expired", "host_state_invalid", "host_state_missing", "host_state_changed"):
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "state"
                if code == "host_state_expired":
                    host_link.publish(path, "1" * 32, 98)
                if code == "host_state_invalid":
                    path.write_bytes(b"invalid\n")
                if code == "host_state_changed":
                    host_link.publish(path, "2" * 32, 99.9)
                owner = self.owner()
                owner.host_key = b"1" * 32
                job = asyncio.create_task(asyncio.Event().wait())
                owner.relay.tasks.add(job)
                read = host_link._read_record
                def isolated(name, limit):
                    return read(path.with_name(name.name), limit)
                try:
                    with patch.object(host_link, "_read_record", side_effect=isolated) as reads, \
                            patch.object(host_link, "clock", return_value=100), \
                            patch.object(broker, "uptime", return_value=100), patch.object(broker, "log") as log:
                        self.assertFalse(owner.ready())
                        # A replacement may be published before the next heartbeat.
                        host_link.publish(path, "3" * 32, 100)
                        owner.stop("host_link_lost")
                        self.assertEqual(owner.host_detail, code)
                        self.assertEqual(log.call_args.kwargs["host_observation"], code)
                        self.assertEqual(sum(c.args[0].name == "state" for c in reads.call_args_list), 1)
                        self.assertTrue(owner.end.is_set())
                        self.assertFalse(owner.ready())
                        owner.relay.stop.assert_called_once()
                        self.assertTrue(job.cancelling())
                        self.assertNotIn("1" * 32, str(log.call_args))
                        owner.emit()
                        packet = json.loads(owner.channel.send.call_args.args[0])
                        self.assertEqual(packet.get("host_detail"), code)
                        self.assertNotIn("host_observation", packet)
                        self.assertNotIn("1" * 32, str(packet))
                finally:
                    job.cancel()
                    await asyncio.gather(job, return_exceptions=True)

    async def test_missing_record_note_read_follows_relay_shutdown(self):
        owner = self.owner()
        def note():
            self.assertTrue(owner.end.is_set())
            owner.relay.stop.assert_called_once()
            return "host_clock_mismatch"
        with patch.object(broker, "uptime", return_value=100), patch.object(broker, "log") as log, \
                patch.object(host_link, "snapshot_status", return_value=(None, "host_state_missing")) as reads, \
                patch.object(host_link, "revocation_note", side_effect=note):
            self.assertFalse(owner.ready())
            self.assertTrue(owner.end.is_set())
            self.assertEqual(log.call_args.kwargs["host_observation"], "host_state_missing")
            self.assertEqual(owner.host_detail, "host_clock_mismatch")
            reads.assert_called_once()

    async def test_explicit_start_does_not_replace_a_failed_initial_read(self):
        owner = self.owner()
        with patch.object(host_link, "snapshot_status", side_effect=[(None, "host_state_expired"), (b"new", None)]) as reads, \
                patch.object(broker, "uptime", return_value=100), patch.object(broker, "log"):
            self.assertTrue(owner.begin())
            await owner.worker
            reads.assert_called_once()
            self.assertEqual(owner.reason, "host_link_lost")
            self.assertEqual(owner.host_detail, "host_state_expired")
            self.assertFalse(owner.ready())

    async def test_explicit_begin_resets_detail_and_uses_only_current_key(self):
        owner = self.owner()
        with patch.object(host_link, "failure_reason", return_value="host_channel_closed"), patch.object(broker, "log"):
            owner.stop("host_link_lost")
        owner.drive = AsyncMock()
        with patch.object(broker, "uptime", return_value=101), \
                patch.object(host_link, "snapshot_status", return_value=(b"new", None)):
            self.assertTrue(owner.begin())
        await owner.worker
        self.assertEqual(owner.host_key, b"new")
        self.assertIsNone(owner.host_observation)
        self.assertIsNone(owner.host_detail)
        self.assertEqual(owner.reason, "")
        self.assertFalse(owner.end.is_set())
        self.assertEqual(owner.state, "starting")

    async def test_missing_diagnostics_still_revokes(self):
        owner = self.owner()
        with patch.object(host_link, "failure_reason", side_effect=OSError("not recorded")), patch.object(broker, "log"):
            owner.stop("host_link_lost")
        self.assertTrue(owner.end.is_set())
        owner.relay.stop.assert_called_once()
        self.assertIsNone(owner.host_detail)


class UserStatus(unittest.TestCase):
    def controller(self, message):
        item = route.Controller.__new__(route.Controller)
        item.mode = "tor"
        item._connected = item._requested_stop = False
        item.message = message
        item._poll = Mock()
        return item

    def test_blocked_connection_recovers_only_after_explicit_reconnect(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        item = self.controller({"state": "blocked", "reason": "host_link_lost",
                                "host_detail": "host_notification_timeout"})
        # Exercise the actual controller poll/reconnect, on a QA-only channel.
        item._poll = route.Controller._poll.__get__(item)
        item.channel = Mock()
        item.channel.recv.side_effect = BlockingIOError()
        item.channel.send.side_effect = lambda data: len(data)
        item._had_loss = True
        item.last = 100
        with patch.object(route, "uptime", return_value=100.1):
            self.assertFalse(item.ready())
            self.assertTrue(item.can_retry())
            item.channel.send.assert_not_called()
            item.reconnect()
        item.channel.send.assert_called_once_with(b"connect")
        self.assertFalse(item._had_loss)
        self.assertEqual(item.message, {"state": "starting"})
        item.channel.recv.side_effect = [json.dumps({"mode": "tor", "state": "ready", "stamp": 100.2}).encode(),
                                         BlockingIOError()]
        with patch.object(route, "uptime", return_value=100.2):
            self.assertTrue(item.ready())
            item.channel.recv.side_effect = BlockingIOError()
            self.assertEqual(item.status(), "Tor · 已连接")

    def test_legacy_reason_does_not_assert_a_mac_network_switch(self):
        item = self.controller({"state": "blocked", "reason": "host_link_lost"})
        text = item.status()
        self.assertNotIn("Mac 已切换网络", text)
        self.assertIn("宿主", text)
        self.assertIn("重新连接", text)

    def test_fixed_detail_visible_and_legacy_unknown_remain_generic(self):
        for code, text in route.HOST_DETAIL.items():
            item = self.controller({"state": "blocked", "reason": "host_link_lost", "host_detail": code})
            self.assertEqual(item.status(), text)
            self.assertNotIn("Mac", text)
        for value in (None, [], "not-permitted"):
            item = self.controller({"state": "blocked", "reason": "host_link_lost", "host_detail": value})
            self.assertEqual(item.status(), route.REASON["host_link_lost"])
        item = self.controller({"state": "blocked", "reason": "host_link_lost"})
        self.assertEqual(item.status(), route.REASON["host_link_lost"])
        self.assertTrue(item.can_retry())


if __name__ == "__main__":
    unittest.main()
