"""Per-stream Nym I/O failure cleanup. AF_UNIX fixtures only, no IP traffic."""
import asyncio
from contextlib import suppress
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy


NAME = b"fixture.invalid"
REQUEST = b"\x05\x01\x00\x05\x01\x00\x03" + bytes([len(NAME)]) + NAME + b"\x01\xbb"


def reader(data=b"", *, eof=False):
    value = asyncio.StreamReader()
    value.feed_data(data)
    if eof:
        value.feed_eof()
    return value


class Writer:
    def __init__(self, failure=None):
        self.failure = failure
        self.data = bytearray()
        self.close_event = asyncio.Event()
        self.closed = self.eof = False

    def write(self, data):
        if data == self.failure:
            raise ConnectionResetError("local fixture sink closed")
        self.data.extend(data)

    async def drain(self):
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


class NymDataFailureTests(unittest.IsolatedAsyncioTestCase):
    async def test_page_sink_error_discards_other_directions_owned_backlog(self):
        outgoing, peer = socket.socketpair()
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        remote_reader, remote_writer = await asyncio.open_connection(sock=outgoing)
        peer.setblocking(False)
        client = Writer(failure=b"local-response")
        relay = proxy.Relay("nym", lambda: True, lambda: True, observe_streams=True)
        jobs = []
        try:
            with patch.object(proxy, "backend", new_callable=AsyncMock,
                              return_value=(remote_reader, remote_writer)) as backend, \
                    patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
                relay.accept(reader(REQUEST + bytes(256 * 1024)), client)
                jobs = list(relay.tasks)
                async def backpressured():
                    while remote_writer.transport.get_write_buffer_size() == 0:
                        await asyncio.sleep(0)
                await asyncio.wait_for(backpressured(), 1)
                # The peer sends a response while not reading queued upload
                # data. Only the page's response sink fails; the route stays up.
                await asyncio.get_running_loop().sock_sendall(peer, b"local-response")
                await asyncio.wait_for(asyncio.gather(*jobs), 1)
                self.assertEqual(relay.tasks, set())
                self.assertEqual(relay.generation, 0)
                self.assertEqual(remote_writer.transport.get_write_buffer_size(), 0,
                                 "failed page must not leave an orphan flushing transport")
                await asyncio.wait_for(asyncio.shield(remote_writer.wait_closed()), 1)
                self.assertTrue(client.closed)
                self.assertEqual(bytes(client.data), b"\x05\x00" + proxy._OK,
                                 "a data-phase error must not inject another SOCKS reply")
                view = relay.streams.snapshot()
                self.assertEqual(view["client_write_errors"], 1)
                self.assertEqual(view["active"], 0)
                self.assertEqual((relay.total, relay.rejected), (1, 0))
                backend.assert_awaited_once()
                direct.assert_not_called()
        finally:
            relay.stop()
            await asyncio.gather(*jobs, return_exceptions=True)
            with suppress(Exception):
                remote_writer.transport.abort()
            peer.close()
            await asyncio.sleep(0)

    async def test_one_page_error_keeps_another_stream_and_route_generation(self):
        slow_remote = reader()
        slow_writer = Writer()
        failed_writer = Writer()
        failed_client = Writer(failure=b"response-to-closed-sink")
        healthy_client = Writer()
        relay = proxy.Relay("nym", lambda: True, lambda: True, observe_streams=True)
        factory = AsyncMock(side_effect=[
            (slow_remote, slow_writer),
            (reader(b"response-to-closed-sink", eof=True), failed_writer),
        ])
        with patch.object(proxy, "backend", factory), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            relay.accept(reader(REQUEST, eof=True), healthy_client)
            healthy_job, = list(relay.tasks)
            async def started():
                while relay.total != 1:
                    await asyncio.sleep(0)
            await asyncio.wait_for(started(), 1)
            relay.accept(reader(REQUEST, eof=True), failed_client)
            failed_job, = [job for job in relay.tasks if job is not healthy_job]
            try:
                await asyncio.wait_for(failed_job, 1)
                self.assertFalse(healthy_job.done())
                self.assertEqual(relay.generation, 0)
                slow_remote.feed_data(b"healthy-response")
                slow_remote.feed_eof()
                await asyncio.wait_for(healthy_job, 1)
                self.assertTrue(bytes(healthy_client.data).endswith(b"healthy-response"))
                self.assertTrue(healthy_client.closed)
                self.assertEqual(relay.tasks, set())
                self.assertEqual(relay.streams.snapshot()["active"], 0)
                self.assertEqual(factory.await_count, 2)
                direct.assert_not_called()
            finally:
                relay.stop()
                await asyncio.gather(healthy_job, failed_job, return_exceptions=True)


if __name__ == "__main__":
    unittest.main()
