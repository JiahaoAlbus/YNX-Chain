"""Real Linux controller notifications, no privileged service or network."""
import json
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import route


@unittest.skipUnless(sys.platform.startswith('linux'), 'Debian guest GLib transport')
class GuestEvents(unittest.TestCase):
    def setUp(self):
        from gi.repository import GLib
        self.loop = GLib.MainContext.default()
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.path = str(Path(work.name) / 'opener')
        self.ctrl = c = object.__new__(route.Controller)
        c.channel, self.sender = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(self.sender.close)
        c.channel.setblocking(False)
        c.opener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        c.opener.bind(self.path)
        c.opener.listen(5)
        c.opener.setblocking(False)
        c.mode, c.message = 'nym', dict(state='starting')
        c.last = route.uptime()
        c._had_loss = c._connected = c._requested_stop = False
        c._notify_source = c._opener_watch = c._control_watch = None
        c._focus = Mock()
        c.state_changed = Mock()
        c.attach(Mock())
        self.addCleanup(c.close)

    def drain(self):
        for _ in range(40):
            if not self.loop.iteration(False):
                return
        self.fail("busy main context")

    def send(self, state):
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state=state, mode='nym')).encode())
        self.drain()

    def test_ready_notification_and_revocation(self):
        c = self.ctrl
        self.send('ready')
        self.assertTrue(c._connected)
        self.assertEqual(c.state_changed.call_count, 1)
        self.send('ready')
        self.assertEqual(c.state_changed.call_count, 1)
        self.send('blocked')
        self.assertFalse(c._connected)
        self.assertEqual(c.state_changed.call_count, 2)
        self.send('ready')
        self.assertFalse(c._connected)

    def test_metrics_cannot_admit_a_window_or_survive_revocation(self):
        c = self.ctrl
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state='blocked', mode='nym', accepted=99)).encode())
        self.assertIsNone(c.connection_details())
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state='ready', mode='nym', accepted=3)).encode())
        self.assertEqual(c.connection_details()[0], 3)
        self.send('blocked')
        self.assertIsNone(c.connection_details())

    def test_closed_channel_cannot_revive_even_with_buffered_ready(self):
        c = self.ctrl
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state='ready', mode='nym')).encode())
        self.sender.close()
        self.drain()
        self.assertFalse(c._connected)
        self.assertIsNone(c.channel)
        self.assertIsNone(c._control_watch)
        self.assertEqual(c.message.get('reason'),'control_lost')

    def test_expiry_warning_redraws_once_and_cannot_reactivate(self):
        c = self.ctrl
        self.send("ready")
        c.state_changed.reset_mock()
        for count in (12, 14):
            self.sender.send(json.dumps(dict(stamp=route.uptime(), state="ready", mode="nym",
                                             accepted=count, expiring="directory_epoch")).encode())
            self.drain()
        c.state_changed.assert_called_once()
        self.assertIn("即将换期", c.status())
        self.send("blocked")
        self.assertFalse(c.ready())
        self.assertNotIn("即将换期", c.status())

    def test_final_denial_before_hup_preserves_first_stop(self):
        c = self.ctrl
        self.send("ready")
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state="blocked", mode="nym",
                                         reason="cleanup_unknown", first_stop="transport_unresponsive")).encode())
        self.sender.close()
        self.drain()
        self.assertIsNone(c.channel)
        self.assertFalse(c.ready())
        self.assertFalse(c.can_retry())
        self.assertIn(route.REASON["transport_unresponsive"], c.status())
        with self.assertRaises(RuntimeError):
            c.reconnect()
        self.assertIsNone(c.channel)

    def test_switches_without_periodic_timer(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.connect(self.path)
            self.drain()
        self.ctrl.window.present.assert_called_once()
        self.ctrl._focus.assert_called_once()

    def test_retired_control_cannot_read_new_channel(self):
        c = self.ctrl
        old = c.channel
        c._drop('expired')
        c.channel, peer = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(peer.close)
        c.channel.setblocking(False)
        c._watch_channel()
        peer.send(b'not-json')
        self.assertFalse(c._control_ready(old.fileno(), c._loop.IO_IN, old))
        self.assertEqual(c.channel.recv(40), b'not-json')
        self.assertEqual(c.message['reason'], 'expired')
