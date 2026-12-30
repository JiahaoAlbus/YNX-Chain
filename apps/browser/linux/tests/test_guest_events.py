"""Real Linux controller notifications, no privileged service or network."""
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import route


@unittest.skipUnless(sys.platform.startswith('linux'), 'Debian guest GLib transport')
class GuestEvents(unittest.TestCase):
    def setUp(self):
        from gi.repository import GLib
        # Hosted unit controls have a synthetic channel and no private
        # namespace. The dedicated Debian run observes actual loopback.
        if os.environ.get("YNX_OFFLINE_CONTROLS") == "1":
            self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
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

    def assert_terminal_hup(self, mode, reason):
        c = self.ctrl
        with c._control_lock:
            c.mode = mode
            # Buffer the denial and the hangup before GTK gets a chance to
            # dispatch either. The independent monitor sees the same socket.
            self.sender.send(json.dumps(dict(stamp=route.uptime(), state="blocked",
                                             mode=mode, reason=reason)).encode())
            self.sender.close()
            self.drain()
        self.assertIsNone(c.channel)
        self.assertFalse(c.ready())
        self.assertTrue(c.can_retry())
        self.assertEqual(c.message, {"state": "blocked", "reason": reason})
        self.assertIsNone(c.new_reply_offer())
        self.assertIn(route.REASON[reason], c.status())
        self.assertTrue(c.state_changed.called)

    def test_nym_runtime_exit_on_final_hup_is_visible_and_offline(self):
        self.send('ready')
        self.assertTrue(self.ctrl.ready())
        self.ctrl.state_changed.reset_mock()
        self.assert_terminal_hup("nym", "backend_exited")

    def test_tor_control_deadline_on_final_hup_is_visible_and_offline(self):
        self.assert_terminal_hup("tor", "control_startup_timeout")

    def test_monitor_revokes_before_gtk_runs_again(self):
        c = self.ctrl
        self.send("ready")
        self.assertTrue(c.ready())
        c.state_changed.reset_mock()
        with patch.object(route.socket, "if_nameindex", side_effect=OSError("interface list unavailable")):
            until = time.monotonic() + 3
            while c.channel is not None and time.monotonic() < until:
                time.sleep(0.05)
            self.assertIsNone(c.channel)
            self.assertFalse(c._connected)
            self.assertFalse(c.ready())
            self.assertEqual(c.message, {"state": "blocked", "reason": "isolation"})
            c.state_changed.assert_not_called()
        self.drain()
        c.state_changed.assert_called_once()
        self.assertFalse(c.ready())

    def test_switches_without_periodic_timer(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.connect(self.path)
            self.drain()
        self.ctrl.window.present.assert_called_once()
        self.ctrl._focus.assert_called_once()

    def test_continuous_control_keeps_current_during_slow_native_dialog(self):
        c = self.ctrl
        self.send('ready')
        before = c.last
        # No iteration of the GTK context for longer than the real lifetime.
        # Every record on this private socket has a new broker timestamp.
        while route.uptime() - before < route.STALE + 0.25:
            self.sender.send(json.dumps(dict(stamp=route.uptime(), state='ready', mode='nym')).encode())
            time.sleep(0.25)
        self.assertGreater(c.last, before + 1)
        self.assertTrue(c.ready())
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state='blocked', mode='nym',
                                         reason='host_link_lost')).encode())
        limit = time.monotonic() + 3
        while c._connected and time.monotonic() < limit:
            time.sleep(0.05)
        self.assertFalse(c._connected)
        # No GTK or business callbacks while the main loop is occupied.
        c.state_changed.assert_called_once()
        on_main = []
        c.state_changed.side_effect = lambda: on_main.append(threading.current_thread())
        self.drain()
        self.assertEqual(on_main, [threading.current_thread()])
        self.send('ready')
        self.assertFalse(c.ready())

    def test_silent_peer_expires_without_a_gtk_tick_and_monitor_joins(self):
        c = self.ctrl
        self.send('ready')
        worker = c._monitor[1]
        with c._control_lock:
            c.last = route.uptime() - route.STALE
            c._checked_at = c.last
        limit = time.monotonic() + 3
        while c.channel is not None and time.monotonic() < limit:
            time.sleep(0.05)
        self.assertIsNone(c.channel)
        self.assertFalse(c._connected)
        self.assertEqual(c.message['reason'], 'expired')
        c.close()
        self.assertFalse(worker.is_alive())

    def test_cancel_pending_cannot_be_undone_by_monitor(self):
        c = self.ctrl
        self.send('ready')
        c.cancel()
        self.assertEqual(self.sender.recv(16), b'cancel')
        self.sender.send(json.dumps(dict(stamp=route.uptime(), state='ready', mode='nym')).encode())
        self.assertFalse(c.ready())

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
