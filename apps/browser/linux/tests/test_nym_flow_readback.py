"""Observe only a current Nym control session, never authorize one.

Use the actual relay schema and controller on a UNIX socket pair, no network.
On macOS the datagram pair tests only the single-message codec.
"""
import json
import socket
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy, route


def sample():
    value = proxy.Relay('nym', lambda: False, lambda: False).nym_flow_snapshot()
    value['activeStreams'] = 2
    value['streamCounts'].update(waiting_first_backend=1, backend_bytes_seen=1)
    value['maxWaitMs'].update(first_backend=24199, backend_after_bytes=271000)
    value['connecting']['connect_reply'] = 1
    value['maxConnectingWaitMs']['connect_reply'] = 6050
    return value


class Readback(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        self.t = 310.0
        timer = patch.object(route, 'uptime', side_effect=lambda: self.t)
        timer.start()
        self.addCleanup(timer.stop)
        c = self.c = route.Controller.__new__(route.Controller)
        c.mode = 'nym'
        c.last = self.t
        c.message = dict(state='ready', nym_flow_version=1)
        c._connected = True
        c._requested_stop = c._had_loss = False
        self.pair()

    def pair(self):
        typ = socket.SOCK_SEQPACKET if sys.platform.startswith('linux') else socket.SOCK_DGRAM
        self.c.channel, self.server = socket.socketpair(socket.AF_UNIX, typ)
        for sock in self.c.channel, self.server:
            sock.setblocking(False)
            self.addCleanup(sock.close)

    def update(self, **changes):
        packet = dict(mode='nym', state='ready', nym_flow_version=1, stamp=self.t)
        packet.update(changes)
        self.server.send(json.dumps(packet, allow_nan=False).encode('ascii'))

    def begin(self):
        self.assertIsNone(self.c.nym_flow_details())
        self.assertEqual(self.server.recv(64), b'nym-flow')

    def quiet(self):
        with self.assertRaises(BlockingIOError):
            self.server.recv(64)

    def test_anonymous_delayed_one_shot_response_only_from_a_ready_channel(self):
        self.assertTrue(self.c.ready())
        self.quiet()
        self.begin()
        self.assertIsNone(self.c.nym_flow_details())
        self.quiet()
        self.t += 0.3
        self.update(nym_flow=sample())
        self.assertTrue(self.c.ready())
        detail = self.c.nym_flow_details()
        for text in ('6 秒', '24 秒', '271 秒', '不代表网页已显示'):
            self.assertIn(text, detail)
        self.assertNotIn('nym_flow', self.c.message)
        self.assertEqual(self.c.last, self.t)
        self.quiet()
        self.t += 2.1
        self.update()
        self.assertEqual(self.c.nym_flow_details(), detail)
        self.assertEqual(self.server.recv(64), b'nym-flow')
        self.t += 2
        self.update()
        self.assertIsNone(self.c.nym_flow_details())
        self.quiet()

    def test_unsupported_versions_other_modes_and_pending_shutdown_never_send(self):
        for kind in (None, True, 2, 1.0, '1'):
            self.c.message['nym_flow_version'] = kind
            self.assertIsNone(self.c.nym_flow_details())
        self.c.message['nym_flow_version'] = 1
        for self.c.mode in ('tor', 'standard', 'chain'):
            self.assertIsNone(self.c.nym_flow_details())
        self.c.mode = 'nym'
        for attr in ('_had_loss', '_requested_stop'):
            setattr(self.c, attr, True)
            self.assertIsNone(self.c.nym_flow_details())
            setattr(self.c, attr, False)
        self.c._connected = False
        self.assertIsNone(self.c.nym_flow_details())
        self.quiet()

    def test_invalid_optional_fields_never_render_or_grant(self):
        for key, bad in [('schema', True), ('state', 'ready'), ('activeStreams', True),
                         ('unknown', 'fixture.invalid'), ('connecting', []),
                         ('maxWaitMs', {}), ('streamCounts', {'waiting_first_backend': 1}),
                         ('activeStreams', 3), ('activeStreams', -1)]:
            with self.subTest(key=key):
                self.assertIsNone(route.nym_flow_note({**sample(), key: bad}))
        for group, key, bad in [('maxWaitMs', 'first_backend', 86400001),
                                ('connecting', 'connect_reply', -1),
                                ('streamCounts', 'backend_read_wait', 3)]:
            value = sample()
            value[group][key] = bad
            self.assertIsNone(route.nym_flow_note(value))
        self.update(nym_flow=sample())
        self.assertTrue(self.c.ready())
        self.assertIsNone(getattr(self.c, '_nym_sample', None))
        self.begin()
        self.update(nym_flow={'schema': 1})
        self.assertTrue(self.c.ready())
        self.assertIsNone(self.c._nym_sample)
        self.quiet()

    def test_no_samples_cross_control_channels_or_cancellation(self):
        self.begin()
        self.pair()
        self.update(nym_flow=sample())
        self.begin()
        self.update(nym_flow=sample())
        self.assertTrue(self.c.nym_flow_details())
        self.c.cancel()
        self.assertEqual(self.server.recv(64), b'cancel')
        self.assertIsNone(self.c.nym_flow_details())
        self.assertFalse(self.c.ready())
        self.quiet()

    def test_missing_heartbeat_overrides_valid_looking_sample(self):
        self.begin()
        self.t += route.STALE + 0.5
        self.update(nym_flow=sample())
        self.assertIsNone(self.c.nym_flow_details())
        self.assertFalse(self.c.ready())
        self.assertIsNone(self.c.channel)
        self.assertEqual(self.c.message, {'state': 'blocked', 'reason': 'expired'})
        self.assertIsNone(self.c._nym_sample)

    def test_blocked_packet_discards_pending_sample_and_unknown_is_preserved(self):
        self.begin()
        self.update(state='blocked', reason='provisioning_unknown', nym_flow=sample())
        self.assertIsNone(self.c.nym_flow_details())
        self.assertTrue(self.c.retry_hold())
        with self.assertRaises(RuntimeError):
            self.c.reconnect()
        self.quiet()


if __name__ == '__main__':
    unittest.main()
