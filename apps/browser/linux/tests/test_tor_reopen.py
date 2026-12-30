"""Offline checks for explicit Tor reopen. Never start a broker or a backend."""
import asyncio
import errno
import json
import os
from pathlib import Path
import socket
import ssl
import stat
import sys
import tempfile
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, MagicMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, host_link, proxy, route


class ReopenListener(TestCase):
    def setUp(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        self.ctl = object.__new__(route.Controller)
        self.ctl.mode, self.ctl.channel, self.ctl.window = "tor", None, None
        self.ctl._connected = self.ctl._requested_stop = False
        self.ctl._had_loss = True
        self.ctl.message = {"state": "blocked", "reason": "control_lost"}
        self.ctl._poll = Mock()
        self.control = Mock()
        self.control.sendmsg.side_effect = lambda body, flags: len(body[0])
        self.listener = MagicMock()
        self.listener.__enter__.return_value = self.listener
        self.listener.fileno.return_value = 12
        self.enterContext(patch.object(route, "uptime", return_value=28.5))
        self.enterContext(patch.object(route.os, "lstat", return_value=Mock(
            st_uid=os.getuid(), st_mode=stat.S_IFSOCK | 0o600)))
        self.peer = self.enterContext(patch.object(route, "peer", return_value=(1, 0, 0)))
        self.new_socket = self.enterContext(patch.object(
            route.socket, "socket", side_effect=[self.control, self.listener]))

    def test_busy_listener_never_queues_an_empty_activation(self):
        self.listener.bind.side_effect = OSError(errno.EADDRINUSE, "occupied")
        self.ctl.reconnect()
        self.listener.bind.assert_called_once_with(route.BIND)
        self.control.connect.assert_not_called()
        self.control.sendmsg.assert_not_called()
        self.control.close.assert_called_once()
        self.assertEqual(self.ctl.message, {"state": "blocked", "reason": "listener_busy"})
        self.assertFalse(self.ctl.ready())
        self.assertTrue(self.ctl.can_retry())
        self.assertIn("重新连接", self.ctl.status())

    def test_rejected_peer_never_receives_an_open_listener(self):
        self.peer.return_value = (2, 0, 0)
        self.ctl.reconnect()
        self.listener.listen.assert_not_called()
        self.control.sendmsg.assert_not_called()
        self.assertFalse(self.ctl.ready())
        self.assertIsNone(self.ctl.channel)
        self.control.close.assert_called_once()

    def test_short_attach_cannot_be_treated_as_pending_success(self):
        self.control.sendmsg.side_effect = None
        self.control.sendmsg.return_value = 1
        self.ctl.reconnect()
        self.assertIsNone(self.ctl.channel)
        self.assertEqual(self.ctl.message["state"], "blocked")
        self.assertFalse(self.ctl.ready())
        self.control.close.assert_called_once()

    def test_explicit_reopen_attaches_exact_private_socket_without_navigation(self):
        steps = []
        self.listener.bind.side_effect = lambda endpoint: steps.append(("reserve", endpoint))
        self.control.connect.side_effect = lambda path: steps.append(("connect", path))
        self.listener.listen.side_effect = lambda backlog: steps.append(("listen", backlog))
        self.ctl.reconnect()
        self.assertEqual(steps, [("reserve", route.BIND), ("connect", "/run/ynx-net-tor.sock"),
                                 ("listen", 64)])
        self.peer.assert_called_once_with(self.control)
        self.control.sendmsg.assert_called_once()
        body, rights = self.control.sendmsg.call_args.args
        self.assertEqual(body, [b"attach:tor"])
        self.assertEqual(len(rights), 1)
        self.assertEqual(rights[0][:2], (socket.SOL_SOCKET, socket.SCM_RIGHTS))
        self.assertEqual(list(rights[0][2]), [12])
        self.assertIs(self.ctl.channel, self.control)
        self.assertFalse(self.ctl.ready())
        self.assertTrue(self.ctl.is_connecting())
        self.ctl.reconnect()
        self.control.send.assert_not_called()
        self.assertEqual(self.new_socket.call_count, 2)

    def test_uncertain_cleanup_cannot_reopen_or_activate(self):
        self.ctl.message["reason"] = "cleanup_unknown"
        with self.assertRaises(RuntimeError):
            self.ctl.reconnect()
        self.assertFalse(self.ctl.can_retry())
        self.new_socket.assert_not_called()


class TerminalTorPacket(TestCase):
    """A last denial explains a closed connection. It never keeps one open."""
    def setUp(self):
        self.enterContext(patch.object(route, "uptime", return_value=10.))

    def close_with(self, packet, end=b"", *, mode="tor", condition=3, last=9.):
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.window, ctl.channel = mode, Mock(), Mock()
        ctl._connected, ctl._requested_stop, ctl._had_loss = True, False, False
        ctl.message, ctl.last = dict(mode=mode, state="ready", stamp=last), last
        ctl._control_watch, ctl.state_changed = None, None
        ctl._loop = Mock(IO_IN=1, IO_HUP=2, IO_ERR=4, IO_NVAL=8)
        channel = ctl.channel
        channel.recv.side_effect = [json.dumps(packet).encode(), end]
        if condition == 2:
            # GLib saw the final denial in a separate readability callback.
            self.assertTrue(ctl._control_ready(None, 1, channel))
            self.assertFalse(ctl._connected)
        if condition:
            self.assertFalse(ctl._control_ready(None, condition, channel))
        else:
            ctl._poll()
        self.assertIsNone(ctl.channel)
        channel.close.assert_called_once()
        channel.send.assert_not_called()
        self.assertFalse(ctl.ready())
        self.assertEqual(ctl.message["state"], "blocked")
        return ctl

    def test_final_host_reason_survives_eof_or_hup_with_no_lease_or_payload(self):
        packet = dict(mode="tor", state="blocked", reason="host_link_lost", stamp=9.5,
                      host_detail="host_generation_changed", debug="secret", accepted=2, new_reply=4)
        for end, condition in ((b"", 0), (b"", 3), (BlockingIOError(), 3), (BlockingIOError(), 2)):
            with self.subTest(end=end, condition=condition):
                ctl = self.close_with(packet, end, condition=condition)
                self.assertEqual(ctl.message, dict(state="blocked", reason="host_link_lost",
                                                   host_detail="host_generation_changed"))
                self.assertEqual(ctl.status(), route.HOST_DETAIL["host_generation_changed"])
                self.assertTrue(ctl.can_retry())

    def test_verified_final_proof_and_directory_failure_keep_only_known_stages(self):
        steps = ["headers_empty_eof", "headers_partial_eof"]
        for reason, extra, expected in (
                ("proof", dict(tor_proof_stages=steps), "两次 HTTPS 验证"),
                ("bridge_bootstrap_timeout", dict(phase="descriptors"), "获取中继信息"),
                ("control_startup_timeout", {}, "本机 Tor 启动超时")):
            with self.subTest(reason=reason):
                ctl = self.close_with(dict(mode="tor", state="blocked", stamp=9.5, reason=reason, **extra))
                self.assertEqual(ctl.message, dict(state="blocked", reason=reason, **extra))
                self.assertIn(expected, ctl.status())

    def test_no_ready_unknown_cross_mode_or_invalid_terminal_data_is_recovered(self):
        base = dict(mode="tor", state="blocked", reason="proof", stamp=9.5)
        for changed in (dict(state="ready"), dict(mode="standard"), dict(reason="sensitive"),
                        dict(reason="gateway_tls_or_wss_failed"), dict(reason="listener_bind_failed"),
                        dict(stamp=8.5),
                        dict(stamp=12.), dict(stamp=float("nan")), dict(stamp=True)):
            with self.subTest(changed=changed):
                ctl = self.close_with(dict(base, **changed))
                self.assertIn(ctl.message["reason"], ("control_lost", "expired"))
        for mode in ("standard", "nym", "chain"):
            ctl = self.close_with(dict(base, mode=mode), mode=mode)
            self.assertEqual(ctl.message, dict(state="blocked", reason="control_lost"))
        ctl = self.close_with(dict(base, tor_proof_stages=["sensitive", "body"]))
        self.assertNotIn("sensitive", repr(ctl.message))
        ctl = self.close_with(dict(base, reason="cleanup_unknown"))
        self.assertFalse(ctl.can_retry())
        with self.assertRaises(RuntimeError):
            ctl.reconnect()
        ctl = self.close_with(dict(base, state="ready"), BlockingIOError())
        self.assertEqual(ctl.message, dict(state="blocked", reason="control_lost"))

    def test_stale_frames_read_errors_and_kernel_errors_never_restore_the_last_reason(self):
        packet = dict(mode="tor", state="blocked", reason="proof", stamp=9.5)
        for options in (dict(condition=7), dict(condition=11), dict(end=b"{"),
                        dict(end=ConnectionResetError()), dict(last=5.)):
            with self.subTest(options=options):
                final = dict(packet, stamp=5.5) if "last" in options else packet
                ctl = self.close_with(final, **options)
                self.assertIn(ctl.message["reason"], ("control_lost", "expired"))


class TorHttpsHandoff(IsolatedAsyncioTestCase):
    """Offline scheduling and status only. No listener or route is started."""
    def setUp(self):
        self.enterContext(patch.object(broker, "uptime", return_value=10.0))
        self.enterContext(patch.object(host_link, "required", return_value=False))
        self.log = self.enterContext(patch.object(broker, "log"))
        channel = Mock()
        channel.send.side_effect = lambda data, _flags: len(data)
        self.owner = broker.Broker("tor", channel)
        self.owner.identity = Mock(return_value=True)
        self.owner.last_transport, self.owner.state = 10.0, "checking"

    async def test_failed_first_wakes_only_the_fixed_alternate(self):
        calls = []

        async def verify(mode, host, uri, current, phase):
            self.assertTrue(current())
            self.assertFalse(self.owner.ready())
            calls.append((mode, host, uri))
            if len(calls) == 1:
                await asyncio.sleep(0)  # let the alternate enter its delay
                phase("headers")
                raise OSError("offline")

        with patch.object(broker, "verify_https", verify):
            await asyncio.wait_for(self.owner.check(), 1)
        self.assertEqual(calls, [("tor", "www.iana.org", "/domains/reserved"),
                                 ("tor", "example.com", "/")])
        self.assertTrue(self.owner.ready())
        self.assertEqual(self.owner.relay.total, 0)

    async def test_pending_first_still_staggers_and_loser_is_cancelled(self):
        timer = asyncio.timeout
        limits, closed = [], []

        def deadline(seconds):
            limits.append(seconds)
            return timer(0 if seconds == 12 else seconds)

        async def verify(_mode, _host, uri, _current, _phase):
            if uri != "/":
                try:
                    await asyncio.Future()
                finally:
                    closed.append(uri)

        with patch.object(broker, "verify_https", verify), patch.object(asyncio, "timeout", deadline):
            await asyncio.wait_for(self.owner.check(), 1)
        self.assertEqual(limits, [105, 12, 105])
        self.assertEqual(closed, ["/domains/reserved"])
        self.assertTrue(self.owner.ready())

    async def test_revoked_during_failure_cannot_launch_alternate(self):
        async def verify(*_args):
            self.owner.stop("host_link_lost")
            raise OSError("offline")

        with patch.object(broker, "verify_https", side_effect=verify) as calls:
            await asyncio.wait_for(self.owner.check(), 1)
        calls.assert_awaited_once()
        self.assertEqual(self.owner.reason, "host_link_lost")
        self.assertFalse(self.owner.ready())

    async def test_expired_ownership_cannot_handoff_or_admit(self):
        async def verify(*_args):
            self.owner.identity.return_value = False
            raise OSError("offline")

        with patch.object(broker, "verify_https", side_effect=verify) as calls:
            await asyncio.wait_for(self.owner.check(), 1)
        calls.assert_awaited_once()
        self.assertFalse(self.owner.ready())
        self.assertIsNone(self.owner.tor_proof_stages)

    async def test_two_failures_show_only_fixed_stages_in_order(self):
        async def verify(_mode, _host, uri, _current, phase):
            phase("tls" if uri != "/" else "body")
            raise OSError("not-for-output")

        with patch.object(broker, "verify_https", side_effect=verify) as calls:
            await asyncio.wait_for(self.owner.check(), 1)
        self.assertEqual(calls.await_count, 2)
        self.assertEqual(self.owner.reason, "proof")
        self.assertFalse(self.owner.ready())
        self.owner.mark("blocked", reason="proof")
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl._connected = "tor", False
        ctl.message = json.loads(self.owner.channel.send.call_args.args[0])
        self.assertEqual(ctl.message["tor_proof_stages"], ["tls", "body"])
        self.assertIn("首站 · TLS 握手", ctl.connection_stage())
        self.assertIn("备用站 · 核对正文", ctl.connection_stage())
        self.assertNotIn("not-for-output", str(self.log.call_args_list) + str(ctl.message))
        for wrong in (["tls", []], ["body"], ["not-for-output", "body"], "tls"):
            ctl.message["tor_proof_stages"] = wrong
            self.assertEqual(ctl.connection_stage(), "阶段 · HTTPS 连通性验证\n原因码 · proof")

    async def test_header_eofs_remain_closed_and_offer_only_explicit_reconnect(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        # Real StreamReader boundaries over local bytes. The TLS transport is
        # a double. Neither a marker nor a partial status line may admit Tor.
        streams = []
        fragments = iter((b"", b"HTTP/1.1 200 OK\r\nX-Note: private-header Example Domain"))

        ctl = object.__new__(route.Controller)
        ctl.mode, ctl._connected, ctl._requested_stop = "tor", False, False
        ctl._poll, ctl.channel = Mock(), Mock()
        ctl.channel.send.side_effect = len

        async def offline(_mode, host, _port, _current):
            if streams:  # The first EOF alone cannot offer a second run.
                self.owner.emit()
                ctl.message = json.loads(self.owner.channel.send.call_args.args[0])
                self.assertTrue(ctl.is_connecting())
                self.assertFalse(ctl.can_retry())
                self.assertNotIn("tor_proof_stages", ctl.message)
                ctl.reconnect()
                ctl.channel.send.assert_not_called()
            reader = asyncio.StreamReader()
            reader.feed_data(next(fragments))
            reader.feed_eof()
            writer = Mock(start_tls=AsyncMock(), drain=AsyncMock())
            streams.append((host, writer))
            return reader, writer

        with patch.object(proxy, "backend", offline):
            await asyncio.wait_for(self.owner.check(), 1)
        self.assertEqual(self.owner.first_stop, "proof")
        self.assertFalse(self.owner.ready())
        self.assertEqual(self.owner.relay.total, 0)
        self.assertEqual(len(streams), 2)
        for host, writer in streams:
            writer.start_tls.assert_awaited_once()
            args = writer.start_tls.await_args
            self.assertEqual(args.kwargs, {"server_hostname": host, "ssl_handshake_timeout": 75})
            self.assertTrue(args.args[0].check_hostname)
            self.assertEqual(args.args[0].verify_mode, ssl.CERT_REQUIRED)
            writer.write.assert_called_once()
            writer.close.assert_called_once()
        errors = [c.kwargs for c in self.log.call_args_list if c.args == ("https_error",)]
        self.assertEqual([(e["phase"], e["category"], e.get("header_eof")) for e in errors],
                         [("headers", "IncompleteReadError", "empty"),
                          ("headers", "IncompleteReadError", "partial")])
        self.owner.mark("blocked", reason="proof")
        ctl.message = json.loads(self.owner.channel.send.call_args.args[0])
        self.assertNotIn("private-header", str(self.log.call_args_list) + str(ctl.message))
        self.assertIn("首站 · 尚未收到响应头", ctl.connection_stage())
        self.assertIn("备用站 · 响应头未收齐", ctl.connection_stage())
        self.assertIn("重新连接", ctl.status())
        self.assertTrue(ctl.can_retry())
        ctl.message["state"] = "stopping"
        self.assertNotIn("重新连接", ctl.status())
        self.assertFalse(ctl.can_retry())
        ctl.message.update(state="blocked", reason="cleanup_unknown")
        self.assertFalse(ctl.can_retry())
        with self.assertRaises(RuntimeError):
            ctl.reconnect()
        ctl.channel.send.assert_not_called()
        ctl.message["reason"] = "proof"
        with patch.object(route, "uptime", return_value=12.0):
            ctl.reconnect()
        ctl.channel.send.assert_called_once_with(b"connect")
        self.assertEqual(ctl.message, {"state": "starting"})

    async def test_split_terminator_and_invalid_body_do_not_report_header_eof(self):
        async def offline(*_args):
            reader = asyncio.StreamReader()
            reader.feed_data(b"HTTP/1.1 200 OK\r\n\r")
            loop = asyncio.get_running_loop()
            loop.call_soon(reader.feed_data, b"\nwrong body")
            loop.call_soon(reader.feed_eof)
            return reader, Mock(start_tls=AsyncMock(), drain=AsyncMock())

        with patch.object(proxy, "backend", offline):
            await asyncio.wait_for(self.owner.check(), 1)
        self.assertFalse(self.owner.ready())
        self.assertEqual(self.owner.tor_proof_stages, ["body", "body"])
        self.assertNotIn("header_eof", str(self.log.call_args_list))


class InterruptedBootstrap(IsolatedAsyncioTestCase):
    async def test_clean_reopen_requires_gesture_new_host_key_new_owner_and_new_proof(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        # Exercise the real activation commands, broker driver and controller
        # with a local message pair. The child, its /proc data and HTTPS
        # exchange are offline inputs, never product readiness evidence.
        kind = socket.SOCK_SEQPACKET if sys.platform == "linux" else socket.SOCK_DGRAM
        client, server = socket.socketpair(socket.AF_UNIX, kind)
        for channel in (client, server):
            self.addCleanup(channel.close)
            channel.setblocking(False)
        clock = [100.0]
        for module in (broker, route):
            self.enterContext(patch.object(module, "uptime", lambda: clock[0]))
        self.enterContext(patch.object(broker, "log"))
        self.enterContext(patch.object(host_link, "required", return_value=True))
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "state"
        read = host_link.snapshot_status
        note = host_link.revocation_note
        self.enterContext(patch.object(host_link, "snapshot_status", lambda: read(path, clock[0])))
        self.enterContext(patch.object(host_link, "revocation_note", lambda: note(path)))
        host = host_link.LinkState()

        def sample(seq, stamp):
            key = host.ingest(f"YNX1 {seq} 1 {stamp} 1".encode(), clock[0])
            host_link.publish(path, key, clock[0], host.reason)
            return key

        self.assertIsNone(sample(1, 1000))
        clock[0] += 0.4
        old_key = sample(2, 1400)
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.channel, ctl.last = "tor", client, clock[0]
        ctl._connected = ctl._requested_stop = ctl._had_loss = False
        ctl.message = {"state": "starting"}
        owner = broker.Broker("tor", server)
        processes, proofs = [], []
        pending, release = asyncio.Event(), asyncio.Event()

        async def spawn(*_args, **_kwargs):
            proc = Mock(pid=310 + 10 * len(processes), returncode=None)
            proc.stdout = asyncio.StreamReader()
            proc.wait = AsyncMock(return_value=0)
            proc.terminate.side_effect = lambda: setattr(proc, "returncode", 0)
            processes.append(proc)
            for packet in (dict(state="starting", directorySeeded=True),
                           dict(state="ready", pid=proc.pid + 1, host="127.0.0.1",
                                port=19051, onion=True, remoteDNS=True)):
                proc.stdout.feed_data(json.dumps(packet).encode() + b"\n")
            return proc

        async def verify(mode, _host, _uri, current, _phase):
            proofs.append((mode, owner.child, current()))
            pending.set()
            await release.wait()

        def birth(pid):
            proc = processes[-1]
            if proc.returncode is not None or pid != proc.pid + 1:
                raise FileNotFoundError
            return str(pid * 100)

        self.enterContext(patch.object(broker, "uplink", return_value=([1], [], [1])))
        self.enterContext(patch.object(broker.asyncio, "create_subprocess_exec", side_effect=spawn))
        self.enterContext(patch.object(broker, "verify_https", side_effect=verify))
        self.enterContext(patch.object(broker, "process_start", side_effect=birth))
        self.enterContext(patch.object(broker, "process_parent", side_effect=lambda pid: pid - 1))
        self.enterContext(patch.object(broker.os, "getpgid", side_effect=lambda pid: pid - 1))
        self.enterContext(patch.object(broker, "socket_owner", side_effect=lambda _: processes[-1].pid * 2))
        fake_path = self.enterContext(patch.object(broker, "Path"))
        fake_path.return_value.__truediv__.return_value.stat.return_value.st_uid = os.geteuid()
        commands = asyncio.create_task(owner.commands())
        try:
            self.assertTrue(owner.begin())
            await asyncio.wait_for(pending.wait(), 2)
            self.assertFalse(ctl.ready())
            release.set()
            await owner.proof
            self.assertTrue(ctl.ready())
            self.assertTrue(owner.ready())
            self.assertEqual(owner.host_key, old_key.encode())

            clock[0] += 2.4
            self.assertIsNone(sample(3, 1800))
            self.assertFalse(owner.ready())
            await owner.worker
            self.assertFalse(ctl.ready())
            self.assertTrue(ctl.can_retry())
            self.assertEqual(ctl.message.get("host_detail"), "host_guest_gap")
            self.assertFalse(owner.unsafe)
            self.assertEqual(processes[0].returncode, 0)
            self.assertIsNone(sample(4, 2200))
            clock[0] += 0.4
            new_key = sample(5, 2600)
            self.assertNotEqual(old_key, new_key)
            self.assertFalse(owner.ready())
            self.assertFalse(ctl.ready())
            self.assertEqual(len(processes), 1)

            pending.clear()
            release.clear()
            ctl.reconnect()
            await asyncio.wait_for(pending.wait(), 2)
            self.assertEqual(owner.host_key, new_key.encode())
            self.assertEqual(owner.state, "checking")
            self.assertFalse(ctl.ready())
            self.assertFalse(owner.ready())
            release.set()
            await owner.proof
            self.assertTrue(owner.ready())
            self.assertTrue(ctl.ready())
            self.assertEqual(proofs, [("tor", 311, True), ("tor", 321, True)])
            self.assertEqual(owner.relay.total, 0)
            self.assertFalse(owner.accept_heartbeat({"pid": 311, "progress": 100}))
            self.assertFalse(owner.ready())
            await owner.worker
            self.assertFalse(ctl.ready())
            self.assertEqual(len(processes), 2)
        finally:
            commands.cancel()
            await asyncio.gather(commands, return_exceptions=True)
            owner.stop("cancelled")
            if owner.worker:
                await owner.worker


if __name__ == "__main__":
    import unittest
    unittest.main()
