"""Standard relay diagnostics at the real SOCKS boundary, without DNS or sockets."""
import asyncio
import errno
import ipaddress
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import proxy
from search.engines import ONION


def request(name="sample.invalid", *, numeric=False):
    if numeric:
        ip = ipaddress.ip_address(name)
        target = (b"\x01" if ip.version == 4 else b"\x04") + ip.packed
    else:
        target = b"\x03" + bytes([len(name)]) + name.encode("ascii")
    return b"\x05\x01\x00\x05\x01\x00" + target + b"\x01\xbb"


def answer(address):
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    return family, socket.SOCK_STREAM, 6, "", (address, 443)


def reply(rep):
    return bytes([5, rep, 0, 1]) + bytes(6)


class StandardResolution(unittest.IsolatedAsyncioTestCase):
    async def exchange(self, *, packet=None, answers=(), lookup_error=None, dial_errors=None,
                       mode="standard", observer="normal", failure=None, revoked=False):
        reader = asyncio.StreamReader()
        reader.feed_data(packet or request())
        reader.feed_eof()
        events, qa, private = [], [], []
        writer = Mock()
        writer.drain = AsyncMock()
        # A request-side EOF is a half-close. The reply path remains open
        # until the relay closes it, as with an asyncio StreamWriter.
        closed = asyncio.Event()
        writer.is_closing.side_effect = closed.is_set
        writer.wait_closed = AsyncMock(side_effect=closed.wait)
        writer.close.side_effect = closed.set
        writer.write.side_effect = events.append

        def observe(cause, rep):
            events.append((cause, rep))
            if observer == "raise":
                raise RuntimeError("observer failure")
            if observer == "stop":
                relay.stop()

        relay = proxy.Relay(mode, lambda: True, lambda: True,
                            ("sample.invalid", 443) if mode == "uplink" else None,
                            qa_failure=lambda *event: qa.append(event),
                            connect_failure=private.append,
                            standard_failure=None if observer == "none" else observe)
        dns = AsyncMock(return_value=answers, side_effect=lookup_error)
        connect = AsyncMock(side_effect=dial_errors or AssertionError("unexpected connect"))
        backend = AsyncMock(side_effect=proxy.SocksFailure(2, "backend_reply"))
        with patch.object(asyncio.get_running_loop(), "getaddrinfo", dns), \
                patch.object(asyncio, "open_connection", connect), patch.object(proxy, "backend", backend):
            if failure is None:
                await relay.run(reader, writer, relay.generation - int(revoked))
            else:
                with patch.object(proxy, "standard", side_effect=failure):
                    await relay.run(reader, writer, relay.generation)
        writer.close.assert_called_once()
        if mode == "standard":
            backend.assert_not_called()
            self.assertEqual(private, [])
        if mode == 'nym' and not revoked:
            backend.assert_awaited_once()
            self.assertTrue(closed.is_set())
        self.assertNotIn("sample.invalid", repr((events, qa, private)))
        self.assertNotIn("sensitive", repr((events, qa, private)))
        return events, qa, dns, connect, relay

    async def rejection(self, cause, rep, **kwargs):
        events, qa, dns, connect, relay = await self.exchange(**kwargs)
        self.assertEqual(events, [b"\x05\x00", (cause, rep), reply(rep)])
        self.assertEqual(proxy.STANDARD_FAILURE_REPS[cause], rep)
        self.assertEqual((relay.total, relay.rejected), (0, 1))
        return qa, dns, connect

    async def test_only_nonpublic_results_have_a_specific_observation_before_rep_02(self):
        cases = (
            ("dns_benchmark", ["198.18.0.1"]),
            ("dns_benchmark", ["198.19.255.254", "198.18.0.1"]),
            ("dns_benchmark", ["198.18.0.0", "198.19.255.255", "198.18.0.0"]),
            ("dns_nonpublic", ["10.0.0.1", "127.0.0.1", "::1", "224.0.0.1", "fd00::1"]),
            ("dns_nonpublic", ["198.18.0.1", "10.0.0.1"]),
            ("dns_nonpublic", ["fd00::1", "198.19.0.1"]),
            ("dns_nonpublic", ["198.18.0.1", "::ffff:198.18.0.1"]),
        )
        for index, (cause, addresses) in enumerate(cases):
            with self.subTest(case=index):
                qa, dns, connect = await self.rejection(cause, 2, answers=list(map(answer, addresses)))
                dns.assert_awaited_once_with("sample.invalid", 443, type=socket.SOCK_STREAM)
                connect.assert_not_called()
                self.assertEqual(qa, [("connect", "local_policy", 2)])

    async def test_nonpublic_numeric_and_domain_literals_never_use_system_resolution(self):
        for address in ("198.18.0.1", "192.168.0.1", "127.0.0.1", "::1", "fd00::1"):
            for numeric in (True, False):
                qa, dns, connect = await self.rejection("literal_nonpublic", 2,
                                                        packet=request(address, numeric=numeric))
                self.assertEqual(qa, [("client", "local_policy", 2)])
                dns.assert_not_called()
                connect.assert_not_called()

    async def test_empty_failed_and_inconclusive_resolution_keep_original_wire_results(self):
        cases = ((None, "dns_empty", 2, "local_policy"),
                 (socket.gaierror(socket.EAI_NONAME, "sensitive"), "dns_failed", 1, "dns_failed"),
                 (OSError("sensitive"), "dns_failed", 1, "destination_connect"),
                 (TimeoutError("sensitive"), "deadline", 1, "deadline"))
        for error, cause, rep, legacy in cases:
            qa, dns, connect = await self.rejection(cause, rep, lookup_error=error)
            self.assertEqual(qa, [("connect", legacy, rep)])
            self.assertEqual(dns.await_count, 1)
            connect.assert_not_called()
        # An unusual OS resolver refusal is not a destination refusal.
        events, _, _, connect, _ = await self.exchange(
            lookup_error=OSError(errno.ECONNREFUSED, "sensitive"))
        self.assertEqual(events, [b"\x05\x00", reply(5)])
        connect.assert_not_called()

    async def test_public_mapped_policy_rejection_does_not_blame_private_dns(self):
        for addresses in (["::ffff:1.1.1.1"], ["::ffff:1.1.1.1", "198.18.0.1"],
                          ["198.18.0.1", "::ffff:1.1.1.1"]):
            events, qa, _, connect, _ = await self.exchange(answers=list(map(answer, addresses)))
            self.assertEqual(events, [b"\x05\x00", reply(2)])
            self.assertEqual(qa, [("connect", "local_policy", 2)])
            connect.assert_not_called()

    async def test_public_attempt_determines_refusal_even_in_mixed_resolution(self):
        for code, cause, rep in ((errno.ECONNREFUSED, "connection_refused", 5),
                                 (errno.ENETUNREACH, "network_unreachable", 3),
                                 (errno.EHOSTUNREACH, "host_unreachable", 4),
                                 (errno.ETIMEDOUT, "deadline", 1),
                                 (errno.ECONNRESET, "connect_failed", 1)):
            qa, dns, connect = await self.rejection(cause, rep,
                answers=[answer("198.18.0.1"), answer("1.1.1.1"), answer("1.1.1.1")],
                dial_errors=OSError(code, "sensitive"))
            self.assertEqual(dns.await_count, 1)
            connect.assert_awaited_once_with("1.1.1.1", 443, family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
            self.assertEqual(qa[0][2], rep)

    async def test_mixed_public_failures_have_no_single_peer_or_timeout_cause(self):
        for first, second in ((errno.EHOSTUNREACH, errno.ECONNREFUSED), (errno.ETIMEDOUT, errno.ECONNRESET)):
            _, _, connect = await self.rejection("connect_failed", 1,
                answers=[answer("1.1.1.1"), answer("8.8.8.8")],
                dial_errors=[OSError(first, "sensitive"), OSError(second, "sensitive")])
            self.assertEqual(connect.await_count, 2)

    async def test_success_never_reports_the_excluded_candidates(self):
        response = asyncio.StreamReader()
        response.feed_eof()
        upstream = Mock()
        events, qa, _, connect, relay = await self.exchange(
            answers=[answer("198.19.0.1"), answer("1.1.1.1")], dial_errors=[(response, upstream)])
        self.assertEqual(events, [b"\x05\x00", proxy._OK])
        self.assertEqual(qa, [])
        self.assertEqual((relay.total, relay.rejected), (1, 0))
        self.assertEqual(connect.await_count, 1)

    async def test_observer_absence_exception_or_revocation_cannot_grant_access(self):
        await self.rejection("dns_empty", 2, observer="raise")
        self.assertEqual((await self.exchange(observer="none"))[0], [b"\x05\x00", reply(2)])
        self.assertEqual((await self.exchange(observer="stop"))[0], [b"\x05\x00", ("dns_empty", 2)])
        events, _, dns, _, _ = await self.exchange(packet=request("127.0.0.1"), revoked=True)
        self.assertEqual(events, [b"\x05\x00"])
        dns.assert_not_called()
        with self.assertRaises(ValueError):
            proxy.Relay("standard", lambda: True, lambda: True, standard_failure=True)

    async def test_only_fixed_cause_and_matching_rep_can_cross_the_observer_boundary(self):
        for cause in ("sensitive", "dns_nonpublic", "dns_benchmark", None, b"dns_failed", ["dns_failed"]):
            events, _, _, _, _ = await self.exchange(
                failure=proxy.SocksFailure(1, "connect_failed", standard_cause=cause))
            self.assertEqual(events, [b"\x05\x00", reply(1)])
        await self.rejection("deadline", 1, failure=TimeoutError("sensitive"))

    async def test_other_policies_and_privacy_backends_remain_separate(self):
        for mode in ("standard", "tor", "nym", "chain", "uplink"):
            packet = request(ONION) if mode == "standard" else request()
            events, _, dns, connect, _ = await self.exchange(packet=packet, mode=mode)
            self.assertEqual(events, [b"\x05\x00", reply(2)])
            dns.assert_not_called()
            connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
