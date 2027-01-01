"""Nym relay read/write/close controls, with no sockets, TLS or backend process."""
import asyncio
from contextlib import suppress
import json
import os
import socket
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, proxy
import nym_session


HOST = "fixture.invalid"
NAME = HOST.encode("ascii")
REQUEST = b"\x05\x01\x00\x03" + bytes([len(NAME)]) + NAME + b"\x01\xbb"
SUCCESS = b"\x05\x00\x00\x01" + bytes(6)


class Writer:
    def __init__(self, pause=None):
        self.data = bytearray()
        self.close_event = asyncio.Event()
        self.closed = self.eof = False
        self.pause = pause
        self.failure = None
        self.blocked = asyncio.Event()
        self.release = asyncio.Event()

    def write(self, data):
        if self.closed:
            raise BrokenPipeError
        if data == self.failure:
            raise ConnectionResetError("local fixture only")
        self.data.extend(data)
        if self.pause == data:
            self.blocked.set()

    async def drain(self):
        if self.blocked.is_set():
            await self.release.wait()
        await asyncio.sleep(0)

    def can_write_eof(self):
        return True

    def write_eof(self):
        self.eof = True

    def close(self):
        self.closed = True
        self.close_event.set()

    def is_closing(self):
        return self.closed

    async def wait_closed(self):
        await self.close_event.wait()


def reader(data=b"", *, eof=False):
    value = asyncio.StreamReader()
    value.feed_data(data)
    if eof:
        value.feed_eof()
    return value


class NymRelayProgressTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.now = 100.0
        self.active = True
        self.relay = proxy.Relay("nym", lambda: self.active, lambda: self.active, observe_streams=True)
        self.relay.streams.clock = lambda: self.now
        self.upstream = Writer()
        self.client = Writer()
        self.peer = reader(b"\x05\x00" + SUCCESS)
        self.local = reader(b"\x05\x01\x00" + REQUEST)
        self.factory = AsyncMock(return_value=(self.peer, self.upstream))
        context = patch.object(proxy.asyncio, "open_connection", self.factory)
        context.start()
        self.addCleanup(context.stop)
        direct = patch.object(proxy, "standard", new_callable=AsyncMock)
        self.direct = direct.start()
        self.addCleanup(direct.stop)
        self.addAsyncCleanup(self.stop)

    async def stop(self):
        self.active = False
        self.relay.stop()
        await asyncio.gather(*list(self.relay.tasks), return_exceptions=True)
        self.direct.assert_not_called()

    async def start(self):
        self.relay.accept(self.local, self.client)
        async def streaming():
            while not self.relay.streams.active:
                await asyncio.sleep(0)
        await asyncio.wait_for(streaming(), 1)
        await asyncio.sleep(0)

    async def settled(self, predicate):
        async def wait():
            while not predicate():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def test_payload_silence_after_connect_is_visible_without_claiming_http_success(self):
        await self.start()
        self.local.feed_data(b"local-client-bytes")
        self.peer.feed_data(b"local-response-bytes")
        await self.settled(lambda: bytes(self.client.data).endswith(b"local-response-bytes"))
        await asyncio.sleep(0)
        self.now = 410.0
        view = self.relay.streams.snapshot()
        self.assertEqual(view["active"], 1)
        self.assertEqual(view["waiting"]["backend_read"], 1)
        self.assertEqual(view["max_wait_ms"]["backend_read"], 310000)
        self.assertEqual(view["backend_read_bytes"], len(b"local-response-bytes"))
        self.assertEqual(view["client_queued_bytes"], len(b"local-response-bytes"))
        self.assertEqual(view["max_no_payload_ms"], 310000)
        self.assertEqual(view["io_errors"], 0)
        self.assertTrue(self.active)
        self.assertEqual(self.relay.total, 1)
        self.assertNotIn(HOST, json.dumps(view))
        self.assertNotIn("local-response-bytes", json.dumps(view))
        self.factory.assert_awaited_once_with("127.0.0.1", 19052,
                                              family=proxy.socket.AF_INET,
                                              flags=proxy.socket.AI_NUMERICHOST)

    async def test_client_write_backpressure_is_distinct_from_backend_read_silence(self):
        self.client.pause = b"response-fixture"
        await self.start()
        self.peer.feed_data(b"response-fixture")
        await asyncio.wait_for(self.client.blocked.wait(), 1)
        self.now += 9
        view = self.relay.streams.snapshot()
        self.assertEqual(view["waiting"]["client_write"], 1)
        self.assertEqual(view["waiting"]["backend_read"], 0)
        self.assertEqual(view["max_wait_ms"]["client_write"], 9000)
        self.local.feed_data(b"another-request-fixture")
        await self.settled(lambda: bytes(self.upstream.data).endswith(b"another-request-fixture"))
        self.client.release.set()
        await self.settled(lambda: self.relay.streams.snapshot()["waiting"]["backend_read"] == 1)

    async def test_half_close_keeps_reverse_response_and_closes_after_both_eof(self):
        await self.start()
        self.local.feed_eof()
        await self.settled(lambda: self.upstream.eof)
        self.assertFalse(self.client.closed)
        self.peer.feed_data(b"later-response-fixture")
        self.peer.feed_eof()
        await self.settled(lambda: not self.relay.tasks)
        view = self.relay.streams.snapshot()
        self.assertTrue(bytes(self.client.data).endswith(b"later-response-fixture"))
        self.assertEqual((view["client_eof"], view["backend_eof"]), (1, 1))
        self.assertEqual((view["active"], view["opened"], view["closed"]), (0, 1, 1))
        self.assertTrue(self.client.closed and self.upstream.closed)

    async def test_active_read_error_is_counted_and_both_streams_close(self):
        await self.start()
        self.peer.set_exception(ConnectionResetError("fixture text must never be logged"))
        await self.settled(lambda: not self.relay.tasks)
        view = self.relay.streams.snapshot()
        self.assertEqual(view["io_errors"], 1)
        self.assertEqual(view["backend_read_errors"], 1)
        self.assertEqual(view["client_write_errors"], 0)
        self.assertEqual((view["active"], view["closed"]), (0, 1))
        self.assertEqual(view["backend_eof"], 0)
        self.assertTrue(self.client.closed and self.upstream.closed)
        self.assertNotIn("fixture text", json.dumps(view))

    async def test_local_backend_write_error_is_not_reported_as_remote_read_error(self):
        await self.start()
        self.upstream.failure = b"failed-payload"
        self.local.feed_data(b"failed-payload")
        await self.settled(lambda: not self.relay.tasks)
        view = self.relay.streams.snapshot()
        self.assertEqual(view["io_errors"], 1)
        self.assertEqual(view["backend_write_errors"], 1)
        self.assertEqual(view["backend_read_errors"], 0)
        self.assertEqual(view["backend_queued_bytes"], 0)
        self.assertEqual(view["active"], 0)
        self.assertTrue(self.client.closed and self.upstream.closed)

    async def test_stop_retires_waiting_directions_without_replay_or_new_connection(self):
        await self.start()
        await self.stop()
        view = self.relay.streams.snapshot()
        self.assertEqual(view["cancelled_directions"], 2)
        self.assertEqual(view["active"], 0)
        self.assertTrue(all(count == 0 for count in view["waiting"].values()))
        self.assertTrue(self.client.closed and self.upstream.closed)
        self.factory.assert_awaited_once()

    async def test_one_silent_stream_does_not_block_another_stream(self):
        await self.start()
        second_client = Writer()
        second_upstream = Writer()
        second_peer = reader(b"\x05\x00" + SUCCESS + b"second-response", eof=True)
        self.factory.return_value = second_peer, second_upstream
        prior_tasks = set(self.relay.tasks)
        self.relay.accept(reader(b"\x05\x01\x00" + REQUEST + b"second-request", eof=True), second_client)
        second_job, = self.relay.tasks - prior_tasks
        # close() starts a normal flush; only completion of this exact owner
        # proves its response tail and accounting have actually been retired.
        await asyncio.wait_for(asyncio.shield(second_job), 1)
        self.assertTrue(second_client.closed and second_upstream.closed)
        self.assertNotIn(second_job, self.relay.tasks)
        self.assertTrue(bytes(second_client.data).endswith(b"second-response"))
        self.assertTrue(bytes(second_upstream.data).endswith(b"second-request"))
        self.assertEqual(self.relay.streams.snapshot()["active"], 1)
        self.assertEqual(self.factory.await_count, 2)
        await self.stop()
        view = self.relay.streams.snapshot()
        self.assertEqual(view["active"], 0)
        self.assertEqual((view["opened"], view["closed"]), (2, 2))
        self.assertEqual(self.relay.tasks, set())


class NymRelayCancellationTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_aborts_owned_buffer_instead_of_flushing_after_revocation(self):
        # Real AF_UNIX stream transport, no IP socket, listener or remote peer.
        # The fixture peer deliberately does not read its bounded local buffer.
        outgoing, peer = socket.socketpair()
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        upstream_reader, upstream_writer = await asyncio.open_connection(sock=outgoing)
        client = Writer()
        relay = proxy.Relay("nym", lambda: True, lambda: True)
        payload = bytes(256 * 1024)
        incoming = reader(b"\x05\x01\x00" + REQUEST + payload)
        jobs = []
        try:
            with patch.object(proxy, "backend", new_callable=AsyncMock,
                              return_value=(upstream_reader, upstream_writer)) as backend:
                relay.accept(incoming, client)
                jobs = list(relay.tasks)
                async def backpressured():
                    while upstream_writer.transport.get_write_buffer_size() == 0:
                        await asyncio.sleep(0)
                await asyncio.wait_for(backpressured(), 1)
                self.assertFalse(jobs[0].done())
                relay.stop()
                await asyncio.wait_for(asyncio.gather(*jobs, return_exceptions=True), 1)
                self.assertEqual(upstream_writer.transport.get_write_buffer_size(), 0,
                                 "revoked data must be discarded, not left flushing")
                await asyncio.wait_for(asyncio.shield(upstream_writer.wait_closed()), 1)
                self.assertTrue(client.closed)
                backend.assert_awaited_once()
        finally:
            relay.stop()
            await asyncio.gather(*jobs, return_exceptions=True)
            with suppress(Exception):
                upstream_writer.transport.abort()
            peer.close()
            await asyncio.sleep(0)


    async def test_repeated_stop_cannot_retain_retired_flow_accounting(self):
        # Actual buffered local transport, no IP socket or Nym process.
        outgoing, peer = socket.socketpair()
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        upstream_reader, upstream_writer = await asyncio.open_connection(sock=outgoing)
        client = Writer()
        relay = proxy.Relay('nym', lambda: True, lambda: True, observe_streams=True)
        incoming = reader(b'\x05\x01\x00' + REQUEST + bytes(256 * 1024))
        jobs = []
        try:
            with patch.object(proxy, 'backend', new_callable=AsyncMock,
                              return_value=(upstream_reader, upstream_writer)) as backend:
                relay.accept(incoming, client)
                jobs = list(relay.tasks)
                async def backpressured():
                    while upstream_writer.transport.get_write_buffer_size() == 0:
                        await asyncio.sleep(0)
                await asyncio.wait_for(backpressured(), 1)
                self.assertEqual(relay.streams.snapshot()['active'], 1)
                relay.stop()
                # A following shutdown/stop may arrive as run() joins its
                # already-cancelled transfers. No delayed/fake cleanup task.
                asyncio.get_running_loop().call_soon(relay.stop)
                await asyncio.wait_for(asyncio.gather(*jobs, return_exceptions=True), 1)
                await asyncio.sleep(0)
                snapshot = relay.streams.snapshot()
                self.assertEqual(snapshot['active'], 0)
                self.assertEqual((snapshot['opened'], snapshot['closed']), (1, 1))
                self.assertEqual(relay.tasks, set())
                self.assertEqual(upstream_writer.transport.get_write_buffer_size(), 0)
                self.assertTrue(client.closed)
                backend.assert_awaited_once()
                # Explicitly start a new local relay request in the new
                # generation; no old bytes or request are replayed.
                next_client = Writer()
                backend.return_value = (reader(b'new-response-DATA', eof=True), Writer())
                relay.accept(reader(b'\x05\x01\x00' + REQUEST, eof=True), next_client)
                jobs = list(relay.tasks)
                await asyncio.wait_for(asyncio.gather(*jobs, return_exceptions=True), 1)
                self.assertTrue(bytes(next_client.data).endswith(b'new-response-DATA'))
                snapshot = relay.streams.snapshot()
                self.assertEqual(snapshot['active'], 0)
                self.assertEqual((snapshot['opened'], snapshot['closed']), (2, 2))
                self.assertEqual(backend.await_count, 2)
        finally:
            relay.stop()
            await asyncio.gather(*jobs, return_exceptions=True)
            upstream_writer.transport.abort()
            with suppress(OSError):
                await upstream_writer.wait_closed()
            peer.close()
            await asyncio.sleep(0)

    async def test_normal_close_preserves_and_flushes_queued_bytes(self):
        outgoing, peer = socket.socketpair()
        peer.setblocking(False)
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        _, writer = await asyncio.open_connection(sock=outgoing)
        payload = bytes(128 * 1024)
        try:
            writer.write(payload)
            self.assertGreater(writer.transport.get_write_buffer_size(), 0)
            proxy._close_owned_stream(writer)
            self.assertGreater(writer.transport.get_write_buffer_size(), 0)
            received = 0
            async def read_all():
                nonlocal received
                loop = asyncio.get_running_loop()
                while True:
                    data = await loop.sock_recv(peer, 65536)
                    if not data:
                        return
                    received += len(data)
            await asyncio.wait_for(read_all(), 1)
            await asyncio.wait_for(writer.wait_closed(), 1)
            self.assertEqual(received, len(payload))
        finally:
            with suppress(Exception):
                writer.transport.abort()
            peer.close()
            await asyncio.sleep(0)


class NymRelayLoggingTests(unittest.TestCase):
    def setUp(self):
        clock = patch.object(broker, "uptime", return_value=100.0)
        clock.start()
        self.addCleanup(clock.stop)

    def owner(self, mode="nym", flag="1"):
        with patch.dict(os.environ, {"YNX_RUNTIME_DIAGNOSTICS": flag}), \
                patch.object(broker.host_link, "required", return_value=False), \
                patch.object(broker, "uptime", return_value=100.0):
            return broker.Broker(mode, Mock())

    def test_only_explicit_dev_nym_records_and_revocation_precedes_nonblocking_report(self):
        for mode, flag in (("nym", ""), ("nym", "true"), ("tor", "1"), ("standard", "1")):
            owner = self.owner(mode, flag)
            self.assertIsNone(owner.relay.streams)
            with patch.object(broker, "log"), patch.object(nym_session, "write_runtime_summary") as write:
                owner.stop("cancelled")
                owner.report_nym_streams("closed")
                write.assert_not_called()
        owner = self.owner()
        def report(raw, *, fd):
            self.assertTrue(owner.end.is_set())
            self.assertEqual(owner.relay.generation, 1)
            self.assertEqual(fd, 1)
            self.assertLessEqual(len(raw), 4096)
            return False
        with patch.object(broker, "log"), \
                patch.object(nym_session, "write_runtime_summary", side_effect=report) as write:
            owner.stop("cancelled")
            owner.stop("transport_exit")
            write.assert_called_once()
        self.assertEqual(owner.first_stop, "cancelled")
        value = json.loads(write.call_args.args[0])
        self.assertEqual(value["event"], "nym_relay_summary")
        self.assertEqual(value["phase"], "stop")
        self.assertEqual(value["basis"], "attachment")
        self.assertEqual(value["active"], 0)
        self.assertEqual(set(value["waiting"]), set(proxy._RelayStreams.STAGES))

    def test_diagnostic_write_error_cannot_replace_first_cause_or_delay_cleanup(self):
        owner = self.owner()
        with patch.object(broker, "log"), \
                patch.object(nym_session, "write_runtime_summary", side_effect=BlockingIOError):
            owner.stop("cancelled")
            owner.report_nym_streams("closed")
        self.assertTrue(owner.end.is_set())
        self.assertEqual((owner.reason, owner.first_stop), ("cancelled", "cancelled"))


    def test_attachment_summary_is_bounded_and_stop_does_not_claim_drained(self):
        owner = self.owner()
        totals = owner.relay.streams
        totals.clock = lambda: 100.
        flow = proxy._RelayFlow(totals)
        flow.note('client', 'read_wait')
        # Saturate every permitted statistic; no per-stream identifiers exist.
        for name in totals.counts:
            totals.counts[name] = totals.LIMIT
        for name in totals.max_wait:
            totals.max_wait[name] = 2**31 - 1
        totals.max_no_payload = 2**31 - 1
        with patch.object(broker, 'log'), patch.object(nym_session, 'write_runtime_summary') as write:
            owner.stop('cancelled')
            self.assertEqual(owner.reason, 'cancelled')
            stopped = json.loads(write.call_args.args[0])
            self.assertEqual(stopped['phase'], 'stop')
            self.assertEqual(stopped['basis'], 'attachment')
            self.assertEqual(stopped['active'], 1)
            self.assertEqual(stopped['waiting']['client_read'], 1)
            flow.finish()
            owner.report_nym_streams('closed')
            closed = json.loads(write.call_args.args[0])
            self.assertEqual(closed['active'], 0)
            self.assertTrue(all(value == 0 for value in closed['waiting'].values()))
            self.assertEqual(closed['phase'], 'closed')
            self.assertEqual(write.call_count, 2)
            for call in write.call_args_list:
                self.assertLessEqual(len(call.args[0]), 4096)
                self.assertEqual(call.kwargs, {'fd': 1})
                packet = json.loads(call.args[0])
                self.assertTrue(set(packet).isdisjoint({'host', 'identity', 'pid', 'url', 'stream_id'}))


if __name__ == "__main__":
    unittest.main()
