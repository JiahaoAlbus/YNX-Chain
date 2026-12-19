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

    def test_new_generation_requires_live_samples_and_a_new_key(self):
        link, old = self.established()
        self.assertIsNone(link.ingest(b"YNX1 3 2 1800 1", 10.8))
        self.assertIsNone(link.ingest(b"YNX1 4 2 2200 1", 10.8))
        new = link.ingest(b"YNX1 5 2 2600 1", 11.2)
        self.assertIsNotNone(new)
        self.assertNotEqual(old, new)
        self.assertIsNone(link.reason)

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
        owner.relay.stop = Mock()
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
                patch.object(host_link, "snapshot", side_effect=[None, b"old", b"new"]):
            self.assertFalse(owner.ready())
            self.assertIsNone(owner.host_key)
            self.assertFalse(owner.ready())
            self.assertFalse(owner.same_link())

    async def test_explicit_begin_resets_detail_and_uses_only_current_key(self):
        owner = self.owner()
        with patch.object(host_link, "failure_reason", return_value="host_channel_closed"), patch.object(broker, "log"):
            owner.stop("host_link_lost")
        owner.drive = AsyncMock()
        with patch.object(broker, "uptime", return_value=101), \
                patch.object(host_link, "snapshot", return_value=b"new"):
            self.assertTrue(owner.begin())
        await owner.worker
        self.assertEqual(owner.host_key, b"new")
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
