"""On-demand anonymous local observations. No route, TLS, backend, or IP traffic."""
import asyncio
import json
import os
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, proxy


NAME = b'fixture.invalid'
REQUEST = b'\x05\x01\x00\x05\x01\x00\x03' + bytes([len(NAME)]) + NAME + b'\x01\xbb'


def reader(data=b''):
    result = asyncio.StreamReader()
    result.feed_data(data)
    return result


class Writer:
    def __init__(self):
        self.data = bytearray()
        self.close_event = asyncio.Event()
        self.closed = self.eof = False
        self.paused = False
        self.release = asyncio.Event()
        self.blocked = asyncio.Event()

    def write(self, data):
        self.data.extend(data)

    async def drain(self):
        if self.paused:
            self.blocked.set()
            await self.release.wait()
        await asyncio.sleep(0)

    def close(self):
        self.closed = True
        self.close_event.set()

    def is_closing(self):
        return self.closed

    async def wait_closed(self):
        await self.close_event.wait()

    def can_write_eof(self):
        return True

    def write_eof(self):
        self.eof = True


class NymLiveFlowTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.now = 100.0
        self.relay = proxy.Relay('nym', lambda: True, lambda: True)
        self.relay._progress.clock = lambda: self.now
        self.local, self.remote = reader(REQUEST), reader()
        self.up, self.down = Writer(), Writer()
        self.addAsyncCleanup(self.finish)

    async def finish(self):
        self.relay.stop()
        await asyncio.gather(*list(self.relay.tasks), return_exceptions=True)

    async def wait_for(self, predicate):
        async def wait():
            while not predicate():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def begin(self):
        context = patch.object(proxy, 'backend', new_callable=AsyncMock, return_value=(self.remote, self.up))
        self.backend = context.start()
        self.addCleanup(context.stop)
        self.relay.accept(self.local, self.down)
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()['activeStreams'] == 1)

    async def test_default_ram_distinguishes_first_reply_and_previous_interaction(self):
        await self.begin()
        self.assertIsNone(self.relay.streams)  # Existing opt-in journal gate remains off.
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['streamCounts']['no_client_bytes'], 1)
        self.assertEqual(view['streamCounts']['waiting_first_backend'], 0)
        self.local.feed_data(b'opaque-client-fixture')
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()['streamCounts']['waiting_first_backend'] == 1)
        self.now = 300.0
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['maxWaitMs']['first_backend'], 200000)
        self.assertEqual(view['streamCounts']['backend_bytes_seen'], 0)
        self.remote.feed_data(b'opaque-backend-fixture')
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()['streamCounts']['backend_bytes_seen'] == 1)
        await asyncio.sleep(0)
        self.now = 400.0
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['streamCounts']['waiting_first_backend'], 0)
        self.assertEqual(view['maxWaitMs']['backend_after_bytes'], 100000)
        self.assertNotIn('fixture', json.dumps(view))
        self.assertNotIn('bytes', ''.join(view.keys()))
        self.backend.assert_awaited_once()

    async def test_local_write_wait_is_separate_from_no_backend_reply(self):
        await self.begin()
        self.down.paused = True
        self.remote.feed_data(b'opaque-response-fixture')
        await asyncio.wait_for(self.down.blocked.wait(), 1)
        self.now += 8
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['streamCounts']['backend_bytes_seen'], 1)
        self.assertEqual(view['streamCounts']['client_write_wait'], 1)
        self.assertEqual(view['maxWaitMs']['client_write'], 8000)
        self.assertEqual(view['streamCounts']['backend_read_wait'], 0)
        self.down.release.set()

    async def test_real_socks_handshake_phases_are_observed_and_removed_on_cancel(self):
        with patch.object(proxy.asyncio, 'open_connection', new_callable=AsyncMock,
                          return_value=(self.remote, self.up)) as factory:
            self.relay.accept(self.local, self.down)
            await self.wait_for(lambda: self.relay.nym_flow_snapshot()['connecting']['method_reply'] == 1)
            self.now += 5
            view = self.relay.nym_flow_snapshot()
            self.assertEqual(view['maxConnectingWaitMs']['method_reply'], 5000)
            self.remote.feed_data(b'\x05\x00')
            await self.wait_for(lambda: self.relay.nym_flow_snapshot()['connecting']['connect_reply'] == 1)
            self.assertEqual(self.relay.nym_flow_snapshot()['activeStreams'], 0)
            await self.finish()
            view = self.relay.nym_flow_snapshot()
            self.assertTrue(all(value == 0 for value in view['connecting'].values()))
            self.assertEqual(view['activeStreams'], 0)
            factory.assert_awaited_once_with('127.0.0.1', 19052,
                                             family=socket.AF_INET, flags=socket.AI_NUMERICHOST)

    async def test_old_generation_and_overlarge_ages_never_enter_current_view(self):
        await self.begin()
        self.local.feed_data(b'opaque-request')
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()['streamCounts']['waiting_first_backend'] == 1)
        self.now += 1000000
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['maxWaitMs']['first_backend'], 86400000)
        self.relay.stop()  # Before the cancelled tasks run, old objects still exist.
        view = self.relay.nym_flow_snapshot()
        self.assertEqual(view['activeStreams'], 0)
        self.assertTrue(all(value == 0 for value in view['streamCounts'].values()))


class NymLiveFlowCommandTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Linux exercises the production SEQPACKET framing. macOS has no
        # AF_UNIX SEQPACKET; DATAGRAM is an offline packet-codec fixture only.
        kind = socket.SOCK_SEQPACKET if sys.platform == 'linux' else socket.SOCK_DGRAM
        self.left, self.right = socket.socketpair(socket.AF_UNIX, kind)
        self.left.setblocking(False)
        self.right.setblocking(False)
        self.addCleanup(self.left.close)
        self.addCleanup(self.right.close)
        for context in (patch.dict(os.environ, {'YNX_RUNTIME_DIAGNOSTICS': ''}),
                        patch.object(broker, 'uptime', return_value=100.0),
                        patch.object(broker.host_link, 'required', return_value=False),
                        patch.object(broker, 'log')):
            context.start()
            self.addCleanup(context.stop)
        self.owner = broker.Broker('nym', self.left)
        self.owner.state = 'ready'
        self.owner.last = self.owner.last_transport = 100.0
        self.commands = asyncio.create_task(self.owner.commands())
        self.addAsyncCleanup(self.finish)

    async def finish(self):
        self.commands.cancel()
        await asyncio.gather(self.commands, return_exceptions=True)

    async def wait_for_request(self):
        async def wait():
            while not self.owner.nym_flow_requested:
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def packet(self):
        raw = await asyncio.wait_for(asyncio.get_running_loop().sock_recv(self.right, 2048), 1)
        return raw, json.loads(raw)

    async def test_version_then_read_request_only_piggybacks_next_normal_emit(self):
        self.owner.emit()
        _, initial = await self.packet()
        self.assertEqual(initial['nym_flow_version'], 1)
        self.assertNotIn('nym_flow', initial)
        before = (self.owner.last, self.owner.last_transport, self.owner.nonce,
                  self.owner.relay.generation, self.owner.nym_lease)
        await asyncio.get_running_loop().sock_sendall(self.right, b'nym-flow')
        await self.wait_for_request()
        with self.assertRaises(BlockingIOError):
            self.right.recv(2048)  # No extra status or lease-refresh emission.
        self.owner.emit()
        _, packet = await self.packet()
        self.assertEqual(packet['nym_flow']['schema'], 1)
        self.assertEqual(packet['nym_flow']['state'], 'observed')
        self.assertFalse(self.owner.nym_flow_requested)
        self.assertFalse(self.owner.end.is_set())
        self.assertEqual(before, (self.owner.last, self.owner.last_transport, self.owner.nonce,
                                  self.owner.relay.generation, self.owner.nym_lease))
        self.owner.emit()
        _, later = await self.packet()
        self.assertNotIn('nym_flow', later)
        broker.log.assert_not_called()

    async def test_state_change_drops_pending_request_and_stale_read_is_unavailable(self):
        self.owner.nym_flow_requested = True
        self.owner.mark('bootstrapping')
        _, packet = await self.packet()
        self.assertNotIn('nym_flow', packet)
        self.assertFalse(self.owner.nym_flow_requested)
        self.assertEqual(self.owner.nym_flow_snapshot(), dict(schema=1, state='unavailable'))
        self.owner.state = 'ready'
        self.owner.last_transport = 90.0
        self.assertEqual(self.owner.nym_flow_snapshot(), dict(schema=1, state='unavailable'))
        self.assertEqual(self.owner.last_transport, 90.0)

    async def test_other_modes_never_advertise_or_publish_nym_flow_state(self):
        owner = broker.Broker('tor', Mock())
        owner.state = 'ready'
        owner.last = owner.last_transport = 100.0
        owner.nym_flow_requested = True
        owner.emit()
        packet = json.loads(owner.channel.send.call_args.args[0])
        self.assertNotIn('nym_flow_version', packet)
        self.assertNotIn('nym_flow', packet)
        self.assertFalse(owner.nym_flow_requested)
        self.assertIsNone(owner.relay._progress)

    async def test_worst_case_response_fits_existing_2048_byte_receive(self):
        snapshot = self.owner.relay.nym_flow_snapshot()
        snapshot['activeStreams'] = 65535
        for key in ('connecting', 'streamCounts'):
            snapshot[key] = dict.fromkeys(snapshot[key], 65535)
        for key in ('maxConnectingWaitMs', 'maxWaitMs'):
            snapshot[key] = dict.fromkeys(snapshot[key], 86400000)
        self.owner.relay.total = 2**63 - 1
        self.owner.reason = 'r' * 61
        self.owner.phase = 'checking_gateway'
        self.owner.progress = 100
        self.owner.nym_lease = (1, 'session_duration')
        self.owner.last = self.owner.last_transport = 10**12 + 0.125
        with patch.object(broker, 'uptime', return_value=self.owner.last), \
                patch.object(self.owner.relay, 'nym_flow_snapshot', return_value=snapshot):
            self.owner.nym_flow_requested = True
            self.owner.emit()
        raw, packet = await self.packet()
        self.assertLess(len(raw), 2048)
        self.assertEqual(packet['nym_flow'], snapshot)
        print(json.dumps({'worstCaseResponseBytes': len(raw), 'recvLimit': 2048}))


if __name__ == '__main__':
    unittest.main()
