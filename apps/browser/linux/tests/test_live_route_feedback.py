"""Presence and lifetime of a route are decided by the broker, never by UI hints."""
import json
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, route


def hint(seconds, limiter="directory_epoch", renewable=False, **extra):
    return {"lease": {"remainingSeconds": seconds, "limiter": limiter,
                      "renewable": renewable, **extra}}


class RouteFeedback(unittest.TestCase):
    def setUp(self):
        self.now = 101
        self.packets = []
        self.channel = Mock()
        self.channel.send.side_effect = self.record
        self.log = Mock()
        self.enterContext(patch.object(broker, "uptime", lambda: self.now))
        self.enterContext(patch.object(broker, "log", self.log))
        self.enterContext(patch.object(socket, "MSG_NOSIGNAL", 0, create=True))
        self.enterContext(patch.object(broker.host_link, "required", return_value=False))

    def record(self, data, flags):
        self.packets.append(json.loads(data))
        return len(data)

    def open(self, mode):
        b = broker.Broker(mode, self.channel)
        b.child = 51
        b.identity = Mock(return_value=True)
        b.state = "ready"
        b.relay.stop = Mock()
        b.last_transport = 100
        return b

    def test_lease_data_rejects_malformed_or_extended_estimates(self):
        for packet in ({}, hint(3601), hint(-1), hint(False), hint(50.0), hint(0, "unknown"),
                       hint(4, renewable=True), hint(3, token=42), hint(12, renewable=0)):
            self.assertIsNone(broker.nym_lease_hint(packet))
        before = (59, "directory_epoch")
        self.assertIsNone(broker.nym_lease_hint(hint(60), before))
        self.assertIsNone(broker.nym_lease_hint(hint(59, "session_duration"), before))
        self.assertEqual(broker.nym_lease_hint(hint(0), before), (0, "directory_epoch"))

    def test_only_a_live_nym_session_can_show_a_notice(self):
        b = self.open("nym")
        for seconds, label in [(61, None), (60, "directory_epoch"), (30, "directory_epoch"),
                               (3500, "directory_epoch")]:
            self.assertTrue(b.accept_heartbeat(dict(pid=51, **hint(seconds))))
            b.emit()
            self.assertEqual(self.packets[-1].get("expiring"), label)
            self.assertNotIn("lease", self.packets[-1])
            self.now += 1
        self.assertEqual(b.nym_lease, (30, "directory_epoch"))
        b.stop("policy_expired")
        b.emit()
        self.assertNotIn("expiring", self.packets[-1])
        b.relay.stop.assert_called_once()
        t = self.open("tor")
        self.assertTrue(t.accept_heartbeat(dict(pid=51, progress=100, **hint(30))))
        t.emit()
        self.assertNotIn("expiring", self.packets[-1])

    def test_exact_deadline_rejects_ready_with_valid_lifetime(self):
        b = self.open("nym")
        self.now = 108
        self.assertFalse(b.accept_heartbeat(dict(pid=51, **hint(3500))))
        self.assertEqual((b.last_transport, b.state), (100, "stopping"))
        self.assertTrue(b.end.is_set())
        b.relay.stop.assert_called_once()
        self.log.assert_called_with("heartbeat_gap", mode="nym", fault="late", age_ms=8000)

    def test_invalid_identity_and_malformed_progress_stop_before_reporting(self):
        for msg, alive, expected in [({"pid": False, "progress": 100}, True, "format"),
                                     ({"pid": 51, "progress": 100.0}, True, "format"),
                                     ({"pid": 52, "progress": 100}, True, "owner"),
                                     ({"pid": 51, "progress": 100}, False, "owner")]:
            b = self.open("tor")
            b.identity.return_value = alive
            seen = []
            b.relay.stop.side_effect = lambda: seen.append("closed")
            self.log.side_effect = lambda key, **kw: seen.append(key)
            self.assertFalse(b.accept_heartbeat(msg))
            self.assertEqual(seen, ["closed", "stop", "heartbeat_gap"])
            self.log.assert_called_with("heartbeat_gap", mode="tor", fault=expected, age_ms=1000)
            self.assertEqual(b.reason, "transport_unresponsive")
            b.stop("cancelled")
            b.reason = "cleanup_unknown"
            b.state = "blocked"
            b.emit()
            self.assertEqual(self.packets[-1]["first_stop"], "transport_unresponsive")

    def test_user_status_distinguishes_expiry_from_connection_failure(self):
        c = object.__new__(route.Controller)
        c._requested_stop = False
        c.mode = "nym"
        c._connected = True
        c.message = dict(state="ready", expiring="directory_epoch")
        self.assertIn("即将换期", c._stage())
        c.message["expiring"] = "session_duration"
        self.assertIn("下载", c._stage())
        c._connected = False
        c.message = dict(state="blocked", reason="policy_expired")
        self.assertIn("已到期", c._stage())
        c.message = dict(state="blocked", reason="cleanup_unknown", first_stop="transport_unresponsive")
        self.assertIn(route.REASON["transport_unresponsive"], c._stage())
        self.assertIn("确认退出", c._stage())
