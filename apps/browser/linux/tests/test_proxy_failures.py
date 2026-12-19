"""SOCKS failure semantics and owned cancellation. No public network or DNS."""
import asyncio
import errno
import importlib.util
import os
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from search.engines import ONION

if os.environ.get("YNX_PROXY_SOURCE"):
    spec = importlib.util.spec_from_file_location("proxy_under_test", os.environ["YNX_PROXY_SOURCE"])
    proxy = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(proxy)
else:
    from guest import proxy


def request(name="fixture.invalid", port=443, *, command=1, atyp=3):
    raw = name.encode("ascii")
    address = bytes([len(raw)]) + raw if atyp == 3 else bytes(4 if atyp == 1 else 16)
    return b"\x05\x01\x00" + bytes([5, command, 0, atyp]) + address + port.to_bytes(2, "big")


def writer():
    result = Mock()
    result.drain = AsyncMock()
    return result


def sent(output):
    return b"".join(call.args[0] for call in output.write.call_args_list)


class WireFailures(unittest.IsolatedAsyncioTestCase):
    async def exchange(self, mode="tor", *, failure=None, data=None, diagnostic=None):
        options = {} if diagnostic is None else {"qa_failure": diagnostic}
        relay = proxy.Relay(mode, lambda: True, lambda: True, **options)
        rd = asyncio.StreamReader()
        rd.feed_data(request() if data is None else data)
        wr = writer()
        with patch.object(proxy, "backend", new_callable=AsyncMock) as backend, \
                patch.object(proxy, "standard", new_callable=AsyncMock) as standard:
            operation = standard if mode == "standard" else backend
            operation.side_effect = failure
            await relay.run(rd, wr, relay.generation)
            wr.close.assert_called_once()
            if mode != "standard":
                standard.assert_not_called()
        return sent(wr), relay

    async def test_timeout_is_general_failure_not_ruleset_or_ttl(self):
        data, relay = await self.exchange(failure=TimeoutError("must not escape"))
        self.assertEqual(data, b"\x05\x00" + b"\x05\x01\x00\x01" + bytes(6))
        self.assertEqual((relay.total, relay.rejected), (0, 1))

    async def test_backend_unavailable_is_not_destination_refused(self):
        observed = []
        with patch.object(asyncio, "open_connection", side_effect=ConnectionRefusedError(errno.ECONNREFUSED, "sensitive")):
            with self.assertRaises(OSError) as caught:
                await proxy.backend("tor", "fixture.invalid", 443, lambda: True)
        failure = caught.exception
        data, _ = await self.exchange(failure=failure, diagnostic=lambda *row: observed.append(row))
        self.assertEqual(data[3], 1)
        self.assertEqual(observed, [("connect", "backend_unavailable", 1)])
        self.assertNotIn("sensitive", str(failure))

    async def test_local_policy_and_unsupported_requests(self):
        for mode, data, rep in (
            ("nym", request(ONION), 2),
            ("tor", request("127.0.0.1"), 2),
            ("tor", request(atyp=1), 2),
            ("tor", request(command=2), 7),
            ("tor", request(command=3), 7),
            ("tor", request(atyp=9), 8),
        ):
            with self.subTest(mode=mode, rep=rep, data=data[:7]):
                result, _ = await self.exchange(mode, data=data)
                self.assertEqual(result, b"\x05\x00" + bytes([5, rep, 0, 1]) + bytes(6))

    async def test_auth_failure_has_no_second_connect_reply(self):
        data, _ = await self.exchange(data=b"\x05\x01\x02")
        self.assertEqual(data, b"\x05\xff")

    async def test_qa_deadline_is_fixed_and_observer_cannot_break_cleanup(self):
        observed = []
        def observer(*record):
            observed.append(record)
            raise RuntimeError("QA observer failed")
        data, _ = await self.exchange(failure=TimeoutError("URL identity must not be exposed"), diagnostic=observer)
        self.assertEqual(data[3], 1)
        self.assertEqual(observed, [("connect", "deadline", 1)])

    async def test_direct_dns_unknown_and_deadline_are_general(self):
        for error, category in ((socket.gaierror(socket.EAI_NONAME, "not recorded"), "dns_failed"),
                                (TimeoutError("not recorded"), "deadline"),
                                (OSError("not recorded"), "destination_connect")):
            failure = proxy.direct_failure(error)
            self.assertEqual((failure.rep, failure.category), (1, category))
            self.assertNotIn("not recorded", str(failure))

    async def test_direct_errno_preserved_only_for_destination(self):
        endpoints = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", 443))]
        for code, rep in ((errno.ENETUNREACH, 3), (errno.EHOSTUNREACH, 4), (errno.ECONNREFUSED, 5)):
            with self.subTest(code=code), patch.object(proxy, "resolve_public", new_callable=AsyncMock, return_value=endpoints), \
                    patch.object(asyncio, "open_connection", side_effect=OSError(code, "not recorded")):
                with self.assertRaises(proxy.SocksFailure) as caught:
                    await proxy.standard("fixture.invalid", 443)
                self.assertEqual(caught.exception.rep, rep)

    async def test_mixed_direct_errors_and_private_answers(self):
        endpoints = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ("1.1.1.1", "8.8.8.8")]
        with patch.object(proxy, "resolve_public", new_callable=AsyncMock, return_value=endpoints), \
                patch.object(asyncio, "open_connection", side_effect=[OSError(errno.EHOSTUNREACH, ""), OSError(errno.ECONNREFUSED, "")]):
            with self.assertRaises(proxy.SocksFailure) as caught:
                await proxy.standard("fixture.invalid", 443)
            self.assertEqual(caught.exception.rep, 1)
        endpoints[0] = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        with patch.object(proxy, "resolve_public", new_callable=AsyncMock, return_value=endpoints[:1]), \
                patch.object(asyncio, "open_connection", new_callable=AsyncMock) as connect:
            with self.assertRaises(proxy.SocksFailure) as caught:
                await proxy.standard("fixture.invalid", 443)
            self.assertEqual(caught.exception.rep, 2)
            connect.assert_not_called()

    async def test_stale_epoch_never_replies_failure_or_success(self):
        live = True
        relay = proxy.Relay("tor", lambda: live, lambda: True)
        rd = asyncio.StreamReader()
        rd.feed_data(request())
        wr = writer()
        async def fail(*args):
            nonlocal live
            live = False
            raise OSError("stale")
        with patch.object(proxy, "backend", side_effect=fail), patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            await relay.run(rd, wr, relay.generation)
            direct.assert_not_called()
        self.assertEqual(sent(wr), b"\x05\x00")
        wr.close.assert_called_once()

    async def test_active_stream_failure_never_injects_socks_into_payload(self):
        rd = asyncio.StreamReader()
        rd.feed_data(request())
        wr, upstream = writer(), writer()
        peer = asyncio.StreamReader()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "backend", new_callable=AsyncMock, return_value=(peer, upstream)), \
                patch.object(proxy, "transfer", new_callable=AsyncMock, side_effect=OSError("stream gone")):
            await relay.run(rd, wr, 0)
        self.assertEqual(sent(wr), b"\x05\x00" + proxy._OK)
        upstream.close.assert_called_once()
        self.assertEqual((relay.total, relay.rejected), (1, 0))

    async def test_half_close_preserved_and_late_success_closed(self):
        source = asyncio.StreamReader()
        source.feed_data(b"payload")
        source.feed_eof()
        destination = writer()
        destination.can_write_eof.return_value = True
        await proxy.transfer(source, destination, lambda: True)
        self.assertEqual(sent(destination), b"payload")
        destination.write_eof.assert_called_once()
        destination.close.assert_not_called()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        source = asyncio.StreamReader()
        source.feed_data(request())
        downstream, upstream = writer(), writer()
        async def late(*args):
            relay.generation += 1
            return asyncio.StreamReader(), upstream
        with patch.object(proxy, "backend", side_effect=late):
            await relay.run(source, downstream, 0)
        self.assertEqual(sent(downstream), b"\x05\x00")
        upstream.close.assert_called_once()
        self.assertEqual(relay.total, 0)


class LoopbackFailures(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.server = None
        self.servers = []
        self.errors = []
        self.handlers = set()
        self.finished = asyncio.Event()
        self.connected = asyncio.Event()
        self.peer_closed = asyncio.Event()

    async def asyncTearDown(self):
        for server in self.servers:
            server.close()
            await server.wait_closed()
        for task in self.handlers:
            task.cancel()
        await asyncio.gather(*self.handlers, return_exceptions=True)
        self.assertEqual(self.errors, [])

    async def listen(self, response=None):
        async def handle(rd, wr):
            task = asyncio.current_task()
            self.handlers.add(task)
            try:
                self.assertEqual(await rd.readexactly(3), b"\x05\x01\x00")
                wr.write(b"\x05\x00")
                await wr.drain()
                self.assertEqual(await rd.readexactly(4), b"\x05\x01\x00\x03")
                size = (await rd.readexactly(1))[0]
                self.assertEqual(await rd.readexactly(size + 2), b"fixture.invalid\x01\xbb")
                self.connected.set()
                if response is not None:
                    wr.write(response)
                    await wr.drain()
                self.assertEqual(await rd.read(), b"")
                self.peer_closed.set()
            except Exception as error:
                self.errors.append(error)
            finally:
                wr.close()
                await wr.wait_closed()
                self.finished.set()
        self.server = await asyncio.start_server(handle, "127.0.0.1", 0)
        self.servers.append(self.server)
        return self.server.sockets[0].getsockname()[1]

    async def test_remote_standard_replies_preserved_without_waiting_for_tail(self):
        for rep in range(1, 9):
            with self.subTest(rep=rep):
                # Real owned TCP peer sends just the four-byte error header.
                port = await self.listen(bytes([5, rep, 0, 1]))
                with patch.dict(proxy.PORTS, tor=port):
                    with self.assertRaises(OSError) as caught:
                        await asyncio.wait_for(proxy.backend("tor", "fixture.invalid", 443, lambda: True), 1)
                self.assertEqual(getattr(caught.exception, "rep", None), rep)
                await asyncio.wait_for(self.finished.wait(), 1)
                self.assertTrue(self.peer_closed.is_set())
                self.server.close()
                await self.server.wait_closed()
                self.finished.clear()
                self.peer_closed.clear()

    async def test_unknown_or_malformed_peer_is_general_failure(self):
        for response in (b"\x05\xf0\x00\x01", b"\x04\x02\x00\x01", b"\x05\x02\x01\x01", b"\x05\x02\x00\x09"):
            port = await self.listen(response)
            with patch.dict(proxy.PORTS, tor=port):
                with self.assertRaises(proxy.SocksFailure) as caught:
                    await proxy.backend("tor", "fixture.invalid", 443, lambda: True)
            self.assertEqual((caught.exception.rep, caught.exception.category), (1, "backend_protocol"))
            await asyncio.wait_for(self.finished.wait(), 1)
            self.server.close()
            await self.server.wait_closed()
            self.finished.clear()

    async def test_deadline_closes_waiting_backend_and_never_direct_fallback(self):
        port = await self.listen()
        rd = asyncio.StreamReader()
        rd.feed_data(request())
        wr = writer()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        # Test-only budget acceleration; production constants are unchanged.
        with patch.dict(proxy.PORTS, tor=port), patch.dict(proxy.CLIENT_TIMEOUT, tor=.05), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            await relay.run(rd, wr, 0)
            direct.assert_not_called()
        self.assertEqual(sent(wr), b"\x05\x00" + b"\x05\x01\x00\x01" + bytes(6))
        await asyncio.wait_for(self.finished.wait(), 1)
        self.assertTrue(self.peer_closed.is_set())

    async def test_stop_cancels_pending_handshake_and_drains_owned_task(self):
        port = await self.listen()
        rd = asyncio.StreamReader()
        rd.feed_data(request())
        wr = writer()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.dict(proxy.PORTS, tor=port), patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            relay.accept(rd, wr)
            tasks = list(relay.tasks)
            await asyncio.wait_for(self.connected.wait(), 1)
            relay.stop()
            results = await asyncio.gather(*tasks, return_exceptions=True)
            await asyncio.sleep(0)
            direct.assert_not_called()
        self.assertIsInstance(results[0], asyncio.CancelledError)
        self.assertEqual(sent(wr), b"\x05\x00")
        self.assertFalse(relay.tasks)
        await asyncio.wait_for(self.finished.wait(), 1)
        self.assertTrue(self.peer_closed.is_set())

    async def test_real_frontend_deadline_reply_and_eof(self):
        port = await self.listen()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        listener.setblocking(False)
        address = listener.getsockname()
        client = None
        try:
            await relay.serve(listener)
            with patch.dict(proxy.PORTS, tor=port), patch.dict(proxy.CLIENT_TIMEOUT, tor=.05):
                rd, client = await asyncio.open_connection(*address)
                client.write(request()[:3])
                await client.drain()
                self.assertEqual(await asyncio.wait_for(rd.readexactly(2), 1), b"\x05\x00")
                client.write(request()[3:])
                await client.drain()
                self.assertEqual(await asyncio.wait_for(rd.readexactly(10), 1),
                                 b"\x05\x01\x00\x01" + bytes(6))
                self.assertEqual(await asyncio.wait_for(rd.read(), 1), b"")
            await asyncio.wait_for(self.finished.wait(), 1)
            self.assertTrue(self.peer_closed.is_set())
        finally:
            if client:
                client.close()
                await client.wait_closed()
            await relay.shutdown()
            listener.close()
        self.assertFalse(relay.tasks)

    async def test_success_still_reads_complete_bound_address(self):
        port = await self.listen(proxy._OK)
        with patch.dict(proxy.PORTS, tor=port):
            rd, wr = await asyncio.wait_for(proxy.backend("tor", "fixture.invalid", 443, lambda: True), 1)
        wr.close()
        await wr.wait_closed()
        await asyncio.wait_for(self.finished.wait(), 1)
        self.assertTrue(self.peer_closed.is_set())


if __name__ == "__main__":
    unittest.main()
