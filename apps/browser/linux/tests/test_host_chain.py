"""Network state and relay invariants. No live network or signing credentials."""
import asyncio
import json
import os
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, chain, host_link, proxy
from search.engines import Search, ONION


class RelayConnectDiagnosticTests(unittest.TestCase):
    def setUp(self):
        ctx = patch.object(broker, 'uptime', return_value=803.0)
        ctx.start()
        self.addCleanup(ctx.stop)
        self.report = dict(phase="connect_reply", cause="relay_deadline",
                           rep=1, elapsed_ms=65008, budget_ms=65000)

    @patch.object(broker, 'log')
    def test_failure_boundaries_and_bounded_unique_reporting(self, log):
        self.assertIsNone(broker.Broker("standard", Mock()).relay._connect_failure)
        owner = broker.Broker("tor", Mock())
        owner.relay._connect_failure(self.report)
        owner.state = 'ready'
        for invalid in (dict(self.report, phase="example.invalid"), dict(self.report, host="secret"),
                        dict(self.report, cause="a raw message"), None, dict(self.report, budget_ms=125000),
                        dict(self.report, rep=0), dict(self.report, rep=True), dict(self.report, rep=9),
                        dict(self.report, elapsed_ms=-1), dict(self.report, elapsed_ms=600001)):
            owner.relay._connect_failure(invalid)
        log.assert_not_called()
        owner.relay._connect_failure(self.report)
        owner.relay._connect_failure(dict(self.report, elapsed_ms=65222))
        log.assert_called_once_with("relay_connect_failure", mode="tor", **self.report)
        for cause in sorted(proxy.CONNECT_CAUSES):
            owner.relay._connect_failure(dict(self.report, cause=cause))
        self.assertEqual(log.call_count, 6)
        self.assertEqual(owner.state, 'ready')
        self.assertFalse(owner.end.is_set())

    @patch.object(broker, 'log')
    def test_distinct_mode_and_retired_attempt(self, log):
        owner = broker.Broker("nym", Mock())
        owner.state = 'ready'
        owner.connect_failure(self.report)
        log.assert_not_called()
        report = dict(self.report, cause="backend_reply", budget_ms=125000, elapsed_ms=1218)
        owner.connect_failure(report)
        owner.end.set()
        owner.connect_failure(dict(report, cause="backend_io"))
        log.assert_called_once_with("relay_connect_failure", mode="nym", **report)
        self.assertEqual(owner.state, 'ready')


class DirectoryDiagnostics(unittest.TestCase):
    @patch.object(broker, "log")
    def test_only_relative_times_and_finite_retry(self, log):
        record = dict(endpoint="basic", page=0, phase="Body", elapsed_ms=42, status=200,
                      body_bytes=4, failure=None, retry=True)
        broker.directory_progress(record)
        log.assert_called_once_with("directory", **record)
        log.reset_mock()
        broker.directory_progress(dict(record, retry=1))
        broker.directory_progress(dict(record, peer="not-permitted"))
        times = dict(epoch_elapsed_s=12.345, epoch_remaining_s=3587.655,
                     refresh_age_s=6.5, epoch_delta=0)
        for bad in (dict(times, name="not-permitted"), dict(times, epoch_delta=False),
                    dict(times, epoch_elapsed_s=float("nan")), dict(times, epoch_elapsed_s=10**9),
                    dict(times, refresh_age_s="5"), None):
            broker.directory_freshness(bad)
        log.assert_not_called()
        broker.directory_freshness(times)
        log.assert_called_once_with("directory_freshness", **times)


class HostLinkTests(unittest.TestCase):
    def test_normal_sample_pair_then_lost_or_changed_generation(self):
        for invalid in (b'YNX1 5 2 2600 1', b'YNX1 5 1 2600 0', b'YNX1 4 1 2300 1',
                        b'YNX1 5 1 6500 1', b'YNX1 8 1 2600 1', b'YNX1 5 1 -1 1',
                        b'YNX1 5 1 2600 1\nunexpected', b'YNX1 5 1 2600 1\x00', b''):
            with self.subTest(invalid=invalid):
                link = host_link.LinkState()
                self.assertIsNone(link.ingest(b'YNX1 1 1 1000 1', 100.0))
                self.assertIsNone(link.ingest(b'YNX1 2 1 1400 1', 100.0))
                token = link.ingest(b'YNX1 3 1 1800 1', 100.4)
                self.assertRegex(token, r'^[0-9a-f]{32}$')
                self.assertEqual(token, link.ingest(b'YNX1 4 1 2200 1', 100.8))
                self.assertIsNone(link.ingest(invalid, 101.2))
                self.assertIsNone(link.key)

    def test_guest_stall_invalidates_even_if_host_still_online(self):
        l = host_link.LinkState()
        l.ingest(b'YNX1 1 2 100 1', 1.0)
        first = l.ingest(b'YNX1 2 2 500 1', 1.4)
        self.assertIsNotNone(first)
        self.assertIsNone(l.ingest(b'YNX1 3 2 900 1', 5.2))
        after = l.ingest(b'YNX1 4 2 1300 1', 5.6)
        self.assertIsNotNone(after)
        self.assertNotEqual(after, first)

    def test_heartbeat_only_from_current_nonwritable_record(self):
        with TemporaryDirectory() as d:
            state = Path(d) / 'state'
            token = '1'*32
            host_link.publish(state, token, 603.2)
            self.assertEqual(host_link.snapshot(state, 603.3), token.encode())
            for ts in (500, 605.2, 606):
                self.assertIsNone(host_link.snapshot(state, ts))
            state.chmod(0o666)
            self.assertIsNone(host_link.snapshot(state, 603.5))
            host_link.publish(state, token, 604.2)
            another = state.with_suffix('.test')
            os.link(state, another)
            self.assertIsNone(host_link.snapshot(state, 605))
            another.unlink()
            another.symlink_to(state)
            self.assertIsNone(host_link.snapshot(another, 605))
            host_link.publish(state, None, 0)
            self.assertFalse(state.exists())

    def test_distinct_preferences_and_onion(self):
        with TemporaryDirectory() as d:
            engines = {k: Search(k, Path(d)) for k in ('tor','nym','standard','chain')}
            service = engines['chain']
            self.assertEqual(urlsplit(service.resolve('web 测试')[1]).hostname, ONION)
            self.assertEqual(service.resolve('https://' + ONION)[0], 'url')
            service.set_default("google")
            self.assertEqual(Search("chain", Path(d)).default(), "google")
            self.assertEqual([engines[k].default() for k in ('tor','nym','standard')],
                             ['onion-lite', 'ddg-lite', 'bing'])
            self.assertFalse(engines['nym'].allows("https://" + ONION))


class ChainTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = 8023.0
        for m in (chain, broker):
            ctx = patch.object(m, 'uptime', side_effect=lambda: self.clock)
            ctx.start()
            self.addCleanup(ctx.stop)
        self.control = Mock()
        self.control.send.side_effect = lambda msg, flags: len(msg)
        self.owner = broker.Broker("chain", self.control)
        self.owner.watch_host = False
        self.owner.state = "ready"
        self.owner.last_transport = self.clock
        self.link = self.owner.coupling = chain.Coupling(self.owner)
        self.link.last = self.clock
        self.link.monitor = Mock()
        self.link.monitor.done.return_value = False

    def frame(self, state="ready", **kwargs):
        return json.dumps({"mode": "uplink", "stamp": self.clock, "state": state, **kwargs})

    async def test_loss_revokes_active_and_future_channels(self):
        self.assertFalse(self.owner.ready())
        self.link.ingest(self.frame())
        self.assertTrue(self.owner.ready())
        self.clock += 0.2
        self.link.ingest(self.frame('stopping', reason='gateway_connection_closed'))
        self.assertFalse(self.owner.ready())
        self.assertTrue(self.owner.end.is_set())
        self.assertEqual(self.owner.reason, 'gateway_connection_closed')
        self.link.ingest(self.frame())
        self.assertFalse(self.owner.ready())
        self.assertEqual(self.owner.relay.generation, 1)

    async def test_no_parent_handoff_between_restarts(self):
        self.link.ingest(self.frame())
        self.assertTrue(self.owner.ready())
        for frame in [self.frame('starting'), self.frame(mode='nym'), self.frame(stamp=1),
                      self.frame(stamp=True), self.frame(stamp=float('nan'))]:
            with self.assertRaises(ValueError):
                self.link.ingest(frame)
        self.clock += chain.STALE + .01
        self.assertFalse(self.owner.ready())
        with self.assertRaises(ValueError):
            self.link.ingest(self.frame())

    async def test_ready_requires_same_host_generation(self):
        self.link.ingest(self.frame())
        self.owner.watch_host = True
        self.owner.host_key = b'first'
        with patch.object(host_link, 'snapshot_status',
                          side_effect=[(b'first', None), (b'changed', None), (b'first', None)]) as reads, \
                patch.object(broker, 'log'):
            self.assertTrue(self.owner.ready())
            self.clock += 0.3
            self.assertFalse(self.owner.ready())
            self.assertTrue(self.owner.end.is_set())
            self.assertEqual(self.owner.host_detail, 'host_state_changed')
            self.assertEqual(self.owner.relay.generation, 1)
            self.clock += 0.3
            self.assertFalse(self.owner.ready())
            self.assertEqual(reads.call_count, 2)

    async def test_uplink_rejects_other_origins_before_backend(self):
        relay = proxy.Relay("uplink", lambda: True, lambda: True, ("front.invalid", 443))
        with patch.object(proxy, 'backend', new_callable=AsyncMock) as backend, \
                patch.object(proxy, 'standard', new_callable=AsyncMock) as direct:
            for name, port in (('wrong.invalid', 443), ('front.invalid',80), (ONION,443)):
                reader = asyncio.StreamReader()
                reader.feed_data(b'\x05\x01\x00\x05\x01\x00\x03' + bytes([len(name)]) +
                                 name.encode('ascii') + port.to_bytes(2,'big'))
                writer = Mock()
                writer.drain = AsyncMock()
                await relay.run(reader, writer, relay.generation)
                writer.close.assert_called_once()
            backend.assert_not_called()
            direct.assert_not_called()
            self.assertEqual(relay.rejected, 3)


if __name__ == '__main__':
    unittest.main()
