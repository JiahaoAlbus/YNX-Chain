"""Normal Nym response tail remains owned until local flush or explicit stop.

Actual AF_UNIX backpressure; no remote service, SDK, TLS or route authority.
"""
import argparse
import asyncio
from contextlib import suppress
import hashlib
import importlib.util
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, patch

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument('--proxy-source', type=Path)
options, remaining = parser.parse_known_args()
sys.argv = [sys.argv[0], *remaining]
source = options.proxy_source or Path(__file__).resolve().parents[1] / 'guest/proxy.py'
sys.path.insert(0, str(source.resolve().parents[1]))
spec = importlib.util.spec_from_file_location('nym_eof_drain_proxy', source)
proxy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy)

NAME = b'fixture.invalid'
REQUEST = b'\x05\x01\x00\x05\x01\x00\x03' + bytes([len(NAME)]) + NAME + b'\x01\xbb'


class BackendWriter:
    def __init__(self):
        self.closed = asyncio.Event()
        self.transport = self

    def write(self, _data):
        pass

    async def drain(self):
        pass

    def can_write_eof(self):
        return True

    def write_eof(self):
        pass

    def close(self):
        self.closed.set()

    def abort(self):
        self.close()

    async def wait_closed(self):
        await self.closed.wait()


def stream(data, eof=False):
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    if eof:
        reader.feed_eof()
    return reader


class NymEOFTailOwnership(unittest.IsolatedAsyncioTestCase):
    async def wait_for(self, condition):
        async def wait():
            while not condition():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def fixture(self, payload, *, client_eof=False):
        local, remote = socket.socketpair()
        local.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        remote.setblocking(False)
        _, writer = await asyncio.open_connection(sock=local)
        relay = proxy.Relay('nym', lambda: True, lambda: True, observe_streams=True)
        backend = AsyncMock(return_value=(stream(payload, eof=True), BackendWriter()))
        context = patch.object(proxy, 'backend', backend)
        context.start()
        self.addCleanup(context.stop)
        fallback = patch.object(proxy, 'standard', new_callable=AsyncMock)
        ordinary = fallback.start()
        self.addCleanup(fallback.stop)
        relay.accept(stream(REQUEST, eof=client_eof), writer)
        job, = relay.tasks
        async def cleanup():
            relay.stop()
            with suppress(Exception):
                writer.transport.abort()
            await asyncio.gather(job, return_exceptions=True)
            remote.close()
            await proxy._client_transport_closed(writer)
            ordinary.assert_not_called()
        self.addAsyncCleanup(cleanup)
        await self.wait_for(lambda: writer.is_closing() and writer.transport.get_write_buffer_size() > 0)
        # Let the final join/close callbacks execute, without draining the peer.
        for _ in range(12):
            await asyncio.sleep(0)
        self.assertGreater(writer.transport.get_write_buffer_size(), 0)
        return relay, job, writer, remote, backend

    async def consume(self, remote):
        received = bytearray()
        loop = asyncio.get_running_loop()
        while True:
            part = await loop.sock_recv(remote, 65536)
            if not part:
                return bytes(received)
            received.extend(part)

    async def test_stopping_after_normal_sdk_eof_discards_owned_unsent_tail(self):
        relay, job, writer, _, backend = await self.fixture(b'x' * 32768)
        relay.stop()
        await asyncio.wait_for(asyncio.gather(job, return_exceptions=True), 1)
        self.assertEqual(writer.transport.get_write_buffer_size(), 0,
                         'old normal-close tail escaped stop ownership')
        self.assertEqual(relay.tasks, set())
        self.assertEqual(relay.streams.snapshot()['active'], 0)
        backend.assert_awaited_once()

    async def test_normal_half_closed_client_receives_complete_tail_before_release(self):
        payload = bytes(range(256)) * 128
        relay, job, writer, remote, backend = await self.fixture(payload, client_eof=True)
        self.assertIn(job, relay.tasks, 'flush still has queued bytes but no tracked owner')
        self.assertEqual(relay.streams.snapshot()['active'], 1)
        received = await asyncio.wait_for(self.consume(remote), 1)
        await asyncio.wait_for(asyncio.shield(job), 1)
        expected = b'\x05\x00' + proxy._OK + payload
        self.assertEqual(len(received), len(expected))
        self.assertEqual(hashlib.sha256(received).digest(), hashlib.sha256(expected).digest())
        self.assertEqual(writer.transport.get_write_buffer_size(), 0)
        self.assertEqual(relay.streams.snapshot()['active'], 0)
        self.assertFalse(job.cancelled())
        backend.assert_awaited_once()

    async def test_shutdown_reclaims_slow_tail_without_waiting_for_browser(self):
        relay, job, writer, _, backend = await self.fixture(b'normal-slow-tail' * 2000)
        self.assertFalse(job.done())
        self.assertEqual(relay.streams.snapshot()['active'], 1)
        # Ordinary slow reading alone cannot become a timer or route failure.
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertFalse(job.done())
        self.assertEqual(relay.generation, 0)
        await asyncio.wait_for(relay.shutdown(), 1)
        self.assertTrue(job.done())
        self.assertEqual(writer.transport.get_write_buffer_size(), 0)
        self.assertEqual(relay.tasks, set())
        self.assertEqual(relay.streams.snapshot()['active'], 0)
        backend.assert_awaited_once()

    async def test_peer_close_and_stop_same_tick_leave_no_unowned_exception(self):
        loop = asyncio.get_running_loop()
        previous = loop.get_exception_handler()
        errors = []
        loop.set_exception_handler(lambda _loop, context: errors.append(context))
        try:
            relay, job, writer, remote, backend = await self.fixture(b'local-close-tail' * 2000)
            # Observe only terminal local closure, never classify read EOF as reset.
            remote.close()
            relay.stop()
            relay.stop()
            await asyncio.wait_for(asyncio.gather(job, return_exceptions=True), 1)
            for _ in range(10):
                await asyncio.sleep(0)
            self.assertEqual(writer.transport.get_write_buffer_size(), 0)
            self.assertEqual(relay.tasks, set())
            self.assertEqual(relay.streams.snapshot()['active'], 0)
            self.assertEqual(errors, [])
            backend.assert_awaited_once()
        finally:
            loop.set_exception_handler(previous)

    async def test_pending_normal_tail_does_not_serialize_next_request(self):
        relay, first_job, first_writer, _, backend = await self.fixture(b'waiting-tail' * 3000)
        self.assertIn(first_job, relay.tasks)
        # The first writer is closing normally but still retains a bounded
        # tail. A separate explicit CONNECT must not wait for that reader.
        local, remote = socket.socketpair()
        remote.setblocking(False)
        _, next_writer = await asyncio.open_connection(sock=local)
        payload = b'independent-complete-response'
        backend.return_value = (stream(payload, eof=True), BackendWriter())
        next_job = None
        try:
            relay.accept(stream(REQUEST), next_writer)
            next_job, = [job for job in relay.tasks if job is not first_job]
            received = await asyncio.wait_for(self.consume(remote), 1)
            await asyncio.wait_for(asyncio.shield(next_job), 1)
            self.assertEqual(received, b'\x05\x00' + proxy._OK + payload)
            self.assertFalse(first_job.done())
            self.assertGreater(first_writer.transport.get_write_buffer_size(), 0)
            self.assertEqual(relay.streams.snapshot()['active'], 1)
            self.assertEqual((relay.total, relay.rejected, relay.generation), (2, 0, 0))
            self.assertEqual(backend.await_count, 2)
            relay.stop()
            await asyncio.wait_for(asyncio.gather(first_job, return_exceptions=True), 1)
            self.assertEqual(first_writer.transport.get_write_buffer_size(), 0)
            self.assertEqual(relay.tasks, set())
            snapshot = relay.streams.snapshot()
            self.assertEqual((snapshot['opened'], snapshot['closed'], snapshot['active']), (2, 2, 0))
        finally:
            relay.stop()
            with suppress(Exception):
                next_writer.transport.abort()
            remote.close()
            if next_job is not None:
                await asyncio.gather(next_job, return_exceptions=True)
            await proxy._client_transport_closed(next_writer)

    async def test_repeated_stop_releases_tail_and_explicit_next_request(self):
        relay, job, writer, _, backend = await self.fixture(b'previous-tail' * 2500)
        relay.stop()
        relay.stop()
        await asyncio.wait_for(asyncio.gather(job, return_exceptions=True), 1)
        self.assertEqual(writer.transport.get_write_buffer_size(), 0)
        self.assertEqual(relay.streams.snapshot()['active'], 0)
        # A new explicit local CONNECT is distinct; no automatic request replay.
        local, remote = socket.socketpair()
        remote.setblocking(False)
        _, next_writer = await asyncio.open_connection(sock=local)
        payload = b'new-response-only'
        backend.return_value = (stream(payload, eof=True), BackendWriter())
        try:
            relay.accept(stream(REQUEST), next_writer)
            next_job, = relay.tasks
            received = await asyncio.wait_for(self.consume(remote), 1)
            await asyncio.wait_for(asyncio.shield(next_job), 1)
            self.assertEqual(received, b'\x05\x00' + proxy._OK + payload)
            self.assertEqual(relay.generation, 2)
            self.assertEqual(relay.total, 2)
            self.assertEqual(relay.rejected, 0)
            self.assertEqual(relay.streams.snapshot()['active'], 0)
            self.assertEqual(backend.await_count, 2)
        finally:
            relay.stop()
            with suppress(Exception):
                next_writer.transport.abort()
            remote.close()
            await asyncio.gather(*relay.tasks, return_exceptions=True)
            await proxy._client_transport_closed(next_writer)


if __name__ == '__main__':
    unittest.main()
