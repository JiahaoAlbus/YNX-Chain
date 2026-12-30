"""Private window control channels. No site traffic or changes to host interfaces."""
import json
from pathlib import Path
import socket
import sys
import unittest
import time
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import route

LOCAL = [(1, "lo")]
UNEXPECTED = LOCAL + [(2, "extra")]


class IsolationContinuity(unittest.TestCase):
    def setUp(self):
        if not hasattr(time, 'CLOCK_BOOTTIME'):
            clock = patch.object(route, 'uptime', side_effect=time.monotonic)
            clock.start()
            self.addCleanup(clock.stop)

    def make(self, mode='nym', ready=True):
        c = object.__new__(route.Controller)
        c.mode = mode
        kind = socket.SOCK_SEQPACKET if sys.platform.startswith('linux') else socket.SOCK_DGRAM
        c.channel, send = socket.socketpair(socket.AF_UNIX, kind)
        for s in (c.channel, send):
            s.setblocking(False)
            self.addCleanup(s.close)
        c.message = {"state": "ready" if ready else "starting", "accepted": 1}
        c.last = route.uptime()
        c.window = None
        c._connected = ready
        c._requested_stop = c._had_loss = False
        c._control_watch = c._notify_source = None
        c._loop = Mock()
        c.state_changed = Mock()
        return c, send

    def send(self, send, mode, **message):
        send.send(json.dumps(dict(mode=mode, stamp=route.uptime(), **message)).encode())

    def assert_offline(self, c):
        self.assertIsNone(c.channel)
        self.assertFalse(c.ready())
        self.assertIsNone(c.new_reply_offer())
        self.assertIsNone(c.connection_details())
        self.assertEqual(c.message, dict(state="blocked", reason="isolation"))

    def test_new_lease_cannot_open_a_nonisolated_view(self):
        for mode in ('tor', 'nym', 'chain'):
            for names in ([], UNEXPECTED):
                with self.subTest(mode=mode, names=names), patch.object(
                        route.socket, 'if_nameindex', return_value=names):
                    c, send = self.make(mode, False)
                    self.send(send, mode, state='ready', accepted=3)
                    c._poll()
                    self.assert_offline(c)

    def test_loss_is_not_just_text_in_connection_details(self):
        for mode in ('tor', 'nym'):
            with self.subTest(mode=mode), patch.object(route.socket, 'if_nameindex', return_value=LOCAL) as check:
                c, send = self.make(mode)
                channel = c.channel
                self.assertEqual(c.connection_details(), (1, True))
                check.return_value = UNEXPECTED
                self.assertIsNone(c.connection_details())
                self.assert_offline(c)
                self.assertEqual(channel.fileno(), -1)
                check.return_value = LOCAL
                self.assertFalse(c.ready())  # No resume without an explicit new session.

    def test_unreadable_network_drops_a_live_channel(self):
        c, send = self.make()
        with patch.object(route.socket, 'if_nameindex', side_effect=OSError("unavailable")):
            self.assertFalse(c.ready())
            self.assert_offline(c)

    def test_short_sample_is_channel_scoped_and_expires_under_load(self):
        c, send = self.make()
        with patch.object(route, 'uptime', return_value=c.last), \
                patch.object(route.time, 'monotonic', return_value=5.0) as tick, \
                patch.object(route.socket, 'if_nameindex', return_value=LOCAL) as read:
            self.assertTrue(c.ready())
            self.assertTrue(c.ready())
            self.assertEqual(read.call_count, 1)
            read.return_value = UNEXPECTED
            tick.return_value = 5.31
            self.send(send, "nym", state="ready")
            self.assertFalse(c.ready())
            self.assert_offline(c)
            self.assertEqual(read.call_count, 2)

    def test_queue_ending_in_cleanup_unknown_is_drained_before_isolation_decision(self):
        c, send = self.make()
        self.send(send, "nym", state="ready")
        self.send(send, "nym", state="blocked", reason="cleanup_unknown")
        with patch.object(route.socket, "if_nameindex", return_value=UNEXPECTED):
            self.assertFalse(c.ready())
            c._isolation_current(fresh=True)
        self.assertIsNone(c.channel)
        self.assertEqual(c.message['reason'], "cleanup_unknown")
        self.assertFalse(c.can_retry())

    def test_monitor_rechecks_even_when_gtk_did_not_fall_behind(self):
        c, send = self.make("tor")
        stop = Mock()
        stop.is_set.return_value = False
        stop.wait.side_effect = [False, True]
        c._checked_at = route.uptime()
        with patch.object(route.socket, "if_nameindex", return_value=UNEXPECTED):
            c._monitor_channel(stop)
            self.assert_offline(c)
            c._loop.idle_add.assert_called_once_with(c._notify)
            c.state_changed.assert_not_called()

    def test_unknown_result_is_retained_when_monitor_observes_loss(self):
        c, send = self.make()
        c._connected = False
        c.message = dict(state='blocked', reason='cleanup_unknown', first_stop='transport_unresponsive')
        c._checked_at = route.uptime()
        stop = Mock()
        stop.is_set.return_value = False
        stop.wait.side_effect = [False, True]
        with patch.object(route.socket, 'if_nameindex', return_value=UNEXPECTED):
            c._monitor_channel(stop)
        self.assertIsNone(c.channel)
        self.assertEqual(c.message['reason'], 'cleanup_unknown')
        self.assertFalse(c.can_retry())
        self.assertFalse(c.ready())

    def test_fresh_start_and_reopen_recheck_before_any_contact(self):
        c, send = self.make(ready=False)
        c._drop("isolation")
        with patch.object(route.socket, 'if_nameindex', return_value=UNEXPECTED), \
                patch.object(route.socket, 'socket') as create:
            c._start()
            create.assert_not_called()
            self.assert_offline(c)
            c.reconnect()
            create.assert_not_called()
            self.assert_offline(c)
        with patch.object(route.socket, 'if_nameindex', return_value=LOCAL), \
                patch.object(route.socket, 'socket') as create, \
                patch.object(route.os, 'lstat', side_effect=FileNotFoundError):
            c.reconnect()
            create.assert_called_once()
            self.assertFalse(c.ready())
            self.assertEqual(c.message['reason'], 'unavailable')

    def test_retry_on_live_channel_is_not_sent_if_isolation_changed(self):
        c, send = self.make('tor', False)
        c.message = dict(state='blocked', reason='control_startup_timeout')
        channel = c.channel = Mock(wraps=c.channel)
        with patch.object(route.socket, 'if_nameindex', return_value=UNEXPECTED):
            c.reconnect()
            self.assert_offline(c)
        channel.send.assert_not_called()
        channel.close.assert_called_once()

    def test_standard_does_not_acquire_a_private_readiness_dependency(self):
        c, send = self.make('standard', False)
        self.send(send, 'standard', state='ready', accepted=1)
        with patch.object(route.socket, 'if_nameindex', side_effect=AssertionError('extra dependency')):
            self.assertTrue(c.ready())


if __name__ == '__main__':
    unittest.main()
