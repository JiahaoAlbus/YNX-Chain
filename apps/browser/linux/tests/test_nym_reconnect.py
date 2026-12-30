"""Stopped Nym workers may never silently reset persistent reply state."""
import json
import time
from pathlib import Path
import socket
import tempfile
import sys
from types import SimpleNamespace as NS
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, route


class ReplyReconnect(IsolatedAsyncioTestCase):
    def test_described_format_has_no_ambient_route_or_network_fallback(self):
        with tempfile.TemporaryDirectory() as name:
            base = Path(name)
            marker = base / "nym-described-binary"
            normal = ("--session-seconds", "3600")
            self.assertEqual(broker.session_options("nym", "nym", base), normal)
            marker.write_bytes(b"bincode\n")
            self.assertEqual(broker.session_options("nym", "nym", base),
                             normal + ("--directory-format", "bincode"))
            self.assertEqual(broker.session_options("uplink", "nym", base), normal)
            for mode in ["tor", "chain"]:
                self.assertNotIn("--directory-format", broker.session_options(mode, "tor", base))
            marker.write_bytes(b"unknown\n")
            with self.assertRaises(RuntimeError):
                broker.session_options("nym", "nym", base)
            marker.unlink()
            marker.symlink_to(base / "missing")
            with self.assertRaises(RuntimeError):
                broker.session_options("nym", "nym", base)

    def setUp(self):
        if not hasattr(time, "CLOCK_BOOTTIME"):
            for module in (route, broker):
                clock = patch.object(module, "uptime", time.monotonic)
                clock.start()
                self.addCleanup(clock.stop)

    def make(self, mode='nym'):
        channel = Mock()
        self.packets = []
        def emit(packet, flags):
            self.packets.append(json.loads(packet))
            return len(packet)
        channel.send.side_effect = emit
        with patch.object(broker.host_link, 'required', return_value=False):
            b = broker.Broker(mode, channel)
        b.nonce = 6
        b.end.set()
        b.runtime_seen = True
        return b

    async def test_clean_wait_required_and_scoped(self):
        for field, value in [('mode', 'standard'), ('mode', 'tor'), ('mode', 'chain'),
                             ('mode', 'uplink'), ('unsafe', True), ('runtime_seen', False)]:
            b = self.make()
            setattr(b, field, value)
            b._offer_fresh_reply(True)
            self.assertIsNone(b.reply_ticket)
        b = self.make()
        b._offer_fresh_reply(False)
        self.assertIsNone(b.reply_ticket)
        b.end.clear()
        b._offer_fresh_reply(True)
        self.assertIsNone(b.reply_ticket)

    async def test_atomic_reconnect_gesture_and_failed_directory(self):
        b = self.make()
        b._offer_fresh_reply(True)
        b.mark('blocked')
        self.assertEqual(self.packets[-1]['new_reply'], 6)
        b.drive = AsyncMock()
        for request in (None, True, 6., 5, 7):
            self.assertFalse(b.begin(request))
        self.assertTrue(b.begin(6))
        self.assertFalse(b.begin(6))
        self.assertTrue(b.reply_isolated)
        self.assertNotIn('new_reply', self.packets[-1])
        await b.worker
        b.end.set()
        b._offer_fresh_reply(False)
        b.mark('blocked')
        self.assertFalse(b.begin(6))
        self.assertFalse(b.begin())
        self.assertTrue(b.begin(7))
        await b.worker

    async def test_initial_and_restarted_child_flags(self):
        for explicit in (False, True):
            b = self.make()
            b.end.clear()
            b.reply_isolated = explicit
            b.watch_host = False
            proc = NS(returncode=1)
            async def spawn(*args, **kw):
                b.end.set()
                b.supervisor_reported.set()
                return proc
            with patch.object(broker, 'uplink', return_value=([1], [], [1])), \
                    patch.object(Path, 'is_file', return_value=True), \
                    patch.object(broker.asyncio, 'create_subprocess_exec', AsyncMock(side_effect=spawn)) as start, \
                    patch.object(b, 'watch', AsyncMock()):
                await b.drive()
            cmd = start.await_args.args
            self.assertIn('--runtime-dir', cmd)
            self.assertEqual(cmd.count('--new-reply-session'), int(explicit))
            self.assertNotIn('--chain-upstream', cmd)

    async def test_close_or_uncertain_cleanup_never_offers(self):
        for code in (0, 1, 2, -9):
            b = self.make()
            b.supervisor = NS(returncode=code)
            b.watch_host = True
            b.host_key = None
            await b.drive()
            self.assertEqual(b.reply_ticket, 6 if code in (0, 1) else None)
            self.assertEqual(b.unsafe, code not in (0, 1))
            self.assertEqual(self.packets[-1].get('new_reply'), b.reply_ticket)

    async def test_button_sends_one_generation_only(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        mode = socket.SOCK_SEQPACKET if sys.platform == 'linux' else socket.SOCK_DGRAM
        a, tx = socket.socketpair(socket.AF_UNIX, mode)
        with a, tx:
            a.setblocking(False)
            tx.setblocking(False)
            c = object.__new__(route.Controller)
            c.mode = 'nym'
            c.channel = a
            c.last = route.uptime()
            c._requested_stop = c._had_loss = c._connected = False
            c.message = {'state':'blocked','new_reply':9}
            for wrong in (8, None, 9., True):
                with self.assertRaises(RuntimeError):
                    c.reconnect(new_reply=wrong)
            with self.assertRaises(BlockingIOError):
                tx.recv(30)
            c.reconnect(new_reply=9)
            self.assertEqual(tx.recv(30), b'new-reply:9')
            with self.assertRaises(RuntimeError):
                c.reconnect(new_reply=9)
            with self.assertRaises(BlockingIOError):
                tx.recv(30)

    async def test_other_modes_cannot_offer_a_reset(self):
        c = object.__new__(route.Controller)
        c.channel = Mock()
        for c.mode in ('tor','chain','standard','uplink','nym'):
            for value in (True, 3.0, 0, -1, '3', 10**13, 6):
                c.message = {'state':'blocked','new_reply':value}
                self.assertEqual(c.new_reply_offer(), 6 if c.mode=='nym' and value==6 else None)
                c.message['reason'] = 'cleanup_unknown'
                self.assertIsNone(c.new_reply_offer())
