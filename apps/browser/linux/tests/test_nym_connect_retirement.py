"""Local transport loss during Nym CONNECT, using AF_UNIX only.

The forced local abort exercises a real StreamWriter close notification. It
is not evidence that a real browser sent RST, or that it caused the white page.
"""
import asyncio
import gc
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
SUCCESS = b"\x05\x00\x00\x01" + bytes(6)
REAL_OPEN = asyncio.open_connection


class NymConnectRetirement(unittest.IsolatedAsyncioTestCase):
    async def wait_for(self, condition):
        async def wait():
            while not condition():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def asyncSetUp(self):
        self.relay = proxy.Relay("nym", lambda: True, lambda: True)
        client, self.client = socket.socketpair()
        remote, self.remote = socket.socketpair()
        self.client.setblocking(False)
        self.remote.setblocking(False)
        self.rd, self.wr = await asyncio.open_connection(sock=client)
        self.up_rd, self.up_wr = await asyncio.open_connection(sock=remote)
        self.factory = patch.object(proxy.asyncio, "open_connection", new_callable=AsyncMock,
                                    return_value=(self.up_rd, self.up_wr))
        self.opened = self.factory.start()
        direct = patch.object(proxy, "standard", new_callable=AsyncMock)
        self.direct = direct.start()
        self.addCleanup(direct.stop)
        await asyncio.get_running_loop().sock_sendall(self.client, REQUEST)
        self.relay.accept(self.rd, self.wr)
        self.job, = self.relay.tasks
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()["connecting"]["method_reply"] == 1)

    async def asyncTearDown(self):
        self.relay.stop()
        await asyncio.gather(self.job, return_exceptions=True)
        self.wr.transport.abort()
        self.up_wr.transport.abort()
        self.client.close()
        self.remote.close()
        self.factory.stop()
        with suppress(OSError):
            await self.wr.wait_closed()
        with suppress(OSError):
            await self.up_wr.wait_closed()
        self.direct.assert_not_called()

    async def test_definite_local_transport_loss_retires_pending_backend(self):
        # This is stronger than reader EOF: the owned writer has a real
        # connection_lost notification. Do not classify a normal FIN this way.
        self.wr.transport.abort()
        await self.wr.wait_closed()
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertTrue(self.job.done(), "closed local transport still owns a pending Nym CONNECT")
        await self.job
        self.assertTrue(self.up_wr.is_closing())
        self.assertEqual(self.relay.tasks, set())
        self.assertEqual(self.relay.nym_flow_snapshot()["activeStreams"], 0)
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (0, 0, 0))
        self.opened.assert_awaited_once()

    async def test_old_generation_cancellation_cannot_retire_new_connect(self):
        self.relay.stop()
        result, = await asyncio.wait_for(asyncio.gather(self.job, return_exceptions=True), 1)
        self.assertIsInstance(result, asyncio.CancelledError)
        self.assertTrue(self.up_wr.is_closing())
        local, peer = socket.socketpair()
        remote, remote_peer = socket.socketpair()
        peer.setblocking(False)
        remote_peer.setblocking(False)
        rd, wr = await REAL_OPEN(sock=local)
        up_rd, up_wr = await REAL_OPEN(sock=remote)
        new_job = None
        try:
            self.opened.return_value = up_rd, up_wr
            await asyncio.get_running_loop().sock_sendall(peer, REQUEST)
            self.relay.accept(rd, wr)
            new_job, = self.relay.tasks
            await self.wait_for(lambda: self.opened.await_count == 2)
            await asyncio.get_running_loop().sock_sendall(remote_peer, b"\x05\x00" + SUCCESS)
            await self.wait_for(lambda: self.relay.total == 1)
            self.assertFalse(new_job.done())
            self.assertFalse(up_wr.is_closing())
            self.assertEqual(self.relay.generation, 1)
            await asyncio.get_running_loop().sock_sendall(remote_peer, b"new-generation-response")
            remote_peer.shutdown(socket.SHUT_WR)
            await asyncio.wait_for(asyncio.shield(new_job), 1)
            actual = bytearray()
            while True:
                part = await asyncio.wait_for(asyncio.get_running_loop().sock_recv(peer, 4096), 1)
                if not part:
                    break
                actual.extend(part)
            self.assertEqual(actual, b"\x05\x00" + proxy._OK + b"new-generation-response")
            self.assertEqual(self.relay.tasks, set())
        finally:
            self.relay.stop()
            if new_job is not None:
                await asyncio.gather(new_job, return_exceptions=True)
            wr.transport.abort()
            up_wr.transport.abort()
            peer.close()
            remote_peer.close()
            for writer in (wr, up_wr):
                with suppress(OSError):
                    await writer.wait_closed()

    async def test_read_half_close_during_connect_still_allows_returned_response(self):
        self.client.shutdown(socket.SHUT_WR)
        await self.wait_for(self.rd.at_eof)
        self.assertFalse(self.wr.is_closing())
        self.assertFalse(self.job.done())
        await asyncio.get_running_loop().sock_sendall(self.remote, b"\x05\x00" + SUCCESS)
        await self.wait_for(lambda: self.relay.total == 1)
        payload = b"opaque-response-fixture"
        await asyncio.get_running_loop().sock_sendall(self.remote, payload)
        self.remote.shutdown(socket.SHUT_WR)
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        actual = bytearray()
        while True:
            part = await asyncio.wait_for(asyncio.get_running_loop().sock_recv(self.client, 4096), 1)
            if not part:
                break
            actual.extend(part)
        self.assertEqual(actual, b"\x05\x00" + proxy._OK + payload)
        self.assertEqual((self.relay.total, self.relay.rejected), (1, 0))
        self.opened.assert_awaited_once()


class NymConnectHandoff(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        local, self.peer = socket.socketpair()
        self.reader, self.writer = await asyncio.open_connection(sock=local)
        upstream, self.up_peer = socket.socketpair()
        self.up_reader, self.up_writer = await asyncio.open_connection(sock=upstream)

    async def asyncTearDown(self):
        for writer in (self.writer, self.up_writer):
            writer.transport.abort()
            with suppress(OSError):
                await writer.wait_closed()
        self.peer.close()
        self.up_peer.close()

    async def test_closed_before_connect_never_creates_backend(self):
        self.writer.transport.abort()
        await self.writer.wait_closed()
        with patch.object(proxy, "backend", new_callable=AsyncMock) as backend:
            with self.assertRaises(proxy._ClientClosed):
                await proxy._nym_connect_for_client("fixture.invalid", 443, lambda: True,
                                                    lambda _: None, self.writer)
            backend.assert_not_called()

    async def test_transport_lost_with_buffered_method_reply_does_not_send_host(self):
        # No scheduling point is guaranteed between the reply and CONNECT.
        # Close the actual local transport while the method reply is returned.
        self.up_reader.feed_data(b"\x05\x00" + SUCCESS)
        read = self.up_reader.readexactly
        async def receive(size):
            chunk = await read(size)
            self.writer.transport.abort()
            return chunk
        phases = []
        with patch.object(self.up_reader, "readexactly", side_effect=receive), \
                patch.object(proxy.asyncio, "open_connection", return_value=(self.up_reader, self.up_writer)), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            with self.assertRaises(proxy._ClientClosed):
                await asyncio.wait_for(proxy._nym_connect_for_client(
                    NAME.decode("ascii"), 443, lambda: True, phases.append, self.writer), 2)
            direct.assert_not_called()
        await self.up_writer.wait_closed()
        self.up_peer.setblocking(False)
        self.assertEqual(self.up_peer.recv(512), b"\x05\x01\x00")
        self.assertEqual(phases, ["backend_open", "method_write", "method_reply"])

    async def test_simultaneous_local_close_reclaims_completed_connect(self):
        async def connect(*_):
            self.writer.transport.abort()
            return self.up_reader, self.up_writer
        with patch.object(proxy, "backend", side_effect=connect) as backend:
            with self.assertRaises(proxy._ClientClosed):
                await proxy._nym_connect_for_client("fixture.invalid", 443, lambda: True,
                                                    lambda _: None, self.writer)
            self.assertTrue(self.up_writer.is_closing())
            backend.assert_awaited_once()
        # Retiring the observation must not cancel the actual close future.
        await self.writer.wait_closed()
        await self.up_writer.wait_closed()

    async def test_cancellation_before_completed_connect_handoff_reclaims_socket(self):
        job = None
        async def connect(*_):
            asyncio.get_running_loop().call_soon(job.cancel)
            return self.up_reader, self.up_writer
        with patch.object(proxy, "backend", side_effect=connect) as backend:
            job = asyncio.create_task(proxy._nym_connect_for_client(
                "fixture.invalid", 443, lambda: True, lambda _: None, self.writer))
            with self.assertRaises(asyncio.CancelledError):
                await job
            self.assertTrue(self.up_writer.is_closing())
            backend.assert_awaited_once()
        self.writer.close()
        await self.writer.wait_closed()
        await self.up_writer.wait_closed()

    async def test_successful_connect_keeps_original_socket_and_close_future(self):
        with patch.object(proxy, "backend", new_callable=AsyncMock,
                          return_value=(self.up_reader, self.up_writer)) as backend:
            actual = await proxy._nym_connect_for_client(
                "fixture.invalid", 443, lambda: True, lambda _: None, self.writer)
            self.assertIs(actual[0], self.up_reader)
            self.assertIs(actual[1], self.up_writer)
            self.assertFalse(self.up_writer.is_closing())
            backend.assert_awaited_once()
        self.writer.close()
        await self.writer.wait_closed()


    async def test_later_local_io_error_has_no_unretrieved_waiter_exception(self):
        loop = asyncio.get_running_loop()
        errors = []
        previous = loop.get_exception_handler()
        loop.set_exception_handler(lambda _loop, context: errors.append(context))
        try:
            with patch.object(proxy, "backend", new_callable=AsyncMock,
                              return_value=(self.up_reader, self.up_writer)) as backend:
                await proxy._nym_connect_for_client(
                    "fixture.invalid", 443, lambda: True, lambda _: None, self.writer)
                backend.assert_awaited_once()
            # A normal owned AF_UNIX peer disappears. Writing once to that
            # closed local socket produces an actual transport I/O error.
            self.peer.close()
            for _ in range(4):
                await asyncio.sleep(0)
            self.writer.write(b"owned-local-fixture")
            with self.assertRaises(OSError):
                await self.writer.drain()
            with self.assertRaises(OSError):
                await self.writer.wait_closed()
            for _ in range(8):
                await asyncio.sleep(0)
            gc.collect()
            await asyncio.sleep(0)
            self.assertEqual(errors, [])
        finally:
            loop.set_exception_handler(previous)


if __name__ == "__main__":
    unittest.main()
