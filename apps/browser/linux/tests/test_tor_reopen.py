"""Offline checks for explicit Tor reopen. Never start a broker or a backend."""
import asyncio
import errno
import json
import os
from pathlib import Path
import socket
import stat
import sys
import tempfile
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, MagicMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, host_link, route


class ReopenListener(TestCase):
    def setUp(self):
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


class InterruptedBootstrap(IsolatedAsyncioTestCase):
    async def test_clean_reopen_requires_gesture_new_host_key_new_owner_and_new_proof(self):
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
