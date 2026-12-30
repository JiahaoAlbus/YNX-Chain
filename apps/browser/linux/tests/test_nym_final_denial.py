"""Nym final denials, never admission. Controlled private channel and GLib flags."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import route


class FinalNymDenial(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(route, 'uptime', return_value=10.))

    def close_with(self, packet, end=b'', *, mode='nym', condition=3, last=9.):
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.window, ctl.channel = mode, Mock(), Mock()
        ctl._connected, ctl._requested_stop, ctl._had_loss = True, False, False
        ctl.message, ctl.last = dict(mode=mode, state='ready', stamp=last), last
        ctl._control_watch, ctl.state_changed = None, None
        ctl._loop = Mock(IO_IN=1, IO_HUP=2, IO_ERR=4, IO_NVAL=8)
        ctl._start = Mock()
        channel = ctl.channel
        def closing():
            self.assertFalse(ctl._connected)
            if last == 9. and not ctl.retry_hold():
                self.assertIn(ctl.message['reason'], ('control_lost', 'expired'))
        channel.close.side_effect = closing
        channel.recv.side_effect = [json.dumps(packet).encode(), end]
        if condition == 2:
            self.assertTrue(ctl._control_ready(None, 1, channel))
        if condition:
            self.assertFalse(ctl._control_ready(None, condition, channel))
        else:
            ctl._poll()
        self.assertIsNone(ctl.channel)
        channel.close.assert_called_once()
        channel.send.assert_not_called()
        ctl._start.assert_not_called()
        self.assertFalse(ctl.ready())
        self.assertEqual(ctl.message['state'], 'blocked')
        self.assertIsNone(ctl.new_reply_offer())
        return ctl

    def packet(self, reason, **extra):
        return dict(mode='nym', state='blocked', stamp=9.5, reason=reason, **extra)

    def test_directory_gateway_and_runtime_causes_survive_clean_eof(self):
        for reason in ('directory_body_idle_timeout', 'directory_total_timeout',
                       'gateway_tcp_timeout', 'gateway_connection_closed', 'backend_exited', 'policy_expired'):
            for end, condition in ((b'', 0), (b'', 3), (BlockingIOError(), 3), (BlockingIOError(), 2)):
                with self.subTest(reason=reason, condition=condition):
                    ctl = self.close_with(self.packet(reason, new_reply=6, accepted=9, debug='DATA'),
                                          end, condition=condition)
                    self.assertEqual(ctl.message, dict(state='blocked', reason=reason))
                    self.assertTrue(ctl.can_retry())
                    ctl.reconnect()
                    ctl._start.assert_called_once()

    def test_initialization_unknown_stays_a_hold_but_runtime_can_be_explicitly_restarted(self):
        for phase in ('initializing', 'gateway', 'checking_gateway'):
            ctl = self.close_with(self.packet('gateway_tls_or_wss_timeout', phase=phase))
            self.assertEqual(ctl.message['reason'], 'gateway_tls_or_wss_timeout')
            self.assertEqual(bool(ctl.retry_hold()), phase == 'initializing')
            if phase == 'initializing':
                self.assertIn(route.REASON['provisioning_unknown'], ctl.status())
                with self.assertRaises(RuntimeError):
                    ctl.reconnect()
                ctl._start.assert_not_called()

    def test_hup_does_not_transport_a_reply_ticket_or_accept_explicit_old_ticket(self):
        ctl = self.close_with(self.packet('gateway_connection_closed', phase='gateway', new_reply=6))
        self.assertNotIn('new_reply', ctl.message)
        with self.assertRaises(RuntimeError):
            ctl.reconnect(new_reply=6)
        ctl._start.assert_not_called()

    def test_live_ticket_remains_scoped_to_the_open_channel_then_is_retired(self):
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.window, ctl.channel = 'nym', Mock(), Mock()
        ctl._connected, ctl._requested_stop, ctl._had_loss = True, False, False
        ctl.message, ctl.last = dict(state='ready'), 9.
        ctl._control_watch, ctl.state_changed = None, None
        ctl._loop = Mock(IO_IN=1, IO_HUP=2, IO_ERR=4, IO_NVAL=8)
        channel = ctl.channel
        channel.recv.side_effect = [json.dumps(self.packet('gateway_connection_closed',
                                                          phase='gateway', new_reply=6)).encode(), BlockingIOError()]
        ctl._poll()
        self.assertEqual(ctl.new_reply_offer(), 6)
        ctl._control_ready(None, 2, channel)
        self.assertIsNone(ctl.new_reply_offer())
        self.assertNotIn('new_reply', ctl.message)
        self.assertIsNone(ctl.channel)
        ctl = self.close_with(self.packet('gateway_tls_or_wss_timeout', phase='initializing', new_reply=6))
        self.assertFalse(ctl.can_retry())
        self.assertIn(route.REASON['provisioning_unknown'], ctl.status())

    def test_unknown_cleanup_and_registration_never_reopen(self):
        for reason in ('cleanup_unknown', 'provisioning_unknown'):
            ctl = self.close_with(self.packet(reason, new_reply=6, accepted=99, debug='DATA'))
            self.assertEqual(set(ctl.message), {'state', 'reason'})
            self.assertFalse(ctl.can_retry())
            self.assertIsNone(ctl.new_reply_offer())
            with self.assertRaises(RuntimeError):
                ctl.reconnect()
            ctl._start.assert_not_called()

    def test_bounded_host_and_rollover_hints_are_display_only(self):
        ctl = self.close_with(self.packet('host_link_lost', host_detail='host_generation_changed',
                                         phase='DATA', new_reply=6))
        self.assertEqual(ctl.message, dict(state='blocked', reason='host_link_lost',
                                           host_detail='host_generation_changed'))
        ctl = self.close_with(self.packet('directory_rollover', next_epoch=20.))
        self.assertEqual(ctl.message.get('next_epoch'), 20.)
        self.assertIn('手动', ctl.status())
        for hint in (True, float('nan'), 1000., -1., 'DATA'):
            ctl = self.close_with(self.packet('directory_rollover', next_epoch=hint))
            self.assertNotIn('next_epoch', ctl.message)

    def test_nonqualifying_or_cross_mode_data_never_restores_a_cause(self):
        for changed in (dict(state='ready'), dict(mode='tor'), dict(reason='proof'),
                        dict(reason='control_startup_timeout'), dict(reason='DATA'),
                        dict(stamp=8.5), dict(stamp=12.), dict(stamp=float('nan')), dict(stamp=True)):
            with self.subTest(changed=changed):
                ctl = self.close_with(dict(self.packet('directory_total_timeout'), **changed))
                self.assertIn(ctl.message['reason'], ('control_lost', 'expired'))
                self.assertNotIn('new_reply', ctl.message)

    def test_error_flags_trailing_invalid_packet_or_read_failure_never_restore(self):
        for options in (dict(condition=7), dict(condition=11), dict(end=b'{'),
                        dict(end=ConnectionResetError()), dict(last=5.)):
            packet = self.packet('directory_total_timeout')
            if 'last' in options:
                packet['stamp'] = 5.5
            ctl = self.close_with(packet, **options)
            self.assertIn(ctl.message['reason'], ('control_lost', 'expired'))

    def test_tor_and_combined_scope_are_unchanged(self):
        ctl = self.close_with(dict(mode='tor', state='blocked', stamp=9.5, reason='control_timeout'), mode='tor')
        self.assertEqual(ctl.message['reason'], 'control_timeout')
        for mode in ('chain', 'standard'):
            ctl = self.close_with(dict(mode=mode, state='blocked', stamp=9.5,
                                       reason='directory_total_timeout'), mode=mode)
            self.assertEqual(ctl.message['reason'], 'control_lost')


if __name__ == '__main__':
    unittest.main()
