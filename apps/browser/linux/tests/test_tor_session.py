"""Offline checks only. No Tor, network, system services, or user profiles."""
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import ssl
import stat
import struct
import subprocess
import tempfile
import time
import unittest
from unittest.mock import Mock, patch


def load_session():
    path = Path(__file__).resolve().parents[1] / "tor_session.py"
    spec = importlib.util.spec_from_file_location("tor_session", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tor = load_session()
PID = 1024
COOKIE = bytes(range(32))
# Synthetic structure only. These are example.com addresses, not Tor relays.
V4 = "obfs4 93.184.216.34:443 " + "a" * 40 + " cert=" + "A" * 70 + " iat-mode=0"
V6 = V4.replace("93.184.216.34", "[2606:2800:220:1:248:1893:25c8:1946]")


def private(*lines):
    return json.dumps({"schema": "ynx-private-tor-bridges-v1", "obfs4": list(lines)}).encode()


# Reserved addresses and .invalid hostnames for parser tests only.
WEB = "webtunnel [2001:db8::1]:443 " + "b" * 40 + " url=https://site.invalid/only-for-tests ver=0.0.1"
MEEK = "meek_lite 192.0.2.1:443 url=https://site.invalid front=host.invalid utls=HelloRandomizedALPN"


def private_web(*lines):
    return json.dumps({"schema": "ynx-private-tor-webtunnel-v1", "webtunnel": list(lines)}).encode()


def public_sample(*lines):
    return json.dumps({"bridges": {"meek": list(lines), "snowflake": ["not-selected"], "obfs4": [V4]},
                       "pluggableTransports": {"meek": "an-untrusted-command"}}).encode()


def observation(progress=100, tag="done", circuit="1", endpoint='"127.0.0.1:19051"'):
    return {
        "process/pid": str(PID),
        "net/listeners/socks": endpoint,
        "status/bootstrap-phase": f'NOTICE BOOTSTRAP PROGRESS={progress} TAG={tag} SUMMARY="sample"',
        "status/circuit-established": circuit,
    }


class MemoryControl:
    def __init__(self, *replies):
        self.replies = iter(replies)
        self.requests = []

    def settimeout(self, remaining):
        if not 0 < remaining <= 10:
            raise AssertionError("unbounded timeout")

    def sendall(self, command):
        self.requests.append(command)

    def recv(self, _):
        reply = next(self.replies, b"")
        if isinstance(reply, Exception):
            raise reply
        return reply


class ConfigTests(unittest.TestCase):
    def test_one_private_client_no_ambient_route(self):
        root = Path("/run/ynx-tor/s-example")
        lines = tor.torrc(root).splitlines()
        self.assertEqual([line for line in lines if line.startswith("SocksPort ")],
                         ["SocksPort 127.0.0.1:19051 IsolateSOCKSAuth"])
        self.assertTrue({"SafeSocks 1", "DisableNetwork 1", "ClientOnly 1", "CookieAuthentication 1",
                         "DNSPort 0", "TransPort 0", "RunAsDaemon 0", "SocksPolicy reject *",
                         f"DataDirectory {root}/data", f"CacheDirectory {root}/cache",
                         f"ControlSocket {root}/control", f"CookieAuthFile {root}/cookie"} <= set(lines))
        for option in ("ControlPort ", "UseBridges ", "Bridge ", "ExitRelay ", "NoOnionTraffic", "%include"):
            self.assertNotIn(option, "\n".join(lines))

    def test_runtime_path_rejects_unrepresentable_and_unsafe_values(self):
        for directory in ("relative", "/run/one\ntwo", "/run/ynx test", "/run/../tmp/test", "/run/" + "x" * 101):
            with self.subTest(directory=directory), self.assertRaisesRegex(tor.Blocked, "runtime_path"):
                tor.torrc(Path(directory))

    def test_launcher_writes_only_new_owned_files_and_uses_pinned_argv(self):
        with tempfile.TemporaryDirectory() as path, \
             patch.object(tor.subprocess, "Popen") as popen, patch.object(tor, "torrc", return_value="synthetic\n"):
            root = Path(path)
            real_stat = os.stat
            binary = Mock(st_mode=stat.S_IFREG | 0o755, st_uid=0)
            def stat_file(name, *args, **kwargs):
                return binary if name == "/usr/bin/tor" else real_stat(name, *args, **kwargs)
            with patch.object(tor.os, "stat", side_effect=stat_file):
                tor.launch(root)
            args, kwargs = popen.call_args
            self.assertEqual(args[0], ["/usr/bin/tor", "--defaults-torrc", str(root / "defaults"),
                                      "-f", str(root / "torrc"), "--__OwningControllerProcess", str(os.getpid())])
            self.assertEqual((root / "defaults").read_bytes(), b"")
            self.assertEqual((root / "torrc").read_text(), "synthetic\n")
            self.assertEqual(kwargs["env"], {"PATH": "/usr/bin:/bin", "HOME": str(root), "LC_ALL": "C"})
            self.assertEqual(kwargs["umask"], 0o077)
            self.assertNotIn("shell", kwargs)

    def test_cookie_rejects_wrong_mode_length_and_link(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            cookie = root / "cookie"
            cookie.write_bytes(COOKIE)
            cookie.chmod(0o600)
            self.assertEqual(tor.read_cookie(cookie), COOKIE)
            cookie.chmod(0o640)
            with self.assertRaises(tor.Blocked):
                tor.read_cookie(cookie)
            cookie.chmod(0o600)
            cookie.write_bytes(COOKIE + b"0")
            with self.assertRaises(tor.Blocked):
                tor.read_cookie(cookie)
            link = root / "link"
            link.symlink_to(cookie)
            with self.assertRaises(OSError):
                tor.read_cookie(link)

    def test_runtime_lock_is_per_directory_and_never_replaces_another_owner(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path).resolve()
            if os.geteuid() == 0:
                with self.assertRaisesRegex(tor.Blocked, "wrong_user"):
                    tor.lock_runtime(root)
                return
            root.chmod(0o750)
            with self.assertRaisesRegex(tor.Blocked, "runtime_owner"):
                tor.lock_runtime(root)
            root.chmod(0o700)
            fd = tor.lock_runtime(root)
            try:
                with self.assertRaisesRegex(tor.Blocked, "session_in_use"):
                    tor.lock_runtime(root)
            finally:
                os.close(fd)


class BridgeTests(unittest.TestCase):
    def test_private_bridge_input_is_canonical_and_keeps_the_explicit_route(self):
        settings = tor.bridge_settings(private("  bRiDgE  " + V4, V6), public=False)
        self.assertEqual(settings, (
            'UseBridges=1 ClientTransportPlugin="obfs4 exec /usr/bin/obfs4proxy" '
            f'Bridge="{V4}" Bridge="{V6}"').encode())
        self.assertEqual(tor.bridge_line(V4.replace(" a", " $a", 1)), V4)
        self.assertNotIn("Bridge", tor.torrc(Path("/run/ynx-tor/session")))

    def test_untrusted_public_copy_and_noncanonical_private_input_fail_closed(self):
        for blob in (b"", private(), private(*([V4] * 33)), b"\xff", b"null", b"{}",
                     b" " * 65537, private(V4)[:-1] + b',"obfs4":[]}',
                     private(V4)[:-1] + b',"proxy":"other"}', private(V4).replace(b"v1", b"v2")):
            with self.assertRaisesRegex(tor.Blocked, "bridge_config"):
                tor.bridge_settings(blob, public=False)
        with self.assertRaisesRegex(tor.Blocked, "bridge_public_digest"):
            tor.bridge_settings(private(V4), public=True)

    def test_public_metadata_only_uses_pinned_obfs4_entries(self):
        sample = json.dumps({"bridges": {"obfs4": [V4], "other": ["not-selected"]},
                             "pluggableTransports": {"obfs4": "untrusted-command"}}).encode()
        with patch.object(tor, "PUBLIC_BRIDGES_SHA256", tor.hashlib.sha256(sample).hexdigest()):
            self.assertEqual(tor.bridge_settings(sample, public=True),
                             tor.bridge_settings(private(V4), public=False))
            with self.assertRaisesRegex(tor.Blocked, "bridge_public_digest"):
                tor.bridge_settings(sample + b"\n", public=True)

    def test_invalid_bridge_never_drops_to_a_partial_or_injected_configuration(self):
        invalid = ["Bridge Bridge " + V4, V4 + "\nDisableNetwork 0", V4 + "\t",
                   V4 + '"', V4 + " other=1", " " * 4096 + V4, V4.replace("obfs4", "other"),
                   V4.replace("a" * 40, "a" * 39), V4.replace("A" * 70, "A" * 69 + "B"),
                   V4.replace("cert=", "cert=" + '"'), V4.replace(":443", ":65536"),
                   V4.replace("iat-mode=0", "iat-mode=3"), None, 12]
        for address in ("invalid.example", "127.0.0.1", "192.168.0.1", "[::1]",
                        "[ff00::1]", "[fe80::1%2]", "[::ffff:127.0.0.1]"):
            invalid.append(V4.replace("93.184.216.34", address))
        for line in invalid:
            with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
                tor.bridge_settings(private(V4, line), public=False)

    def read_input(self, blob, mode=0o640, uid=0, gid=None, links=1, unsafe_parent=False, drift=False, https=False):
        folder = Mock(st_uid=0, st_mode=stat.S_IFDIR | (0o777 if unsafe_parent else 0o755), st_ctime_ns=2)
        file = Mock(st_mode=stat.S_IFREG | mode, st_uid=uid, st_nlink=links,
                    st_gid=os.getegid() if gid is None else gid, st_size=len(blob), st_ctime_ns=1)
        fds = [12, 13] + ([FileNotFoundError(), 14] if https else [14, FileNotFoundError()])
        with patch.object(tor.os, "open", side_effect=fds) as opened, \
             patch.object(tor.os, "fstat", side_effect=[folder] * 4 + [file, Mock(st_ctime_ns=2 if drift else 1)]), \
             patch.object(tor.os, "read", return_value=blob), patch.object(tor.os, "close") as close:
            result = tor.read_bridge_settings()
            self.assertEqual([c.args[0] for c in opened.call_args_list],
                             ["/etc", "ynx-browser", "tor-bridges.json", "tor-https-bridges.json"])
            self.assertTrue(all(c.args[1] & os.O_NOFOLLOW for c in opened.call_args_list))
            self.assertTrue(all(c.args[1] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT) == 0
                                for c in opened.call_args_list))
            self.assertEqual([c.args[0] for c in close.call_args_list], [14, 13, 12])
            return result

    def test_trusted_file_requires_exact_owner_mode_and_stable_bytes(self):
        self.assertEqual(self.read_input(private(V4)),
                         tor.BridgeSelection("obfs4", tor.bridge_settings(private(V4), public=False)))
        for args in (dict(mode=0o660), dict(uid=123), dict(gid=os.getegid() + 1),
                     dict(links=2), dict(unsafe_parent=True), dict(drift=True), dict(mode=0o644, gid=0)):
            with self.assertRaises(tor.Blocked):
                self.read_input(private(V4), **args)

    def test_only_an_absent_selection_uses_regular_tor(self):
        folder = Mock(st_uid=0, st_mode=stat.S_IFDIR | 0o755)
        for error in [FileNotFoundError(), PermissionError(), OSError(tor.errno.ELOOP, "symlink")]:
            with patch.object(tor.os, "open", side_effect=[12, 13, error, error]), \
                 patch.object(tor.os, "fstat", return_value=folder), patch.object(tor.os, "close"):
                if isinstance(error, FileNotFoundError):
                    self.assertIsNone(tor.read_bridge_settings())
                else:
                    with self.assertRaisesRegex(tor.Blocked, "bridge_input"):
                        tor.read_bridge_settings()

    def test_atomic_bridge_enable_and_rejection_is_terminal(self):
        options = tor.bridge_settings(private(V4), public=False)
        for accepted in (False, True):
            response = b"250 OK\r\n" if accepted else b"552 rejected: " + options + b"\r\n"
            wire = MemoryControl(b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                                 b"250 OK\r\n", response)
            def authorize():
                tor.Control(wire).authorize(PID, COOKIE, time.monotonic() + 5, lambda: None, options)
            if accepted:
                authorize()
            else:
                with self.assertRaisesRegex(tor.Blocked, "^bridge_rejected$"):
                    authorize()
            self.assertEqual(wire.requests[2:], [b"TAKEOWNERSHIP\r\n",
                                                b"SETCONF " + options + b" DisableNetwork=0\r\n"])

    def test_https_public_and_private_routes_have_one_exact_plugin_and_no_other_method(self):
        sample = public_sample(MEEK)
        with patch.object(tor, "PUBLIC_BRIDGES_SHA256", tor.hashlib.sha256(sample).hexdigest()):
            publisher = self.read_input(sample, mode=0o644, gid=0, https=True)
            self.assertEqual(self.read_input(sample, mode=0o444, gid=0).method, "obfs4")
            with self.assertRaisesRegex(tor.Blocked, "^bridge_public_digest$"):
                self.read_input(sample + b" ", mode=0o444, gid=0, https=True)
        admin = self.read_input(private_web("Bridge " + WEB), https=True)
        for selected, method, line in ((publisher, "meek_lite", MEEK), (admin, "webtunnel", WEB)):
            self.assertEqual(selected.method, method)
            self.assertNotIn("invalid", repr(selected))
            wire = MemoryControl(b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                                 b"250 OK\r\n", b"250 OK\r\n")
            tor.Control(wire).authorize(PID, COOKIE, time.monotonic() + 5, lambda: None, selected.options)
            self.assertEqual(wire.requests[-1], (
                f'SETCONF UseBridges=1 ClientTransportPlugin="{method} exec /usr/lib/ynx-browser/lyrebird" '
                f'Bridge="{line}" DisableNetwork=0\r\n').encode())
            self.assertEqual(len(wire.requests), 4)
            self.assertNotIn(line, tor.torrc(Path("/run/ynx-tor/session")))

    def test_https_never_accepts_mixed_untrusted_or_non_tls_selection(self):
        for lines in [(), (MEEK, MEEK), (MEEK.replace("https:", "http:"),),
                      (MEEK + " cmd=extra",), (MEEK.replace("front=", "front=bad@"),), (V4,)]:
            packet = public_sample(*lines)
            with patch.object(tor, "PUBLIC_BRIDGES_SHA256", tor.hashlib.sha256(packet).hexdigest()), \
                    self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
                self.read_input(packet, mode=0o644, gid=0, https=True)
        for blob in (private(V4), private_web(MEEK), private_web(), private_web(*([WEB] * 33)),
                     private_web(WEB)[:-1] + b',"webtunnel":[]}', private_web(WEB)[:-1] + b',"cmd":"extra"}'):
            with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
                self.read_input(blob, https=True)
        with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
            self.read_input(private_web(WEB))
        with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
            tor.bridge_settings(private_web(WEB), public=False, method="meek_lite")
        with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
            tor.bridge_settings(private_web(WEB), public=True, method="webtunnel")

    def test_webtunnel_preserves_url_and_rejects_overrides_and_injection(self):
        bare = WEB.rsplit(" ", 1)[0].replace("site.invalid/", "site.invalid:8443/key/")
        self.assertEqual(tor.https_bridge_line(bare, "webtunnel"), bare)
        for replacement in ("127.0.0.1/key", "[::1]/key", "localhost/key", "hidden.onion/key",
                            "name:password@site.invalid/key", "site.invalid:0/key", "site.invalid:65536/key",
                            "site.invalid/key#secret", "site.invalid/key?data", "site.invalid", "site.invalid/",
                            "site.invalid/../key", "site.invalid/route%2fkey", "site.invalid/x;addr=bad",
                            "site.invalid/\"escape", "site.invalid/key\\escape", "site.invalid/key\t"):
            with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
                self.read_input(private_web(WEB, WEB.replace("site.invalid/only-for-tests", replacement)), https=True)
        for invalid in [WEB.replace("https:", "http:"), WEB.replace("b" * 40, "b" * 39),
                        WEB.replace("ver=0.0.1", "ver=bad"), WEB + "\nDisableNetwork 0",
                        WEB.replace("[2001:db8::1]", "[::1]"), WEB.replace(":443 ", ":65536 ")] + [
                            bare + " " + option + "=value" for option in
                            ("addr", "sni-imitation", "cert", "cert-domain", "servername", "front", "proxy", "utls")]:
            with self.assertRaisesRegex(tor.Blocked, "^bridge_config$"):
                self.read_input(private_web(invalid), https=True)

    def test_two_selections_or_directory_change_never_reverts_to_unbridged_tor(self):
        folder = Mock(st_mode=stat.S_IFDIR | 0o755, st_uid=0, st_ctime_ns=1)
        for inputs, after, reason in (([14, 15], folder, "bridge_selection_conflict"),
                                      ([FileNotFoundError(), FileNotFoundError()], Mock(st_ctime_ns=2), "bridge_input"),
                                      ([14, PermissionError()], folder, "bridge_input")):
            with patch.object(tor.os, "open", side_effect=[12, 13] + inputs), patch.object(tor.os, "close"), \
                    patch.object(tor.os, "fstat", side_effect=[folder] * 3 + [after]), \
                    patch.object(tor.os, "read") as reader, self.assertRaisesRegex(tor.Blocked, "^" + reason + "$"):
                tor.read_bridge_settings()
            reader.assert_not_called()

    def test_lyrebird_digest_executable_and_real_parents_are_required(self):
        data = b"controlled fixture"
        directory = Mock(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
        def verify(*, mode=0o755, uid=0, links=1, same=True, digest=None, parent=directory):
            plugin = Mock(st_mode=stat.S_IFREG | mode, st_uid=uid, st_nlink=links,
                          st_size=len(data), st_dev=1, st_ino=1, st_ctime_ns=1)
            def lookup(path, *, follow_symlinks):
                self.assertFalse(follow_symlinks)
                if str(path) == tor.LYREBIRD:
                    return plugin if same else Mock(st_dev=1, st_ino=2, st_ctime_ns=1)
                return parent
            with patch.object(tor, "LYREBIRD_SHA256", digest or tor.hashlib.sha256(data).hexdigest()), \
                    patch.object(tor.os, "stat", side_effect=lookup), patch.object(tor.os, "access", return_value=True), \
                    patch.object(tor.os, "open", return_value=55) as opened, patch.object(tor.os, "close") as close, \
                    patch.object(tor.os, "fstat", return_value=plugin), patch.object(tor.os, "read", return_value=data):
                tor.verify_lyrebird()
                self.assertTrue(opened.call_args.args[1] & os.O_NOFOLLOW)
                close.assert_called_once_with(55)
        verify()
        for args in (dict(mode=0o777), dict(mode=0o4755), dict(uid=99), dict(links=2), dict(same=False),
                     dict(digest="0" * 64), dict(parent=Mock(st_mode=stat.S_IFDIR | 0o777, st_uid=0)),
                     dict(parent=Mock(st_mode=stat.S_IFLNK | 0o755, st_uid=0))):
            with self.assertRaises(tor.Blocked):
                verify(**args)

    def test_guest_trust_is_required_and_never_augmented(self):
        with patch.object(ssl, "SSLContext") as create:
            ctx = create.return_value
            ctx.get_ca_certs.return_value = []
            for method in ("webtunnel", "meek_lite"):
                with self.assertRaisesRegex(tor.Blocked, "bridge_tls_trust"):
                    tor.check_guest_trust(method)
            ctx.get_ca_certs.return_value = [b"approved"]
            tor.check_guest_trust("webtunnel")
            with self.assertRaisesRegex(tor.Blocked, "bridge_tls_trust"):
                tor.check_guest_trust("meek_lite")
            with patch.object(tor, "ISRG_X1_SHA256", tor.hashlib.sha256(b"approved").hexdigest()):
                tor.check_guest_trust("meek_lite")
            ctx.load_verify_locations.assert_called_with(cafile="/etc/ssl/certs/ca-certificates.crt")
            ctx.load_verify_locations.side_effect = FileNotFoundError()
            with self.assertRaisesRegex(tor.Blocked, "bridge_tls_trust"):
                tor.check_guest_trust("webtunnel")

    def test_only_verified_plugin_and_confirmed_adopted_children_permit_cleanup(self):
        with patch.object(tor.os, "stat", side_effect=FileNotFoundError()):
            with self.assertRaisesRegex(tor.Blocked, "bridge_plugin_missing"):
                tor.prepare_transport()
        with patch.object(tor.os, "stat", return_value=Mock(st_mode=stat.S_IFREG | 0o777, st_uid=0)):
            with self.assertRaisesRegex(tor.Blocked, "bridge_plugin"):
                tor.prepare_transport()
        with patch.object(tor.os, "waitpid", side_effect=[(999, 0), ChildProcessError()]):
            self.assertTrue(tor.transports_reaped(time.monotonic() + 1))
        self.assertFalse(tor.transports_reaped(time.monotonic() - 1))


class ControlTests(unittest.TestCase):
    def test_real_pid_and_uid_required_before_authentication(self):
        sock = Mock()
        with patch.object(tor.socket, "SO_PEERCRED", 17, create=True):
            for pid, uid in ((PID + 1, os.geteuid()), (PID, os.geteuid() + 1)):
                sock.getsockopt.return_value = struct.pack("3i", pid, uid, 1)
                with self.assertRaisesRegex(tor.Blocked, "control_identity"):
                    tor.check_peer(sock, PID)
            sock.getsockopt.return_value = struct.pack("3i", PID, os.geteuid(), 1)
            tor.check_peer(sock, PID)

    def test_split_frames_and_network_enable_only_after_ownership(self):
        wire = MemoryControl(b"25", b"0 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                             b"250 OK\r\n", b"250 OK\r\n")
        tor.Control(wire).authorize(PID, COOKIE, time.monotonic() + 5, lambda: None)
        self.assertEqual(wire.requests, [b"AUTHENTICATE " + COOKIE.hex().encode() + b"\r\n",
                                         b"GETINFO process/pid\r\n", b"TAKEOWNERSHIP\r\n",
                                         b"SETCONF DisableNetwork=0\r\n"])

    def test_rejected_pid_or_cancelled_before_enable_does_not_bootstrap(self):
        wrong = MemoryControl(b"250 OK\r\n", b"250-process/pid=1025\r\n250 OK\r\n")
        with self.assertRaisesRegex(tor.Blocked, "control_identity"):
            tor.Control(wrong).authorize(PID, COOKIE, time.monotonic() + 5, lambda: None)
        cancel = MemoryControl(b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n", b"250 OK\r\n")
        with self.assertRaises(tor.Cancelled):
            tor.Control(cancel).authorize(PID, COOKIE, time.monotonic() + 5, Mock(side_effect=tor.Cancelled))
        self.assertFalse(any(req.startswith(b"SETCONF") for req in wrong.requests + cancel.requests))

    def test_timeout_invalid_and_ambiguous_control_data_never_authorize(self):
        for replies, reason in (([TimeoutError()], "control_timeout"),
                                ([b""], "control_closed"),
                                ([b"515 authentication failed\r\n"], "control_rejected"),
                                ([b"250-x=1\r\n250-x=2\r\n250 OK\r\n"], "control_protocol"),
                                ([b"250 OK\r\n250 OK\r\n"], "control_protocol"),
                                ([b"250-\xff=1\r\n250 OK\r\n"], "control_protocol"),
                                ([b"250-" + b"x" * 16384], "control_limit")):
            with self.subTest(reason=reason), self.assertRaisesRegex(tor.Blocked, reason):
                tor.Control(MemoryControl(*replies)).command(tor.QUERY, time.monotonic() + 5)

    def test_kernel_listener_requires_exact_single_owner(self):
        row = "  0: 0100007F:4A6B 00000000:0000 0A 0000:0000 00:0000 0000 1001 0 321 1"
        self.assertEqual(tor.listener_inode([row], 1001), 321)
        self.assertIsNone(tor.listener_inode([row.replace(" 0A ", " 01 ")], 1001))
        for rows in ([row, row], [row.replace("0100007F", "00000000")],
                     [row.replace("1001", "1002")], ["truncated"], [row.replace("321", "0")]):
            with self.assertRaises(tor.Blocked):
                tor.listener_inode(rows, 1001)

    def test_wire_bootstrap_requires_completed_circuit_and_listener(self):
        phase = tor.Bootstrap(PID)
        self.assertIsNone(phase.observe(observation(0, "starting", "0", ""), None))
        for status, expected in ((observation(0, "starting", "0"), "bootstrapping"),
                                 (observation(0, "starting", "0"), None),
                                 (observation(95, "circuit_create", "0"), "bootstrapping"),
                                 (observation(100, circuit="0"), "bootstrapping"),
                                 (observation(), "ready"), (observation(), None)):
            packet = "".join(f"250-{k}={v}\r\n" for k, v in status.items()).encode() + b"250 OK\r\n"
            wire = MemoryControl(packet[:21], packet[21:])
            actual = tor.Control(wire).command(tor.QUERY, time.monotonic() + 5)
            self.assertEqual(phase.observe(actual, 321), expected)
        self.assertTrue(phase.ready)

    def test_ready_revoked_if_endpoint_identity_inode_or_circuit_changes(self):
        for fields, inode, reason in ((observation(), 322, "listener_changed"),
                                      (observation(), None, "listener_lost"),
                                      (observation(endpoint="127.0.0.1:19050"), 321, "listener_lost"),
                                      (dict(observation(), **{"process/pid": "1025"}), 321, "control_identity"),
                                      (observation(circuit="0"), 321, "circuit_lost"),
                                      (observation(105), 321, "bootstrap_protocol"),
                                      (observation(100, tag="not_done"), 321, "circuit_lost")):
            phase = tor.Bootstrap(PID)
            phase.observe(observation(), 321)
            with self.subTest(reason=reason), self.assertRaisesRegex(tor.Blocked, reason):
                phase.observe(fields, inode)


class LifecycleTests(unittest.TestCase):
    def fixture(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        path = stack.enter_context(tempfile.TemporaryDirectory())
        root = Path(path)
        untouched = root / "previous"
        untouched.write_text("retain")
        session = tor.Session(root, 30)
        session.watcher = Mock()
        session.watcher.poll.return_value = []
        stack.enter_context(patch.object(tor, "lock_runtime", side_effect=lambda x: os.open(x, os.O_RDONLY)))
        stack.enter_context(patch.object(tor, "read_bridge_settings", return_value=None))
        stack.enter_context(patch.object(tor.socket, "socket"))
        stack.enter_context(patch.object(tor, "POLL_SECONDS", 0))
        listener = stack.enter_context(patch.object(tor, "kernel_listener", side_effect=[None, 321, 322]))
        child = Mock(pid=PID)
        child.poll.return_value = None
        launch = stack.enter_context(patch.object(tor, "launch", return_value=child))
        control = Mock()
        control.command.return_value = observation()
        session.connect = Mock(return_value=control)
        events = []
        session.notify = lambda state, **details: events.append((state, details))
        return session, child, launch, listener, control, events, untouched

    def test_ready_then_rebind_revokes_before_reap_and_does_not_restart(self):
        session, child, launch, _, _, events, untouched = self.fixture()
        child.terminate.side_effect = lambda: self.assertEqual(events[-1][0], "blocked")
        self.assertEqual(session.supervise(), 1)
        self.assertEqual(events, [("starting", {}), ("ready", {}), ("blocked", {"reason": "listener_changed"})])
        self.assertEqual(launch.call_count, 1)
        child.wait.assert_called_once_with(timeout=3)
        self.assertFalse(session.directory.exists())
        self.assertEqual(untouched.read_text(), "retain")

    def test_heartbeat_only_after_live_post_ready_observations(self):
        session, _, _, listener, control, events, _ = self.fixture()
        clock = [0.0]
        # No pulse before ready, before two seconds or after circuit loss.
        # The delayed poll at 10s may attest once, never replay missed pulses.
        timeline = iter([(2.1, observation(70, "loading", "0")), (3, observation()),
                         (4.99, observation()), (5, observation()), (5.1, observation()),
                         (10, observation()), (12, observation(circuit="0"))])
        listener.side_effect = [None] + [321] * 7
        def poll(*_):
            clock[0], msg = next(timeline)
            return msg
        control.command.side_effect = poll
        session.notify = lambda state, **fields: events.append((clock[0], state, fields))
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
            self.assertEqual(session.supervise(), 1)
        self.assertEqual(events, [(0, "starting", {}), (2.1, "bootstrapping", {}), (3, "ready", {}),
                                  (5, "heartbeat", {}), (10, "heartbeat", {}),
                                  (12, "blocked", {"reason": "circuit_lost"})])

    def test_no_heartbeat_if_due_query_fails_or_listener_is_replaced(self):
        for reason in ("control_closed", "listener_changed"):
            session, _, _, _, control, events, _ = self.fixture()
            clock = [0.0]
            def poll(*_):
                clock[0] += 2
                if clock[0] == 4 and reason == "control_closed":
                    raise tor.Blocked(reason)
                return observation()
            control.command.side_effect = poll
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                self.assertEqual(session.supervise(), 1)
            self.assertEqual(events, [("starting", {}), ("ready", {}), ("blocked", {"reason": reason})])

    def test_pre_cancel_does_not_acquire_or_launch(self):
        session, _, launch, _, _, events, _ = self.fixture()
        session.cancelled.set()
        self.assertEqual(session.supervise(), 0)
        launch.assert_not_called()
        self.assertEqual(events, [("stopped", {"reason": "cancelled"})])

    def test_cancel_during_first_bootstrap_stops_and_can_never_publish_ready(self):
        session, child, _, _, control, events, _ = self.fixture()
        def cancel(*_):
            session.cancelled.set()
            return observation()
        control.command.side_effect = cancel
        self.assertEqual(session.supervise(), 0)
        self.assertEqual(events, [("starting", {}), ("stopped", {"reason": "cancelled"})])
        child.terminate.assert_called_once_with()
        child.kill.assert_not_called()
        control.sock.close.assert_called_once()

    def test_https_bootstrap_cancel_deadline_and_terminal_failure_never_change_method(self):
        choice = tor.BridgeSelection("webtunnel", tor.bridge_settings(private_web(WEB), public=False,
                                                                      method="webtunnel"))
        for outcome in ("cancelled", "bridge_bootstrap_timeout", "bridge_rejected", "bridge_plugin_digest"):
            session, child, launch, _, control, events, untouched = self.fixture()
            def connect(until):
                self.assertEqual(session.bridge_options, choice.options)
                if outcome == "cancelled":
                    session.cancelled.set()
                    session.check(until)
                if outcome == "bridge_bootstrap_timeout":
                    session.check(time.monotonic() - 1)
                raise tor.Blocked(outcome)
            session.connect.side_effect = connect
            with patch.object(tor, "read_bridge_settings", return_value=choice) as read, \
                    patch.object(tor, "prepare_transport") as prepare, \
                    patch.object(tor, "transports_reaped", return_value=True) as reaped:
                before_launch = outcome == "bridge_plugin_digest"
                if before_launch:
                    prepare.side_effect = tor.Blocked(outcome)
                self.assertEqual(session.supervise(), int(outcome != "cancelled"))
                read.assert_called_once_with()
                prepare.assert_called_once_with("webtunnel")
                self.assertEqual(launch.call_count, int(not before_launch))
                self.assertEqual(reaped.call_count, int(not before_launch))
                if not before_launch:
                    child.terminate.assert_called_once_with()
                    self.assertFalse(session.directory.exists())
                self.assertIsNone(session.bridge_options)
                self.assertEqual(untouched.read_text(), "retain")
                self.assertEqual(events[-1], ("stopped" if outcome == "cancelled" else "blocked", {"reason": outcome}))
                self.assertNotIn("ready", repr(events))
                self.assertNotIn("site.invalid", repr(events))
                control.command.assert_not_called()

    def test_partial_startup_retries_only_before_auth_on_a_fresh_control_socket(self):
        session, child, _, _, _, _, _ = self.fixture()
        session.child = child
        session.directory = session.root
        session.bootstrap = tor.Bootstrap(PID)
        first, second = Mock(), Mock()
        first.connect.side_effect = ConnectionRefusedError(tor.errno.ECONNREFUSED, "refused")
        second.recv.side_effect = [b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                                   b"250 OK\r\n", b"250 OK\r\n"]
        second.getsockopt.return_value = struct.pack("3i", PID, os.geteuid(), 1)
        info = Mock(st_mode=stat.S_IFSOCK | 0o700, st_uid=os.geteuid())
        with patch.object(tor.socket, "SO_PEERCRED", 17, create=True), \
             patch.object(tor.socket, "socket", side_effect=(first, second)), \
             patch.object(Path, "lstat", return_value=info), patch.object(tor, "read_cookie", return_value=COOKIE):
            control = tor.Session.connect(session, time.monotonic() + 2)
        first.close.assert_called_once()
        first.sendall.assert_not_called()
        self.assertIs(control.sock, second)
        self.assertEqual(second.sendall.call_count, 4)
        control.sock.close()

    def test_occupied_port_blocks_without_adopting_or_killing_listener(self):
        session, child, launch, listener, _, events, _ = self.fixture()
        listener.side_effect = [321]
        self.assertEqual(session.supervise(), 1)
        self.assertEqual(events, [("blocked", {"reason": "listener_conflict"})])
        child.terminate.assert_not_called()
        launch.assert_not_called()

    def test_child_exit_and_lost_control_each_end_the_original_session(self):
        for reason in ("tor_exited", "control_closed", "owner_closed"):
            with self.subTest(reason=reason):
                session, child, launch, _, control, events, _ = self.fixture()
                if reason == "tor_exited":
                    child.poll.return_value = 7
                    child.returncode = 7
                elif reason == "owner_closed":
                    session.watcher.poll.return_value = [(1, 8)]
                else:
                    control.command.side_effect = [observation(), tor.Blocked("control_closed")]
                self.assertEqual(session.supervise(), 1)
                self.assertEqual(events[-1][1]["reason"], reason)
                self.assertLessEqual(launch.call_count, 1)

    def test_bootstrap_timeout_and_unknown_reap_preserve_session(self):
        session, child, _, _, _, events, _ = self.fixture()
        session.connect.side_effect = lambda *_: session.check(time.monotonic() - 1)
        child.wait.side_effect = subprocess.TimeoutExpired("synthetic", 1)
        self.assertEqual(session.supervise(), 2)
        self.assertEqual([event[1].get("reason") for event in events],
                         [None, "bootstrap_timeout", "cleanup_unconfirmed"])
        child.kill.assert_called_once_with()
        self.assertEqual([c.kwargs["timeout"] for c in child.wait.call_args_list], [3, 2])
        self.assertTrue(session.directory.exists())

    def test_bad_bridge_blocks_before_any_child_then_allows_a_fresh_explicit_attempt(self):
        session, _, launch, _, _, events, _ = self.fixture()
        with patch.object(tor, "read_bridge_settings", side_effect=tor.Blocked("bridge_config")):
            self.assertEqual(session.supervise(), 1)
        launch.assert_not_called()
        self.assertEqual(events, [("blocked", {"reason": "bridge_config"})])
        fresh, _, fresh_launch, _, _, retry, _ = self.fixture()
        fresh.connect.side_effect = tor.Cancelled
        self.assertEqual(fresh.supervise(), 0)
        self.assertEqual(fresh_launch.call_count, 1)
        self.assertEqual(retry[-1], ("stopped", {"reason": "cancelled"}))

    def test_plugin_cleanup_unknown_preserves_folder_and_first_redacted_failure(self):
        session, _, launch, _, _, events, _ = self.fixture()
        selection = tor.BridgeSelection("obfs4", tor.bridge_settings(private(V4), public=False))
        with patch.object(tor, "read_bridge_settings", return_value=selection), \
             patch.object(tor, "prepare_transport") as prepare, \
             patch.object(tor, "transports_reaped", return_value=False):
            session.connect.side_effect = lambda *_: session.check(time.monotonic() - 1)
            self.assertEqual(session.supervise(), 2)
        self.assertEqual([event[1].get("reason") for event in events],
                         [None, "bridge_bootstrap_timeout", "cleanup_unconfirmed"])
        prepare.assert_called_once_with("obfs4")
        self.assertIsNone(session.bridge_options)
        self.assertEqual(launch.call_count, 1)
        self.assertTrue(session.directory.exists())

    def test_stdout_contract_has_only_owned_pid_and_no_route_before_ready(self):
        events = []
        def capture(_, message):
            events.append(json.loads(message))
            return len(message)
        with patch.object(tor.os, "write", side_effect=capture):
            tor.emit("bootstrapping", PID, 95)
            tor.emit("ready", PID, 100)
            tor.emit("heartbeat", PID, 100)
        self.assertEqual(events, [{"state": "bootstrapping", "pid": PID, "progress": 95},
                                  {"state": "ready", "pid": PID, "progress": 100, "host": "127.0.0.1",
                                   "port": 19051, "remoteDNS": True, "onion": True},
                                  {"state": "heartbeat", "pid": PID, "progress": 100}])


if __name__ == "__main__":
    unittest.main()
