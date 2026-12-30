"""Pinned Nym backend EOF completion, not remote HTTP/TLS or route evidence."""
import asyncio
from contextlib import suppress
import hashlib
import socket
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy


NAME = b"fixture.invalid"
REQUEST = b"\x05\x01\x00\x05\x01\x00\x03" + bytes([len(NAME)]) + NAME + b"\x01\xbb"


def reader(data=b"", eof=False):
    stream = asyncio.StreamReader()
    stream.feed_data(data)
    if eof:
        stream.feed_eof()
    return stream


class Writer:
    def __init__(self):
        self.data = bytearray()
        self.close_event = asyncio.Event()
        self.closed = self.eof = False
        self.transport = Mock()

    def write(self, data):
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


class NymBackendEOFTests(unittest.IsolatedAsyncioTestCase):
    async def wait_for(self, predicate):
        async def wait():
            while not predicate():
                await asyncio.sleep(0)
        await asyncio.wait_for(wait(), 1)

    async def start(self, mode, client, remote):
        relay = proxy.Relay(mode, lambda: True, lambda: True)
        upstream, downstream = Writer(), Writer()
        factory = patch.object(proxy, 'backend', new_callable=AsyncMock, return_value=(remote, upstream))
        backend = factory.start()
        self.addCleanup(factory.stop)
        direct = patch.object(proxy, 'standard', new_callable=AsyncMock)
        ordinary = direct.start()
        self.addCleanup(direct.stop)
        relay.accept(client, downstream)
        job, = list(relay.tasks)
        async def finish():
            relay.stop()
            await asyncio.gather(job, return_exceptions=True)
            ordinary.assert_not_called()
        self.addAsyncCleanup(finish)
        await self.wait_for(lambda: relay.total == 1)
        return relay, job, upstream, downstream, backend

    async def test_terminal_nym_eof_retires_open_client_direction_and_flushes_response(self):
        client = reader(REQUEST)  # WebKit's write direction is still open.
        relay, job, upstream, downstream, backend = await self.start(
            'nym', client, reader(b'complete-response-fixture', eof=True))
        await self.wait_for(lambda: downstream.eof)
        await asyncio.wait_for(asyncio.shield(job), 1)
        self.assertFalse(client.at_eof())
        self.assertTrue(bytes(downstream.data).endswith(b'complete-response-fixture'))
        self.assertTrue(upstream.closed and downstream.closed)
        upstream.transport.abort.assert_called_once()
        downstream.transport.abort.assert_not_called()
        self.assertEqual(relay.tasks, set())
        self.assertEqual(relay.generation, 0)
        backend.assert_awaited_once()

    async def test_terminal_eof_flushes_every_response_byte_to_real_local_transport(self):
        outgoing, peer = socket.socketpair()
        outgoing.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        peer.setblocking(False)
        _, downstream = await asyncio.open_connection(sock=outgoing)
        payload = bytes(192 * 1024)
        upstream = Writer()
        relay = proxy.Relay('nym', lambda: True, lambda: True)
        jobs = []
        try:
            with patch.object(proxy, 'backend', new_callable=AsyncMock,
                              return_value=(reader(payload, eof=True), upstream)) as backend:
                relay.accept(reader(REQUEST), downstream)
                jobs = list(relay.tasks)
                received = bytearray()
                async def consume():
                    loop = asyncio.get_running_loop()
                    while True:
                        part = await loop.sock_recv(peer, 65536)
                        if not part:
                            return
                        received.extend(part)
                await asyncio.wait_for(consume(), 1)
                await asyncio.wait_for(asyncio.shield(jobs[0]), 1)
                expected = b'\x05\x00' + proxy._OK + payload
                self.assertEqual(len(received), len(expected))
                self.assertEqual(hashlib.sha256(received).digest(), hashlib.sha256(expected).digest())
                await asyncio.wait_for(downstream.wait_closed(), 1)
                upstream.transport.abort.assert_called_once()
                backend.assert_awaited_once()
        finally:
            relay.stop()
            await asyncio.gather(*jobs, return_exceptions=True)
            with suppress(Exception):
                downstream.transport.abort()
            peer.close()
            await asyncio.sleep(0)

    async def test_client_half_close_still_waits_for_reverse_response(self):
        remote = reader()
        relay, job, upstream, downstream, backend = await self.start('nym', reader(REQUEST, eof=True), remote)
        await self.wait_for(lambda: upstream.eof)
        self.assertFalse(job.done())
        self.assertFalse(downstream.closed)
        remote.feed_data(b'later-response-fixture')
        remote.feed_eof()
        await asyncio.wait_for(asyncio.shield(job), 1)
        self.assertTrue(bytes(downstream.data).endswith(b'later-response-fixture'))
        downstream.transport.abort.assert_not_called()
        self.assertEqual(relay.generation, 0)
        backend.assert_awaited_once()

    async def test_generic_tor_backend_half_close_contract_is_unchanged(self):
        client = reader(REQUEST)
        _, job, _, downstream, _ = await self.start('tor', client, reader(b'fixture', eof=True))
        await self.wait_for(lambda: downstream.eof)
        self.assertFalse(job.done())
        client.feed_eof()
        await asyncio.wait_for(asyncio.shield(job), 1)
        downstream.transport.abort.assert_not_called()

    async def test_silent_nym_without_eof_is_not_given_an_invented_timeout(self):
        _, job, upstream, downstream, backend = await self.start('nym', reader(REQUEST), reader())
        for _ in range(10):
            await asyncio.sleep(0)
        self.assertFalse(job.done())
        self.assertFalse(upstream.closed or downstream.closed)
        backend.assert_awaited_once()

    async def test_real_error_during_peer_eof_retirement_is_not_suppressed(self):
        entered = asyncio.Event()
        class LateErrorReader(asyncio.StreamReader):
            async def read(self, count=-1):
                entered.set()
                try:
                    await asyncio.Future()
                except asyncio.CancelledError:
                    raise ConnectionResetError('local fixture error on retirement') from None
        client = LateErrorReader()
        client.feed_data(REQUEST)
        remote = reader()
        relay, job, upstream, downstream, backend = await self.start('nym', client, remote)
        await asyncio.wait_for(entered.wait(), 1)
        remote.feed_data(b'last-response-fixture')
        remote.feed_eof()
        await asyncio.wait_for(asyncio.shield(job), 1)
        upstream.transport.abort.assert_called_once()
        downstream.transport.abort.assert_called_once()
        self.assertEqual(relay.generation, 0)
        backend.assert_awaited_once()


class NymDataPhaseWaitSetTests(unittest.IsolatedAsyncioTestCase):
    async def fixture(self):
        loop = asyncio.get_running_loop()
        upload, download = loop.create_future(), loop.create_future()
        client, backend = Writer(), Writer()
        kernel = Mock(done=loop.create_future())
        second_wait = asyncio.Event()
        actual_wait = asyncio.wait
        waits = []
        async def observed_wait(pending, **options):
            waits.append(set(pending))
            if len(waits) == 2:
                second_wait.set()
            return await actual_wait(pending, **options)
        context = patch.object(proxy, '_nym_kernel_terminal', return_value=kernel)
        context.start()
        self.addCleanup(context.stop)
        context = patch.object(proxy.asyncio, 'wait', side_effect=observed_wait)
        context.start()
        self.addCleanup(context.stop)
        phase = asyncio.create_task(proxy._nym_data_phase(upload, download, client, backend))
        async def cleanup():
            phase.cancel()
            await asyncio.gather(phase, return_exceptions=True)
            for transfer in (upload, download):
                if not transfer.done():
                    transfer.cancel()
                elif not transfer.cancelled():
                    transfer.exception()
            client.close()
            backend.close()
            await asyncio.sleep(0)
        self.addAsyncCleanup(cleanup)
        # Independent normal transport notification; buffered transfer work
        # can still be in progress when this future is delivered.
        backend.close()
        await asyncio.wait_for(second_wait.wait(), 1)
        return upload, download, client, backend, kernel, phase, waits

    async def test_normal_backend_close_keeps_live_upload_failure_observable(self):
        upload, download, _, _, kernel, phase, waits = await self.fixture()
        upload.set_exception(ConnectionResetError('DATA local transfer failure'))
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertTrue(phase.done(), 'live upload error was removed from the wait set')
        with self.assertRaises(ConnectionResetError):
            await phase
        self.assertIn(upload, waits[1])
        self.assertFalse(download.done())
        kernel.retire_backend.assert_called_once()
        kernel.close.assert_called_once()

    async def test_normal_notification_and_upload_fin_keep_buffered_response(self):
        upload, download, client, _, kernel, phase, _ = await self.fixture()
        upload.set_result(None)
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertFalse(phase.done())
        self.assertFalse(client.is_closing())
        download.set_result(None)
        await asyncio.wait_for(asyncio.shield(phase), 1)
        # A clean backend notification is a one-shot ownership transition.
        # Subsequent transfer completions must not retire its handle again.
        kernel.retire_backend.assert_called_once()
        kernel.close.assert_called_once()

    async def test_transfer_failure_wins_over_client_close_in_the_same_tick(self):
        upload, _, client, _, _, phase, _ = await self.fixture()
        upload.set_exception(ConnectionResetError('DATA local transfer failure'))
        client.close()
        for _ in range(20):
            await asyncio.sleep(0)
        self.assertTrue(phase.done())
        with self.assertRaises(ConnectionResetError):
            await phase


if __name__ == '__main__':
    unittest.main()
