"""Selected-tab restoration and honest, bounded transport stage indicators."""
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, skipUnless
from unittest.mock import Mock, patch
import asyncio
import json
import socket
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, route
from ui.browser import Browser, Tab


@skipUnless(sys.platform.startswith('linux'), 'guest requires AF_UNIX SOCK_SEQPACKET')
class QueuedHeartbeat(TestCase):
    """Use the real transport for controller messages without opening a network."""

    def channel(self, mode='standard'):
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.last = mode, 100.
        ctl.message = dict(state='starting')
        ctl._connected = ctl._requested_stop = ctl._had_loss = False
        ctl.channel, tx = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        ctl.channel.setblocking(False)
        self.addCleanup(ctl.channel.close)
        self.addCleanup(tx.close)

        def send(stamp, state='ready', actual=mode):
            tx.send(json.dumps(dict(mode=actual, stamp=stamp, state=state)).encode())

        return ctl, send, tx

    @patch.object(route, 'uptime', return_value=108.)
    def test_continuous_standard_heartbeat_while_webkit_loads(self, _):
        ctl, send, _tx = self.channel()
        send(100.1, 'starting')
        for i in range(17):
            send(100.25 + i * .45)
        self.assertTrue(ctl.ready())
        self.assertEqual(ctl.last, 107.45)

    @patch.object(route, 'uptime', return_value=108.)
    def test_private_authority_cannot_be_renewed_by_a_backlog(self, _):
        for mode in ('tor', 'nym', 'chain'):
            ctl, send, _tx = self.channel(mode)
            for i in range(17):
                send(100.25 + i * .45)
            self.assertFalse(ctl.ready())
            self.assertIsNone(ctl.channel)

    @patch.object(route, 'uptime', return_value=108.)
    def test_backlog_gaps_malformed_or_revoked_never_reach_ready(self, _):
        for kind in ('stale', 'gap', 'rollback', 'foreign', 'eof', 'blocked',
                     'gap_after', 'cancel', 'nan', 'future', 'too_many'):
            with self.subTest(kind=kind):
                ctl, send, tx = self.channel()
                send(100.25)
                if kind != 'gap':
                    send(102.)
                    if kind == 'rollback':
                        send(101.)
                    if kind == 'foreign':
                        send(102.4, actual='nym')
                    if kind == 'blocked':
                        send(103., 'blocked')
                    if kind == 'cancel':
                        ctl._requested_stop = True
                    if kind == 'nan':
                        send(float('nan'))
                    if kind == 'future':
                        send(150.)
                    if kind == 'too_many':
                        for i in range(40):
                            send(102.5 + .1 * i)
                    if kind not in ('stale', 'gap_after', 'too_many'):
                        send(105.5)
                if kind != 'stale':
                    send(107.6)
                if kind == 'eof':
                    tx.close()
                self.assertFalse(ctl.ready())

    @patch.object(route, 'uptime', return_value=108.)
    def test_non_finite_timestamp_alone_is_not_a_fresh_state(self, _):
        ctl, send, _tx = self.channel()
        send(float('nan'))
        self.assertFalse(ctl.ready())


class SelectedRestore(TestCase):
    def setUp(self):
        browser = self.browser = object.__new__(Browser)
        browser.destroying = browser.restoring = browser.revoking = browser.private = False
        browser.route = 'standard'
        browser.context = object()
        browser.tabs = [Tab(None, Mock(), Mock(), url='https://example.org/' + str(n),
                            home=False, safe_restore=True) for n in range(6)]
        for item in browser.tabs:
            item.restore_target = item.url
        browser.notebook = Mock()
        browser.notebook.get_current_page.return_value = 5
        browser.search = Mock()
        browser.search.allows.return_value = True
        browser._load = Mock()
        browser._sync = Mock()
        browser._available = Mock(return_value=True)
        browser._error = Mock()
        browser.store = SimpleNamespace(data={}, save=Mock())

    def test_one_request_and_sleeping_entries_survive_save(self):
        b = self.browser
        for t in b.tabs * 2:
            b._resume_selected(t)
        b._load.assert_called_once_with(b.tabs[-1], b.tabs[-1].url)
        self.assertTrue(all(t.restore_target == t.url for t in b.tabs[:-1]))
        b._persist()
        self.assertEqual(b.store.data['active'], 5)
        self.assertEqual([t['url'] for t in b.store.data['tabs']], [t.url for t in b.tabs])
        self.assertTrue(all(t['safe'] for t in b.store.data['tabs']))

    def test_switch_skips_stale_closure_and_waits_for_context(self):
        b = self.browser
        b.context = None
        b._resume_selected(b.tabs[5])
        b.context = object()
        b.notebook.get_current_page.return_value = 1
        b._resume_selected(b.tabs[5])
        b._resume_selected(b.tabs[1])
        b._load.assert_called_once_with(b.tabs[1], b.tabs[1].url)
        self.assertTrue(b.tabs[5].restore_target)
        stale = b.tabs.pop()
        b._resume_selected(stale)
        b._load.assert_called_once()

    def test_no_implicit_replay_after_loss_or_edit(self):
        b = self.browser
        t = b.tabs[-1]
        for flag in ('lost_route', 'stopped', 'internal', 'home', 'failed', 'editing'):
            t.restore_target = t.url
            setattr(t, flag, True)
            b._resume_selected(t)
            setattr(t, flag, False)
            b._load.assert_not_called()
        self.assertTrue(t.home)
        self.assertFalse(t.restore_target)

    def test_admission_checked_again_at_activation(self):
        b = self.browser
        t = b.tabs[-1]
        for mode in ('tor', 'nym', 'chain'):
            b.route = mode
            b._resume_selected(t)
        b.route = 'standard'
        b.private = True
        b._resume_selected(t)
        b.private = False
        b._available.return_value = False
        b._resume_selected(t)
        b._available.return_value = True
        t.safe_restore = False
        b._resume_selected(t)
        b._error.assert_called_once()
        self.assertFalse(t.restore_target)
        b._load.assert_not_called()

    def test_early_input_does_not_resolve_or_replay(self):
        b = self.browser
        b.route, b.private = 'nym', True
        b._available.return_value = False
        b._notice = Mock()
        b.syncing = False
        t = b.tabs[-1]
        t.home, t.restore_target = True, ''
        draft = '网络浏览 & Go'
        b._draft_changed(SimpleNamespace(get_text=lambda: draft))
        b.submit(t.draft)
        b.search.resolve.assert_not_called()
        b._available.return_value = True
        b._resume_selected(t)
        b._load.assert_not_called()
        self.assertEqual(t.draft, draft)
        b.temporary_engine = None
        b.search.resolve.return_value = ('url', 'https://example.org/results')
        b.submit(t.draft)
        b._load.assert_called_once_with(t, 'https://example.org/results')


class Progress(TestCase):
    def test_tor_timeout_reports_last_confirmed_phase_not_entry_failure(self):
        c = object.__new__(route.Controller)
        c._connected = c._requested_stop = False
        c._poll = Mock()
        c.mode = 'tor'
        c.message = dict(state='blocked', reason='bridge_bootstrap_timeout',
                         phase='descriptors', progress=50)
        self.assertIn('中继信息', c.status())
        self.assertNotIn('网桥', c.status())
        self.assertFalse(c.ready())
        c.message['phase'] = 'bridge'
        self.assertIn('网桥', c.status())
        c.message.update(phase='descriptors', reason='host_link_lost')
        self.assertEqual(c.status(), route.REASON['host_link_lost'])

    @patch.object(broker, 'log')
    @patch.object(broker, 'uptime', return_value=500.)
    def test_rollover_first_visible_at_exit_has_bounded_hint(self, _time, _log):
        async def exit_only(meta, previous=None, reason='directory_rollover'):
            b = broker.Broker('nym', Mock())
            b.rollover_at = previous
            stdout = asyncio.StreamReader()
            stdout.feed_data(json.dumps(dict(state='blocked', reason=reason,
                                             freshness=meta)).encode() + b'\n')
            stdout.feed_eof()
            b.supervisor = SimpleNamespace(stdout=stdout)
            b.stop = Mock()
            await b.watch()
            b.stop.assert_called_once_with(reason)
            self.assertNotEqual(b.state, 'ready')
            return b.rollover_at
        info = dict(epoch_elapsed_s=3539., epoch_remaining_s=61., refresh_age_s=83., epoch_delta=0)
        self.assertEqual(asyncio.run(exit_only(info)), 561.)
        self.assertEqual(asyncio.run(exit_only(info, 530.)), 530.)
        self.assertEqual(asyncio.run(exit_only(info, 490.)), 490.)
        self.assertIsNone(asyncio.run(exit_only(info, reason='gateway')))
        for invalid in (None, True, 301., -1., 0., '1'):
            self.assertIsNone(asyncio.run(exit_only(dict(info, epoch_remaining_s=invalid))))
        self.assertIsNone(asyncio.run(exit_only(dict(info, epoch_delta=1))))
        self.assertIsNone(asyncio.run(exit_only(dict(info, foreign='value'))))

    def test_rollover_boundary_survives_long_read_but_never_opens_route(self):
        # Valid at the first progress report, inside the 300s guard on fail.
        boundary = broker.rollover_boundary(319.661, 4082.010)
        c = object.__new__(route.Controller)
        c._connected = c._requested_stop = False
        c._poll = Mock()
        c.mode = 'nym'
        c.message = dict(state='blocked', reason='directory_rollover', next_epoch=boundary)
        with patch.object(route, 'uptime', return_value=4164.919):
            self.assertIn('237 秒', c.status())
            self.assertFalse(c.ready())
        with patch.object(route, 'uptime', return_value=4401.8):
            self.assertNotIn('秒', c.status())
            self.assertFalse(c.ready())
        for t in (True, -1, 0, None, float('nan'), float('inf'), 86401):
            self.assertIsNone(broker.rollover_boundary(t, 4082))

    def test_watchdog_does_not_claim_wake_on_scheduler_delay(self):
        self.assertIsNone(broker.watchdog_reason(.452, .451))
        self.assertEqual(broker.watchdog_reason(3.0, 3.0), 'watchdog_gap')
        self.assertEqual(broker.watchdog_reason(3.42, 3.42), 'watchdog_gap')
        self.assertEqual(broker.watchdog_reason(3.42, .42), 'resumed')
        self.assertEqual(broker.watchdog_reason(-1, .45), 'watchdog_gap')

    @patch.object(broker, 'log')
    def test_read_counts_not_a_success_signal(self, log):
        frame = dict(endpoint='described', page=0, phase='Body', elapsed_ms=7412,
                     status=200, body_bytes=262144, failure=None)
        hint = broker.directory_progress(frame)
        self.assertEqual(set(hint), {'phase', 'endpoint', 'body_bytes'})
        self.assertIn('256 KiB', route.directory_status(hint))
        for extra in ({'body_bytes': True}, {'endpoint': 'other'}, {'address': 'value'}):
            self.assertIsNone(broker.directory_progress({**frame, **extra}))
        self.assertEqual(log.call_count, 1)
        self.assertNotIn('KiB', route.directory_status(dict(hint, body_bytes=4194305)))

    @patch.object(broker, 'uptime', return_value=100.)
    def test_packet_hints_never_become_admission_data(self, _):
        ctl = Mock()
        ctl.send.side_effect = lambda data, *_: len(data)
        b = broker.Broker('nym', ctl)
        b.channel, b.state, b.reason, b.phase = ctl, 'bootstrapping', '', 'directory'
        b.progress, b.rollover_at = 0, 150
        b.directory_hint = dict(endpoint='basic', phase='Body', body_bytes=12345)
        for mode in ('tor', 'chain', 'standard', 'nym'):
            b.mode = mode
            b.emit()
            msg = json.loads(ctl.send.call_args.args[0])
            self.assertEqual('directory' in msg, mode == 'nym')
            self.assertNotIn('next_epoch', msg)
            self.assertEqual(msg['state'], 'bootstrapping')
        b.state = 'blocked'
        b.reason = 'directory_rollover'
        b.emit()
        msg = json.loads(ctl.send.call_args.args[0])
        self.assertNotIn('directory', msg)
        self.assertEqual(msg['next_epoch'], 150)

    @patch.object(route, 'uptime', return_value=100.)
    def test_elapsed_and_action_only_for_matching_stage(self, _):
        c = object.__new__(route.Controller)
        c._connected = c._requested_stop = False
        c._poll = Mock()
        c.mode, c.connect_started = 'nym', 91.
        c.message = dict(state='bootstrapping', phase='directory',
                         directory=dict(endpoint='basic', phase='Body', body_bytes=10240))
        self.assertIn('已读 10 KiB · 9 秒', c.status())
        c.message = dict(state='blocked', reason='directory_rollover', next_epoch=181.)
        self.assertIn('81 秒', c.status())
        c.message['next_epoch'] = 91
        self.assertNotIn('秒', c.status())
        c.message['reason'] = 'directory_total_timeout'
        self.assertIn('读完节点目录', c.status())
        self.assertNotIn('网关', c.status())
        self.assertFalse(c.ready())
