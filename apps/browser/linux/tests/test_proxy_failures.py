"""SOCKS failure semantics and owned cancellation. No public network or DNS."""
import asyncio
import errno
import importlib.util
import os
from pathlib import Path
import socket
import struct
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
    closed = asyncio.Event()
    result.close.side_effect = closed.set
    result.is_closing.side_effect = closed.is_set
    result.wait_closed = AsyncMock(side_effect=closed.wait)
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
        observations = []
        relay = proxy.Relay("tor", lambda: live, lambda: True, connect_failure=observations.append)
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
        self.assertEqual(observations, [])

    async def test_active_stream_failure_never_injects_socks_into_payload(self):
        rd = asyncio.StreamReader()
        rd.feed_data(request())
        wr, upstream = writer(), writer()
        peer = asyncio.StreamReader()
        observations = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=observations.append)
        with patch.object(proxy, "backend", new_callable=AsyncMock, return_value=(peer, upstream)), \
                patch.object(proxy, "transfer", new_callable=AsyncMock, side_effect=OSError("stream gone")):
            await relay.run(rd, wr, 0)
        self.assertEqual(sent(wr), b"\x05\x00" + proxy._OK)
        upstream.close.assert_called_once()
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        self.assertEqual(observations, [])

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


class PrivateConnectFailures(unittest.IsolatedAsyncioTestCase):
    async def test_buffered_handshake_never_grants_late_success(self):
        # A stopped event loop can resume with the complete response buffered.
        # Nothing must depend on the next scheduling turn to enforce this deadline.
        for size in (2, 6):
            with self.subTest(late_read=size):
                rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
                rd.feed_data(request())
                rd.feed_eof()
                peer.feed_data(b"\x05\x00" + proxy._OK)
                peer.feed_eof()
                wr, upstream = writer(), writer()
                loop = asyncio.get_running_loop()
                instant = [loop.time()]
                read = peer.readexactly
                async def buffered(count):
                    result = await read(count)
                    if count == size:
                        instant[0] += proxy.CLIENT_TIMEOUT["tor"]
                    return result
                relay = proxy.Relay("tor", lambda: True, lambda: True)
                with patch.object(loop, "time", side_effect=lambda: instant[0]), \
                        patch.object(peer, "readexactly", side_effect=buffered), \
                        patch.object(asyncio, "open_connection", return_value=(peer, upstream)) as opened, \
                        patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
                    await relay.run(rd, wr, relay.generation)
                    opened.assert_awaited_once()
                    direct.assert_not_called()
                self.assertEqual(sent(wr), b"\x05\x00\x05\x01\x00\x01" + bytes(6))
                self.assertEqual((relay.total, relay.rejected), (0, 1))
                # A late method response must not authorize forwarding the target.
                self.assertEqual(upstream.write.call_count, 1 if size == 2 else 2)
                upstream.close.assert_called_once()
                wr.close.assert_called_once()

    async def handshake(self, *, packet=b"", unavailable=None, write_errors=None, stall=False,
                        mode="tor", observe=True):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        rd.feed_eof()
        peer.feed_data(packet)
        if not stall:
            peer.feed_eof()
        wr, upstream = writer(), writer()
        if write_errors:
            upstream.drain.side_effect = write_errors
        reports, closed, legacy = [], [], []
        def observer(event):
            reports.append(event)
            closed.append(wr.close.called and (upstream.close.called or unavailable is not None))
            raise RuntimeError("observer failure must not change the reply")
        bridge = ("fixture.invalid", 443) if mode == "uplink" else None
        relay = proxy.Relay(mode, lambda: True, lambda: True, bridge, qa_failure=lambda *row: legacy.append(row),
                            connect_failure=observer if observe else None)
        with patch.object(asyncio, "open_connection", return_value=(peer, upstream), side_effect=unavailable) as opened, \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct, \
                patch.object(proxy, "resolve_public", new_callable=AsyncMock) as lookup:
            await relay.run(rd, wr, relay.generation)
            opened.assert_awaited_once_with("127.0.0.1", proxy.PORTS[mode],
                                             family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
            direct.assert_not_called()
            lookup.assert_not_called()
        self.assertEqual((relay.total, relay.rejected), (0, 1))
        wr.close.assert_called_once()
        if unavailable is None:
            upstream.close.assert_called_once()
        self.assertEqual(len(legacy), 1)
        self.assertEqual(sent(wr), b"\x05\x00" + bytes([5, legacy[0][2], 0, 1]) + bytes(6))
        if not observe:
            self.assertFalse(reports)
            return None, legacy[0]
        self.assertEqual(closed, [True])
        self.assertEqual(len(reports), 1)
        event = reports[0]
        self.assertEqual(set(event), {"phase", "cause", "rep", "elapsed_ms", "budget_ms"})
        self.assertIn(event["phase"], proxy.CONNECT_PHASES)
        self.assertIn(event["cause"], proxy.CONNECT_CAUSES)
        self.assertTrue(all(type(event[k]) is int for k in ("rep", "elapsed_ms", "budget_ms")))
        self.assertTrue(1 <= event["rep"] <= 8 and 0 <= event["elapsed_ms"] <= proxy.MAX_CONNECT_MS)
        self.assertEqual(event["budget_ms"], round(1000 * proxy.CLIENT_TIMEOUT[mode]))
        self.assertEqual(event["rep"], legacy[0][2])
        return (event["phase"], event["cause"], event["rep"]), legacy[0]

    async def test_private_wire_causes_keep_exact_status_without_external_text(self):
        for rep in range(1, 9):
            with self.subTest(rep=rep):
                report, legacy = await self.handshake(packet=b"\x05\x00" + bytes([5, rep, 0, 1]))
                self.assertEqual(report, ("connect_reply", "backend_reply", rep))
                self.assertEqual(legacy, ("connect", "backend_reply", rep))
        for options, phase, cause in (
            (dict(unavailable=TimeoutError("not recorded")), "backend_open", "io_timeout"),
            (dict(unavailable=ConnectionRefusedError("not recorded")), "backend_open", "backend_unavailable"),
            (dict(write_errors=[ConnectionResetError("not recorded")]), "method_write", "backend_io"),
            (dict(packet=b"\x05\xff"), "method_reply", "backend_protocol"),
            (dict(packet=b"\x05\x00", write_errors=[None, TimeoutError("not recorded")]), "connect_write", "io_timeout"),
            (dict(packet=b"\x05\x00\x05\xf0\x00\x01"), "connect_reply", "backend_protocol"),
            (dict(packet=b"\x05\x00" + proxy._OK[:6]), "bound_address", "backend_protocol"),
        ):
            with self.subTest(phase=phase, cause=cause):
                report, legacy = await self.handshake(**options)
                self.assertEqual(report, (phase, cause, 1))
                if cause == "io_timeout":
                    self.assertEqual(legacy, ("connect", "deadline", 1))

    async def test_timer_expiry_reports_the_pending_read_not_a_peer_error(self):
        self.assertEqual(proxy.CLIENT_TIMEOUT, {"standard": 22, "tor": 65, "nym": 125, "chain": 125, "uplink": 125})
        for packet, phase in ((b"", "method_reply"), (b"\x05\x00", "connect_reply"),
                              (b"\x05\x00" + proxy._OK[:4], "bound_address")):
            with self.subTest(phase=phase), patch.dict(proxy.CLIENT_TIMEOUT, tor=.02):
                report, legacy = await self.handshake(packet=packet, stall=True)
                self.assertEqual(report, (phase, "relay_deadline", 1))
                self.assertEqual(legacy, ("connect", "deadline", 1))

    async def test_same_contract_for_private_backends_and_no_observer(self):
        for mode in ("nym", "chain", "uplink"):
            with self.subTest(mode=mode):
                report, _ = await self.handshake(packet=b"\x05\x00\x05\x04\x00\x01", mode=mode)
                self.assertEqual(report, ("connect_reply", "backend_reply", 4))
        _, legacy = await self.handshake(unavailable=TimeoutError("not recorded"), observe=False)
        self.assertEqual(legacy, ("connect", "deadline", 1))

    async def test_standard_and_privacy_policy_rejections_are_not_backend_events(self):
        for mode, data in (("standard", request()), ("tor", request("127.0.0.1"))):
            reports = []
            relay = proxy.Relay(mode, lambda: True, lambda: True, connect_failure=reports.append)
            rd = asyncio.StreamReader()
            rd.feed_data(data)
            wr = writer()
            with patch.object(proxy, "standard", side_effect=TimeoutError("not recorded")) as direct, \
                    patch.object(proxy, "backend", new_callable=AsyncMock) as backend:
                await relay.run(rd, wr, relay.generation)
                backend.assert_not_called()
                self.assertEqual(direct.await_count, int(mode == "standard"))
            self.assertEqual(reports, [])
            self.assertEqual((relay.total, relay.rejected), (0, 1))
            self.assertEqual(sent(wr)[3], 1 if mode == "standard" else 2)

    async def test_concurrent_handshakes_keep_separate_phases_and_no_external_values(self):
        reports = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=reports.append)
        pending = [asyncio.Event(), asyncio.Event()]
        async def backend(mode, host, port, current, phase):
            index = int(port == 8443)
            phase(("method_reply", "bound_address")[index])
            pending[index].set()
            await pending[1 - index].wait()
            raise proxy.SocksFailure(1, "unrecognized external detail")
        async def one(port):
            rd = asyncio.StreamReader()
            rd.feed_data(request(port=port))
            await relay.run(rd, writer(), relay.generation)
        with patch.object(proxy, "backend", side_effect=backend), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            await asyncio.wait_for(asyncio.gather(one(443), one(8443)), 1)
            direct.assert_not_called()
        self.assertCountEqual([(r["phase"], r["cause"]) for r in reports],
                              [("method_reply", "connect_failed"), ("bound_address", "connect_failed")])
        self.assertNotIn("fixture", repr(reports))
        self.assertNotIn("external detail", repr(reports))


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
        observations = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=observations.append)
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
        self.assertEqual(observations, [])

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


class TorRelayExit(unittest.IsolatedAsyncioTestCase):
    async def test_terminal_browser_loss_retires_pending_tor_connect_without_peer_failure(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        peer.feed_data(b"\x05\x00")
        client, upstream = writer(), writer()
        pending = asyncio.Event()
        reports = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=reports.append)
        async def written():
            if upstream.write.call_count == 2:
                pending.set()
        upstream.drain.side_effect = written
        with patch.object(asyncio, "open_connection", return_value=(peer, upstream)), \
                patch.object(proxy, "standard", new_callable=AsyncMock) as direct:
            relay.accept(rd, client)
            task, = relay.tasks
            await asyncio.wait_for(pending.wait(), 1)
            rd.feed_eof()  # Read EOF alone does not end a TCP response.
            await asyncio.sleep(0)
            self.assertFalse(task.done())
            client.close()  # The transport has now terminated.
            try:
                done, _ = await asyncio.wait({task}, timeout=.2)
            finally:
                peer.feed_eof()  # Release a broken implementation too.
                await asyncio.wait_for(task, 1)
            direct.assert_not_called()
        self.assertIn(task, done)
        self.assertFalse(relay.tasks)
        self.assertEqual((relay.total, relay.rejected, reports), (0, 0, []))
        self.assertEqual(sent(client), b"\x05\x00")
        upstream.transport.abort.assert_called_once()
        upstream.close.assert_called_once()

    async def test_terminal_browser_loss_before_tor_method_reply_drops_destination(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        rd.feed_eof()
        peer.feed_data(b"\x05\x00" + proxy._OK)
        peer.feed_eof()
        client, upstream = writer(), writer()
        read = peer.readexactly
        async def reply(size):
            result = await read(size)
            client.close()
            return result
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(peer, "readexactly", side_effect=reply), \
                patch.object(asyncio, "open_connection", return_value=(peer, upstream)):
            await relay.run(rd, client, 0)
        self.assertEqual(sent(upstream), b"\x05\x01\x00")
        self.assertEqual(sent(client), b"\x05\x00")
        self.assertEqual((relay.total, relay.rejected), (0, 0))
        upstream.transport.abort.assert_called_once()

    async def test_tor_late_success_never_belongs_to_closed_browser(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        rd.feed_eof()
        peer.feed_eof()
        client, upstream = writer(), writer()
        async def complete(*args):
            client.close()
            return peer, upstream
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "backend", side_effect=complete):
            await relay.run(rd, client, 0)
        self.assertEqual(sent(client), b"\x05\x00")
        self.assertEqual((relay.total, relay.rejected), (0, 0))
        upstream.transport.abort.assert_called_once()
        upstream.close.assert_called_once()

    async def test_tor_half_closed_browser_still_gets_the_reverse_response(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        rd.feed_eof()
        peer.feed_data(b"return")
        peer.feed_eof()
        client, upstream = writer(), writer()
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "backend", return_value=(peer, upstream)):
            await relay.run(rd, client, 0)
        self.assertEqual(sent(client), b"\x05\x00" + proxy._OK + b"return")
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        upstream.transport.abort.assert_not_called()
        client.transport.abort.assert_not_called()

    async def test_tor_revoke_drops_pending_writes_instead_of_flushing_them(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request() + b"upload")
        client, upstream = writer(), writer()
        waiting = asyncio.Event()
        async def pause():
            waiting.set()
            await asyncio.Future()
        upstream.drain.side_effect = pause
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "backend", return_value=(peer, upstream)):
            relay.accept(rd, client)
            task, = relay.tasks
            await asyncio.wait_for(waiting.wait(), 1)
            relay.stop()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        upstream.transport.abort.assert_called_once()
        client.transport.abort.assert_called_once()
        self.assertFalse(relay.tasks)


    async def test_tor_browser_transport_abort_releases_both_sides_during_upload(self):
        # A socket pair exercises asyncio's real connection_lost/close waiter.
        # There is no resolver, IP listener or contacting a network here.
        left, right = socket.socketpair()
        rd, client = await asyncio.open_connection(sock=left)
        peer, upstream = asyncio.StreamReader(), writer()
        waiting = asyncio.Event()
        async def pause():
            waiting.set()
            await asyncio.Future()
        upstream.drain.side_effect = pause
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        try:
            right.sendall(request() + b"upload")
            with patch.object(proxy, "backend", return_value=(peer, upstream)):
                relay.accept(rd, client)
                task, = relay.tasks
                await asyncio.wait_for(waiting.wait(), 1)
                client.transport.abort()
                await asyncio.wait_for(client.wait_closed(), 1)
                done, _ = await asyncio.wait({task}, timeout=.2)
                self.assertIn(task, done)
                await task
            self.assertEqual((relay.total, relay.rejected), (1, 0))
            self.assertFalse(relay.tasks)
            upstream.transport.abort.assert_called_once()
            upstream.close.assert_called_once()
        finally:
            await relay.shutdown()
            client.close()
            right.close()

    async def test_tor_backend_read_eof_does_not_cancel_the_other_half(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        peer.feed_eof()
        client, upstream = writer(), writer()
        half_closed = asyncio.Event()
        client.write_eof.side_effect = half_closed.set
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "backend", return_value=(peer, upstream)):
            relay.accept(rd, client)
            task, = relay.tasks
            await asyncio.wait_for(half_closed.wait(), 1)
            rd.feed_data(b"tail")
            rd.feed_eof()
            await asyncio.wait_for(task, 1)
        self.assertEqual(sent(upstream), b"tail")
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        upstream.transport.abort.assert_not_called()
        client.transport.abort.assert_not_called()

    async def test_browser_close_does_not_hide_a_concurrent_tor_failure(self):
        rd, client = asyncio.StreamReader(), writer()
        rd.feed_data(request())
        async def fail(*args):
            client.close()
            raise proxy.SocksFailure(5, "backend_reply")
        reports = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=reports.append)
        with patch.object(proxy, "backend", side_effect=fail):
            await relay.run(rd, client, 0)
        self.assertEqual((relay.total, relay.rejected), (0, 1))
        self.assertEqual([e["cause"] for e in reports], ["backend_reply"])


class TorSlowReceiver(unittest.IsolatedAsyncioTestCase):
    """A real loopback backend and a socket-pair sink with deterministic backpressure."""

    async def asyncSetUp(self):
        left, self.browser = socket.socketpair()
        left.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        self.browser.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        self.browser.setblocking(False)
        self.addCleanup(self.browser.close)
        self.rd, self.wr = await asyncio.open_connection(sock=left)
        self.addAsyncCleanup(self.retire, self.wr)
        self.loop = asyncio.get_running_loop()
        accepted = self.loop.create_future()
        server = await asyncio.start_server(lambda _, wr: accepted.set_result(wr), "127.0.0.1", 0)
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        self.peer, self.upstream = await asyncio.open_connection(
            *server.sockets[0].getsockname(), family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
        self.addAsyncCleanup(self.retire, self.upstream)
        self.source = await asyncio.wait_for(accepted, 1)
        self.addAsyncCleanup(self.retire, self.source)
        server.close()
        self.reports = []
        self.relay = proxy.Relay("tor", lambda: True, lambda: True, connect_failure=self.reports.append)
        self.addAsyncCleanup(self.relay.shutdown)
        self.opened = self.enterContext(patch.object(proxy, "backend", return_value=(self.peer, self.upstream)))
        self.direct = self.enterContext(patch.object(proxy, "standard", new_callable=AsyncMock))
        await self.loop.sock_sendall(self.browser, request())
        self.relay.accept(self.rd, self.wr)
        self.job, = self.relay.tasks
        self.payload = bytes(range(256)) * 512
        self.source.write(self.payload)
        await self.source.drain()
        async with asyncio.timeout(1):
            while self.wr.transport.get_write_buffer_size() <= 65536:
                await asyncio.sleep(0)
        self.assertFalse(self.job.done())

    async def retire(self, writer):
        if not writer.is_closing():
            writer.transport.abort()
        try:
            await writer.wait_closed()
        except OSError:
            pass

    async def test_backend_reset_releases_slow_receiver_and_next_target(self):
        self.source.get_extra_info("socket").setsockopt(
            socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        self.source.transport.abort()
        with self.assertRaises(ConnectionResetError):
            await asyncio.wait_for(asyncio.shield(self.upstream.wait_closed()), 1)
        done, _ = await asyncio.wait({self.job}, timeout=.3)
        self.assertIn(self.job, done)
        await self.job
        self.assertFalse(self.relay.tasks)
        self.assertEqual(self.wr.transport.get_write_buffer_size(), 0)
        self.assertEqual((self.relay.generation, self.relay.total, self.relay.rejected), (0, 1, 0))
        # No route reset, synthetic failure, replay or transfer to Standard.
        rd, client, peer = asyncio.StreamReader(), writer(), asyncio.StreamReader()
        rd.feed_data(request(name="next.invalid"))
        rd.feed_eof()
        peer.feed_data(b"next")
        peer.feed_eof()
        self.opened.return_value = peer, writer()
        self.relay.accept(rd, client)
        second, = self.relay.tasks
        await asyncio.wait_for(second, 1)
        self.assertEqual(sent(client), b"\x05\x00" + proxy._OK + b"next")
        self.assertEqual((self.relay.generation, self.relay.total, self.relay.rejected), (0, 2, 0))
        self.assertEqual(self.reports, [])
        self.direct.assert_not_called()

    async def test_clean_backend_close_preserves_buffered_response(self):
        eof = asyncio.Event()
        feed_eof = self.peer.feed_eof
        def observed():
            feed_eof()
            eof.set()
        with patch.object(self.peer, "feed_eof", side_effect=observed):
            self.source.close()
            await asyncio.wait_for(self.source.wait_closed(), 1)
            await asyncio.wait_for(eof.wait(), 1)
        self.upstream.close()
        await asyncio.wait_for(self.upstream.wait_closed(), 1)
        self.assertFalse(self.job.done())
        self.browser.shutdown(socket.SHUT_WR)
        received = bytearray()
        async with asyncio.timeout(1):
            while part := await self.loop.sock_recv(self.browser, 65536):
                received.extend(part)
        await asyncio.wait_for(self.job, 1)
        self.assertEqual(bytes(received), b"\x05\x00" + proxy._OK + self.payload)
        self.assertEqual(self.reports, [])
        self.direct.assert_not_called()

    @unittest.skipUnless(sys.platform.startswith("linux"), "real Linux epoll required")
    async def test_linux_reset_while_backend_reader_paused_retires_only_this_stream(self):
        self.source.write(bytes(384 * 1024))
        async with asyncio.timeout(2):
            while self.upstream.transport.is_reading():
                await asyncio.sleep(0)
        self.source.get_extra_info("socket").setsockopt(
            socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        self.source.transport.abort()
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertFalse(self.relay.tasks)
        self.assertEqual(self.wr.transport.get_write_buffer_size(), 0)
        self.assertEqual((self.relay.generation, self.relay.total, self.relay.rejected), (0, 1, 0))
        self.direct.assert_not_called()


class TorTerminalDispatch(unittest.IsolatedAsyncioTestCase):
    async def test_hup_after_clean_download_fin_still_permits_queued_upload(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        peer.feed_eof()
        client, upstream = writer(), writer()
        sent_fin = asyncio.Event()
        client.write_eof.side_effect = sent_fin.set
        observation = Mock(done=asyncio.get_running_loop().create_future())
        relay = proxy.Relay("tor", lambda: True, lambda: True)
        with patch.object(proxy, "_nym_kernel_terminal", return_value=observation), \
                patch.object(proxy, "backend", return_value=(peer, upstream)):
            relay.accept(rd, client)
            job, = relay.tasks
            await asyncio.wait_for(sent_fin.wait(), 1)
            observation.done.set_result("client")
            for _ in range(4):
                await asyncio.sleep(0)
            self.assertFalse(job.done())
            rd.feed_data(b"queued")
            rd.feed_eof()
            await asyncio.wait_for(job, 1)
        self.assertEqual(sent(upstream), b"queued")
        upstream.transport.abort.assert_not_called()
        observation.close.assert_called_once()

    async def test_hidden_kernel_terminal_is_owned_without_reclassifying_a_clean_fin(self):
        # Exercise dispatch only. The Linux-only case above exercises epoll.
        for role in ("client", "backend"):
            with self.subTest(role=role):
                rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
                rd.feed_data(request())
                rd.feed_eof()
                client, upstream = writer(), writer()
                sent_fin = asyncio.Event()
                upstream.write_eof.side_effect = sent_fin.set
                observation = Mock(done=asyncio.get_running_loop().create_future())
                relay = proxy.Relay("tor", lambda: True, lambda: True, observe_tor_rejections=True)
                with patch.object(proxy, "_nym_kernel_terminal", return_value=observation), \
                        patch.object(proxy, "backend", return_value=(peer, upstream)):
                    try:
                        relay.accept(rd, client)
                        job, = relay.tasks
                        await asyncio.wait_for(sent_fin.wait(), 1)
                        self.assertFalse(job.done())
                        if role == "client":
                            observation.done.set_result(role)
                        else:
                            observation.done.set_exception(proxy._NymBackendTransportLost())
                        done, _ = await asyncio.wait({job}, timeout=.3)
                        self.assertIn(job, done)
                        await job
                    finally:
                        if observation.done.done():
                            observation.done.exception()
                        await relay.shutdown()
                observation.close.assert_called_once()
                upstream.transport.abort.assert_called_once()
                self.assertEqual(relay.tor_stop_counts()["tor_closed_stream"], int(role == "client"))
                self.assertEqual((relay.total, relay.rejected), (1, 0))


class TorStopCounts(unittest.IsolatedAsyncioTestCase):
    async def test_stop_counts_are_explicit_tor_only_and_attachment_wide(self):
        from guest import broker
        for setting in ("", "true", "1"):
            with self.subTest(setting=setting), \
                    patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS=setting), \
                    patch.object(broker, "uptime", return_value=10), \
                    patch.object(broker.host_link, "required", return_value=False), \
                    patch.object(broker, "log") as log:
                service = broker.Broker("tor", Mock())
                relay = service.relay
                service.stop("cancelled")
                snapshot = log.call_args.kwargs
                for _ in range(25):
                    relay.accept(asyncio.StreamReader(), writer())
                self.assertFalse(relay.tasks)
                self.assertEqual((relay.total, relay.rejected), (0, 25))
                # A fresh attempt shares the attachment and the same relay.
                service.end = asyncio.Event()
                service.stop("control_lost")
                last = log.call_args.kwargs
                self.assertEqual([c.args[0] for c in log.call_args_list], ["stop", "stop"])
                self.assertEqual((snapshot["rejected"], last["rejected"]), (0, 25))
                if setting == "1":
                    self.assertEqual(snapshot["tor_rejected_by"]["not_ready"], 0)
                    self.assertEqual(last["tor_rejected_by"]["not_ready"], 25)
                    self.assertEqual(sum(last["tor_rejected_by"].values()), 25)
                else:
                    self.assertEqual(set(last), {"mode", "reason", "connections", "rejected"})

    async def test_same_rejection_count_different_local_reasons_no_backend_log(self):
        reports = []
        relay = proxy.Relay("tor", lambda: True, lambda: True, observe_tor_rejections=True,
                            connect_failure=reports.append)
        with patch.object(proxy, "backend") as backend:
            for i in range(25):
                rd = asyncio.StreamReader()
                if i < 12:
                    rd.feed_data(b"\x05")
                else:
                    rd.feed_data(request(atyp=1))
                rd.feed_eof()
                await relay.run(rd, writer(), 0)
            backend.assert_not_called()
        self.assertEqual((relay.total, relay.rejected, reports), (0, 25, []))
        counts = relay.tor_stop_counts()["tor_rejected_by"]
        self.assertEqual((counts["client_eof"], counts["local_policy"]), (12, 13))
        self.assertEqual(sum(counts.values()), 25)

    async def test_distinct_rejections_and_terminal_close_do_not_include_peer_data(self):
        relay = proxy.Relay("tor", lambda: True, lambda: True, observe_tor_rejections=True)
        relay.tasks = {object() for _ in range(192)}
        relay.accept(asyncio.StreamReader(), writer())
        relay.tasks.clear()
        for fault in (TimeoutError("private"), OSError("private"), ValueError("private")):
            with patch.object(proxy, "target", side_effect=fault):
                await relay.run(asyncio.StreamReader(), writer(), 0)
        with patch.object(proxy, "backend", side_effect=proxy.SocksFailure(3, "private")) as backend:
            for ended in (False, True):
                rd, client = asyncio.StreamReader(), writer()
                rd.feed_data(request())
                if ended:
                    client.close()
                await relay.run(rd, client, 0)
            self.assertEqual(backend.await_count, 1)
        self.assertEqual((relay.total, relay.rejected), (0, 5))
        self.assertEqual(relay.tor_stop_counts(), {
            "tor_rejected_by": {"not_ready": 0, "capacity": 1, "client_eof": 0,
                                "client_timeout": 1, "client_io": 1, "client_protocol": 1,
                                "local_policy": 0, "connect": 1},
            "tor_closed_connect": 1, "tor_closed_stream": 0})
        with self.assertRaises(ValueError):
            proxy.Relay("nym", lambda: True, lambda: True, observe_tor_rejections=True)


    async def test_rejection_bins_saturate_without_changing_real_total(self):
        class Closing:
            def close(self):
                pass
        relay = proxy.Relay("tor", lambda: False, lambda: True, observe_tor_rejections=True)
        closed = Closing()
        for _ in range(65537):
            relay.accept(None, closed)
        self.assertEqual(relay.rejected, 65537)
        self.assertEqual(relay.tor_stop_counts()["tor_rejected_by"]["not_ready"], 65535)

    async def test_stream_close_is_not_a_rejection_or_connect_error(self):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        client, upstream = writer(), writer()
        accepted = asyncio.Event()
        async def ack():
            if client.write.call_count == 2:
                accepted.set()
        client.drain.side_effect = ack
        relay = proxy.Relay("tor", lambda: True, lambda: True, observe_tor_rejections=True)
        with patch.object(proxy, "backend", return_value=(peer, upstream)):
            relay.accept(rd, client)
            task, = relay.tasks
            await asyncio.wait_for(accepted.wait(), 1)
            client.close()
            await asyncio.wait_for(task, 1)
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        self.assertEqual(relay.tor_stop_counts()["tor_closed_stream"], 1)
        self.assertEqual(sum(relay.tor_stop_counts()["tor_rejected_by"].values()), 0)


class StandardDeadlineControls(unittest.IsolatedAsyncioTestCase):
    async def exchange(self, elapsed, *, delay_in_identity=False):
        rd, peer = asyncio.StreamReader(), asyncio.StreamReader()
        rd.feed_data(request())
        rd.feed_eof()
        peer.feed_eof()
        wr, upstream = writer(), writer()
        loop = asyncio.get_running_loop()
        instant = [loop.time()]
        connected = [False]
        def identity():
            if connected[0] and delay_in_identity:
                instant[0] += elapsed
            return True
        async def complete(*args):
            connected[0] = True
            if not delay_in_identity:
                instant[0] += elapsed
            return peer, upstream
        relay = proxy.Relay("standard", lambda: True, identity)
        with patch.object(loop, "time", side_effect=lambda: instant[0]), \
                patch.object(proxy, "standard", side_effect=complete):
            await relay.run(rd, wr, relay.generation)
        upstream.close.assert_called_once()
        self.assertFalse(relay.tasks)
        return sent(wr), relay

    async def test_late_buffered_connect_never_acknowledges_success(self):
        for overrun in (0, 1):
            with self.subTest(overrun=overrun):
                wire, relay = await self.exchange(proxy.CLIENT_TIMEOUT["standard"] + overrun)
                self.assertEqual(wire, b"\x05\x00" + b"\x05\x01\x00\x01" + bytes(6))
                self.assertEqual((relay.total, relay.rejected), (0, 1))

    async def test_identity_return_cannot_extend_standard_deadline(self):
        wire, relay = await self.exchange(proxy.CLIENT_TIMEOUT["standard"], delay_in_identity=True)
        self.assertEqual(wire, b"\x05\x00" + b"\x05\x01\x00\x01" + bytes(6))
        self.assertEqual((relay.total, relay.rejected), (0, 1))

    async def test_in_budget_standard_success_is_unchanged(self):
        wire, relay = await self.exchange(proxy.CLIENT_TIMEOUT["standard"] - 0.001)
        self.assertEqual(wire, b"\x05\x00" + proxy._OK)
        self.assertEqual((relay.total, relay.rejected), (1, 0))

    async def test_reserved_answers_are_never_dialled_or_resolved_again(self):
        public = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", 443))
        reserved = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.1", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.0.2.1", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("224.0.0.1", 443)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", 443, 0, 0)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::ffff:1.1.1.1", 443, 0, 0)),
        ]
        for answers in ([*reserved, public], [public, *reserved]):
            with self.subTest(public_first=answers[0] is public):
                connection = (asyncio.StreamReader(), writer())
                with patch.object(proxy, "resolve_public", new_callable=AsyncMock, return_value=answers) as lookup, \
                        patch.object(asyncio, "open_connection", new_callable=AsyncMock, return_value=connection) as connect:
                    self.assertIs(await proxy.standard("fixture.invalid", 443), connection)
                lookup.assert_awaited_once_with("fixture.invalid", 443)
                connect.assert_awaited_once_with("1.1.1.1", 443, family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
                connection[1].close.assert_not_called()
        with patch.object(proxy, "resolve_public", new_callable=AsyncMock, return_value=reserved), \
                patch.object(asyncio, "open_connection", new_callable=AsyncMock) as connect:
            with self.assertRaises(proxy.SocksFailure) as caught:
                await proxy.standard("fixture.invalid", 443)
            self.assertEqual((caught.exception.rep, caught.exception.category), (2, "local_policy"))
            connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
