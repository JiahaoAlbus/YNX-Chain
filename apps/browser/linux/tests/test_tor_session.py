"""Offline checks only. No Tor, network, system services, or user profiles."""
from contextlib import ExitStack
import base64
import hashlib
import importlib.util
import io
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
from unittest.mock import ANY, Mock, patch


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


PROTOCOL_INFO = (b'250-PROTOCOLINFO 1\r\n250-AUTH METHODS=COOKIE,SAFECOOKIE COOKIEFILE="/ignored"\r\n'
                 b'250-VERSION Tor="0.4.9.15"\r\n250 OK\r\n')


class ControlTests(unittest.TestCase):
    def test_busy_local_peer_is_not_a_late_authentication_or_replay(self):
        wire = MemoryControl(TimeoutError(), PROTOCOL_INFO[:11], TimeoutError(), PROTOCOL_INFO[11:],
                             b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                             b"250 OK\r\n", b"250 OK\r\n")
        clock = [100.]
        def check():
            if len(wire.requests) == 1:
                clock[0] += 3.5
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
            control = tor.Control(wire)
            control.wait_for_protocol(520., check)
            self.assertGreater(clock[0] - 100, tor.COLD_AUTH_SECONDS)
            self.assertEqual(wire.requests, [b"PROTOCOLINFO 1\r\n"])
            control.authorize(PID, COOKIE, 520., check)
        self.assertEqual([req.split()[0] for req in wire.requests],
                         [b"PROTOCOLINFO", b"AUTHENTICATE", b"GETINFO", b"TAKEOWNERSHIP", b"SETCONF"])

    def test_protocol_wait_retains_deadline_and_owner(self):
        for deadline, delta, expected in [(103., 4., "control_startup_timeout"),
                                          (520., 19., "control_startup_timeout"),
                                          (520., 0., "owner_closed")]:
            wire = MemoryControl(TimeoutError(), PROTOCOL_INFO)
            clock = [100.]
            def check():
                if wire.requests:
                    if delta == 0:
                        raise tor.Blocked("owner_closed")
                    clock[0] += delta
            with self.subTest(expected=expected), patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                with self.assertRaisesRegex(tor.Blocked, expected):
                    tor.Control(wire).wait_for_protocol(deadline, check)
                self.assertEqual(wire.requests, [b"PROTOCOLINFO 1\r\n"])

    def test_protocol_rejection_is_terminal_before_auth(self):
        for reply in [b"250 OK\r\n", b"515 not allowed\r\n", PROTOCOL_INFO.replace(b"COOKIE,", b""),
                      PROTOCOL_INFO.replace(b"COOKIE,", b"NULL,COOKIE,"),
                      PROTOCOL_INFO.replace(b"PROTOCOLINFO 1", b"PROTOCOLINFO 7"),
                      PROTOCOL_INFO.replace(b"250-AUTH", b"250-AUTH METHODS=COOKIE\r\n250-AUTH"),
                      PROTOCOL_INFO.replace(b"250-VERSION", b"250-VERSION\n250-VERSION")]:
            wire = MemoryControl(reply)
            with self.assertRaises(tor.Blocked):
                tor.Control(wire).wait_for_protocol(time.monotonic() + 20, lambda: None)

    def test_local_seed_wait_only_affects_pre_auth_and_never_retries(self):
        for seed, delay, absolute, expected in (
                (True, 19, 520, None), (False, 19, 520, 'control_startup_timeout'),
                (1, 19, 520, 'control_startup_timeout'), (True, 19, 114, 'control_startup_timeout'),
                (True, 32, 520, 'control_startup_timeout'), (True, 0, 520, 'owner_closed')):
            wire = MemoryControl(PROTOCOL_INFO[:12], TimeoutError(), PROTOCOL_INFO[12:])
            current = [100.]
            def check():
                if wire.requests and current[0] == 100:
                    if not delay:
                        raise tor.Blocked('owner_closed')
                    current[0] += delay
            with self.subTest(seed=seed, delay=delay, absolute=absolute), \
                 patch.object(tor.time, 'monotonic', side_effect=lambda: current[0]):
                control = tor.Control(wire)
                if expected:
                    with self.assertRaisesRegex(tor.Blocked, expected):
                        control.wait_for_protocol(absolute, check, seeded=seed)
                else:
                    control.wait_for_protocol(absolute, check, seeded=seed)
                self.assertEqual(wire.requests, [b'PROTOCOLINFO 1\r\n'])
            self.assertEqual(wire.requests, [b"PROTOCOLINFO 1\r\n"])


    def test_cold_auth_keeps_partial_frame_and_polls_owner_without_replay(self):
        wire = MemoryControl(TimeoutError(), b"25", TimeoutError(), b"0 OK\r\n",
                             b"250-process/pid=1024\r\n250 OK\r\n", b"250 OK\r\n", b"250 OK\r\n")
        check = Mock()
        clock = [100.]
        def on_poll():
            clock[0] += 1.4 if not any(req.startswith(b"TAKEOWNERSHIP") for req in wire.requests) else 0.
        check.side_effect = on_poll
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
            tor.Control(wire).authorize(PID, COOKIE, 520., check)
        self.assertEqual(check.call_count, 3)
        self.assertEqual([req.split()[0] for req in wire.requests],
                         [b"AUTHENTICATE", b"GETINFO", b"TAKEOWNERSHIP", b"SETCONF"])

    def test_cold_auth_honors_outer_budget_and_cancellation(self):
        for deadline, step, error in ((103., 4., "control_auth_timeout"),
                                      (520., 9., "control_auth_timeout"),
                                      (520., 0., "owner_closed")):
            clock = [100.]
            wire = MemoryControl(TimeoutError(), b"250 OK\r\n")
            def check():
                if not step:
                    raise tor.Blocked("owner_closed")
                clock[0] += step
            with self.subTest(error=error), patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                with self.assertRaisesRegex(tor.Blocked, error):
                    tor.Control(wire).authorize(PID, COOKIE, deadline, check)
                self.assertEqual(len(wire.requests), 1)
                self.assertTrue(wire.requests[0].startswith(b"AUTHENTICATE "))

    def test_timed_out_enable_is_never_sent_twice(self):
        wire = MemoryControl(b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                             b"250 OK\r\n", TimeoutError(), b"250 OK\r\n")
        with self.assertRaisesRegex(tor.Blocked, "control_enable_timeout"):
            tor.Control(wire).authorize(PID, COOKIE, time.monotonic() + 40, lambda: None)
        self.assertEqual(wire.requests.count(b"SETCONF DisableNetwork=0\r\n"), 1)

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

    def test_latched_stop_between_buffered_startup_replies_sends_no_further_command(self):
        # A complete reply may arrive before the read loop's first slow-path
        # owner poll. The next step must not wait on a new command after stop.
        for sent in (0, 1, 2, 3):
            wire = MemoryControl(b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                                 b"250 OK\r\n", b"250 OK\r\n")
            def check():
                if len(wire.requests) >= sent:
                    raise tor.Cancelled
            with self.subTest(sent=sent):
                with self.assertRaises(tor.Cancelled):
                    tor.Control(wire, wait_check=check).authorize(PID, COOKIE, time.monotonic() + 5, check)
                self.assertEqual(len(wire.requests), sent)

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

    def test_ipv6_table_is_optional_only_when_absent_and_nonlisteners_do_not_conflict(self):
        row = f"0: 0100007F:4A6B 00000000:0000 0A 0:0 0:0 0 {os.geteuid()} 0 321\n"
        v6 = row.replace("0100007F", "0" * 32)
        other = v6.replace(":4A6B", ":4A6C") + v6.replace(" 0A ", " 01 ")
        for second in (FileNotFoundError(), io.StringIO(other), PermissionError()):
            with patch.object(tor, "open", side_effect=[io.StringIO(row), second], create=True):
                if isinstance(second, PermissionError):
                    with self.assertRaisesRegex(tor.Blocked, "listener_unconfirmed"):
                        tor.kernel_listener()
                else:
                    self.assertEqual(tor.kernel_listener(), 321)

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


class BootstrapPhaseTests(unittest.TestCase):
    def test_phases_and_control_details_stay_separate(self):
        bootstrap = tor.Bootstrap(PID, True)
        for progress, tag, phase in [
            (0, "starting", "initializing"), (1, "conn_pt", "bridge"), (5, "conn", "bridge"),
            (14, "handshake", "handshake"), (15, "onehop_create", "directory"),
            (20, "requesting_status", "consensus"), (25, "loading_status", "consensus"),
            (40, "loading_keys", "certificates"), (45, "requesting_descriptors", "descriptors"),
            (50, "loading_descriptors", "descriptors"), (75, "enough_dirinfo", "directory"),
            (76, "ap_conn_pt", "circuit"), (95, "circuit_create", "circuit"),
            (100, "done", "circuit"), (100, "unrecognized", "initializing"),
        ]:
            fields = observation(progress, tag, "0")
            fields["status/bootstrap-phase"] += ' REASON="sensitive" HOSTADDR="never-emit"'
            self.assertEqual(bootstrap.observe(fields, 321), "bootstrapping")
            self.assertEqual(bootstrap.phase, phase)
            self.assertIsNone(bootstrap.observe(fields, 321))
            self.assertFalse(bootstrap.ready)
        self.assertEqual(bootstrap.observe(observation(), 321), "ready")
        self.assertEqual(tor.bootstrap_phase("conn", False), "relay")

    def test_wire_phase_only_while_bootstrapping_and_no_authority_from_seed(self):
        session = tor.Session(Path("/run/ynx-tor"), 420, True)
        session.public = Mock(seeded=True)
        session.child = Mock(pid=PID)
        session.bootstrap = tor.Bootstrap(PID, True)
        events = []
        def write(_fd, payload):
            events.append(json.loads(payload))
            return len(payload)
        with patch.object(tor.os, "write", side_effect=write):
            session.notify("starting")
            fields = observation(50, "loading_descriptors", "0")
            fields["status/bootstrap-phase"] += " secret-directed-content"
            session.notify(session.bootstrap.observe(fields, 321))
            session.notify(session.bootstrap.observe(observation(), 321))
            session.notify("heartbeat")
        self.assertEqual(events[0], dict(state="starting", progress=0, pid=PID, phase="initializing",
                                         directorySeeded=True))
        self.assertEqual(events[1], dict(state="bootstrapping", progress=50, pid=PID, phase="descriptors"))
        self.assertEqual(events[2], dict(state="ready", progress=100, pid=PID, host=tor.HOST,
                                         port=tor.PORT, remoteDNS=True, onion=True))
        self.assertEqual(events[3], dict(state="heartbeat", progress=100, pid=PID))


def public_sample_files():
    """Deliberately synthetic bytes for file selection, never a Tor signature test."""
    def iso(delta):
        return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(time.time()+delta)).encode("ascii")
    first, second = [b"onion-key\npublic-body-" + n + b"\n" for n in (b"1", b"2")]
    unique = {base64.b64encode(hashlib.sha256(raw).digest())[:-1]: raw for raw in (first, second)}
    consensus = (b"network-status-version 3 microdesc\nvote-status consensus\nconsensus-method 30\n"
                 b"valid-after " + iso(-120) + b"\nfresh-until " + iso(1200) + b"\nvalid-until " + iso(2400)
                 + b"\n" + b"".join(b"m " + digest + b"\n" for digest in unique)
                 + b"directory-signature sha256 " + b"A"*40 + b" " + b"B"*40
                 + b"\n-----BEGIN SIGNATURE-----\nfixture\n-----END SIGNATURE-----\n")
    certificate = (b"dir-key-certificate-version 3\nfingerprint " + b"A"*40 +
                   b"\ndir-key-published " + iso(-300) + b"\ndir-key-expires " + iso(9000) +
                   b"\ndir-identity-key\npublic\ndir-signing-key\npublic\ndir-key-certification\n"
                   b"-----BEGIN SIGNATURE-----\nfixture\n-----END SIGNATURE-----\n")
    stores = (b"@last-listed private-time\n" + first + b"onion-key\nunlisted-body\n",
              b"@last-listed private-time\n" + second + first + b"onion-key\npartial")
    return (consensus, certificate, b"".join(unique[k] for k in sorted(unique))), stores


def write_fixture(path, data):
    path.write_bytes(data)
    path.chmod(0o600)


def installed_docs(docs):
    consensus, certs, bodies = docs
    published = next(line.split(b" ", 1)[1] for line in consensus.splitlines()
                     if line.startswith(b"valid-after "))
    line = b"@last-listed " + published + b"\n"
    return consensus, certs, line + bodies.replace(b"\nonion-key\n", b"\n" + line + b"onion-key\n")


class PublicDirectoryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.lock = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.lock)
        self.session = self.root / "s-old"
        self.session.mkdir(mode=0o700)
        self.cache = self.session / "cache"
        self.cache.mkdir(mode=0o700)
        self.file = self.root / tor.PUBLIC_NAME
        self.docs, (disk, journal) = public_sample_files()
        consensus, certs, _ = self.docs
        unrelated = certs.replace(b"A"*40, b"C"*40).replace(b"public", b"unrelated")
        for name, data in [
            (tor.CONSENSUS, consensus), (tor.CERTS, unrelated + certs), (tor.MICRODESCS, disk),
            (tor.MICRODESCS + ".new", journal), ("unverified-microdesc-consensus", b"unconfirmed"),
            ("cached-descriptors", b"@purpose bridge\nprivate-bridge"),
            ("cached-descriptors.new", b"private-bridge-journal"), ("state", b"Guard private-state"),
        ]:
            write_fixture(self.cache / name, data)
        write_fixture(self.session / "cookie", b"private-cookie")

    def fresh(self):
        return tor.PublicDirectory(self.root, self.lock)

    def save(self):
        seed = self.fresh()
        self.assertIsNone(seed.load())
        seed.refresh(self.session, time.monotonic() + 5)

    def test_collect_only_bound_public_documents_install_independent_copy(self):
        self.save()
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)
        raw = self.file.read_bytes()
        # The binary digest and lengths may contain any byte, including '@'.
        # Check the entire frame against the exact expected public payload,
        # then scan only the document bytes for unwanted text and annotations.
        documents = b"".join(self.docs)
        payload = tor.PUBLIC_SIZES.pack(*map(len, self.docs)) + documents
        self.assertEqual(raw, tor.PUBLIC_MAGIC + hashlib.sha256(payload).digest() + payload)
        for excluded in (b"private", b"Guard", b"unrelated", b"unlisted", b"partial", b"unconfirmed", b"@"):
            self.assertNotIn(excluded, raw[-len(documents):])
        other = self.root / "s-other"
        other.mkdir(mode=0o700)
        seed = self.fresh()
        seed.install(other)
        self.assertTrue(seed.seeded)
        self.assertEqual({f.name for f in (other/"cache").iterdir()}, set(tor.PUBLIC_FILES))
        self.assertEqual(tor.public_documents(*installed_docs(self.docs)), self.docs)
        for name, data in zip(tor.PUBLIC_FILES, installed_docs(self.docs)):
            copy = other / "cache" / name
            self.assertEqual(copy.read_bytes(), data)
            self.assertEqual(stat.S_IMODE(copy.stat().st_mode), 0o600)
            self.assertEqual(copy.stat().st_nlink, 1)
            copy.write_bytes(b"changed")
        self.assertEqual(self.fresh().load(), self.docs)

    def test_journal_only_or_cache_only_is_usable(self):
        (self.cache / tor.MICRODESCS).unlink()
        self.save()
        self.assertEqual(self.fresh().load(), self.docs)
        self.file.unlink()
        (self.cache / (tor.MICRODESCS+".new")).rename(self.cache / tor.MICRODESCS)
        self.save()
        self.assertEqual(self.fresh().load(), self.docs)

    def test_interrupted_install_leaves_no_partial_cache_and_refresh_preserves_old_seed(self):
        self.save()
        original = self.file.read_bytes()
        stage = self.root / "s-fresh"
        stage.mkdir(mode=0o700)
        seed = self.fresh()
        with patch.object(tor.os, "fchmod", side_effect=[None, OSError("no space")]):
            seed.install(stage)
        self.assertFalse(seed.seeded)
        self.assertEqual(list(stage.iterdir()), [])
        with patch.object(tor.os, "replace", side_effect=OSError("no space")):
            seed.refresh(self.session, time.monotonic() + 5)
        self.assertEqual(self.file.read_bytes(), original)
        self.assertEqual(self.fresh().load(), self.docs)
        (self.cache / tor.MICRODESCS).unlink()
        seed.refresh(self.session, time.monotonic() + 5)
        self.assertEqual(self.fresh().load(), self.docs)
        self.assertFalse(seed.unchanged())

    def test_expiry_future_corruption_and_recalculated_checksum_rejected(self):
        self.save()
        raw = self.file.read_bytes()
        for delta in (-1000, 3600):
            with patch.object(tor.time, "time", return_value=time.time()+delta):
                self.assertIsNone(self.fresh().load())
            self.assertFalse(self.file.exists())
            write_fixture(self.file, raw)
        damaged = raw[len(tor.PUBLIC_MAGIC)+32:].replace(b"public-body", b"unbound-xxx")
        for bad in (raw[:-3], tor.PUBLIC_MAGIC, raw+b"x",
                    tor.PUBLIC_MAGIC + hashlib.sha256(damaged).digest() + damaged):
            write_fixture(self.file, bad)
            self.assertIsNone(self.fresh().load())
            self.assertFalse(self.file.exists())

    def test_foreign_file_hardlink_symlink_and_unsafe_mode_never_overwritten(self):
        target = self.root / "owned-elsewhere"
        write_fixture(target, b"must-retain")
        write_fixture(self.file, b"unrecognized")
        self.save()
        self.assertEqual(self.file.read_bytes(), b"unrecognized")
        self.file.unlink()
        self.file.symlink_to(target)
        self.save()
        self.assertTrue(self.file.is_symlink())
        self.file.unlink()
        os.link(target, self.file)
        self.save()
        self.assertEqual(self.file.stat().st_nlink, 2)
        self.file.unlink()
        write_fixture(self.file, tor.PUBLIC_MAGIC)
        self.file.chmod(0o640)
        self.save()
        self.assertEqual(self.file.read_bytes(), tor.PUBLIC_MAGIC)
        self.assertEqual(target.read_bytes(), b"must-retain")

    def test_bad_inputs_deadline_and_concurrent_replacement_preserve_state(self):
        seed = self.fresh()
        self.assertIsNone(seed.load())
        seed.refresh(self.session, time.monotonic()-1)
        self.assertFalse(self.file.exists())
        write_fixture(self.file, b"collision")
        seed.refresh(self.session, time.monotonic()+5)
        self.assertEqual(self.file.read_bytes(), b"collision")
        self.file.unlink()
        (self.cache / tor.CONSENSUS).unlink()
        (self.cache / tor.CONSENSUS).symlink_to(self.session / "cookie")
        self.save()
        self.assertFalse(self.file.exists())
        (self.cache / tor.CONSENSUS).unlink()
        self.save()  # unverified-microdesc-consensus still exists
        self.assertFalse(self.file.exists())
        write_fixture(self.cache / tor.CONSENSUS, self.docs[0])
        (self.cache / tor.CERTS).chmod(0o640)
        self.save()
        self.assertFalse(self.file.exists())
        (self.cache / tor.CERTS).chmod(0o600)
        with (self.cache / tor.MICRODESCS).open("wb") as stream:
            stream.truncate(tor.PUBLIC_LIMITS[2] + 1)
        self.save()
        self.assertFalse(self.file.exists())

    def test_exact_runtime_and_mount_id_must_be_tmpfs(self):
        self.assertFalse(tor.private_tmpfs(self.root, self.lock))
        for fstype, want in ((b"ext4", False), (b"tmpfs", True)):
            rows = b"1 2 0:1 / /run rw - tmpfs tmpfs rw\n8 1 0:2 / /run/ynx-tor rw - " + fstype + b" none rw\n"
            with patch.object(tor.sys, "platform", "linux"), \
                 patch.object(Path, "lstat", return_value=os.fstat(self.lock)), \
                 patch.object(Path, "read_bytes", return_value=b"mnt_id:\t8\n"), \
                 patch("builtins.open", return_value=io.BytesIO(rows)):
                self.assertEqual(tor.private_tmpfs(Path("/run/ynx-tor"), self.lock), want)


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

    def test_other_same_port_listeners_block_before_launch_ready_or_heartbeat(self):
        # The broker requires a unique listener across both address families.
        # Exercise the real controller scanner with isolated /proc table data.
        scan = tor.kernel_listener
        row = f"0: 0100007F:4A6B 00000000:0000 0A 0:0 0:0 0 {os.geteuid()} 0 321\n"
        for competing in ("0200007F", "0" * 32):
            for stage in (0, 1, 2):
                session, _, launch, listener, control, events, untouched = self.fixture()
                listener.side_effect = scan
                control.command.side_effect = [observation(), observation(), tor.Blocked("control_closed")]
                clock = [0.0]
                session.cancelled.wait = lambda _: clock.__setitem__(0, tor.HEARTBEAT_SECONDS)
                def table(path, *_, **kwargs):
                    self.assertIn(path, ("/proc/net/tcp", "/proc/net/tcp6"))
                    ipv6 = path.endswith("tcp6")
                    rows = row if not ipv6 and launch.called else ""
                    if control.command.call_count >= stage and ipv6 == (len(competing) == 32):
                        rows += row.replace("0100007F", competing).replace("321", "322")
                    return io.StringIO("sl local_address\n" + rows)
                with self.subTest(stage=stage, ipv6=len(competing) == 32), \
                     patch.object(tor, "open", side_effect=table, create=True), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), 1)
                    self.assertEqual([state for state, _ in events], ["starting", "ready"][:stage] + ["blocked"])
                    self.assertEqual(events[-1][1]["reason"], "listener_conflict")
                    self.assertEqual(launch.call_count, int(stage > 0))
                    self.assertEqual(control.command.call_count, stage)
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

    def test_problem_at_done_cannot_grant_or_renew_a_route(self):
        for level in ("WARN", "ERR"):
            for admitted in (False, True):
                with self.subTest(level=level, admitted=admitted):
                    session, child, launch, listener, control, events, _ = self.fixture()
                    problem = observation()
                    problem["status/bootstrap-phase"] = (
                        f'{level} BOOTSTRAP PROGRESS=100 TAG=done SUMMARY="not public" '
                        'WARNING="not public" REASON=TIMEOUT COUNT=2 RECOMMENDATION=warn')
                    samples = [observation(), problem] if admitted else [problem, observation()]
                    listener.side_effect = [None, 321, 321]
                    clock = [0.]
                    def wake(_):
                        clock[0] += tor.HEARTBEAT_SECONDS
                    session.cancelled.wait = wake
                    control.command.side_effect = [*samples, tor.Cancelled()]
                    session.notify = tor.Session.notify.__get__(session)
                    def report(state, *args, **info):
                        events.append((state, info))
                    with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                         patch.object(tor, "emit", side_effect=report):
                        self.assertEqual(session.supervise(), 1 if admitted else 0)
                    if admitted:
                        self.assertEqual([s for s, _ in events], ["starting", "ready", "blocked"])
                        self.assertEqual(events[-1][1]["reason"], "circuit_lost")
                    else:
                        self.assertEqual([s for s, _ in events],
                                         ["starting", "bootstrapping", "ready", "stopped"])
                        self.assertEqual(events[1][1]["tor_bootstrap"]["problem"], "timeout")
                    self.assertNotIn("not public", str(events))
                    launch.assert_called_once()
                    child.terminate.assert_called_once()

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

    def test_stop_inside_final_child_poll_cannot_announce_or_renew_a_lease(self):
        for stage in ("ready", "heartbeat", "cleanup_unknown"):
            with self.subTest(stage=stage):
                session, child, launch, listener, control, events, _ = self.fixture()
                unresolved = stage == "cleanup_unknown"
                if unresolved:
                    child.wait.side_effect = subprocess.TimeoutExpired("synthetic", 1)
                listener.side_effect = [None, 321, 321]
                session.notify = tor.Session.notify.__get__(session)
                clock = [0.]
                def query(*args):
                    if control.command.call_count == 2:
                        clock[0] = tor.HEARTBEAT_SECONDS
                    return observation()
                control.command.side_effect = query
                observe = tor.Bootstrap.observe
                def after_status(boot, *args, **kwargs):
                    result = observe(boot, *args, **kwargs)
                    if (stage != "heartbeat" and result == "ready") or (stage == "heartbeat" and boot.ready):
                        child.poll.side_effect = session.cancelled.set
                    return result
                def report(state, *_, **kwargs):
                    events.append((state, session.cancelled.is_set()))
                with patch.object(tor.Bootstrap, "observe", after_status), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                     patch.object(tor, "emit", side_effect=report):
                    self.assertEqual(session.supervise(), 2 if unresolved else 0)
                expected = [("starting", False)]
                if stage == "heartbeat":
                    expected.append(("ready", False))
                self.assertEqual(events, expected + [("blocked" if unresolved else "stopped", True)])
                self.assertEqual(session.bootstrap.ready, stage == "heartbeat")
                launch.assert_called_once()
                child.terminate.assert_called_once()
                if unresolved:
                    child.kill.assert_called_once_with()
                self.assertEqual(session.directory.exists(), unresolved)

    def test_stop_before_publication_keeps_only_terminal_reports(self):
        session, child, _, _, _, _, _ = self.fixture()
        session.child, session.bootstrap = child, tor.Bootstrap(PID)
        session.cancelled.set()
        with patch.object(tor, "emit") as write:
            for state in ("starting", "bootstrapping", "ready", "heartbeat"):
                with self.subTest(state=state), self.assertRaises(tor.Cancelled):
                    tor.Session.notify(session, state)
            write.assert_not_called()
            tor.Session.notify(session, "blocked", reason="cleanup_unconfirmed")
            tor.Session.notify(session, "stopped", reason="cancelled")
            self.assertEqual([c.kwargs["reason"] for c in write.call_args_list],
                             ["cleanup_unconfirmed", "cancelled"])

    def test_stop_during_launch_reaps_without_advertising_a_new_start(self):
        session, child, launch, _, _, events, _ = self.fixture()
        def stop(*args, **kwargs):
            session.cancelled.set()
            return child
        launch.side_effect = stop
        self.assertEqual(session.supervise(), 0)
        launch.assert_called_once()
        child.terminate.assert_called_once_with()
        session.connect.assert_not_called()
        self.assertEqual(events, [("stopped", {"reason": "cancelled"})])
        self.assertFalse(session.directory.exists())

    def test_first_verified_zero_includes_local_control_startup_time(self):
        session, _, _, listener, control, events, _ = self.fixture()
        clock = [0.]
        def connect(_):
            clock[0] = 6.844
            self.assertEqual(events, [("starting", {})])
            return control
        session.connect.side_effect = connect
        # A command while the listener is still absent isn't an authenticated
        # listener observation and must not emit an additional waiting hint.
        listener.side_effect = [None, None, 321]
        control.command.side_effect = [observation(0, "starting", "0", endpoint=""),
                                       observation(0, "starting", "0"), tor.Cancelled()]
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual(events, [("starting", {}), ("bootstrapping", {"tor_bootstrap": {"phase_seconds": 6}}),
                                  ("stopped", {"reason": "cancelled"})])

    def test_reported_circuit_without_any_listener_is_not_pending_startup(self):
        session, child, launch, listener, control, events, _ = self.fixture()
        listener.side_effect = [None, None, 321]
        control.command.side_effect = [observation(endpoint=""), observation(), tor.Cancelled()]
        self.assertEqual(session.supervise(), 1)
        self.assertEqual(events, [("starting", {}), ("blocked", {"reason": "listener_lost"})])
        control.command.assert_called_once()
        launch.assert_called_once()
        child.terminate.assert_called_once()

    def test_first_listener_appears_between_status_and_kernel_read(self):
        session, child, launch, listener, control, events, _ = self.fixture()
        # The first authenticated status still has no SOCKS endpoint when
        # captured. The child binds it before the local kernel sample.
        empty = observation(0, "starting", "0", "")
        listening = observation(0, "starting", "0")
        listener.side_effect = [None, 321, 321, 321]
        control.command.side_effect = [empty, listening, observation(), tor.Cancelled()]
        with patch.object(tor.time, "monotonic", return_value=1.):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual(events, [("starting", {}), ("bootstrapping", {}), ("ready", {}),
                                  ("stopped", {"reason": "cancelled"})])
        self.assertEqual(control.command.call_count, 4)
        self.assertTrue(all(c.args[0] == tor.QUERY for c in control.command.call_args_list))
        self.assertEqual(listener.call_count, 4)
        session.connect.assert_called_once()
        launch.assert_called_once()
        child.terminate.assert_called_once()

    def test_slow_start_keeps_one_first_listener_check_until_the_socket_appears(self):
        empty = observation(0, "starting", "0", "")
        for absent in (1, 3):
            with self.subTest(absent=absent):
                session, child, launch, listener, control, events, _ = self.fixture()
                # Status and kernel both show no listener for several polls.
                # Only the first actual bind straddles GETINFO and /proc.
                listener.side_effect = [None] * (absent + 1) + [321, 321, 321]
                control.command.side_effect = ([empty] * (absent + 1)
                                               + [observation(0, "starting", "0"),
                                                  observation(), tor.Cancelled()])
                clock = [0.]
                def sleep(seconds):
                    clock[0] += seconds
                with patch.object(tor, "POLL_SECONDS", .5), \
                     patch.object(tor.time, "sleep", side_effect=sleep), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), 0)
                self.assertEqual([s for s, _ in events], ["starting", "bootstrapping", "ready", "stopped"])
                self.assertEqual(control.command.call_count, absent + 4)
                queries = control.command.call_args_list
                self.assertEqual(queries[absent].args, (tor.QUERY, absent * .5 + tor.CONTROL_SECONDS))
                self.assertEqual(queries[absent + 1].args, queries[absent].args)
                session.connect.assert_called_once()
                launch.assert_called_once()
                child.terminate.assert_called_once()

    def test_first_bind_recheck_requires_an_uninterrupted_initial_state(self):
        empty = observation(0, "starting", "0", "")
        warning = dict(empty, **{"status/bootstrap-phase": "WARN BOOTSTRAP PROGRESS=0 TAG=starting"})
        for before, second, inode, outcome in (
                (warning, observation(), 321, "listener_lost"),
                (observation(1, "conn_pt", "0", ""), observation(), 321, "listener_lost"),
                (empty, empty, 321, "listener_lost"),
                (empty, observation(), None, "listener_changed"),
                (empty, observation(), 322, "listener_changed")):
            with self.subTest(previous=before, inode=inode):
                session, _, launch, listener, control, events, _ = self.fixture()
                listener.side_effect = [None, None, 321, inode]
                control.command.side_effect = [before, empty, second, observation()]
                self.assertEqual(session.supervise(), 1)
                self.assertEqual(events, [("starting", {}), ("blocked", {"reason": outcome})])
                self.assertEqual(control.command.call_count, 3 if before == empty else 2)
                session.connect.assert_called_once()
                launch.assert_called_once()

    def test_listener_recheck_never_reopens_a_loss_or_accepts_an_ambiguous_initial_record(self):
        empty = observation(0, "starting", "0", "")
        for initial, reason in (([observation(0, "starting", "0"), empty], "listener_lost"),
                                ([dict(empty, **{"process/pid": "1025"})], "control_identity"),
                                ([dict(empty, extra="unexpected")], "control_identity"),
                                ([observation(0, "starting", "1", "")], "listener_lost"),
                                ([observation(0, "starting", "0", "127.0.0.1:19050")], "listener_lost"),
                                ([observation(1, "conn_pt", "0", "")], "listener_lost"),
                                ([observation(100, "done", "1", "")], "listener_lost"),
                                ([dict(empty, **{"status/bootstrap-phase":
                                  "WARN BOOTSTRAP PROGRESS=0 TAG=starting"})], "listener_lost")):
            with self.subTest(initial=initial):
                session, _, launch, listener, control, events, _ = self.fixture()
                listener.side_effect = [None] + [321] * 3
                control.command.side_effect = [*initial, observation()]
                self.assertEqual(session.supervise(), 1)
                self.assertEqual(events[-1], ("blocked", {"reason": reason}))
                self.assertFalse(session.bootstrap.ready)
                self.assertEqual(control.command.call_count, len(initial))
                launch.assert_called_once()

    def test_first_listener_recheck_is_single_bounded_and_cancellable(self):
        empty = observation(0, "starting", "0", "")
        for second, index, outcome in ((empty, 321, "listener_lost"),
                                       (observation(), 322, "listener_changed"),
                                       (observation(), None, "listener_changed"),
                                       (dict(observation(), **{"process/pid": "1025"}), 321, "control_identity"),
                                       (observation(), 321, "cancelled"),
                                       (observation(), 321, "control_timeout")):
            with self.subTest(outcome=outcome, index=index):
                session, _, launch, listener, control, events, _ = self.fixture()
                listener.side_effect = [None, 321, index]
                clock = [0.]
                def reply(*_):
                    if control.command.call_count == 1:
                        clock[0] = 1.5
                        return empty
                    if outcome == "cancelled":
                        session.cancelled.set()
                    if outcome == "control_timeout":
                        clock[0] = tor.CONTROL_SECONDS
                    return second
                control.command.side_effect = reply
                with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), int(outcome != "cancelled"))
                self.assertEqual([c.args for c in control.command.call_args_list],
                                 [(tor.QUERY, tor.CONTROL_SECONDS)] * 2)
                final = "stopped" if outcome == "cancelled" else "blocked"
                self.assertEqual(events, [("starting", {}), (final, {"reason": outcome})])
                self.assertFalse(session.bootstrap.ready)
                session.connect.assert_called_once()
                launch.assert_called_once()

    def test_bootstrap_poll_sleep_stops_at_absolute_cutoff(self):
        session, _, launch, listener, control, events, _ = self.fixture()
        session.timeout = 1
        listener.side_effect = [None, 321]
        clock = [0.]
        def status(*args):
            clock[0] = .9375
            return observation(50, "loading_descriptors", "0")
        control.command.side_effect = status
        with patch.object(tor, "POLL_SECONDS", .5), \
             patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
             patch.object(tor.time, "sleep", side_effect=lambda dt: clock.__setitem__(0, clock[0] + dt)) as sleep:
            self.assertEqual(session.supervise(), 1)
        self.assertEqual(events[-1], ("blocked", {"reason": "bootstrap_timeout"}))
        sleep.assert_called_once_with(.0625)
        self.assertEqual(clock[0], 1.)
        control.command.assert_called_once()
        launch.assert_called_once()

    def test_slow_pinned_directory_sample_does_not_hide_last_timely_circuit(self):
        for result in ("ready", "rebound", "no_circuit", "late", "cancelled"):
            with self.subTest(result=result):
                session, _, launch, listener, control, events, _ = self.fixture()
                listener.side_effect = [None, 321, 321, 322 if result == "rebound" else 321]
                clock, starts = [0.], []
                def connect(until):
                    clock[0] = until - 1.25
                    return control
                def status(*args):
                    starts.append(clock[0])
                    if len(starts) == 2:
                        clock[0] += .375
                    if len(starts) <= 2:
                        return observation(50, "loading_descriptors", "0")
                    if result == "late":
                        clock[0] = session.timeout
                    return observation(circuit="0" if result == "no_circuit" else "1")
                def sleep(seconds):
                    clock[0] += seconds
                    if result == "cancelled" and len(starts) == 2:
                        session.cancelled.set()
                def record(state, **details):
                    events.append((state, details))
                    if state == "ready":
                        session.cancelled.set()
                session.connect.side_effect = connect
                session.notify = record
                control.command.side_effect = status
                with patch.object(tor, "POLL_SECONDS", .5), \
                     patch.object(tor.time, "sleep", side_effect=sleep), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    code = session.supervise()
                self.assertEqual(starts, [28.75, 29.25] if result == "cancelled" else [28.75, 29.25, 29.75])
                self.assertEqual(any(state == "ready" for state, _ in events), result == "ready")
                self.assertEqual(code, int(result not in ("ready", "cancelled")))
                expected = {"ready": "cancelled", "cancelled": "cancelled", "rebound": "listener_changed"}
                self.assertEqual(events[-1][1]["reason"], expected.get(result, "bootstrap_timeout"))
                self.assertLessEqual(clock[0], session.timeout)
                launch.assert_called_once()

    def test_directory_sampling_never_catches_up_or_shortens_a_fresh_recheck(self):
        session, _, launch, listener, control, events, _ = self.fixture()
        clock, starts = [0.], []
        building = observation(95, "circuit_create", "0")
        warn = dict(building, **{"status/bootstrap-phase": "WARN BOOTSTRAP PROGRESS=95 TAG=circuit_create"})
        replies = iter([
            (0., observation(30, "loading_status", "0")),
            (1.25, building),  # More than two poll intervals. One next sample, no backlog.
            (0., building),
            (.25, warn),       # Back off normally following a warning.
            (2.25, observation()),  # This completion is stale. Recheck immediately.
            (0., building),         # The recheck is not ready. No extra immediate query.
            (.25, observation()),
        ])
        listener.side_effect = [None] + [321] * 7
        def query(*args):
            starts.append(clock[0])
            try:
                elapsed, fields = next(replies)
            except StopIteration:
                raise tor.Cancelled
            clock[0] += elapsed
            return fields
        control.command.side_effect = query
        with patch.object(tor, "POLL_SECONDS", .5), \
             patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
             patch.object(tor.time, "sleep", side_effect=lambda dt: clock.__setitem__(0, clock[0] + dt)):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual(starts, [0., .5, 1.75, 2.25, 3., 5.25, 5.75, 6.5])
        self.assertEqual([state for state, _ in events][-2:], ["ready", "stopped"])
        self.assertEqual(sum(state == "ready" for state, _ in events), 1)
        launch.assert_called_once()

    def test_progress_in_long_phase_preserves_first_five_second_feedback(self):
        session, _, launch, listener, control, events, _ = self.fixture()
        session.timeout = 420
        clock = [0.]
        # A change from 45% to 50% after about four seconds must not postpone
        # the first elapsed hint to the ninth second of the descriptor phase.
        first = observation(45, "requesting_descriptors", "0")
        next_step = observation(50, "loading_descriptors", "0")
        timeline = iter([(73.428, first), (77.575, next_step), (78.50, next_step),
                         (82.60, next_step), (83.60, next_step), (84., observation(75, "enough_dirinfo", "0"))])
        listener.side_effect = [None] + [321] * 6
        def step(*_):
            try:
                clock[0], value = next(timeline)
            except StopIteration:
                raise tor.Cancelled
            return value
        control.command.side_effect = step
        session.notify = tor.Session.notify.__get__(session)
        def record(state, pid, progress, **info):
            events.append((state, progress, info.get("tor_bootstrap", {}).get("phase_seconds")))
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), patch.object(tor, "emit", record):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual([(pct, age) for state, pct, age in events if state == "bootstrapping"],
                         [(45, None), (50, None), (50, 5), (50, 10), (75, None)])
        self.assertFalse(any(state in ("ready", "heartbeat") for state, *_ in events))
        self.assertEqual(control.command.call_count, 7)
        launch.assert_called_once()

    def test_reconnect_uses_only_public_files_and_still_needs_new_control_and_circuit(self):
        session, child, launch, _, control, events, untouched = self.fixture()
        docs, _ = public_sample_files()
        child.returncode = 0
        session.reuse_public_directory = True
        def first(directory, *, seeded):
            self.assertFalse(seeded)
            (directory / "cache").mkdir(mode=0o700)
            for name, data in zip(tor.PUBLIC_FILES, docs):
                write_fixture(directory / "cache" / name, data)
            write_fixture(directory / "cookie", b"private-cookie")
            return child
        launch.side_effect = first
        def close_when_ready(state, **details):
            events.append((state, details))
            if state == "ready":
                session.cancelled.set()
        session.notify = close_when_ready
        with patch.object(tor, "private_tmpfs", return_value=True):
            self.assertEqual(session.supervise(), 0)
        self.assertFalse(session.directory.exists())
        self.assertTrue((session.root / tor.PUBLIC_NAME).is_file())
        self.assertEqual(untouched.read_text(), "retain")
        self.assertEqual(control.command.call_count, 1)
        self.assertEqual(events[-1], ("stopped", {"reason": "cancelled"}))

        retry, new_child, new_launch, _, new_control, new_events, _ = self.fixture()
        retry.root, retry.reuse_public_directory = session.root, True
        def again(directory, *, seeded):
            self.assertTrue(seeded)
            self.assertNotEqual(directory, session.directory)
            self.assertEqual({p.name for p in directory.iterdir()}, {"cache"})
            self.assertEqual(tuple((directory / "cache" / name).read_bytes()
                                   for name in tor.PUBLIC_FILES), installed_docs(docs))
            return new_child
        new_launch.side_effect = again
        new_control.command.side_effect = [observation(100, circuit="0"), tor.Blocked("control_closed")]
        with patch.object(tor, "private_tmpfs", return_value=True):
            self.assertEqual(retry.supervise(), 1)
        self.assertEqual(new_events, [("starting", {}), ("bootstrapping", {}),
                                      ("blocked", {"reason": "control_closed"})])
        retry.connect.assert_called_once()
        self.assertEqual(new_launch.call_count, 1)
        self.assertTrue((session.root / tor.PUBLIC_NAME).is_file())

    def test_no_publication_without_authenticated_ready_and_clean_stop(self):
        for failure in ("cancelled_early", "listener_changed", "child_failed", "plugin_unresolved"):
            with self.subTest(failure=failure):
                session, child, launch, _, control, events, _ = self.fixture()
                session.reuse_public_directory = True
                child.returncode = 1 if failure == "child_failed" else 0
                if failure == "cancelled_early":
                    control.command.return_value = observation(50, "loading_descriptors", "0")
                def stop(state, **details):
                    if failure != "listener_changed" and state in ("ready", "bootstrapping"):
                        session.cancelled.set()
                    events.append((state, details))
                session.notify = stop
                selection = tor.BridgeSelection("obfs4", b"synthetic")
                with patch.object(tor, "read_bridge_settings", return_value=selection), \
                     patch.object(tor, "private_tmpfs", return_value=True), \
                     patch.object(tor, "prepare_transport"), \
                     patch.object(tor, "transports_reaped", return_value=failure != "plugin_unresolved"), \
                     patch.object(tor.PublicDirectory, "refresh") as refresh:
                    expected = {"listener_changed": 1, "plugin_unresolved": 2}.get(failure, 0)
                    self.assertEqual(session.supervise(), expected)
                    refresh.assert_not_called()
                self.assertEqual(launch.call_count, 1)
                self.assertEqual(session.directory.exists(), failure == "plugin_unresolved")
                if failure == "plugin_unresolved":
                    self.assertEqual(events[-1], ("blocked", {"reason": "cleanup_unconfirmed"}))

    def test_default_off_or_non_tmpfs_cold_only_with_original_route(self):
        for enabled in (False, True):
            session, _, launch, _, _, _, _ = self.fixture()
            session.reuse_public_directory = enabled
            with patch.object(tor, "private_tmpfs", return_value=False) as check_mount, \
                 patch.object(tor, "PublicDirectory") as public:
                session.supervise()
                self.assertEqual(check_mount.call_count, int(enabled))
                public.assert_not_called()
            launch.assert_called_once_with(session.directory, seeded=False)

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
                prepare.assert_called_once_with("webtunnel", check=ANY)
                self.assertTrue(callable(prepare.call_args.kwargs["check"]))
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

    def test_public_seed_timeout_before_launch_is_a_local_startup_failure(self):
        for bridged in (True, False):
            with self.subTest(bridged=bridged):
                session, _, launch, _, _, events, untouched = self.fixture()
                session.reuse_public_directory = True
                choice = tor.BridgeSelection("webtunnel", b"test") if bridged else None
                clock = [0.]
                def late(*args, check):
                    clock[0] = float(session.timeout)
                    check()
                with patch.object(tor, "read_bridge_settings", return_value=choice), \
                     patch.object(tor, "prepare_transport"), \
                     patch.object(tor, "private_tmpfs", return_value=True), \
                     patch.object(tor.PublicDirectory, "install", side_effect=late), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), 1)
                self.assertEqual(events, [("blocked", {"reason": "control_startup_timeout"})])
                launch.assert_not_called()
                session.connect.assert_not_called()
                self.assertFalse(session.directory.exists())
                self.assertEqual(untouched.read_text(), "retain")

    def test_absent_local_control_and_cookie_do_not_open_sockets_or_blame_the_bridge(self):
        session, child, _, _, _, _, _ = self.fixture()
        session.child, session.directory = child, session.root
        info = Mock(st_mode=stat.S_IFSOCK | 0o700, st_uid=os.geteuid())
        for bridged in (True, False):
            session.bridged = bridged
            session.bootstrap = tor.Bootstrap(PID, bridged)
            for waiting_for in ('socket', 'cookie', 'accept'):
                clock = [0.]
                def wait(seconds):
                    clock[0] += seconds
                with self.subTest(bridged=bridged, waiting_for=waiting_for), \
                     patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
                     patch.object(session.cancelled, 'wait', side_effect=wait), \
                     patch.object(Path, 'lstat', return_value=info) as metadata, \
                     patch.object(tor, 'read_cookie', return_value=COOKIE) as cookie, \
                     patch.object(tor.socket, 'socket') as new_socket:
                    missing = FileNotFoundError(tor.errno.ENOENT, 'pending')
                    if waiting_for == 'socket':
                        metadata.side_effect = missing
                    elif waiting_for == 'cookie':
                        cookie.side_effect = missing
                    wire = new_socket.return_value
                    wire.connect.side_effect = ConnectionRefusedError(tor.errno.ECONNREFUSED, 'pending')
                    with self.assertRaises(tor.Blocked) as failed:
                        tor.Session.connect(session, .25)
                    self.assertEqual((str(failed.exception), new_socket.call_count, round(clock[0], 3)),
                                     ('control_startup_timeout', 3 if waiting_for == 'accept' else 0, .25))
                    wire.sendall.assert_not_called()
                    self.assertEqual(wire.close.call_count, new_socket.call_count)
            with self.assertRaises(tor.Blocked) as failed:
                session.check(time.monotonic() - 1)
            self.assertEqual(str(failed.exception), 'bridge_bootstrap_timeout' if bridged else 'bootstrap_timeout')

    def test_startup_deadline_after_launch_reaps_without_contacting_bridge(self):
        session, child, launch, _, _, events, _ = self.fixture()
        clock = [0.]
        def start(*args, **kwargs):
            clock[0] = session.timeout
            return child
        launch.side_effect = start
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
            self.assertEqual(session.supervise(), 1)
        self.assertEqual(events, [("blocked", {"reason": "control_startup_timeout"})])
        session.connect.assert_not_called()
        child.terminate.assert_called_once_with()

    def test_cancel_at_local_cookie_read_prevents_even_the_control_connection(self):
        session, child, _, _, _, _, _ = self.fixture()
        session.child, session.directory = child, session.root
        session.bootstrap = tor.Bootstrap(PID)
        def stopped(_):
            session.cancelled.set()
            return COOKIE
        info = Mock(st_mode=stat.S_IFSOCK | 0o700, st_uid=os.geteuid())
        with patch.object(tor.socket, 'socket') as new_socket, \
             patch.object(Path, 'lstat', return_value=info), patch.object(tor, 'read_cookie', side_effect=stopped):
            with self.assertRaises(tor.Cancelled):
                tor.Session.connect(session, time.monotonic() + 5)
            new_socket.assert_not_called()

    def test_local_reply_timeout_at_absolute_cutoff_reports_the_actual_command(self):
        replies = (PROTOCOL_INFO, b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                   b"250 OK\r\n", b"250 OK\r\n")
        expected = ("control_startup_timeout", "control_auth_timeout", "control_identity_timeout",
                    "control_identity_timeout", "control_enable_timeout", "bridge_bootstrap_timeout")
        commands = [b"PROTOCOLINFO", b"AUTHENTICATE", b"GETINFO", b"TAKEOWNERSHIP", b"SETCONF", b"GETINFO"]
        for step, reason in (*enumerate(expected), (1, "owner_closed"), (4, "cancelled")):
            with self.subTest(step=step, reason=reason):
                session, child, _, _, _, _, _ = self.fixture()
                session.child, session.directory = child, session.root
                session.bridged, session.bootstrap = True, tor.Bootstrap(PID, True)
                info = Mock(st_mode=stat.S_IFSOCK | 0o700, st_uid=os.geteuid())
                wire = Mock()
                wire.getsockopt.return_value = struct.pack("3i", PID, os.geteuid(), 1)
                clock = [0.]
                def read(_):
                    index = wire.sendall.call_count - 1
                    if index == step:
                        clock[0] = .2
                        if reason == "owner_closed":
                            session.watcher.poll.return_value = [(1, tor.select.POLLHUP)]
                        if reason == "cancelled":
                            session.cancelled.set()
                        raise TimeoutError
                    return replies[index]
                wire.recv.side_effect = read
                with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                     patch.object(tor.socket, "SO_PEERCRED", 17, create=True), \
                     patch.object(tor.socket, "socket", return_value=wire), \
                     patch.object(Path, "lstat", return_value=info), \
                     patch.object(tor, "read_cookie", return_value=COOKIE):
                    with self.assertRaises(tor.Cancelled if reason == "cancelled" else tor.Blocked) as error:
                        control = tor.Session.connect(session, .2)
                        try:
                            control.command(tor.QUERY, .2)
                        finally:
                            control.sock.close()
                if reason != "cancelled":
                    self.assertEqual(str(error.exception), reason)
                self.assertEqual([call.args[0].split()[0] for call in wire.sendall.call_args_list],
                                 commands[:step + 1])
                self.assertFalse(session.bootstrap.ready)
                wire.close.assert_called_once()

    def test_stop_or_deadline_after_ownership_prevents_network_enable(self):
        for point in ("owner_poll", "settimeout", "deadline", "stop_and_deadline"):
            with self.subTest(point=point):
                session, child, _, _, _, _, _ = self.fixture()
                session.child, session.directory = child, session.root
                session.bootstrap = tor.Bootstrap(PID)
                wire = Mock()
                wire.getsockopt.return_value = struct.pack("3i", PID, os.geteuid(), 1)
                wire.recv.side_effect = [PROTOCOL_INFO, b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
                                         b"250 OK\r\n", b"250 OK\r\n"]
                clock = [0.]
                def signal(*args):
                    if wire.recv.call_count == 4:
                        if point in ("deadline", "stop_and_deadline"):
                            clock[0] = tor.CONTROL_SECONDS
                        if point != "deadline":
                            session.cancelled.set()
                (child.poll if point == "owner_poll" else wire.settimeout).side_effect = signal
                info = Mock(st_mode=stat.S_IFSOCK | 0o700, st_uid=os.geteuid())
                with patch.object(tor.socket, "SO_PEERCRED", 17, create=True), \
                     patch.object(tor.socket, "socket", return_value=wire), \
                     patch.object(Path, "lstat", return_value=info), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                     patch.object(tor, "read_cookie", return_value=COOKIE), \
                     self.assertRaises((tor.Blocked, tor.Cancelled)) as error:
                    tor.Session.connect(session, 420.)
                if point == "deadline":
                    self.assertEqual(str(error.exception), "control_enable_timeout")
                else:
                    self.assertIsInstance(error.exception, tor.Cancelled)
                self.assertEqual([call.args[0].split()[0] for call in wire.sendall.call_args_list],
                                 [b"PROTOCOLINFO", b"AUTHENTICATE", b"GETINFO", b"TAKEOWNERSHIP"])
                wire.close.assert_called_once()

    def test_partial_startup_retries_only_before_auth_on_a_fresh_control_socket(self):
        session, child, _, _, _, _, _ = self.fixture()
        session.child = child
        session.directory = session.root
        session.bootstrap = tor.Bootstrap(PID)
        first, second = Mock(), Mock()
        first.connect.side_effect = ConnectionRefusedError(tor.errno.ECONNREFUSED, "refused")
        second.recv.side_effect = [PROTOCOL_INFO, b"250 OK\r\n", b"250-process/pid=1024\r\n250 OK\r\n",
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
        self.assertEqual(second.sendall.call_count, 5)
        self.assertEqual(second.sendall.call_args_list[0].args[0], b"PROTOCOLINFO 1\r\n")
        self.assertEqual(second.getsockopt.call_count, 2)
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
        prepare.assert_called_once_with("obfs4", check=ANY)
        self.assertTrue(callable(prepare.call_args.kwargs["check"]))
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
