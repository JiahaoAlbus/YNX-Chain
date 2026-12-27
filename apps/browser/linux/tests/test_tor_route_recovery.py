"""Offline controller checks. No service, live namespace, or endpoint access."""
from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import time
import unittest
from unittest.mock import ANY, Mock, patch


spec = importlib.util.spec_from_file_location("tor_cases", Path(__file__).with_name("test_tor_session.py"))
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
tor = cases.tor
UID = 1245
PARENT = 1020
PROXY = b"250-Socks5Proxy=127.0.0.1:19052\r\n"
OFF = PROXY + b"250-UseBridges=0\r\n250 DisableNetwork=1\r\n"
ON = PROXY + b"250-UseBridges=1\r\n250 DisableNetwork=0\r\n"
GETCONF = b"GETCONF Socks5Proxy UseBridges DisableNetwork\r\n"
OK = b"250 OK\r\n"
OWNER = (OK, b"250-process/pid=1024\r\n" + OK, OK)


def selected():
    sample = cases.public_sample(cases.MEEK)
    with patch.object(tor, "PUBLIC_BRIDGES_SHA256", hashlib.sha256(sample).hexdigest()):
        return tor.parse_selection(sample, public=True, method="meek_lite")


def listener(port=19052, inode=777, uid=UID, address="0100007F"):
    return f" 1: {address}:{port:04X} 00000000:0000 0A 0:0 0:0 0 {uid} 0 {inode}\n"


class ChainSelectionTests(unittest.TestCase):
    def test_only_explicit_combination_uses_a_fixed_upstream(self):
        tor_dir, chain_dir = Path("/run/ynx-tor/s-fresh"), tor.CHAIN_ROOT / "s-fresh"
        with patch.object(tor.os.path, "realpath", side_effect=str):
            plain = tor.torrc(tor_dir)
            routed = tor.torrc(chain_dir, via_nym=True)
            for path, via in ((tor_dir, True), (chain_dir, False)):
                with self.assertRaisesRegex(tor.Blocked, "^chain_runtime$"):
                    tor.torrc(path, via_nym=via)
        self.assertNotIn("Socks5Proxy", plain)
        self.assertEqual(routed.replace(str(tor.CHAIN_ROOT), "/run/ynx-tor"),
                         plain.replace("DisableNetwork 1\n", "DisableNetwork 1\nSocks5Proxy 127.0.0.1:19052\n"))
        self.assertNotIn("Bridge", routed)

    def test_only_public_pinned_front_is_an_upstream_destination(self):
        choice = selected()
        with patch.object(tor, "read_bridge_settings", return_value=choice) as read:
            self.assertEqual(tor.chain_target(), ("host.invalid", 443))
            read.assert_called_once_with(chain_only=True)
        self.assertNotIn("host.invalid", repr(choice))
        self.assertNotIn("site.invalid", repr(choice))
        for item in (None, tor.BridgeSelection("webtunnel", b"private"),
                     tor.BridgeSelection("obfs4", b"private"), tor.BridgeSelection("meek_lite", b"manual")):
            with patch.object(tor, "read_bridge_settings", return_value=item), \
                 self.assertRaisesRegex(tor.Blocked, "^chain_bridge_required$"):
                tor.chain_target()
        with self.assertRaisesRegex(tor.Blocked, "^bridge_public_digest$"):
            tor.parse_selection(cases.public_sample(cases.MEEK), public=True, method="meek_lite")

    def test_no_private_bridge_bytes_read_for_chain(self):
        folder = Mock(st_uid=0, st_mode=0o040755, st_ctime_ns=2)
        for https, mode in ((True, 0o640), (False, 0o644)):
            file = Mock(st_mode=0o100000 | mode, st_uid=0, st_gid=os.getegid() if https else 0, st_nlink=1)
            names = [10, 11] + ([FileNotFoundError(), 12] if https else [12, FileNotFoundError()])
            with patch.object(tor.os, "open", side_effect=names), patch.object(tor.os, "close"), \
                 patch.object(tor.os, "fstat", side_effect=lambda n: file if n == 12 else folder), \
                 patch.object(tor.os, "read") as read, self.assertRaisesRegex(tor.Blocked, "chain_bridge_required"):
                tor.chain_target()
            read.assert_not_called()


class ChainControlTests(unittest.TestCase):
    def test_proxy_readback_before_atomic_enable_and_afterwards(self):
        wire = cases.MemoryControl(*OWNER, OFF[:19], OFF[19:], OK, ON)
        check = Mock()
        bridge = selected().options
        tor.Control(wire).authorize(cases.PID, cases.COOKIE, time.monotonic()+3, check, bridge, via_nym=True)
        check.assert_called_once()
        self.assertEqual(wire.requests[2:], [b"TAKEOWNERSHIP\r\n", GETCONF,
                                             b"SETCONF " + bridge + b" DisableNetwork=0\r\n", GETCONF])
        self.assertTrue(all(b"Bridge=" not in q for q in wire.requests if q.startswith(b"GETCONF")))

    def test_missing_or_wrong_preflight_never_enables_network(self):
        for reply in (ON, OFF.replace(b"19052", b"19053"), OFF + OK, b"552 unavailable\r\n", b""):
            wire = cases.MemoryControl(*OWNER, reply)
            with self.assertRaises(tor.Blocked):
                tor.Control(wire).authorize(cases.PID, cases.COOKIE, time.monotonic()+3,
                                            lambda: None, selected().options, via_nym=True)
            self.assertEqual(wire.requests[-1], GETCONF)
            self.assertFalse(any(q.startswith(b"SETCONF") for q in wire.requests))

    def test_rejected_enable_drift_and_timeout_do_not_retry_or_downgrade(self):
        for replies, reason in (((b"552 rejected\r\n",), "bridge_rejected"),
                                ((OK, ON.replace(b"UseBridges=1", b"UseBridges=0")), "chain_config"),
                                ((OK, TimeoutError()), "control_enable_timeout")):
            wire = cases.MemoryControl(*OWNER, OFF, *replies)
            with self.assertRaisesRegex(tor.Blocked, f"^{reason}$"):
                tor.Control(wire).authorize(cases.PID, cases.COOKIE, time.monotonic()+3,
                                            lambda: None, selected().options, via_nym=True)
            self.assertEqual(len([cmd for cmd in wire.requests if cmd.startswith(b"SETCONF")]), 1)


class ChainIsolationTests(unittest.TestCase):
    def test_require_locked_dedicated_account_and_no_remaining_capabilities(self):
        passwd = f"ynx-net-chain:x:{UID}:{UID}::/nonexistent:/usr/sbin/nologin\n"
        status = "NoNewPrivs: 1\nCapEff: 0\nCapPrm: 0\nCapAmb: 0\nCapBnd: 0\nCapInh: 0\n"
        with ExitStack() as stack:
            stack.enter_context(patch.object(tor, "private_tmpfs", return_value=True))
            stack.enter_context(patch.object(tor.os, "getsid", return_value=os.getpid()))
            for name in ("getuid", "geteuid", "getgid", "getegid"):
                stack.enter_context(patch.object(tor.os, name, return_value=UID))
            with patch.object(Path, "read_text", side_effect=[passwd, status]):
                tor.check_chain_service(tor.CHAIN_ROOT, 12)
            for users, flags in ((passwd + passwd, status), (passwd.replace("chain", "tor"), status),
                                 (passwd, status.replace("CapBnd: 0", "CapBnd: 1")),
                                 (passwd, status.replace("NoNewPrivs: 1", "NoNewPrivs: 0"))):
                with patch.object(Path, "read_text", side_effect=[users, flags]), self.assertRaises(tor.Blocked):
                    tor.check_chain_service(tor.CHAIN_ROOT, 12)

    def test_unique_loopback_only_gateway_and_one_transport(self):
        live = [listener(), listener(19051, 888), listener(42980, 999)]
        self.assertEqual(tor.chain_sockets(live, UID, before_launch=False), (777, 999))
        self.assertEqual(tor.chain_sockets(live[:1], UID, before_launch=True), (777, None))
        for rows in ([], [listener(uid=UID+1)], [listener(address="00000000")], [listener(inode=0)],
                     [listener(), listener(inode=778)], live+[listener(53)], live+[listener(39000)],
                     live+[" 1: 0100007F:AAAA 010200C0:0035 01 0:0 0:0 0 1245 0 555"],
                     live+[" 1: 0100007F:AAAA 0100007F:0035 01 0:0 0:0 0 1245 0 555"]):
            with self.assertRaises(tor.Blocked):
                tor.chain_sockets(rows, UID, before_launch=False)
        with self.assertRaises(tor.Blocked):
            tor.chain_sockets(live, UID, before_launch=True)

    def test_parent_must_hold_exact_generation_and_fd(self):
        gate = tor.ChainBoundary(PARENT)
        with patch.object(Path, "stat", return_value=Mock(st_uid=os.geteuid())), \
             patch.object(tor.os.path, "samefile", return_value=True), \
             patch.object(Path, "iterdir", return_value=[Path("8")]), \
             patch.object(tor.os, "readlink", return_value="socket:[777]") as read:
            gate.check_parent(777)
            with self.assertRaisesRegex(tor.Blocked, "chain_upstream"):
                gate.check_parent(778)
            read.return_value = "socket:[778]"
            with self.assertRaisesRegex(tor.Blocked, "chain_upstream"):
                gate.check_parent(777)
            read.side_effect = PermissionError()
            with self.assertRaisesRegex(tor.Blocked, "chain_upstream"):
                tor.ChainBoundary(PARENT).check_parent(777)

    def test_namespace_changes_resolvers_and_transport_replacements_block(self):
        gate = tor.ChainBoundary(PARENT)
        table = {name: b"sl local_address\n" for name in ("udp", "udp6", "tcp6")}
        def populate(path, *_args, **_kw):
            if path.name == "tcp":
                return io.StringIO(table["tcp"])
            return io.BytesIO(table[path.name])
        with patch.object(tor.os, "getppid", return_value=PARENT), \
             patch.object(tor.os, "geteuid", return_value=UID), \
             patch.object(tor.os, "access", return_value=False) as access, \
             patch.object(tor.socket, "if_nameindex", return_value=[(1, "lo")]) as interfaces, \
             patch.object(gate, "check_parent") as check, patch.object(Path, "open", populate):
            table["tcp"] = listener()
            gate.check(before_launch=True)
            check.assert_called_once_with(777)
            table["tcp"] += listener(19051, 888)
            with self.assertRaisesRegex(tor.Blocked, "chain_transport"):
                gate.check(ready=True)
            table["tcp"] += listener(42980, 999)
            gate.check(ready=True)
            for kind in ("udp", "udp6", "tcp6"):
                table[kind] += b"unexpected\n"
                with self.assertRaisesRegex(tor.Blocked, "chain_isolation"):
                    gate.check(ready=True)
                table[kind] = b"sl local_address\n"
            access.side_effect = lambda p, _mode: p.endswith("io.systemd.Resolve")
            with self.assertRaisesRegex(tor.Blocked, "chain_isolation"):
                gate.check(ready=True)
            access.side_effect = None
            interfaces.return_value = [(1, "lo"), (2, "eth0")]
            with self.assertRaisesRegex(tor.Blocked, "chain_isolation"):
                gate.check(ready=True)
            interfaces.return_value = [(1, "lo")]
            table["tcp"] = table["tcp"].replace("999", "1000")
            with self.assertRaisesRegex(tor.Blocked, "chain_transport"):
                gate.check(ready=True)


class ChainLifecycleTests(unittest.TestCase):
    def fixture(self):
        s, child, launch, listener_check, control, _, untouched = cases.LifecycleTests.fixture(self)
        stack = ExitStack()
        self.addCleanup(stack.close)
        s.via_nym = True
        s.notify = tor.Session.notify.__get__(s)
        stack.enter_context(patch.object(tor, "CHAIN_ROOT", s.root))
        stack.enter_context(patch.object(tor, "check_chain_service"))
        select = stack.enter_context(patch.object(tor, "read_bridge_settings", return_value=selected()))
        verify = stack.enter_context(patch.object(tor, "prepare_transport"))
        stack.enter_context(patch.object(tor, "transports_reaped", return_value=True))
        guard = stack.enter_context(patch.object(tor, "ChainBoundary")).return_value
        events = []
        def write(fd, raw):
            if fd != 1:
                raise AssertionError("unexpected write")
            events.append(json.loads(raw))
            return len(raw)
        stack.enter_context(patch.object(tor.os, "write", side_effect=write))
        return s, launch, listener_check, control, events, select, verify, guard, untouched

    def test_absent_or_other_bridge_has_no_launch_and_no_fallback(self):
        for choice in (None, tor.BridgeSelection("webtunnel", b"other"), tor.BridgeSelection("obfs4", b"other")):
            s, launch, _, _, events, select, verify, _, untouched = self.fixture()
            select.return_value = choice
            self.assertEqual(s.supervise(), 1)
            select.assert_called_once_with(chain_only=True)
            launch.assert_not_called()
            verify.assert_not_called()
            self.assertEqual(events, [dict(state="blocked", viaNym=True, pid=None, progress=0,
                                           reason="chain_bridge_required")])
            self.assertEqual(untouched.read_text(), "retain")

    def test_cancel_or_lost_upstream_before_launch(self):
        for cancel in (False, True):
            s, launch, _, _, events, _, _, guard, _ = self.fixture()
            if cancel:
                guard.check.side_effect = lambda **_: s.cancelled.set()
            else:
                guard.check.side_effect = tor.Blocked("chain_upstream")
            self.assertEqual(s.supervise(), 0 if cancel else 1)
            launch.assert_not_called()
            self.assertEqual(events[-1]["reason"], "cancelled" if cancel else "chain_upstream")

    def test_every_confirmed_lease_requires_a_new_chain_readback_and_live_parent(self):
        for failure in ("chain_config", "chain_upstream"):
            s, launch, sockets, control, events, select, verify, guard, untouched = self.fixture()
            sockets.side_effect = [None, 321, 321, 321]
            ticks = iter((1.0, 3.1, 5.3))
            clock = [0.0]
            def observe(*_, active):
                self.assertTrue(active)
                clock[0] = next(ticks)
                if clock[0] > 5 and failure == "chain_config":
                    raise tor.Blocked("chain_config")
            def watch(**kwargs):
                if clock[0] > 5:
                    self.assertTrue(kwargs["ready"])
                    raise tor.Blocked("chain_upstream")
            control.check_chain_config.side_effect = observe
            guard.check.side_effect = watch
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                self.assertEqual(s.supervise(), 1)
            self.assertEqual([e["state"] for e in events], ["starting", "ready", "heartbeat", "blocked"])
            self.assertTrue(all(e["viaNym"] is True for e in events))
            self.assertEqual(events[-1]["reason"], failure)
            self.assertNotIn("host.invalid", repr(events))
            self.assertEqual(control.check_chain_config.call_count, 3)
            launch.assert_called_once_with(s.directory, seeded=False, via_nym=True)
            verify.assert_called_once_with("meek_lite", check=ANY)
            self.assertTrue(callable(verify.call_args.kwargs["check"]))
            select.assert_called_once_with(chain_only=True)
            self.assertFalse(s.directory.exists())
            self.assertEqual(untouched.read_text(), "retain")

    def test_final_chain_proof_cannot_outlive_bootstrap_or_make_cancelled_poll_publishable(self):
        for cancelling in (False, True):
            s, launch, sockets, control, events, _, _, guard, _ = self.fixture()
            clock = [0.0]
            sockets.side_effect = [None, 321]
            control.command.side_effect = [cases.observation(), tor.Blocked("control_closed")]
            def watch(**options):
                if options.get("ready"):
                    if cancelling:
                        s.cancelled.set()
                    else:
                        clock[0] = float(s.timeout)
            guard.check.side_effect = watch
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                self.assertEqual(s.supervise(), 0 if cancelling else 1)
            self.assertEqual([event["state"] for event in events],
                             ["starting", "stopped" if cancelling else "blocked"])
            self.assertEqual(events[-1]["reason"], "cancelled" if cancelling else "bridge_bootstrap_timeout")
            self.assertFalse(s.bootstrap.ready)
            self.assertEqual(control.command.call_count, 1)
            launch.assert_called_once()


if __name__ == "__main__":
    unittest.main()
