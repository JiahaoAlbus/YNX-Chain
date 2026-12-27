"""Owned proof-stream cleanup only; no real backend, TLS success, or IP traffic."""
import asyncio
from contextlib import suppress
from pathlib import Path
import socket
import ssl
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy


class NymProofCleanupTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_during_tls_discards_original_owned_write_buffer(self):
        outgoing, peer = socket.socketpair()
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        rd, wr = await asyncio.open_connection(sock=outgoing)
        entered = asyncio.Event()
        phases = []
        task = None

        async def pending_tls(*args, **kwargs):
            # Deliberately never complete TLS. Exercise cancellation ownership,
            # not an accepted certificate, response, or network capability.
            entered.set()
            await asyncio.Future()

        try:
            with patch.object(proxy, "backend", new_callable=AsyncMock,
                              return_value=(rd, wr)) as backend, \
                    patch.object(wr, "start_tls", side_effect=pending_tls):
                task = asyncio.create_task(proxy.verify_https(
                    "nym", "example.com", "/", lambda: True, phases.append))
                await asyncio.wait_for(entered.wait(), 1)
                # Bounded local fixture backlog; no destination or content.
                wr.write(bytes(256 * 1024))
                self.assertGreater(wr.transport.get_write_buffer_size(), 0)
                task.cancel()
                result, = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 1)
                self.assertIsInstance(result, asyncio.CancelledError)
                self.assertEqual(wr.transport.get_write_buffer_size(), 0,
                                 "cancelled proof must not retain a flushing writer")
                await asyncio.wait_for(asyncio.shield(wr.wait_closed()), 1)
                self.assertEqual(phases, ["socks", "tls"])
                backend.assert_awaited_once()
        finally:
            if task is not None:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            with suppress(Exception):
                wr.transport.abort()
            peer.close()
            await asyncio.sleep(0)

    async def test_tls_failure_preserves_first_error_and_normal_close(self):
        writer = Mock()
        writer.start_tls = AsyncMock(side_effect=ssl.SSLError("local fixture"))
        with patch.object(proxy, "backend", new_callable=AsyncMock,
                          return_value=(asyncio.StreamReader(), writer)) as backend:
            with self.assertRaises(ssl.SSLError):
                await proxy.verify_https("nym", "example.com", "/", lambda: True)
        backend.assert_awaited_once()
        writer.close.assert_called_once()
        writer.transport.abort.assert_not_called()
        writer.write.assert_not_called()

    async def test_other_mode_cancellation_keeps_its_existing_close_contract(self):
        writer = Mock()
        entered = asyncio.Event()

        async def pending_tls(*args, **kwargs):
            entered.set()
            await asyncio.Future()

        writer.start_tls = AsyncMock(side_effect=pending_tls)
        with patch.object(proxy, "backend", new_callable=AsyncMock,
                          return_value=(asyncio.StreamReader(), writer)):
            task = asyncio.create_task(proxy.verify_https("tor", "example.com", "/", lambda: True))
            try:
                await asyncio.wait_for(entered.wait(), 1)
                task.cancel()
                result, = await asyncio.gather(task, return_exceptions=True)
                self.assertIsInstance(result, asyncio.CancelledError)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        writer.close.assert_called_once()
        writer.transport.abort.assert_not_called()
        writer.write.assert_not_called()


if __name__ == "__main__":
    unittest.main()
