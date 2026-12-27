"""Offline Nym -> Tor bridge relay controls; no network or backend process.

Exercise the production SOCKS parser, uplink backend handshake and two-way
transfer. Only the local stream factory is substituted. This establishes
neither a Tor circuit nor remote TLS/HTTP success.
"""
import asyncio
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy


FRONT = ("front.invalid", 443)
CONNECT = b"\x05\x01\x00\x03\x0dfront.invalid\x01\xbb"
SUCCESS = b"\x05\x00\x00\x01" + bytes(6)


class Writer:
    def __init__(self):
        self.data = bytearray()
        self.closed = self.eof = False
        self.written = asyncio.Event()

    def write(self, data):
        if self.closed:
            raise BrokenPipeError
        self.data.extend(data)
        self.written.set()

    async def drain(self):
        await asyncio.sleep(0)

    def can_write_eof(self):
        return True

    def write_eof(self):
        self.eof = True

    def close(self):
        self.closed = True


def stream(data=b"", *, eof=False):
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    if eof:
        reader.feed_eof()
    return reader


class ChainRelayTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.failures = []
        self.active = True
        self.relay = proxy.Relay("uplink", lambda: self.active, lambda: self.active,
                                 FRONT, connect_failure=self.failures.append)
        self.nym_writer = Writer()
        self.client_writer = Writer()

    async def run_relay(self, nym_reader, client_reader):
        factory = AsyncMock(return_value=(nym_reader, self.nym_writer))
        with patch.object(proxy.asyncio, "open_connection", factory), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            await self.relay.run(client_reader, self.client_writer, self.relay.generation)
            direct.assert_not_called()
        factory.assert_awaited_once_with("127.0.0.1", 19053,
                                         family=proxy.socket.AF_INET,
                                         flags=proxy.socket.AI_NUMERICHOST)

    async def test_fixed_front_handshake_and_bidirectional_half_close(self):
        request = b"local-request-fixture"
        response = b"local-response-fixture"
        client = stream(b"\x05\x01\x00" + CONNECT + request, eof=True)
        nym = stream(b"\x05\x00" + SUCCESS + response, eof=True)
        await asyncio.wait_for(self.run_relay(nym, client), 1)
        self.assertEqual(bytes(self.nym_writer.data), b"\x05\x01\x00" + CONNECT + request)
        self.assertEqual(bytes(self.client_writer.data), b"\x05\x00" + SUCCESS + response)
        self.assertTrue(self.nym_writer.eof)
        self.assertTrue(self.client_writer.eof)
        self.assertTrue(self.nym_writer.closed)
        self.assertTrue(self.client_writer.closed)
        self.assertEqual((self.relay.total, self.relay.rejected), (1, 0))
        self.assertEqual(self.failures, [])

    async def test_nym_connect_refusal_closes_without_replay_or_waiting_for_tail(self):
        client = stream(b"\x05\x01\x00" + CONNECT)
        # A failed CONNECT has no stream or bound-address tail to await.
        nym = stream(b"\x05\x00\x05\x05\x00\x01")
        await asyncio.wait_for(self.run_relay(nym, client), 1)
        self.assertEqual(bytes(self.nym_writer.data), b"\x05\x01\x00" + CONNECT)
        self.assertEqual(bytes(self.client_writer.data), b"\x05\x00\x05\x05\x00\x01" + bytes(6))
        self.assertEqual((self.relay.total, self.relay.rejected), (0, 1))
        self.assertTrue(self.nym_writer.closed and self.client_writer.closed)
        self.assertEqual(len(self.failures), 1)
        self.assertEqual(self.failures[0]["phase"], "connect_reply")
        self.assertEqual(self.failures[0]["cause"], "backend_reply")
        self.assertEqual(self.failures[0]["rep"], 5)

    async def test_silent_nym_method_reply_uses_one_deadline_and_releases_stream(self):
        client = stream(b"\x05\x01\x00" + CONNECT)
        # Compress only the test's timer; the production 125s limit is not changed.
        limits = dict(proxy.CLIENT_TIMEOUT, uplink=0.01)
        with patch.object(proxy, "CLIENT_TIMEOUT", limits):
            await asyncio.wait_for(self.run_relay(stream(), client), 1)
        self.assertEqual(bytes(self.nym_writer.data), b"\x05\x01\x00")
        self.assertTrue(self.nym_writer.closed and self.client_writer.closed)
        self.assertEqual((self.relay.total, self.relay.rejected), (0, 1))
        self.assertEqual(len(self.failures), 1)
        self.assertEqual(self.failures[0]["phase"], "method_reply")
        self.assertEqual(self.failures[0]["cause"], "relay_deadline")
        self.assertEqual(self.failures[0]["rep"], 1)

    async def test_revoke_cancels_both_pending_stream_directions(self):
        client = stream(b"\x05\x01\x00" + CONNECT)
        nym = stream(b"\x05\x00" + SUCCESS)
        factory = AsyncMock(return_value=(nym, self.nym_writer))
        with patch.object(proxy.asyncio, "open_connection", factory), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            self.relay.accept(client, self.client_writer)
            jobs = list(self.relay.tasks)
            self.assertEqual(len(jobs), 1)
            try:
                async def connected():
                    while self.relay.total != 1:
                        await asyncio.sleep(0)
                await asyncio.wait_for(connected(), 1)
                self.active = False
                self.relay.stop()
                result, = await asyncio.wait_for(asyncio.gather(*jobs, return_exceptions=True), 1)
                self.assertIsInstance(result, asyncio.CancelledError)
            finally:
                self.active = False
                self.relay.stop()
                await asyncio.gather(*jobs, return_exceptions=True)
            direct.assert_not_called()
        factory.assert_awaited_once()
        self.assertEqual(self.relay.tasks, set())
        self.assertTrue(self.nym_writer.closed and self.client_writer.closed)
        self.assertEqual(self.failures, [])


if __name__ == "__main__":
    unittest.main()
