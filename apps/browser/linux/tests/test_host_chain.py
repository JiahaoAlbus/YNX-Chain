"""Network state and relay invariants. No live network or signing credentials."""
import array
import asyncio
import json
import os
import signal
from pathlib import Path
import socket
import sys
import time
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, chain, host_link, proxy
from search.engines import Search, ONION
import tor_session as tor


class RelayConnectDiagnosticTests(unittest.TestCase):
    def setUp(self):
        ctx = patch.object(broker, 'uptime', return_value=803.0)
        ctx.start()
        self.addCleanup(ctx.stop)
        self.report = dict(phase="connect_reply", cause="relay_deadline",
                           rep=1, elapsed_ms=65008, budget_ms=65000)

    @patch.object(broker, 'log')
    def test_failure_boundaries_and_bounded_unique_reporting(self, log):
        self.assertIsNone(broker.Broker("standard", Mock()).relay._connect_failure)
        owner = broker.Broker("tor", Mock())
        owner.relay._connect_failure(self.report)
        owner.state = 'ready'
        for invalid in (dict(self.report, phase="example.invalid"), dict(self.report, host="secret"),
                        dict(self.report, cause="a raw message"), None, dict(self.report, budget_ms=125000),
                        dict(self.report, rep=0), dict(self.report, rep=True), dict(self.report, rep=9),
                        dict(self.report, elapsed_ms=-1), dict(self.report, elapsed_ms=600001)):
            owner.relay._connect_failure(invalid)
        log.assert_not_called()
        owner.relay._connect_failure(self.report)
        owner.relay._connect_failure(dict(self.report, elapsed_ms=65222))
        log.assert_called_once_with("relay_connect_failure", mode="tor", **self.report)
        for cause in sorted(proxy.CONNECT_CAUSES):
            owner.relay._connect_failure(dict(self.report, cause=cause))
        self.assertEqual(log.call_count, 6)
        self.assertEqual(owner.state, 'ready')
        self.assertFalse(owner.end.is_set())

    @patch.object(broker, 'log')
    def test_distinct_mode_and_retired_attempt(self, log):
        owner = broker.Broker("nym", Mock())
        owner.state = 'ready'
        owner.connect_failure(self.report)
        log.assert_not_called()
        report = dict(self.report, cause="backend_reply", budget_ms=125000, elapsed_ms=1218)
        owner.connect_failure(report)
        owner.end.set()
        owner.connect_failure(dict(report, cause="backend_io"))
        log.assert_called_once_with("relay_connect_failure", mode="nym", **report)
        self.assertEqual(owner.state, 'ready')


class DirectoryDiagnostics(unittest.TestCase):
    @patch.object(broker, "log")
    def test_only_relative_times_and_finite_retry(self, log):
        record = dict(endpoint="basic", page=0, phase="Body", elapsed_ms=42, status=200,
                      body_bytes=4, failure=None, retry=True)
        broker.directory_progress(record)
        log.assert_called_once_with("directory", **record)
        log.reset_mock()
        broker.directory_progress(dict(record, retry=1))
        broker.directory_progress(dict(record, peer="not-permitted"))
        times = dict(epoch_elapsed_s=12.345, epoch_remaining_s=3587.655,
                     refresh_age_s=6.5, epoch_delta=0)
        for bad in (dict(times, name="not-permitted"), dict(times, epoch_delta=False),
                    dict(times, epoch_elapsed_s=float("nan")), dict(times, epoch_elapsed_s=10**9),
                    dict(times, refresh_age_s="5"), None):
            broker.directory_freshness(bad)
        log.assert_not_called()
        broker.directory_freshness(times)
        log.assert_called_once_with("directory_freshness", **times)


class HostLinkTests(unittest.TestCase):
    def test_normal_sample_pair_then_lost_or_changed_generation(self):
        for invalid in (b'YNX1 5 2 2600 1', b'YNX1 5 1 2600 0', b'YNX1 4 1 2300 1',
                        b'YNX1 5 1 6500 1', b'YNX1 8 1 2600 1', b'YNX1 5 1 -1 1',
                        b'YNX1 5 1 2600 1\nunexpected', b'YNX1 5 1 2600 1\x00', b''):
            with self.subTest(invalid=invalid):
                link = host_link.LinkState()
                self.assertIsNone(link.ingest(b'YNX1 1 1 1000 1', 100.0))
                self.assertIsNone(link.ingest(b'YNX1 2 1 1400 1', 100.0))
                token = link.ingest(b'YNX1 3 1 1800 1', 100.4)
                self.assertRegex(token, r'^[0-9a-f]{32}$')
                self.assertEqual(token, link.ingest(b'YNX1 4 1 2200 1', 100.8))
                self.assertIsNone(link.ingest(invalid, 101.2))
                self.assertIsNone(link.key)

    def test_guest_stall_invalidates_even_if_host_still_online(self):
        l = host_link.LinkState()
        l.ingest(b'YNX1 1 2 100 1', 1.0)
        first = l.ingest(b'YNX1 2 2 500 1', 1.4)
        self.assertIsNotNone(first)
        self.assertIsNone(l.ingest(b'YNX1 3 2 900 1', 5.2))
        after = l.ingest(b'YNX1 4 2 1300 1', 5.6)
        self.assertIsNotNone(after)
        self.assertNotEqual(after, first)

    def test_heartbeat_only_from_current_nonwritable_record(self):
        with TemporaryDirectory() as d:
            state = Path(d) / 'state'
            token = '1'*32
            host_link.publish(state, token, 603.2)
            self.assertEqual(host_link.snapshot(state, 603.3), token.encode())
            for ts in (500, 605.2, 606):
                self.assertIsNone(host_link.snapshot(state, ts))
            state.chmod(0o666)
            self.assertIsNone(host_link.snapshot(state, 603.5))
            host_link.publish(state, token, 604.2)
            another = state.with_suffix('.test')
            os.link(state, another)
            self.assertIsNone(host_link.snapshot(state, 605))
            another.unlink()
            another.symlink_to(state)
            self.assertIsNone(host_link.snapshot(another, 605))
            host_link.publish(state, None, 0)
            self.assertFalse(state.exists())

    def test_distinct_preferences_and_onion(self):
        with TemporaryDirectory() as d:
            engines = {k: Search(k, Path(d)) for k in ('tor','nym','standard','chain')}
            service = engines['chain']
            self.assertEqual(urlsplit(service.resolve('web 测试')[1]).hostname, ONION)
            self.assertEqual(service.resolve('https://' + ONION)[0], 'url')
            service.set_default("google")
            self.assertEqual(Search("chain", Path(d)).default(), "google")
            self.assertEqual([engines[k].default() for k in ('tor','nym','standard')],
                             ['onion-lite', 'ddg-lite', 'bing'])
            self.assertFalse(engines['nym'].allows("https://" + ONION))


class ChainTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = 8023.0
        for m in (chain, broker):
            ctx = patch.object(m, 'uptime', side_effect=lambda: self.clock)
            ctx.start()
            self.addCleanup(ctx.stop)
        self.control = Mock()
        self.control.send.side_effect = lambda msg, flags: len(msg)
        self.owner = broker.Broker("chain", self.control)
        self.owner.watch_host = False
        self.owner.state = "ready"
        self.owner.last_transport = self.clock
        self.link = self.owner.coupling = chain.Coupling(self.owner)
        self.link.last = self.clock
        self.link.monitor = Mock()
        self.link.monitor.done.return_value = False

    def frame(self, state="ready", **kwargs):
        return json.dumps({"mode": "uplink", "stamp": self.clock, "state": state, **kwargs})

    async def test_loss_revokes_active_and_future_channels(self):
        self.assertFalse(self.owner.ready())
        self.link.ingest(self.frame())
        self.assertTrue(self.owner.ready())
        self.clock += 0.2
        self.link.ingest(self.frame('stopping', reason='gateway_connection_closed'))
        self.assertFalse(self.owner.ready())
        self.assertTrue(self.owner.end.is_set())
        self.assertEqual(self.owner.reason, 'gateway_connection_closed')
        self.link.ingest(self.frame())
        self.assertFalse(self.owner.ready())
        self.assertEqual(self.owner.relay.generation, 1)

    async def test_no_parent_handoff_between_restarts(self):
        self.link.ingest(self.frame())
        self.assertTrue(self.owner.ready())
        for frame in [self.frame('starting'), self.frame(mode='nym'), self.frame(stamp=1),
                      self.frame(stamp=True), self.frame(stamp=float('nan'))]:
            with self.assertRaises(ValueError):
                self.link.ingest(frame)
        self.clock += chain.STALE + .01
        self.assertFalse(self.owner.ready())
        with self.assertRaises(ValueError):
            self.link.ingest(self.frame())

    async def test_ready_requires_same_host_generation(self):
        self.link.ingest(self.frame())
        self.owner.watch_host = True
        self.owner.host_key = b'first'
        with patch.object(host_link, 'snapshot_status',
                          side_effect=[(b'first', None), (b'changed', None), (b'first', None)]) as reads, \
                patch.object(broker, 'log'):
            self.assertTrue(self.owner.ready())
            self.clock += 0.3
            self.assertFalse(self.owner.ready())
            self.assertTrue(self.owner.end.is_set())
            self.assertEqual(self.owner.host_detail, 'host_state_changed')
            self.assertEqual(self.owner.relay.generation, 1)
            self.clock += 0.3
            self.assertFalse(self.owner.ready())
            self.assertEqual(reads.call_count, 2)

    async def test_uplink_rejects_other_origins_before_backend(self):
        relay = proxy.Relay("uplink", lambda: True, lambda: True, ("front.invalid", 443))
        with patch.object(proxy, 'backend', new_callable=AsyncMock) as backend, \
                patch.object(proxy, 'standard', new_callable=AsyncMock) as direct:
            for name, port in (('wrong.invalid', 443), ('front.invalid',80), (ONION,443)):
                reader = asyncio.StreamReader()
                reader.feed_data(b'\x05\x01\x00\x05\x01\x00\x03' + bytes([len(name)]) +
                                 name.encode('ascii') + port.to_bytes(2,'big'))
                writer = Mock()
                writer.drain = AsyncMock()
                await relay.run(reader, writer, relay.generation)
                writer.close.assert_called_once()
            backend.assert_not_called()
            direct.assert_not_called()
            self.assertEqual(relay.rejected, 3)


@unittest.skipUnless(sys.platform == "linux" and Path("/proc/self/fd").is_dir(),
                     "requires Linux procfs and SCM_RIGHTS")
class ChainListenerOwnershipTests(unittest.IsolatedAsyncioTestCase):
    """Real kernel FD ownership; no Tor, Nym, service, or public endpoint.

    The receiver is forked before Coupling creates its TCP listener, so it
    cannot inherit the socket being tested. Only activation and the already
    established isolated namespace premise are substituted. check_parent's
    UID, namespace, inode, and pinned parent-FD checks run unmodified.
    """

    @staticmethod
    def receiver(server, control):
        listener = channel = accepted = None
        received = array.array("i")
        try:
            server.settimeout(3)
            channel, _ = server.accept()
            channel.settimeout(3)
            message, ancillary, flags, _ = channel.recvmsg(
                80, socket.CMSG_SPACE(4 * received.itemsize), socket.MSG_CMSG_CLOEXEC)
            for level, kind, data in ancillary:
                if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                    received.frombytes(data[:len(data) - len(data) % received.itemsize])
            if (message != b"attach:uplink" or len(received) != 1
                    or flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC)):
                raise AssertionError("invalid real handoff")
            listener = socket.socket(fileno=received.pop())
            listener.settimeout(3)
            inode = os.fstat(listener.fileno()).st_ino
            boundary = tor.ChainBoundary(os.getppid())

            def checked(wanted):
                try:
                    boundary.check_parent(wanted)
                    return True
                except tor.Blocked as exc:
                    if str(exc) != "chain_upstream":
                        raise
                    return False

            def report(value):
                control.send(json.dumps(value).encode("ascii"))

            report({"parent_confirmed": checked(inode),
                    "receiver_fd_matches": os.readlink(
                        f"/proc/self/fd/{listener.fileno()}") == f"socket:[{inode}]",
                    "listening": bool(listener.getsockopt(
                        socket.SOL_SOCKET, socket.SO_ACCEPTCONN)),
                    "inode": inode})
            while True:
                command = json.loads(control.recv(1024))
                if command["op"] == "finish":
                    break
                if command["op"] == "check":
                    report({"accepted": checked(command.get("inode", inode))})
                elif command["op"] == "accept":
                    if accepted is not None:
                        accepted.close()
                    accepted, _ = listener.accept()
                    accepted.settimeout(3)
                    report({"accepted": True})
                elif command["op"] == "exchange":
                    data = accepted.recv(32)
                    if data != b"local-fixture":
                        raise AssertionError("unexpected local fixture bytes")
                    accepted.sendall(b"local-reply")
                    report({"exchanged": True})
                elif command["op"] == "revoked":
                    report({"channel_closed": channel.recv(1) == b"",
                            "parent_confirmed": checked(inode)})
                else:
                    raise AssertionError("unknown fixture command")
            return 0
        except BaseException as exc:
            # Never report arbitrary exception text or a process's data.
            try:
                control.send(json.dumps({"fixture_error": type(exc).__name__}).encode("ascii"))
            except OSError:
                pass
            return 1
        finally:
            for fd in received:
                os.close(fd)
            for endpoint in (accepted, listener, channel, server, control):
                if endpoint is not None:
                    endpoint.close()

    async def asyncSetUp(self):
        self.folder = TemporaryDirectory(prefix="ynx-chain-fd-")
        self.addCleanup(self.folder.cleanup)
        path = str(Path(self.folder.name) / "activation")
        server = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(server.close)
        server.bind(path)
        os.chmod(path, 0o600)
        server.listen(1)
        self.control, child_control = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.addCleanup(self.control.close)
        self.control.settimeout(4)
        self.child = os.fork()
        if self.child == 0:
            self.control.close()
            code = self.receiver(server, child_control)
            os._exit(code)
        child_control.close()
        server.close()
        self.addAsyncCleanup(self.finish_receiver)
        self.link = chain.Coupling(Mock(end=asyncio.Event()))
        self.addAsyncCleanup(self.link.close)
        # No activation daemon or namespace modification. The actual UNIX
        # endpoint, transferred TCP FD, and all /proc observations stay real.
        with patch.object(chain, "CHANNEL", path), \
                patch.object(chain, "ENTRY", ("127.0.0.1", 0)), \
                patch.object(chain.socket, "if_nameindex", return_value=[(1, "lo")]), \
                patch.object(chain, "peer", return_value=(1, 0, 0)):
            self.link.attach()
        self.initial = self.receive()

    def receive(self):
        value = json.loads(self.control.recv(1024))
        self.assertNotIn("fixture_error", value, value)
        return value

    def request(self, op, **fields):
        self.control.send(json.dumps({"op": op, **fields}).encode("ascii"))
        return self.receive()

    async def finish_receiver(self):
        try:
            self.control.send(b'{"op":"finish"}')
        except OSError:
            pass
        end = time.monotonic() + 4
        while time.monotonic() < end:
            pid, status = os.waitpid(self.child, os.WNOHANG)
            if pid:
                self.assertTrue(os.WIFEXITED(status), "fixture receiver did not exit normally")
                self.assertEqual(os.WEXITSTATUS(status), 0)
                return
            await asyncio.sleep(0.01)
        os.kill(self.child, signal.SIGKILL)
        os.waitpid(self.child, 0)
        self.fail("local fixture receiver did not finish within its bound")

    def connect_fixture(self):
        endpoint = self.link.listener.getsockname()
        client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.addCleanup(client.close)
        client.settimeout(3)
        client.connect(endpoint)
        self.assertEqual(self.request("accept"), {"accepted": True})
        return client

    def exchange_fixture(self, client):
        client.sendall(b"local-fixture")
        self.assertEqual(self.request("exchange"), {"exchanged": True})
        self.assertEqual(client.recv(32), b"local-reply")

    async def test_parent_keeps_transferred_listener_until_revoke_without_shutdown(self):
        self.assertTrue(self.initial["receiver_fd_matches"])
        self.assertTrue(self.initial["listening"])
        self.assertTrue(self.initial["parent_confirmed"],
                        "SCM_RIGHTS receiver must still find the original parent FD")
        self.assertIsNotNone(self.link.listener)
        parent_fd = self.link.listener.fileno()
        inode = self.initial["inode"]
        self.assertEqual(os.fstat(parent_fd).st_ino, inode)
        self.assertEqual(os.readlink(f"/proc/self/fd/{parent_fd}"), f"socket:[{inode}]")
        self.assertEqual(self.request("check"), {"accepted": True})
        endpoint = self.link.listener.getsockname()
        client = self.connect_fixture()
        self.exchange_fixture(client)

        self.link.revoke()
        self.assertIsNone(self.link.listener)
        with self.assertRaises(OSError):
            os.fstat(parent_fd)
        self.assertEqual(self.request("revoked"),
                         {"channel_closed": True, "parent_confirmed": False})
        self.exchange_fixture(client)
        # The fixture deliberately retains its copy to test close-vs-shutdown
        # semantics. Production revokes the uplink on channel EOF instead.
        next_client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.addCleanup(next_client.close)
        next_client.settimeout(3)
        next_client.connect(endpoint)
        self.assertEqual(self.request("accept"), {"accepted": True})
        self.exchange_fixture(next_client)

    async def test_pinned_parent_descriptor_rejects_replacement_generation(self):
        self.assertTrue(self.initial["parent_confirmed"])
        self.assertIsNotNone(self.link.listener)
        old_inode = self.initial["inode"]
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as replacement:
            replacement.bind(("127.0.0.1", 0))
            replacement.listen(1)
            new_inode = os.fstat(replacement.fileno()).st_ino
            self.assertNotEqual(new_inode, old_inode)
            self.assertEqual(self.request("check", inode=new_inode), {"accepted": False})
            # Keep the descriptor number but change its kernel socket. The
            # receiver still has the old socket: neither identity may pass.
            os.dup2(replacement.fileno(), self.link.listener.fileno())
            self.assertEqual(self.request("check"), {"accepted": False})
            self.assertEqual(self.request("check", inode=new_inode), {"accepted": False})


if __name__ == '__main__':
    unittest.main()
