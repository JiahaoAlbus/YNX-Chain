"""Partial response cancellation and a second request; local IPC, no Nym proof."""
import asyncio
from contextlib import suppress
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy

NAME = b'fixture.invalid'
REQUEST = b'\x05\x01\x00\x05\x01\x00\x03' + bytes([len(NAME)]) + NAME + b'\x01\xbb'


class PartialCancelContinuity(unittest.IsolatedAsyncioTestCase):
    async def test_backpressured_partial_return_is_retired_and_next_request_finishes(self):
        loop = asyncio.get_running_loop()
        resources, jobs = [], []
        relay = proxy.Relay('nym', lambda: True, lambda: True, observe_streams=True)
        notices = []
        previous = loop.get_exception_handler()
        loop.set_exception_handler(lambda _loop, context: notices.append(context.get('message')))

        async def pair():
            owned, peer = socket.socketpair()
            owned.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
            peer.setblocking(False)
            rd, wr = await asyncio.open_connection(sock=owned)
            resources.append((wr, peer))
            return rd, wr, peer

        async def until(predicate):
            async def wait():
                while not predicate():
                    await asyncio.sleep(0)
            await asyncio.wait_for(wait(), 1)

        async def consume(peer):
            result = bytearray()
            while True:
                part = await loop.sock_recv(peer, 65536)
                if not part:
                    return bytes(result)
                result.extend(part)

        try:
            front_rd, front_wr, browser = await pair()
            back_rd, back_wr, backend_peer = await pair()
            with patch.object(proxy, 'backend', new_callable=AsyncMock,
                              return_value=(back_rd, back_wr)) as opened, \
                    patch.object(proxy, 'standard', new_callable=AsyncMock) as direct:
                await loop.sock_sendall(browser, REQUEST)
                relay.accept(front_rd, front_wr)
                first, = relay.tasks
                jobs.append(first)
                await until(lambda: relay.total == 1)
                # The browser has not read the response. Real transport drain
                # must block after some opaque response bytes were accepted.
                sender = asyncio.create_task(loop.sock_sendall(backend_peer, bytes(256 * 1024)))
                jobs.append(sender)
                await until(lambda: front_wr.transport.get_write_buffer_size() > 0)
                self.assertFalse(first.done())
                self.assertGreater(relay.streams.snapshot()['backend_read_bytes'], 0)
                browser.close()  # Only this owned peer, not a route disconnect.
                await asyncio.wait_for(asyncio.shield(first), 1)
                await until(lambda: not relay.tasks)
                self.assertTrue(front_wr.is_closing() and back_wr.is_closing())
                self.assertEqual(front_wr.transport.get_write_buffer_size(), 0)
                self.assertEqual(back_wr.transport.get_write_buffer_size(), 0)
                self.assertEqual(relay.streams.snapshot()['active'], 0)
                sender.cancel()
                await asyncio.gather(sender, return_exceptions=True)

                # Explicit second request. No request or response from the
                # cancelled flow is reused; the route generation stays live.
                next_rd, next_wr, next_browser = await pair()
                next_back_rd, next_back_wr, next_peer = await pair()
                opened.return_value = next_back_rd, next_back_wr
                await loop.sock_sendall(next_browser, REQUEST)
                relay.accept(next_rd, next_wr)
                second, = relay.tasks
                jobs.append(second)
                await until(lambda: relay.total == 2)
                payload = b'independent-response-DATA'
                await loop.sock_sendall(next_peer, payload)
                next_peer.shutdown(socket.SHUT_WR)
                actual = await asyncio.wait_for(consume(next_browser), 1)
                await asyncio.wait_for(asyncio.shield(second), 1)
                self.assertEqual(actual, b'\x05\x00' + proxy._OK + payload)
                self.assertEqual((relay.total, relay.rejected, relay.generation), (2, 0, 0))
                self.assertEqual(relay.streams.snapshot()['active'], 0)
                self.assertEqual(opened.await_count, 2)
                direct.assert_not_called()
        finally:
            relay.stop()
            for job in jobs:
                if not job.done():
                    job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            for wr, peer in resources:
                wr.transport.abort()
                with suppress(OSError):
                    await wr.wait_closed()
                peer.close()
            await asyncio.sleep(0)
            loop.set_exception_handler(previous)
        self.assertEqual(notices, [])


if __name__ == '__main__':
    unittest.main()
