"""Post-CONNECT terminal loss and backpressure on owned loopback TCP.

All endpoints are fresh 127.0.0.1 listeners, not a real browser or Nym backend.
Only opaque fixture bytes are relayed; no TLS parsing or public request occurs.
"""
import asyncio
from contextlib import suppress
from pathlib import Path
import socket
import struct
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy

NAME = b"fixture.invalid"
REQUEST = b"\x05\x01\x00\x05\x01\x00\x03" + bytes([len(NAME)]) + NAME + b"\x01\xbb"


async def loopback_pair():
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    peer = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setblocking(False)
    peer.setblocking(False)
    peer.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
    try:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        loop = asyncio.get_running_loop()
        await loop.sock_connect(peer, listener.getsockname())
        local, _ = await loop.sock_accept(listener)
        return local, peer
    except BaseException:
        peer.close()
        raise
    finally:
        listener.close()


class NymActiveRetirement(unittest.IsolatedAsyncioTestCase):
    async def wait_for(self, predicate):
        async def wait():
            while not predicate():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def consume(self, peer):
        result = bytearray()
        while True:
            data = await asyncio.get_running_loop().sock_recv(peer, 65536)
            if not data:
                return bytes(result)
            result.extend(data)

    async def asyncSetUp(self):
        front, self.browser = await loopback_pair()
        back, self.backend = await loopback_pair()
        for owned in (front, back):
            owned.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        self.browser.setblocking(False)
        self.backend.setblocking(False)
        self.rd, self.wr = await asyncio.open_connection(sock=front)
        self.up_rd, self.up_wr = await asyncio.open_connection(sock=back)
        for owned in (self.wr, self.up_wr):
            owned.transport.set_write_buffer_limits(high=8192, low=4096)
        self.relay = proxy.Relay("nym", lambda: True, lambda: True)
        factory = patch.object(proxy, "backend", new_callable=AsyncMock,
                               return_value=(self.up_rd, self.up_wr))
        self.opened = factory.start()
        self.addCleanup(factory.stop)
        direct = patch.object(proxy, "standard", new_callable=AsyncMock)
        self.direct = direct.start()
        self.addCleanup(direct.stop)
        self.extra_jobs = []
        await asyncio.get_running_loop().sock_sendall(self.browser, REQUEST)
        self.relay.accept(self.rd, self.wr)
        self.job, = self.relay.tasks
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()["activeStreams"] == 1)

    async def asyncTearDown(self):
        self.relay.stop()
        for owned in (self.wr, self.up_wr):
            if not owned.is_closing():
                owned.transport.abort()
        for task in self.extra_jobs:
            task.cancel()
        await asyncio.gather(self.job, *self.extra_jobs, return_exceptions=True)
        self.browser.close()
        self.backend.close()
        for owned in (self.wr, self.up_wr):
            with suppress(OSError):
                await owned.wait_closed()
        self.direct.assert_not_called()

    def start(self, coroutine):
        job = asyncio.create_task(coroutine)
        self.extra_jobs.append(job)
        return job

    async def backpressured_upload(self, payload):
        sent = self.start(asyncio.get_running_loop().sock_sendall(self.browser, payload))
        await self.wait_for(lambda: self.up_wr.transport.get_write_buffer_size() > 0
                            and self.relay.nym_flow_snapshot()["streamCounts"]["backend_write_wait"] == 1)
        self.assertFalse(self.job.done())
        return sent

    async def terminate_browser(self):
        # Abort only this owned loopback peer. The kernel delivers real TCP
        # reset/connection_lost; unlike SHUT_WR this is not a legal read FIN.
        self.browser.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        self.browser.close()
        with suppress(OSError):
            await asyncio.wait_for(asyncio.shield(self.wr.wait_closed()), 1)
        self.assertTrue(self.wr.is_closing())

    async def assert_terminal_reclaimed(self, *, local_notification=False):
        if local_notification:
            # Once read EOF was delivered, asyncio may stop watching that FD.
            # This control supplies a definite local connection_lost instead
            # of pretending a later peer RST was necessarily observed.
            self.wr.transport.abort()
            await asyncio.wait_for(asyncio.shield(self.wr.wait_closed()), 1)
        else:
            await self.terminate_browser()
        for _ in range(40):
            await asyncio.sleep(0)
        self.assertTrue(self.job.done(), "terminal client still retains the data-phase backend")
        await self.job
        self.assertTrue(self.up_wr.is_closing())
        self.assertEqual(self.up_wr.transport.get_write_buffer_size(), 0)
        self.assertEqual(self.relay.tasks, set())
        self.assertEqual(self.relay.nym_flow_snapshot()["activeStreams"], 0)
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (1, 0, 0))
        self.opened.assert_awaited_once()

    async def test_terminal_client_reclaims_upload_backpressure_and_silent_return(self):
        await self.backpressured_upload(bytes(64 * 1024))
        self.assertEqual(self.relay.nym_flow_snapshot()["streamCounts"]["backend_read_wait"], 1)
        await self.assert_terminal_reclaimed()

    async def test_known_local_close_after_read_half_close_reclaims_silent_return(self):
        payload = b"owned-small-request"
        await asyncio.get_running_loop().sock_sendall(self.browser, payload)
        self.browser.shutdown(socket.SHUT_WR)
        actual = await asyncio.wait_for(self.consume(self.backend), 1)
        self.assertEqual(actual, payload)
        self.assertTrue(self.rd.at_eof())
        self.assertFalse(self.wr.is_closing())
        self.assertFalse(self.job.done())
        await self.assert_terminal_reclaimed(local_notification=True)

    async def test_cancelled_stream_does_not_retire_another_live_resource(self):
        await self.backpressured_upload(bytes(64 * 1024))
        front, browser = await loopback_pair()
        back, backend = await loopback_pair()
        browser.setblocking(False)
        backend.setblocking(False)
        rd, wr = await asyncio.open_connection(sock=front)
        up_rd, up_wr = await asyncio.open_connection(sock=back)
        second = None
        try:
            self.opened.return_value = up_rd, up_wr
            await asyncio.get_running_loop().sock_sendall(browser, REQUEST)
            self.relay.accept(rd, wr)
            second, = [task for task in self.relay.tasks if task is not self.job]
            await self.wait_for(lambda: self.relay.nym_flow_snapshot()["activeStreams"] == 2)
            await self.terminate_browser()
            for _ in range(40):
                await asyncio.sleep(0)
            self.assertTrue(self.job.done())
            self.assertFalse(second.done())
            self.assertFalse(up_wr.is_closing())
            self.assertEqual(self.relay.nym_flow_snapshot()["activeStreams"], 1)
            payload = b"other-resource-response"
            await asyncio.get_running_loop().sock_sendall(backend, payload)
            backend.shutdown(socket.SHUT_WR)
            self.assertEqual(await asyncio.wait_for(self.consume(browser), 1),
                             b"\x05\x00" + proxy._OK + payload)
            await asyncio.wait_for(asyncio.shield(second), 1)
            self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (2, 0, 0))
            self.assertEqual(self.relay.tasks, set())
            self.assertEqual(self.opened.await_count, 2)
        finally:
            if second is not None:
                second.cancel()
                await asyncio.gather(second, return_exceptions=True)
            for owned in (wr, up_wr):
                if not owned.is_closing():
                    owned.transport.abort()
            browser.close()
            backend.close()
            for owned in (wr, up_wr):
                with suppress(OSError):
                    await owned.wait_closed()

    async def test_large_half_closed_upload_and_slow_download_keep_every_byte(self):
        upload = bytes(range(256)) * 1536
        sent = await self.backpressured_upload(upload)
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertFalse(self.job.done())
        self.assertFalse(self.up_wr.is_closing())
        received_upload = self.start(self.consume(self.backend))
        await asyncio.wait_for(asyncio.shield(sent), 1)
        self.browser.shutdown(socket.SHUT_WR)
        self.assertEqual(await asyncio.wait_for(asyncio.shield(received_upload), 1), upload)
        self.assertFalse(self.wr.is_closing())
        self.assertFalse(self.job.done())

        download = bytes(reversed(range(256))) * 1536
        reply = self.start(asyncio.get_running_loop().sock_sendall(self.backend, download))
        await self.wait_for(lambda: self.wr.transport.get_write_buffer_size() > 0
                            and self.relay.nym_flow_snapshot()["streamCounts"]["client_write_wait"] == 1)
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertFalse(self.job.done())
        self.assertFalse(self.wr.is_closing())
        received_download = self.start(self.consume(self.browser))
        await asyncio.wait_for(asyncio.shield(reply), 1)
        self.backend.shutdown(socket.SHUT_WR)
        self.assertEqual(await asyncio.wait_for(asyncio.shield(received_download), 1),
                         b"\x05\x00" + proxy._OK + download)
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertEqual((self.relay.total, self.relay.rejected), (1, 0))
        self.assertEqual(self.relay.tasks, set())
        self.opened.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
