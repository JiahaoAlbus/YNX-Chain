#!/usr/bin/python3 -I
"""One foreground, fail-closed Tor backend for an isolated Debian browser.

The privileged owner supplies a private runtime directory and fences the
browser at the network layer. Only that owner may publish the 19050 relay.
stdout is an untrusted-data-free JSON lines lease, never a Tor log stream.
"""
from __future__ import annotations

import signal

# A close or link loss can reach the controller while the emulated guest
# is still importing the standard library. Only the standalone controller
# may take these signals: the isolated uplink also imports this module.
_startup_cancelled = False
if __name__ == "__main__":
    def _remember_stop(*_):
        global _startup_cancelled
        _startup_cancelled = True

    signal.signal(signal.SIGTERM, _remember_stop)
    signal.signal(signal.SIGINT, _remember_stop)

import argparse
import base64
from contextlib import ExitStack
from datetime import datetime, timezone
import errno
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import select
import shlex
import shutil
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
from typing import NamedTuple


TOR = "/usr/bin/tor"
OBFS4 = "/usr/bin/obfs4proxy"
LYREBIRD = "/usr/lib/ynx-browser/lyrebird"
LYREBIRD_SHA256 = "7c6025f929cb747f73e561df20565b4699ac437ff5e7af0818836df3ae725936"
DEBIAN_CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt"
ISRG_X1_SHA256 = "96bcec06264976f37460779acf28c5a7cfe8a3c0aae11a8ffcee05c0bddf08c6"
# The reviewed Expert Bundle 16.0 pt_config.json. Trust only the explicitly
# selected bridge list, never executable paths, commands or a recommended default.
PUBLIC_BRIDGES_SHA256 = "2f7cf039710e96b70ea7d45473b905f9a6ce9a8b65e9f03e2507135ae8c75407"
BRIDGE_LIMIT = 65536
HOST = "127.0.0.1"
PORT = 19051
LISTENER = f"{HOST}:{PORT}"
TOR_ROOT = Path("/run/ynx-tor")
BOOT_PUBLIC_ROOT = Path("/run/ynx-tor-public")
BOOT_PUBLIC_USER = "ynx-net-tor"
CHAIN_ROOT = Path("/run/ynx-chain")
CHAIN_USER = "ynx-net-chain"
CHAIN_UPSTREAM_PORT = 19052
CHAIN_UPSTREAM = f"{HOST}:{CHAIN_UPSTREAM_PORT}"
POLL_SECONDS = 0.5
BOOTSTRAP_REPORT_SECONDS = 5.0
HEARTBEAT_SECONDS = 2.0
CONTROL_SECONDS = 2.0
CONTROL_POLL_SECONDS = 0.20
# The socket can appear before Tor serves AUTH. The network is still disabled.
COLD_AUTH_SECONDS = 8.0
# Under TCG the control socket may accept while Tor is still busy starting.
# PROTOCOLINFO is a one-shot readiness check, never authority to use Tor.
# The parent, cancellation, bootstrap, AUTH and live traffic budgets still apply.
COLD_PROTOCOL_SECONDS = 18.0
# A validated directory restored for this boot adds synchronous parsing
# before Tor services its control socket under emulation. Only this one
# pre-auth exchange can use the extra time, still inside the absolute
# bootstrap deadline and with DisableNetwork set.
SEEDED_PROTOCOL_SECONDS = 32.0
# Tor can start processing network data between two GETINFO observations.
# This bound is for a pinned listener before the first circuit only. It
# never extends a live lease, an ownership check or the bootstrap deadline.
DIRECTORY_POLL_SECONDS = 8.0
MAX_CONTROL_BYTES = 16384
PUBLIC_CHECKPOINT_INTERVAL = 300.0
PUBLIC_CHECKPOINT_BUDGET = 1.0
PUBLIC_CHECKPOINT_RETRY = 10.0
PUBLIC_IO_BLOCK = 256 << 10


class Blocked(Exception):
    """Only fixed local reason codes may reach the parent."""


class Cancelled(Exception):
    pass


class StopRequest:
    """The supervisor is single-threaded, including its Python signal handlers.

    Event.set() would acquire the same non-reentrant condition that Event.wait()
    can already hold when SIGTERM arrives. A signal only latches this flag.
    Ordinary sleeps are bounded by POLL_SECONDS, control reads check separately.
    """

    def __init__(self):
        self.requested = False

    def set(self):
        self.requested = True

    def take_signals(self):
        for signum in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signum, lambda *_: self.set())
        # Read the old latch only after both replacements. A stop during
        # handoff is then covered by either the old or the new handler.
        if _startup_cancelled:
            self.set()

    def is_set(self):
        return self.requested

    def wait(self, seconds):
        if seconds > 0 and not self.requested:
            time.sleep(seconds)


class BridgeSelection(NamedTuple):
    method: str
    options: bytes
    front: str | None = None

    def __repr__(self) -> str:
        return f"BridgeSelection(method={self.method!r}, options=<redacted>)"


def numeric_endpoint(endpoint: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    match = re.fullmatch(r"([0-9.]+|\[[0-9A-Fa-f:]+\]):([1-9][0-9]{0,4})", endpoint)
    if not match or int(match[2]) > 65535:
        raise Blocked("bridge_config")
    try:
        address = ipaddress.ip_address(match[1].strip("[]"))
    except ValueError:
        raise Blocked("bridge_config") from None
    if address.version == 6 and address.ipv4_mapped is not None:
        raise Blocked("bridge_config")
    return address


def bridge_line(raw: str) -> str:
    """Canonical subset of obfs4 bridge lines, safe for a quoted control value."""
    if (not isinstance(raw, str) or len(raw) > 4096 or not raw.isascii()
            or not raw.isprintable()):
        raise Blocked("bridge_config")
    parts = raw.split()
    if parts and parts[0].lower() == "bridge":
        parts = parts[1:]
    if len(parts) != 5 or parts[0] != "obfs4":
        raise Blocked("bridge_config")
    _, endpoint, fingerprint, cert, mode = parts
    fingerprint = fingerprint.removeprefix("$")
    address = numeric_endpoint(endpoint)
    if not address.is_global or address.is_multicast or address.is_reserved:
        raise Blocked("bridge_config")
    if (not re.fullmatch(r"[0-9A-Fa-f]{40}", fingerprint)
            or not re.fullmatch(r"cert=[A-Za-z0-9+/]{70}", cert)
            or mode not in {"iat-mode=0", "iat-mode=1", "iat-mode=2"}):
        raise Blocked("bridge_config")
    encoded = cert[5:].encode("ascii")
    if base64.b64encode(base64.b64decode(encoded + b"==")).rstrip(b"=") != encoded:
        raise Blocked("bridge_config")
    return f"obfs4 {endpoint} {fingerprint} {cert} {mode}"


def check_https_host(host: str) -> None:
    labels = host.lower().split(".")
    if (len(host) > 253 or len(labels) < 2 or not re.fullmatch(r"[a-z]{2,63}", labels[-1])
            or labels[-1] in {"local", "localhost", "internal", "onion", "arpa", "lan"}
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in labels)):
        raise Blocked("bridge_config")


def https_bridge_line(raw: str, method: str) -> str:
    """Permit one publisher-pinned meek profile or an administrator's WebTunnel."""
    if (not isinstance(raw, str) or len(raw) > 4096 or not raw.isascii()
            or not raw.isprintable()):
        raise Blocked("bridge_config")
    fields = raw.split()
    if method == "meek_lite":
        # Pinning the complete publisher file in bridge_settings is mandatory.
        if (len(fields) != 5 or fields[0] != method or fields[4] != "utls=HelloRandomizedALPN"
                or not fields[2].startswith("url=https://") or not fields[3].startswith("front=")
                or " ".join(fields) != raw):
            raise Blocked("bridge_config")
        numeric_endpoint(fields[1])
        check_https_host(fields[2].removeprefix("url=https://"))
        check_https_host(fields[3].removeprefix("front="))
        return raw

    if fields and fields[0].lower() == "bridge":
        fields = fields[1:]
    if (method != "webtunnel" or len(fields) not in (4, 5) or fields[0] != method
            or not re.fullmatch(r"[A-Fa-f0-9]{40}", fields[2])
            or (len(fields) == 5 and not re.fullmatch(r"(?:ver|version)=[0-9]{1,3}(?:\.[0-9]{1,3}){2}", fields[4]))):
        raise Blocked("bridge_config")
    # WebTunnel uses a placeholder OR address. Its TLS destination, certificate
    # name and HTTP host must all come from the same explicit HTTPS URL.
    address = numeric_endpoint(fields[1])
    if (address.is_loopback or address.is_multicast or address.is_unspecified
            or address.is_link_local or address.is_reserved):
        raise Blocked("bridge_config")
    match = re.fullmatch(r"url=https://([a-zA-Z0-9.-]+)(?::([1-9][0-9]{0,4}))?/([a-zA-Z0-9_~./-]+)", fields[3])
    if (not match or (match[2] is not None and int(match[2]) > 65535)
            or any(s in {"", ".", ".."} for s in match[3].split("/"))):
        raise Blocked("bridge_config")
    check_https_host(match[1])
    return " ".join(fields)


def parse_selection(blob: bytes, *, public: bool, method: str) -> BridgeSelection:
    def unique(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise Blocked("bridge_config")
        return obj

    if (not 0 < len(blob) <= BRIDGE_LIMIT
            or method not in ("obfs4", "meek_lite" if public else "webtunnel")):
        raise Blocked("bridge_config")
    if public and hashlib.sha256(blob).hexdigest() != PUBLIC_BRIDGES_SHA256:
        raise Blocked("bridge_public_digest")
    try:
        obj = json.loads(blob.decode("utf-8"), object_pairs_hook=unique)
        if public:
            lines = obj["bridges"]["meek" if method == "meek_lite" else "obfs4"]
        else:
            schema = "ynx-private-tor-webtunnel-v1" if method == "webtunnel" else "ynx-private-tor-bridges-v1"
            if (not isinstance(obj, dict) or set(obj) != {"schema", method}
                    or obj["schema"] != schema):
                raise Blocked("bridge_config")
            lines = obj[method]
    except (ValueError, KeyError, TypeError, RecursionError):
        raise Blocked("bridge_config") from None
    if not isinstance(lines, list) or not 1 <= len(lines) <= 32:
        raise Blocked("bridge_config")
    if method == "meek_lite" and len(lines) != 1:
        raise Blocked("bridge_config")
    executable = OBFS4 if method == "obfs4" else LYREBIRD
    canonical = [bridge_line(line) if method == "obfs4" else https_bridge_line(line, method) for line in lines]
    entries = " ".join(f'Bridge="{line}"' for line in canonical)
    options = f'UseBridges=1 ClientTransportPlugin="{method} exec {executable}" {entries}'.encode("ascii")
    front = canonical[0].split()[3].removeprefix("front=") if method == "meek_lite" else None
    return BridgeSelection(method, options, front)


def bridge_settings(blob: bytes, *, public: bool, method: str = "obfs4") -> bytes:
    return parse_selection(blob, public=public, method=method).options


def read_bridge_settings(*, chain_only: bool = False) -> BridgeSelection | None:
    """Only a missing administrator selection permits normal unbridged Tor."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    with ExitStack() as stack:
        def directory(name, parent=None):
            fd = os.open(name, flags | os.O_DIRECTORY, dir_fd=parent)
            stack.callback(os.close, fd)
            info = os.fstat(fd)
            if info.st_uid != 0 or info.st_mode & 0o022:
                raise Blocked("bridge_owner")
            return fd

        try:
            etc = directory("/etc")
            try:
                config = directory("ynx-browser", etc)
            except FileNotFoundError:
                return None
            before = os.fstat(config).st_ctime_ns
            selected = []
            for name in ("tor-bridges.json", "tor-https-bridges.json"):
                try:
                    fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=config)
                except FileNotFoundError:
                    continue
                stack.callback(os.close, fd)
                selected.append((name, fd))
            if os.fstat(config).st_ctime_ns != before:
                raise Blocked("bridge_input")
            if not selected:
                return None
            if len(selected) != 1:
                raise Blocked("bridge_selection_conflict")
            name, fd = selected[0]
            info = os.fstat(fd)
            mode = stat.S_IMODE(info.st_mode)
            public = mode in (0o444, 0o644) and info.st_gid == 0
            private = mode in (0o440, 0o640) and info.st_gid == os.getegid()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
                    or not (public or private)):
                raise Blocked("bridge_owner")
            if chain_only and (name != "tor-https-bridges.json" or not public):
                raise Blocked("chain_bridge_required")
            blob = os.read(fd, BRIDGE_LIMIT + 1)
            if len(blob) != info.st_size or os.fstat(fd).st_ctime_ns != info.st_ctime_ns:
                raise Blocked("bridge_config")
            method = "obfs4" if name == "tor-bridges.json" else ("meek_lite" if public else "webtunnel")
            return parse_selection(blob, public=public, method=method)
        except OSError:
            raise Blocked("bridge_input") from None


def chain_bridge() -> BridgeSelection:
    choice = read_bridge_settings(chain_only=True)
    if not choice or choice.method != "meek_lite" or not choice.front:
        raise Blocked("chain_bridge_required")
    return choice


def chain_target() -> tuple[str, int]:
    """The broker must allow only this exact SOCKS5 domain CONNECT via Nym."""
    # Lyrebird dials the front. The original URL host is inside the TLS
    # request. Neither hostname should be resolved on this machine.
    return chain_bridge().front, 443


def _unlimited():
    pass


def verify_lyrebird(*, check=_unlimited) -> None:
    """Only the pinned, administrator-installed program may be run by Tor."""
    try:
        for parent in Path(LYREBIRD).parents:
            directory = os.stat(parent, follow_symlinks=False)
            if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != 0
                    or directory.st_mode & 0o022):
                raise Blocked("bridge_plugin")
        fd = os.open(LYREBIRD, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
                    or info.st_mode & 0o6022 or not 0 < info.st_size <= 80 * 1024 * 1024
                    or not os.access(LYREBIRD, os.X_OK)):
                raise Blocked("bridge_plugin")
            digest = hashlib.sha256()
            remaining = info.st_size
            while remaining:
                check()
                chunk = os.read(fd, min(remaining, 256 * 1024))
                if not chunk:
                    raise Blocked("bridge_plugin_digest")
                digest.update(chunk)
                remaining -= len(chunk)
            check()
            current = os.stat(LYREBIRD, follow_symlinks=False)
            if (not os.path.samestat(info, current) or current.st_ctime_ns != info.st_ctime_ns
                    or digest.hexdigest() != LYREBIRD_SHA256):
                raise Blocked("bridge_plugin_digest")
        finally:
            os.close(fd)
    except FileNotFoundError:
        raise Blocked("bridge_plugin_missing") from None
    except OSError:
        raise Blocked("bridge_plugin") from None


def check_guest_trust(method: str) -> None:
    # Upstream meek_lite appends ISRG Root X1 for legacy Android. Require that
    # same certificate to be trusted already by the Debian guest.
    try:
        import ssl
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cafile=DEBIAN_CA_BUNDLE)
        anchors = context.get_ca_certs(binary_form=True)
    except (ImportError, OSError, ValueError):
        raise Blocked("bridge_tls_trust") from None
    if not anchors or (method == "meek_lite"
                       and not any(hashlib.sha256(der).hexdigest() == ISRG_X1_SHA256 for der in anchors)):
        raise Blocked("bridge_tls_trust")


def verify_obfs4() -> None:
    try:
        info = os.stat(OBFS4, follow_symlinks=False)
    except FileNotFoundError:
        raise Blocked("bridge_plugin_missing") from None
    except OSError:
        raise Blocked("bridge_plugin") from None
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o6022
            or not os.access(OBFS4, os.X_OK)):
        raise Blocked("bridge_plugin")


def prepare_transport(method: str = "obfs4", *, check=_unlimited) -> None:
    """Verify one selected plugin and adopt orphaned transports on Linux."""
    if method == "obfs4":
        verify_obfs4()
    elif method in ("meek_lite", "webtunnel"):
        verify_lyrebird(check=check)
        check_guest_trust(method)
    else:
        raise Blocked("bridge_config")
    check()
    # This foreground supervisor is dedicated to exactly one Tor child. If
    # Tor exits first, its managed plugin must be reaped before directory removal.
    import ctypes
    pr_set_child_subreaper = 36
    if ctypes.CDLL(None).prctl(pr_set_child_subreaper, 1, 0, 0, 0) != 0:
        raise Blocked("bridge_supervision")


def transports_reaped(deadline: float) -> bool:
    while time.monotonic() < deadline:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return True
        if pid == 0:
            time.sleep(0.025)
    return False


def torrc(directory: Path, *, via_nym: bool = False) -> str:
    # The template never contains a bridge line, target, profile or shell input.
    if (not re.fullmatch(r"/(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+", str(directory))
            or os.path.realpath(directory) != str(directory)
            or len(os.fsencode(directory / "control")) > 107):
        raise Blocked("runtime_path")
    if via_nym != (directory.parent == CHAIN_ROOT):
        raise Blocked("chain_runtime")
    upstream = f"\nSocks5Proxy {CHAIN_UPSTREAM}" if via_nym else ""
    return f"""DataDirectory {directory}/data
CacheDirectory {directory}/cache
ControlSocket {directory}/control
CookieAuthentication 1
CookieAuthFile {directory}/cookie
DisableNetwork 1{upstream}
RunAsDaemon 0
ClientOnly 1
AvoidDiskWrites 1
SafeLogging 1
SocksPort {LISTENER} IsolateSOCKSAuth
SocksPolicy accept 127.0.0.1/32
SocksPolicy reject *
SafeSocks 1
DNSPort 0
TransPort 0
Log warn stderr
"""


def lock_runtime(root: Path) -> int:
    if os.geteuid() == 0 or os.geteuid() != os.getuid():
        raise Blocked("wrong_user")
    if not root.is_absolute() or os.path.realpath(root) != str(root):
        raise Blocked("runtime_path")
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise Blocked("runtime_owner")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Blocked("session_in_use") from exc
        return fd
    except BaseException:
        os.close(fd)
        raise


# Tor 0.4.9 uses the first three names when reloading a microdesc consensus.
# Only public, consensus-bound microdescriptors are merged from stable owned reads.
# A healthy authenticated session may checkpoint them before a later failure;
# cleanup still never publishes from a failed session. Never share a raw
# CacheDirectory, DataDirectory, guard state, cookie or Tor journal.
CONSENSUS = "cached-microdesc-consensus"
CERTS = "cached-certs"
MICRODESCS = "cached-microdescs"
PUBLIC_FILES = (CONSENSUS, CERTS, MICRODESCS)
PUBLIC_LIMITS = (8 << 20, 1 << 20, 16 << 20)
PUBLIC_NAME = ".ynx-tor-public-v1"
PUBLIC_MAGIC = b"YNX-TOR-PUBLIC\x01"
PUBLIC_BOOT_MAGIC = b"YNX-TOR-BOOT-PUBLIC\x01"
PUBLIC_SIZES = struct.Struct("!III")
PUBLIC_MAX = len(PUBLIC_MAGIC) + 32 + PUBLIC_SIZES.size + sum(PUBLIC_LIMITS)


def private_tmpfs(root: Path, lock: int) -> bool:
    """Require the actual systemd runtime mount, even with bind mounts."""
    if root not in (TOR_ROOT, CHAIN_ROOT, BOOT_PUBLIC_ROOT) or not sys.platform.startswith("linux"):
        return False
    try:
        info = Path(f"/proc/self/fdinfo/{lock}").read_bytes()
        mount = re.search(rb"(?m)^mnt_id:\s*([0-9]+)$", info)
        if mount and os.path.samestat(os.fstat(lock), root.lstat()):
            with open("/proc/self/mountinfo", "rb") as stream:
                for row in stream:
                    if row.startswith(mount[1] + b" "):
                        return row.partition(b" - ")[2].startswith(b"tmpfs ")
    except OSError:
        pass
    return False


def boot_public_binding() -> bytes | None:
    """An optional same-boot/config namespace, not trust in cached documents.

    Only root-owned file metadata is hashed, never bridge contents, a profile,
    a Tor identity, query or session. A configuration or package replacement
    makes the previous namespace ineligible. No digest is logged.
    """
    if not sys.platform.startswith("linux"):
        return None
    try:
        uid, gid = os.geteuid(), os.getegid()
        if uid == 0 or gid == 0 or uid != os.getuid() or gid != os.getgid():
            return None
        # Like check_chain_service, consult only the local account table. NSS
        # may use a network service or block the supervisor's liveness loop.
        rows = [line.split(":") for line in Path("/etc/passwd").read_text(encoding="utf-8").splitlines()
                if line and not line.startswith("#")]
        if any(len(row) != 7 or not re.fullmatch(r"[0-9]+", row[2])
               or not re.fullmatch(r"[0-9]+", row[3]) for row in rows):
            return None
        matches = [row for row in rows if row[0] == BOOT_PUBLIC_USER or int(row[2]) == uid]
        if (len(matches) != 1 or len(matches[0]) != 7 or matches[0][0] != BOOT_PUBLIC_USER
                or matches[0][2:4] != [str(uid), str(gid)]):
            return None
        # The parent cannot be service-writable or symlinked; tmpfiles creates
        # only the separate leaf, never preserves the service RuntimeDirectory.
        parent = BOOT_PUBLIC_ROOT.parent.lstat()
        if (not stat.S_ISDIR(parent.st_mode) or parent.st_uid != 0 or parent.st_mode & 0o022
                or os.path.realpath(BOOT_PUBLIC_ROOT) != str(BOOT_PUBLIC_ROOT)):
            return None
        boot = Path("/proc/sys/kernel/random/boot_id").read_bytes()
        if not re.fullmatch(rb"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\n", boot):
            return None
        inputs = []
        paths = ((Path(TOR), False, False), (Path(__file__), False, False),
                 (Path("/etc/ynx-browser"), True, True),
                 (Path("/etc/ynx-browser/tor-bridges.json"), False, True),
                 (Path("/etc/ynx-browser/tor-https-bridges.json"), False, True))
        for path, directory, optional in paths:
            try:
                meta = path.lstat()
            except FileNotFoundError:
                if not optional:
                    return None
                inputs.append(None)
                continue
            if (meta.st_uid != 0 or meta.st_mode & 0o022
                    or (not stat.S_ISDIR(meta.st_mode) if directory else not stat.S_ISREG(meta.st_mode))):
                return None
            inputs.append((meta.st_dev, meta.st_ino, meta.st_mode, meta.st_uid, meta.st_gid,
                           meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns))
        public_metadata = json.dumps([uid, os.getegid(), inputs], separators=(",", ":")).encode("ascii")
        return hashlib.sha256(b"ynx-tor-boot-public-v1\0" + boot + public_metadata).digest()
    except (OSError, KeyError, ValueError):
        return None


def open_boot_public(binding: bytes | None, *, install_to: Path | None = None,
                     vacant_only: bool = False, check=_unlimited):
    """Lock the optional public-only tmpfs, never create or repair its root."""
    if (vacant_only and install_to is not None) or binding is None or boot_public_binding() != binding:
        return None
    fd = None
    try:
        try:
            fd = lock_runtime(BOOT_PUBLIC_ROOT)
        except Blocked:
            return None
        if os.fstat(fd).st_gid != os.getegid() or not private_tmpfs(BOOT_PUBLIC_ROOT, fd):
            return None
        public = PublicDirectory(BOOT_PUBLIC_ROOT, fd, binding=binding)
        # install() already performs the full validation. Do not read, hash
        # and select the same consensus and every descriptor a second time
        # during a CPU-heavy emulated reconnect.
        if vacant_only:
            # A late recovery must not read, repair or replace any leaf,
            # including one created by a different package or configuration.
            try:
                os.stat(PUBLIC_NAME, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                public.writable = True
            else:
                return None
        elif install_to is None:
            public.load(check=check)
        else:
            public.install(install_to, check=check)
        if not public.writable:
            return None
        # An empty directory says nothing about the mount's write flag.
        # Pick the already isolated service runtime before doing a full
        # checkpoint that would fail at staging. Keep a usable read-only
        # seed if it was successfully installed into the new Tor cache.
        if ((vacant_only or install_to is not None) and not public.seeded
                and os.fstatvfs(fd).f_flag & os.ST_RDONLY):
            return None
        result = public, fd
        fd = None
        return result
    except (OSError, ValueError):
        return None
    finally:
        if fd is not None:
            os.close(fd)


def read_public(parent: int, name: str, limit: int, *, check=_unlimited) -> tuple[bytes, os.stat_result]:
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
    with os.fdopen(fd, "rb") as stream:
        meta = os.fstat(fd)
        if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid()
                or stat.S_IMODE(meta.st_mode) != 0o600 or meta.st_nlink != 1
                or meta.st_size > limit):
            raise ValueError
        blocks = []
        left = meta.st_size
        while left:
            check()
            data = stream.read(min(PUBLIC_IO_BLOCK, left))
            if not data:
                raise ValueError
            blocks.append(data)
            left -= len(data)
        check()
        if stream.read(1) or os.fstat(fd).st_ctime_ns != meta.st_ctime_ns:
            raise ValueError
        return b"".join(blocks), meta


class _SnapshotExpired(Exception):
    """An optional snapshot ran out of time. Never treat it as invalid data."""


# A newline prefix lets the regex engine seek to line starts. Each expression
# spans at most 128 bytes including lookahead, with no partial end-of-slice $
# matches. The first line has already been checked separately in each format.
_TIMES = re.compile(rb"\nvalid-after (.{19})\nfresh-until (.{19})\nvalid-until (.{19})(?=\n)")
_SIGNER = re.compile(rb"\ndirectory-signature sha256 ([A-F0-9]{40}) [A-F0-9]{40}(?=\n)")
_EXPECTED = re.compile(rb"\nm ([A-Za-z0-9+/]{43})(?=\n)")
_MARKER = re.compile(rb"\n(?:onion-key(?=\n)|@)")


def _matches(pattern, blob, check):
    window = 65536
    for start in range(0, len(blob), window):
        check()
        end = start + window
        for index, match in enumerate(pattern.finditer(blob, start, end + 128)):
            if match.start() >= end:
                break
            if index % 16 == 0:
                check()
            yield match


def _bodies(blob, check):
    start = 0 if blob.startswith(b"onion-key\n") else None
    for match in _matches(_MARKER, blob, check):
        boundary = match.start() + 1
        if start is not None:
            yield blob[start:boundary]
        start = boundary if blob[boundary] != ord("@") else None
    if start is not None:
        yield blob[start:]


def _public_blocks(parts, check):
    """Keep cancellation points even when the directory spans many MiB."""
    for raw in parts:
        view = memoryview(raw)
        for offset in range(0, len(view), PUBLIC_IO_BLOCK):
            check()
            yield view[offset:offset + PUBLIC_IO_BLOCK]
    check()


def _frame_hash(parts, check):
    hasher = hashlib.sha256()
    for block in _public_blocks(parts, check):
        hasher.update(block)
    return hasher.digest()


def _public_hash(raw, check):
    check()
    if len(raw) <= PUBLIC_IO_BLOCK:
        return hashlib.sha256(raw).digest()
    return _frame_hash((raw,), check)


def _consensus_window(consensus, check):
    times = next(_matches(_TIMES, consensus, check), None)
    if not times:
        raise ValueError
    start, fresh, end = (datetime.strptime(t.decode("ascii"), "%Y-%m-%d %H:%M:%S")
                         .replace(tzinfo=timezone.utc).timestamp() for t in times.groups())
    if not start < fresh < end:
        raise ValueError
    return start, end


def _matching_descriptors(stores, expected, check):
    # Hash exactly the body from onion-key up to the next annotation or
    # descriptor. Both live selection and stored-frame validation use this.
    for blob in stores:
        for body in _bodies(blob, check):
            digest = base64.b64encode(_public_hash(body, check)).rstrip(b"=")
            if (digest in expected and body.endswith(b"\n") and b"\0" not in body
                    and b"PRIVATE KEY" not in body):
                yield digest, body
    check()


def public_documents(consensus: bytes, certs: bytes, *stores: bytes,
                     check=_unlimited, coverage: set[bytes] | None = None,
                     observe_coverage=None, stored: bool = False) -> tuple[bytes, bytes, bytes]:
    """Select only public material. Tor remains the signature verifier."""
    check()
    if (not consensus.startswith(b"network-status-version 3 microdesc\nvote-status consensus\n")
            or not consensus.endswith(b"-----END SIGNATURE-----\n")
            or b"\n@" in consensus or b"\0" in consensus or b"PRIVATE KEY" in consensus):
        raise ValueError
    start, end = _consensus_window(consensus, check)
    if not start <= time.time() < end:
        raise ValueError

    # Include only public v3 key certificates of the authorities that signed
    # this consensus. Tor rechecks keys, validity, signatures and quorum.
    signers = {match[1] for match in _matches(_SIGNER, consensus, check)}
    approved = set()
    tail = b"-----END SIGNATURE-----\n"
    if not certs.endswith(tail):
        raise ValueError
    for cert in certs.split(tail)[:-1]:
        check()
        fingerprint = re.search(rb"(?m)^fingerprint ([A-F0-9]{40})$", cert)
        if (fingerprint and fingerprint[1] in signers
                and cert.startswith(b"dir-key-certificate-version 3\n")
                and b"\ndir-identity-key\n" in cert and b"\ndir-signing-key\n" in cert
                and b"\ndir-key-certification\n-----BEGIN SIGNATURE-----\n" in cert
                and b"PRIVATE KEY" not in cert and b"\n@" not in cert and b"\0" not in cert):
            approved.add(cert + tail)

    if not approved:
        raise ValueError
    expected = {match[1] for match in _matches(_EXPECTED, consensus, check)}
    matches = _matching_descriptors(stores, expected, check)
    if stored:
        # A saved frame must already equal the canonical sorted selection.
        # The parser yields disjoint slices in source order. Strict digest
        # order rejects duplicates and full coverage rejects every skipped
        # byte (including annotations) without rebuilding the entire store.
        if len(stores) != 1:
            raise ValueError
        selected = stores[0]
        previous = b""
        size = count = 0
        names = []
        for digest, body in matches:
            if digest <= previous:
                raise ValueError
            previous = digest
            count += 1
            size += len(body)
            if coverage is not None:
                names.append(digest)
        if not count or size != len(selected):
            raise ValueError
    else:
        # A live cache may be unordered and contain annotations, stale
        # bodies, journal duplicates or an incomplete append.
        found = dict(matches)
        count = len(found)
        if not count:
            raise ValueError
        names = sorted(found)
        selected = b"".join(found[key] for key in names)
    if observe_coverage is not None:
        observe_coverage(count, len(expected))
    if coverage is not None:
        # Only matched digest names. Do not retain the journal, body copies
        # or annotations for comparison with another fully validated read.
        coverage.update(names)
    return consensus, b"".join(sorted(approved)), selected


def _file_generation(meta):
    # Exclude atime, which our own Tor instance changes simply by reading.
    return (meta.st_dev, meta.st_ino, meta.st_mode, meta.st_uid, meta.st_gid,
            meta.st_nlink, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns)


class _PriorSelection(NamedTuple):
    consensus: bytes
    certificates: bytes
    coverage: set[bytes]


def _same_inputs(directory, inputs, check):
    """Confirm all public file generations, including any absent journal."""
    parent = os.open(directory / "cache", os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        meta = os.fstat(parent)
        if meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o700:
            return False
        for name, generation in inputs.items():
            check()
            try:
                current = _file_generation(os.stat(name, dir_fd=parent, follow_symlinks=False))
            except FileNotFoundError:
                current = None
            if current != generation:
                return False
    finally:
        os.close(parent)
    return True


class PublicDirectory:
    """One opt-in seed in the locked service directory, never trusted state."""

    def __init__(self, root: Path, lock: int, *, binding: bytes | None = None):
        self.root = root
        self.lock = lock
        self.binding = binding
        if binding is not None and (type(binding) is not bytes or len(binding) != 32):
            raise ValueError("invalid cache binding")
        self.magic = PUBLIC_MAGIC if binding is None else PUBLIC_BOOT_MAGIC + binding
        self.previous = None
        self.writable = False
        self.seeded = False
        self._checkpoint_inputs = None
        self._incomplete_inputs = None
        self._pending_descriptors = False
        self._next_consensus_stat = 0.0

    def _observe_coverage(self, found, listed):
        # Match counts from the current validated selection only. This is a
        # local scheduling hint, never persisted or used to grant readiness.
        self._pending_descriptors = found < listed

    def checkpoint_due(self, elapsed: float, *, saved: bool, directory: Path | None = None) -> bool:
        """Only prompts a local check after a new healthy Tor observation."""
        if elapsed < PUBLIC_CHECKPOINT_RETRY:
            return False
        if not saved or elapsed >= PUBLIC_CHECKPOINT_INTERVAL:
            return True
        if self._checkpoint_inputs is None:
            return False
        # Tor can establish a circuit while the descriptor journal is still
        # filling. Keep the short local cadence until the listed set is
        # complete. checkpoint() checks generations before reading any bytes.
        if self._pending_descriptors:
            return True
        # A link loss before the final retry window can strand an expired
        # seed despite Tor having already rotated its directory. Check local
        # generations when the seed won't last through the next regular
        # checkpoint. Unchanged files need only metadata checks. Keep the
        # monotonic retry floor and the existing final UTC expiry window.
        window, _, _ = self._checkpoint_inputs
        horizon = max(PUBLIC_CHECKPOINT_RETRY, PUBLIC_CHECKPOINT_INTERVAL - elapsed)
        if time.time() >= window[1] - horizon:
            return True
        # A current consensus can be replaced much earlier than its expiry.
        # A link loss before our regular checkpoint would strand the older
        # generation for a later explicit reconnect. At most once per retry
        # interval, inspect just the public consensus metadata. A change is
        # a scheduling hint only. checkpoint() still revalidates everything.
        if directory is None:
            return False
        now = time.monotonic()
        if now < self._next_consensus_stat:
            return False
        self._next_consensus_stat = now + PUBLIC_CHECKPOINT_RETRY
        try:
            parent = os.open(directory / "cache", os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
            try:
                info = os.fstat(parent)
                if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
                    return False
                meta = os.stat(CONSENSUS, dir_fd=parent, follow_symlinks=False)
                return (stat.S_ISREG(meta.st_mode) and meta.st_uid == info.st_uid
                        and stat.S_IMODE(meta.st_mode) == 0o600 and meta.st_nlink == 1
                        and 0 < meta.st_size <= PUBLIC_LIMITS[0]
                        and _file_generation(meta) != self._checkpoint_inputs[2][CONSENSUS])
            finally:
                os.close(parent)
        except OSError:
            return False

    def _unchanged_snapshot(self, directory, check, snapshot):
        """A same-session no-write hint only. Never used to load or publish data."""
        if snapshot is None:
            return False
        window, published, inputs = snapshot
        try:
            check()
            if _file_generation(os.stat(PUBLIC_NAME, dir_fd=self.lock, follow_symlinks=False)) != published:
                return False
            if not _same_inputs(directory, inputs, check):
                return False
            if self.binding is not None and boot_public_binding() != self.binding:
                return False
            check()
            return window[0] <= time.time() < window[1]
        except OSError:
            return False

    def unchanged(self) -> bool:
        try:
            meta = os.stat(PUBLIC_NAME, dir_fd=self.lock, follow_symlinks=False)
        except FileNotFoundError:
            return self.previous is None
        return (self.previous is not None and os.path.samestat(meta, self.previous)
                and meta.st_ctime_ns == self.previous.st_ctime_ns)

    def load(self, *, check=_unlimited,
             coverage: set[bytes] | None = None) -> tuple[bytes, bytes, bytes] | None:
        check()
        if self.binding is not None and boot_public_binding() != self.binding:
            return None
        try:
            limit = PUBLIC_MAX + len(self.magic) - len(PUBLIC_MAGIC)
            raw, meta = read_public(self.lock, PUBLIC_NAME, limit, check=check)
        except FileNotFoundError:
            self.writable = True
            return None
        except (OSError, ValueError):
            return None
        check()
        if not raw.startswith(self.magic):
            return None  # Never remove an unrecognized object.
        self.previous = meta
        self.writable = True
        try:
            offset = len(self.magic) + 32
            # The frame already owns all three documents. Verify in place,
            # then retain only the exact byte strings used for re-selection.
            payload = memoryview(raw)[offset:]
            if (len(payload) < PUBLIC_SIZES.size
                    or raw[len(self.magic):offset] != _frame_hash((payload,), check)):
                raise ValueError
            sizes = PUBLIC_SIZES.unpack_from(payload)
            if (len(payload) != PUBLIC_SIZES.size + sum(sizes)
                    or any(not 0 < n <= limit for n, limit in zip(sizes, PUBLIC_LIMITS))):
                raise ValueError
            pos = offset + PUBLIC_SIZES.size
            docs = []
            for n in sizes:
                check()
                docs.append(raw[pos:pos + n])
                pos += n
            del payload, raw
            if tuple(docs) != public_documents(*docs, check=check, coverage=coverage, stored=True,
                                               observe_coverage=self._observe_coverage):
                raise ValueError
            return tuple(docs)
        except (ValueError, OverflowError, OSError):
            check()
            try:
                if self.unchanged():
                    os.unlink(PUBLIC_NAME, dir_fd=self.lock)
                    self.previous = None
            except OSError:
                pass
            return None

    def install(self, directory: Path, *, check=_unlimited) -> None:
        docs = self.load(check=check)
        if docs is None:
            return
        try:
            window = _consensus_window(docs[0], check)
            inputs = {MICRODESCS + ".new": None}
            with tempfile.TemporaryDirectory(dir=directory) as stage:
                cache = Path(stage) / "cache"
                cache.mkdir(mode=0o700)
                for name, raw in zip(PUBLIC_FILES, docs):
                    check()
                    if name == MICRODESCS:
                        # microdesc_cache_reload() can prune unannotated bodies
                        # before updating their dates. Match Tor's own
                        # update_microdescs_from_networkstatus(): every selected
                        # digest was listed at this public consensus valid-after.
                        times = _TIMES.search(docs[0])
                        if times is None or not raw.startswith(b"onion-key\n"):
                            return
                        line = b"@last-listed " + times[1] + b"\n"
                        # A literal prefix permits a fast scan. Look ahead so
                        # adjacent headers cannot consume each other's newline.
                        raw = re.sub(rb"\nonion-key(?=\n)", b"\n" + line + b"onion-key", raw)
                    with (cache / name).open("xb") as stream:
                        os.fchmod(stream.fileno(), 0o600)
                        if name == MICRODESCS:
                            stream.write(line)
                        view = memoryview(raw)
                        for offset in range(0, len(view), PUBLIC_IO_BLOCK):
                            check()
                            stream.write(view[offset:offset + PUBLIC_IO_BLOCK])
                        stream.flush()
                        inputs[name] = _file_generation(os.fstat(stream.fileno()))
                check()
                if (not self.unchanged()
                        or not window[0] <= time.time() < window[1]
                        or self.binding is not None and boot_public_binding() != self.binding):
                    return
                cache.rename(directory / "cache")
                self.seeded = True
                self._checkpoint_inputs = window, _file_generation(self.previous), inputs
        except OSError:
            # An empty private cache remains available for normal bootstrap.
            pass

    def recover_local(self, root: Path, lock: int, directory: Path, *, check):
        """A previously unavailable boot slot may now be empty on reconnect."""
        if self.binding is None or self.previous is not None or self.seeded:
            return
        try:
            local = os.stat(PUBLIC_NAME, dir_fd=lock, follow_symlinks=False)
        except OSError:
            return
        if stat.S_ISREG(local.st_mode):
            # Both runtime locks are held. Validate the exact same boot and
            # configuration, and install to the new private cache only. The
            # empty boot slot still needs a fresh verified circuit before
            # its first publication. Never inherit a previous checkpoint.
            fallback = PublicDirectory(root, lock, binding=self.binding)
            fallback.install(directory, check=check)
            self.seeded = fallback.seeded

    def retain_on_close(self, directory: Path, deadline: float) -> None:
        """Recover a vacant same-boot slot before systemd retires the local runtime."""
        if self.binding is None or self.root != TOR_ROOT or self._checkpoint_inputs is None:
            return

        def check():
            if time.monotonic() >= deadline:
                raise _SnapshotExpired

        try:
            check()
            if not private_tmpfs(self.root, self.lock):
                return
            check()
            slot = open_boot_public(self.binding, vacant_only=True, check=check)
            if slot is None:
                return
            public, fd = slot
            try:
                # Re-select the confirmed child's public cache under the same
                # deadline. Never transfer a service file, session or lease.
                # No prior leaf was loaded, so publication can only use link().
                if self._unchanged_snapshot(directory, check, self._checkpoint_inputs):
                    public.refresh(directory, deadline, check=check, expected_inputs=self._checkpoint_inputs[2])
            finally:
                os.close(fd)
        except (_SnapshotExpired, OSError):
            return  # Recovery is optional. Do not hold up normal cleanup.

    def checkpoint(self, directory: Path, deadline: float, *, cancelled=None) -> bool:
        """Refresh only public tmpfs seed; never reuse stale publication ownership.

        A fresh cursor revalidates any existing leaf before optional replacement.
        Live Tor writes are accepted only through read_public's exact owner,
        mode, link, size and unchanged-ctime checks; partial journals are filtered
        by the existing consensus-bound public_documents selection.
        """
        if not self.writable or time.monotonic() >= deadline:
            return False

        def check():
            if cancelled is not None and cancelled.is_set():
                raise Cancelled
            if time.monotonic() >= deadline:
                raise _SnapshotExpired

        # A marker at the beginning/end of a whole scan is insufficient on
        # emulated CPUs. Apply one budget to the old seed and live data, and
        # never unlink a good seed just because its validation was interrupted.
        try:
            if self._unchanged_snapshot(directory, check, self._incomplete_inputs):
                return False
            self._incomplete_inputs = None
            if self._unchanged_snapshot(directory, check, self._checkpoint_inputs):
                return True
            current = PublicDirectory(self.root, self.lock, binding=self.binding)
            covered = set()
            docs = current.load(check=check, coverage=covered)
            prior = _PriorSelection(docs[0], docs[1], covered) if docs is not None else None
            del docs  # release the old descriptor bodies before reading the live inputs
            check()
            saved = current.refresh(directory, deadline, check=check, prior=prior)
            self._incomplete_inputs = current._incomplete_inputs
            if saved:
                self._checkpoint_inputs = current._checkpoint_inputs
                self._pending_descriptors = current._pending_descriptors
            return saved
        except _SnapshotExpired:
            return False

    def refresh(self, directory: Path, deadline: float, *, check=_unlimited,
                prior: _PriorSelection | None = None,
                expected_inputs: dict[str, tuple | None] | None = None) -> bool:
        if (not self.writable or time.monotonic() >= deadline
                or (self.binding is not None and boot_public_binding() != self.binding)):
            return False
        try:
            parent = os.open(directory / "cache", os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
            try:
                meta = os.fstat(parent)
                if meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) != 0o700:
                    return False
                inputs = []
                generations = {}
                names = PUBLIC_FILES + (MICRODESCS + ".new",)
                for name, limit in zip(names, PUBLIC_LIMITS + (PUBLIC_LIMITS[2],)):
                    check()
                    try:
                        raw, source = read_public(parent, name, limit, check=check)
                        generations[name] = _file_generation(source)
                    except FileNotFoundError:
                        raw = b""
                        generations[name] = None
                    if name == CONSENSUS:
                        # An expired or missing live directory cannot produce
                        # a fresh seed. Avoid re-reading both descriptor stores
                        # on each retry. Selection and publication recheck UTC.
                        window = _consensus_window(raw, check)
                        if not window[0] <= time.time() < window[1]:
                            return False
                    inputs.append(raw)
            finally:
                os.close(parent)
            # Do not spend the descriptor budget on an already mixed view.
            if ((expected_inputs is not None and generations != expected_inputs)
                    or len(inputs[2]) + len(inputs[3]) > PUBLIC_LIMITS[2]
                    or time.monotonic() >= deadline
                    or not _same_inputs(directory, generations, check)):
                return False
            same_consensus = prior is not None and prior.consensus == inputs[0]
            covered = set() if same_consensus else None
            docs = public_documents(*inputs, check=check, coverage=covered,
                                    observe_coverage=self._observe_coverage)
            del inputs, raw  # Drop unselected live/journal bytes before staging.
            if time.monotonic() >= deadline:
                return False
            if same_consensus:
                # Tor can compact .new between our two individually stable
                # reads. Never trade already listed bodies for a partial view
                # of that *same* consensus. A new consensus stands on its own.
                if not prior.coverage.issubset(covered):
                    # A stable but less complete cache can persist after
                    # compaction. Keep reporting a miss on the short retry
                    # cadence without rehashing both stores on each poll.
                    # Remember only generations, never a partial selection.
                    if self.previous is not None:
                        snapshot = window, _file_generation(self.previous), generations
                        if self._unchanged_snapshot(directory, check, snapshot):
                            self._incomplete_inputs = snapshot
                    return False
                if prior.coverage == covered and prior.certificates == docs[1]:
                    # Same ordered public payload despite file rotation. Recheck
                    # both generations, binding, cancellation and validity. No
                    # seed bytes are written or trusted to grant a connection.
                    self._checkpoint_inputs = window, _file_generation(self.previous), generations
                    return self._unchanged_snapshot(directory, check, self._checkpoint_inputs)
            # Preserve the exact frame and digest without concatenating the
            # whole selected directory twice inside the live checkpoint budget.
            payload = (PUBLIC_SIZES.pack(*map(len, docs)), *docs)
            if time.monotonic() >= deadline:
                return False
            with tempfile.TemporaryDirectory(dir=self.root) as stage:
                name = Path(stage) / "seed"
                with name.open("xb") as stream:
                    os.fchmod(stream.fileno(), 0o600)
                    stream.write(self.magic + _frame_hash(payload, check))
                    for block in _public_blocks(payload, check):
                        stream.write(block)
                    stream.flush()
                    written = os.fstat(stream.fileno())
                # A rotation or append can race even the very first snapshot.
                # Report a miss so the controller's short retry cadence applies.
                if (_same_inputs(directory, generations, check)
                        and time.monotonic() < deadline
                        and window[0] <= time.time() < window[1]
                        and (self.binding is None or boot_public_binding() == self.binding)):
                    check()
                    if self.previous is None:
                        # Atomic create without replacing an unexpected leaf.
                        os.link(name, PUBLIC_NAME, dst_dir_fd=self.lock)
                    elif self.unchanged():
                        os.replace(name, PUBLIC_NAME, dst_dir_fd=self.lock)
                    else:
                        return False
                else:
                    return False
            # Linking/renaming changes ctime. Compare all other fields, then
            # retain the final ctime once the temporary link is gone.
            published = os.stat(PUBLIC_NAME, dir_fd=self.lock, follow_symlinks=False)
            if _file_generation(published)[:-1] != _file_generation(written)[:-1]:
                return False
            self._checkpoint_inputs = window, _file_generation(published), generations
            return True
        except (ValueError, OverflowError, OSError):
            # Storage is optional. Leave the previous complete seed intact.
            return False


def launch(directory: Path, *, seeded: bool = False, via_nym: bool = False) -> subprocess.Popen:
    try:
        binary = os.stat(TOR)
    except FileNotFoundError:
        raise Blocked("tor_missing") from None
    except OSError:
        raise Blocked("tor_binary") from None
    if (not stat.S_ISREG(binary.st_mode) or binary.st_uid != 0
            or binary.st_mode & (stat.S_IWGRP | stat.S_IWOTH | stat.S_ISUID | stat.S_ISGID)):
        raise Blocked("tor_binary")
    # Ignore host defaults, services and profiles. Keep every writable file
    # under this newly allocated session, including during early cancellation.
    (directory / "data").mkdir(mode=0o700)
    if not seeded:
        (directory / "cache").mkdir(mode=0o700)
    defaults = directory / "defaults"
    config = directory / "torrc"
    defaults.touch(mode=0o600, exist_ok=False)
    with config.open("x", encoding="ascii") as stream:
        stream.write(torrc(directory, via_nym=via_nym))
    return subprocess.Popen(
        [TOR, "--defaults-torrc", str(defaults), "-f", str(config),
         "--__OwningControllerProcess", str(os.getpid())],
        cwd=directory, env={"PATH": "/usr/bin:/bin", "HOME": str(directory), "LC_ALL": "C"},
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        close_fds=True, umask=0o077,
    )


def reap(child: subprocess.Popen) -> bool:
    """Reap only the Popen child, never a port holder or PID from a file."""
    for stop, budget in ((child.terminate, 3), (child.kill, 2)):
        if child.poll() is not None:
            return True
        try:
            stop()
        except ProcessLookupError:
            pass
        try:
            child.wait(timeout=budget)
            return True
        except subprocess.TimeoutExpired:
            pass
    return child.poll() is not None


def read_cookie(path: Path) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & 0o077 or info.st_nlink != 1):
            raise Blocked("control_cookie")
        value = os.read(fd, 33)
        if len(value) != 32:
            raise Blocked("control_cookie")
        return value
    finally:
        os.close(fd)


def check_chain_service(root: Path, lock: int) -> None:
    """Require the dedicated service. Never create or repair a namespace here."""
    if root != CHAIN_ROOT or not private_tmpfs(root, lock) or os.getsid(0) != os.getpid():
        raise Blocked("chain_runtime")
    try:
        # Use the local account file. An NSS lookup could itself request DNS.
        uid, gid = os.geteuid(), os.getegid()
        users = [row.split(":") for row in Path("/etc/passwd").read_text().splitlines()]
        matches = [r for r in users if len(r) == 7 and (r[0] == CHAIN_USER or r[2] == str(uid))]
        if (uid == 0 or gid == 0 or os.getuid() != uid or os.getgid() != gid
                or len(matches) != 1 or matches[0][0] != CHAIN_USER
                or matches[0][2:4] != [str(uid), str(gid)]):
            raise Blocked("chain_account")
        status = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines()
                      if ":" in line)
        if (int(status["NoNewPrivs"]) != 1
                or any(int(status[k], 16) for k in ("CapEff", "CapPrm", "CapInh", "CapBnd", "CapAmb"))):
            raise Blocked("chain_isolation")
    except (KeyError, ValueError, OSError):
        raise Blocked("chain_isolation") from None


def chain_sockets(rows, uid: int, *, before_launch: bool) -> tuple[int, int | None]:
    """The private namespace starts with just the broker's Nym-only gateway."""
    upstream = transport = None
    for row in rows:
        columns = row.split()
        if not columns or columns[0] == "sl":
            continue
        if len(columns) < 10 or not re.fullmatch(r"0100007F:[A-F0-9]{4}", columns[1]):
            raise Blocked("chain_isolation")
        port = int(columns[1][-4:], 16)
        if columns[3] != "0A":
            # Closed loopback connections can remain in TIME_WAIT on reconnect.
            if (not re.fullmatch(r"0100007F:[A-F0-9]{4}", columns[2])
                    or min(port, int(columns[2][-4:], 16)) < 1024):
                raise Blocked("chain_isolation")
            continue
        if (columns[7] != str(uid) or not columns[9].isdigit() or not int(columns[9])
                or port < 1024 or port in (5353, 5355)):
            raise Blocked("chain_isolation")
        inode = int(columns[9])
        if port == CHAIN_UPSTREAM_PORT:
            if upstream is not None:
                raise Blocked("chain_upstream")
            upstream = inode
        elif before_launch:
            raise Blocked("chain_isolation")
        elif port != PORT:
            # One managed meek_lite method owns one dynamic local listener.
            if transport is not None:
                raise Blocked("chain_transport")
            transport = inode
    if upstream is None:
        raise Blocked("chain_upstream")
    return upstream, transport


class ChainBoundary:
    """Recheck the active parent, loopback isolation and upstream generation."""

    def __init__(self, pid: int):
        self.pid = pid
        self.listener = None
        self.parent_fd = None
        self.transport = None

    def check(self, *, before_launch: bool = False, ready: bool = False) -> None:
        try:
            if self.pid != os.getppid() or self.pid <= 1:
                raise Blocked("owner_closed")
            if [name for _, name in socket.if_nameindex()] != ["lo"]:
                raise Blocked("chain_isolation")
            # PrivateNetwork cannot isolate pathname-based resolver sockets.
            if any(os.access(p, os.W_OK) for p in (
                    "/run/systemd/resolve/io.systemd.Resolve", "/run/nscd/socket",
                    "/var/run/nscd/socket", "/run/dbus/system_bus_socket", "/run/nslcd/socket",
                    "/var/lib/sss/pipes/nss")):
                raise Blocked("chain_isolation")
            net = Path("/proc/net")
            for protocol in ("udp", "udp6", "tcp6"):
                try:
                    with (net / protocol).open("rb") as stream:
                        if not stream.readline() or stream.readline():
                            raise Blocked("chain_isolation")
                except FileNotFoundError:
                    if not protocol.endswith("6"):
                        raise
            with (net / "tcp").open(encoding="ascii") as tcp:
                inode, transport = chain_sockets(tcp, os.geteuid(), before_launch=before_launch)
            self.check_parent(inode)
            if ready:
                if transport is None or self.transport not in (None, transport):
                    raise Blocked("chain_transport")
                self.transport = transport
        except (OSError, ValueError):
            raise Blocked("chain_isolation") from None

    def check_parent(self, inode: int) -> None:
        parent = Path("/proc") / str(self.pid)
        try:
            if (parent.stat().st_uid != os.geteuid() or self.listener not in (None, inode)
                    or not os.path.samefile(parent / "ns/net", "/proc/self/ns/net")):
                raise Blocked("chain_upstream")
            wanted = f"socket:[{inode}]"
            if self.parent_fd is None:
                for entry in (parent / "fd").iterdir():
                    try:
                        if os.readlink(entry) == wanted:
                            self.parent_fd = entry
                            self.listener = inode
                            break
                    except FileNotFoundError:
                        continue
            if self.parent_fd is None or os.readlink(self.parent_fd) != wanted:
                raise Blocked("chain_upstream")
        except OSError:
            raise Blocked("chain_upstream") from None


def listener_inode(rows, uid: int, *, ipv6: bool = False) -> int | None:
    # Match the broker's namespace-wide socket_owner rule before launch
    # and throughout the lease. Only the exact IPv4 loopback is eligible.
    found = None
    expected = f"0100007F:{PORT:04X}"
    endpoint = r"[0-9A-Fa-f]{32}:[0-9A-Fa-f]{4}" if ipv6 else r"[0-9A-Fa-f]{8}:[0-9A-Fa-f]{4}"
    for row in rows:
        fields = row.split()
        if not fields or fields[0] == "sl":
            continue
        if len(fields) < 10:
            raise Blocked("listener_unconfirmed")
        if fields[3] != "0A":
            continue
        if not re.fullmatch(endpoint, fields[1]):
            raise Blocked("listener_unconfirmed")
        if int(fields[1][-4:], 16) != PORT:
            continue
        if (found is not None or fields[1] != expected or fields[7] != str(uid)
                or not fields[9].isdigit() or int(fields[9]) == 0):
            raise Blocked("listener_conflict")
        found = int(fields[9])
    return found


def kernel_listener() -> int | None:
    try:
        uid = os.geteuid()
        with open("/proc/net/tcp", "r", encoding="ascii") as rows:
            inode = listener_inode(rows, uid)
        try:
            rows6 = open("/proc/net/tcp6", "r", encoding="ascii")
        except FileNotFoundError:
            return inode  # IPv6 unavailable in this namespace.
        with rows6:
            listener_inode(rows6, uid, ipv6=True)
        return inode
    except (OSError, ValueError) as exc:
        raise Blocked("listener_unconfirmed") from exc


def check_peer(sock: socket.socket, pid: int) -> None:
    size = struct.calcsize("3i")
    peer_pid, peer_uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, size))
    if peer_pid != pid or peer_uid != os.geteuid():
        raise Blocked("control_identity")


class Control:
    """Strict request/response subset, with no event subscriptions or data blocks."""

    def __init__(self, sock: socket.socket, *, wait_check=None, cancelled=None):
        self.sock = sock
        self.wait_check = wait_check
        self.cancelled = cancelled

    def _send(self, request: bytes, deadline: float, *, limit: float | None = None) -> None:
        left = deadline - time.monotonic()
        if left <= 0:
            raise Blocked("control_timeout")
        self.sock.settimeout(left if limit is None else min(limit, left))
        # Socket setup may have consumed the remaining time or run a
        # stop handler. Check both before SETCONF and every other write.
        now = time.monotonic()
        if self.cancelled is not None and self.cancelled.is_set():
            raise Cancelled
        if now >= deadline:
            raise Blocked("control_timeout")
        self.sock.sendall(request)

    def _reply_chunks(self, size: int, deadline: float, check):
        # Receiving a fragment is not a liveness check. Bound the time to the
        # next owner/cancellation poll even if every recv returns some bytes.
        poll_at = time.monotonic() + CONTROL_POLL_SECONDS
        while True:
            now = time.monotonic()
            if now >= deadline:
                raise Blocked("control_timeout")
            until = deadline if check is None else min(deadline, poll_at)
            if now < until:
                self.sock.settimeout(until - now)
                try:
                    chunk = self.sock.recv(size)
                except TimeoutError:
                    if check is None:
                        raise
                else:
                    if not chunk:
                        raise Blocked("control_closed")
                    yield chunk
                    continue
            check()
            poll_at = time.monotonic() + CONTROL_POLL_SECONDS

    def _exchange(self, request: bytes, deadline: float, wait_check=None) -> list[str]:
        if any(ch in request for ch in (b"\r", b"\n", b"\0")):
            raise Blocked("control_protocol")

        if wait_check is None:
            wait_check = self.wait_check

        try:
            self._send(request + b"\r\n", deadline, limit=CONTROL_SECONDS)
            buffer = bytearray()
            for chunk in self._reply_chunks(4096, deadline, wait_check):
                buffer.extend(chunk)
                if len(buffer) > MAX_CONTROL_BYTES:
                    raise Blocked("control_limit")
                if len(buffer) >= 4 and buffer[:4] not in (b"250-", b"250 "):
                    raise Blocked("control_rejected")
                if buffer.endswith(b"250 OK\r\n"):
                    break
        except TimeoutError as exc:
            raise Blocked("control_timeout") from exc
        except OSError as exc:
            raise Blocked("control_closed") from exc
        try:
            lines = bytes(buffer).decode("ascii", "strict").split("\r\n")
        except UnicodeDecodeError as exc:
            raise Blocked("control_protocol") from exc
        if lines[-2:] != ["250 OK", ""]:
            raise Blocked("control_protocol")
        # Enforce the absolute deadline even after a buffered final recv.
        if time.monotonic() >= deadline:
            raise Blocked("control_timeout")
        return lines[:-2]

    def wait_for_protocol(self, deadline: float, check, *, seeded: bool = False) -> None:
        """Read the pinned local controller once, before sending the cookie."""
        check()
        budget = SEEDED_PROTOCOL_SECONDS if seeded is True else COLD_PROTOCOL_SECONDS
        until = min(deadline, time.monotonic() + budget)
        try:
            lines = self._exchange(b"PROTOCOLINFO 1", until, check)
        except Blocked as exc:
            if str(exc) == "control_timeout":
                raise Blocked("control_startup_timeout") from None
            raise
        check()
        if not lines or lines[0] != "250-PROTOCOLINFO 1":
            raise Blocked("control_protocol")
        # Tor control-spec PROTOCOLINFO. Ignore unknown extension lines.
        # Never take a cookie filename, credentials or program path from the reply.
        if any(not row.startswith("250-") or any(ord(c) < 32 or ord(c) >= 127 for c in row)
               for row in lines[1:]):
            raise Blocked("control_protocol")
        fields = [row for row in lines[1:] if row.split(" ", 1)[0] == "250-AUTH"]
        if (len(fields) != 1 or not fields[0].startswith("250-AUTH METHODS=")
                or any(row.startswith("250-PROTOCOLINFO") for row in lines[1:])):
            raise Blocked("control_protocol")
        methods = fields[0].split(" ", 2)[1][len("METHODS="):].split(",")
        if ("COOKIE" not in methods or len(set(methods)) != len(methods)
                or set(methods) - {"COOKIE", "SAFECOOKIE"}):
            raise Blocked("control_protocol")

    def command(self, request: bytes, deadline: float, wait_check=None) -> dict[str, str]:
        lines = self._exchange(request, deadline, wait_check)
        result = {}
        for line in lines:
            key, eq, value = line[4:].partition("=")
            if not line.startswith("250-") or not eq or not key or key in result:
                raise Blocked("control_protocol")
            result[key] = value
        if time.monotonic() >= deadline:
            raise Blocked("control_timeout")
        return result

    def check_chain_config(self, deadline: float, *, active: bool) -> None:
        """GETCONF has a final value line instead of GETINFO's terminal OK."""
        # Do not request the Bridge value. All compared settings are public.
        expected = (f"250-Socks5Proxy={CHAIN_UPSTREAM}\r\n250-UseBridges={int(active)}\r\n"
                    f"250 DisableNetwork={int(not active)}\r\n").encode("ascii")
        try:
            self._send(b"GETCONF Socks5Proxy UseBridges DisableNetwork\r\n", deadline)
            for part in self._reply_chunks(256, deadline, self.wait_check):
                if not expected.startswith(part):
                    raise Blocked("chain_config")
                expected = expected[len(part):]
                if not expected:
                    break
            if time.monotonic() >= deadline:
                raise Blocked("control_timeout")
        except TimeoutError:
            raise Blocked("control_timeout") from None
        except OSError:
            raise Blocked("control_closed") from None

    def authorize(self, pid: int, cookie: bytes, deadline: float, check,
                  bridge_options: bytes | None = None, *, via_nym: bool = False) -> None:
        # A complete buffered reply can arrive before _reply_chunks polls
        # the owner. Observe a latched stop between startup commands too.
        # The full pre-enable check below is still required.
        def owner_check():
            if self.wait_check is not None:
                self.wait_check()

        stage = "auth"
        try:
            auth_until = min(deadline, time.monotonic() + COLD_AUTH_SECONDS)
            owner_check()
            if self.command(b"AUTHENTICATE " + cookie.hex().encode("ascii"), auth_until,
                            wait_check=check):
                raise Blocked("control_protocol")
            stage = "identity"
            deadline = min(deadline, time.monotonic() + CONTROL_SECONDS)
            owner_check()
            if self.command(b"GETINFO process/pid", deadline) != {"process/pid": str(pid)}:
                raise Blocked("control_identity")
            owner_check()
            if self.command(b"TAKEOWNERSHIP", deadline):
                raise Blocked("control_protocol")
            if via_nym:
                if not bridge_options:
                    raise Blocked("chain_bridge_required")
                owner_check()
                self.check_chain_config(deadline, active=False)
        except Blocked as exc:
            if str(exc) in ("control_timeout", "control_startup_timeout"):
                raise Blocked(f"control_{stage}_timeout") from None
            raise
        # All-or-nothing SETCONF. Neither argv nor torrc contains bridge data.
        # Never follow a rejected bridge configuration with unbridged Tor.
        command = b"SETCONF "
        if bridge_options is not None:
            command += bridge_options + b" "
        check()
        try:
            if self.command(command + b"DisableNetwork=0", deadline):
                raise Blocked("control_protocol")
            if via_nym:
                owner_check()
                self.check_chain_config(deadline, active=True)
        except Blocked as exc:
            if str(exc) in ("control_timeout", "control_startup_timeout"):
                raise Blocked("control_enable_timeout") from None
            if bridge_options is not None and str(exc) == "control_rejected":
                raise Blocked("bridge_rejected") from None
            raise


STATUS = ("process/pid", "net/listeners/socks", "status/bootstrap-phase", "status/circuit-established")
QUERY = ("GETINFO " + " ".join(STATUS)).encode("ascii")


def bootstrap_phase(tag: str, bridged: bool) -> str:
    """Map Tor's bootstrap tags, never forward its free-form details."""
    if tag in ("conn_pt", "conn_done_pt", "conn_proxy", "conn_done_proxy", "conn", "conn_done"):
        return "bridge" if bridged else "relay"
    if tag in ("handshake", "handshake_done"):
        return "handshake"
    if tag in ("onehop_create", "enough_dirinfo"):
        return "directory"
    if tag in ("requesting_status", "loading_status"):
        return "consensus"
    if tag == "loading_keys":
        return "certificates"
    if tag in ("requesting_descriptors", "loading_descriptors"):
        return "descriptors"
    if tag in ("ap_conn_pt", "ap_conn_done_pt", "ap_conn_proxy", "ap_conn_done_proxy",
               "ap_conn", "ap_conn_done", "ap_handshake", "ap_handshake_done",
               "circuit_create", "done"):
        return "circuit"
    return "initializing"


BOOTSTRAP_PROBLEMS = {
    "TIMEOUT": "timeout", "CONNECTREFUSED": "refused", "CONNECTRESET": "reset",
    "NOROUTE": "no_route", "IDENTITY": "identity", "IOERROR": "io",
    "RESOURCELIMIT": "resources", "PT_MISSING": "transport_missing",
}


def bootstrap_problem(value: str) -> dict | None:
    """Read only stable bootstrap warning fields, never Tor's free text/hosts."""
    severity, _, arguments = value.partition(" BOOTSTRAP ")
    if severity not in ("WARN", "ERR"):
        return None
    # This is the latest STATUS_CLIENT BOOTSTRAP event returned by GETINFO,
    # not a log parser or a request for stream/circuit identities.
    try:
        tokens = shlex.split(arguments, comments=False, posix=True)
    except ValueError:
        tokens = []
    fields = {}
    ambiguous = set()
    for token in tokens:
        key, equal, item = token.partition("=")
        if equal and key in ("REASON", "COUNT", "RECOMMENDATION"):
            if key in fields:
                ambiguous.add(key)
            fields[key] = item
    for key in ambiguous:
        fields.pop(key, None)
    recommendation = fields.get("RECOMMENDATION")
    result = {
        "severity": "warn" if severity == "WARN" else "error",
        "problem": BOOTSTRAP_PROBLEMS.get(fields.get("REASON"), "other"),
        "recommendation": recommendation if recommendation in ("ignore", "warn") else "unknown",
    }
    count = fields.get("COUNT", "")
    if re.fullmatch(r"[0-9]{1,7}", count) and int(count) <= 1000000:
        result["count"] = int(count)
    return result


class Bootstrap:
    def __init__(self, pid: int, bridged: bool = False):
        self.pid = pid
        self.bridged = bridged
        self.phase = "initializing"
        self.inode = None
        self.ready = False
        self.progress = 0
        self.announced = False
        self.problem = None

    def starting_without_listener(self, fields: dict[str, str]) -> bool:
        """Only the exact initial, non-authorizing Tor status is ambiguous."""
        return (self.inode is None and not self.announced and not self.ready
                and set(fields) == set(STATUS) and fields["process/pid"] == str(self.pid)
                and fields["net/listeners/socks"] == "" and fields["status/circuit-established"] == "0"
                and re.fullmatch(r'NOTICE BOOTSTRAP PROGRESS=0 TAG=starting(?: SUMMARY="[^"\r\n]*")?',
                                 fields["status/bootstrap-phase"]) is not None)

    def observe(self, fields: dict[str, str], inode: int | None, *, defer_ready=False) -> str | None:
        if set(fields) != set(STATUS) or fields["process/pid"] != str(self.pid):
            raise Blocked("control_identity")
        endpoint = fields["net/listeners/socks"]
        if (not endpoint and self.inode is None and inode is None
                and fields["status/circuit-established"] == "0"):
            return None  # A local listener may still be starting before the first circuit.
        if endpoint not in (LISTENER, f'"{LISTENER}"') or not inode:
            raise Blocked("listener_lost")
        if self.inode is not None and self.inode != inode:
            raise Blocked("listener_changed")
        self.inode = inode
        match = re.match(
            r"^(?:NOTICE|WARN|ERR) BOOTSTRAP PROGRESS=([0-9]{1,3}) TAG=([a-z0-9_]+)(?: |$)",
            fields["status/bootstrap-phase"],
        )
        circuit = fields["status/circuit-established"]
        if not match or int(match[1]) > 100 or circuit not in ("0", "1"):
            raise Blocked("bootstrap_protocol")
        previous = self.progress, self.phase, self.problem
        self.progress = int(match[1])
        self.phase = bootstrap_phase(match[2], self.bridged)
        self.problem = bootstrap_problem(fields["status/bootstrap-phase"])
        # A problem report can repeat the last progress and tag. It cannot
        # establish or renew a lease, even if the circuit flag is still set.
        complete = (self.progress == 100 and match[2] == "done" and circuit == "1"
                    and self.problem is None)
        if self.ready:
            if not complete:
                raise Blocked("circuit_lost")
            return None
        if complete:
            # The supervisor still owes the kernel/chain checks and a successful
            # notification. Until then the bootstrap deadline remains in force.
            if not defer_ready:
                self.ready = True
            return "ready"
        if (self.progress, self.phase, self.problem) != previous or not self.announced:
            self.announced = True
            return "bootstrapping"
        return None


def emit(state: str, pid: int | None, progress: int, **details) -> None:
    data = dict(state=state, pid=pid, progress=progress, **details)
    if state == "ready":
        data.update(host=HOST, port=PORT, remoteDNS=True, onion=True)
    # Each message fits PIPE_BUF. Never hang at shutdown on a stalled reader.
    message = (json.dumps(data, separators=(",", ":")) + "\n").encode("ascii")
    try:
        if os.write(1, message) != len(message):
            raise Blocked("owner_closed")
    except OSError as exc:
        raise Blocked("owner_closed") from exc


def _child_cpu_ms(pid):
    """Linux QA only. Direct child's cumulative user + system CPU, coarse 100ms."""
    try:
        hz = os.sysconf("SC_CLK_TCK")
        if hz <= 0:
            return None
        with open(f"/proc/{pid}/stat", "rb") as stream:
            row = stream.read(4096)
        # The comm field can contain spaces and ')'. Do not emit it or any
        # process identifier. Refuse a vanished or no-longer-owned child.
        fields = row.rpartition(b") ")[2].split()
        if (len(row) >= 4096 or not row.startswith(f"{pid} (".encode("ascii"))
                or len(fields) < 13 or fields[0] in (b"Z", b"X") or int(fields[1]) != os.getpid()):
            return None
        ticks = int(fields[11]) + int(fields[12])
        return (ticks * 10 // hz) * 100 if 0 <= ticks <= hz * 3600 else None
    except (OSError, ValueError, AttributeError):
        return None


def _public_sizes(directory):
    """Stat only the four public cache leaves. No enumeration or content read."""
    unknown = (None, None, None)
    try:
        fd = os.open(directory / "cache", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            parent = os.fstat(fd)
            if parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
                return unknown

            def size(name, limit):
                try:
                    st = os.stat(name, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    return 0
                if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != parent.st_uid
                        or st.st_mode & 0o077 or not 0 <= st.st_size <= limit):
                    return None
                return st.st_size

            def blocks(value):
                return None if value is None else (value + 65535) // 65536

            consensus = size(CONSENSUS, PUBLIC_LIMITS[0])
            certs = size(CERTS, PUBLIC_LIMITS[1])
            base = size(MICRODESCS, PUBLIC_LIMITS[2])
            journal = size(MICRODESCS + ".new", PUBLIC_LIMITS[2])
            total = None if base is None or journal is None else base + journal
            if total is not None and total > PUBLIC_LIMITS[2]:
                total = None
            return blocks(consensus), blocks(total), None if certs is None else certs > 0
        finally:
            os.close(fd)
    except OSError:
        return unknown


class DirectoryTiming:
    """Piggyback on existing verified progress only. Never schedule another query."""
    def __init__(self):
        self.last_phase = None
        self.first_seen = set()
        self.last_time = 0
        self.remaining = 96
        self.polls = self.peak_ms = 0

    def read(self, start, received):
        if start is not None:
            self.polls = min(4096, self.polls + 1)
            self.peak_ms = min(60000, max(self.peak_ms, round((received - start) * 1000)))

    def sample(self, boot, directory, now):
        # 25/30 and 45/50 share labels but mark different protocol events.
        # Preserve the first observation at each boundary even when close.
        edge = boot.progress in (25, 30, 45, 50, 75, 95) and boot.progress not in self.first_seen
        if (not self.remaining or not boot.inode or boot.ready or not 20 <= boot.progress <= 95
                or boot.phase not in ("directory", "consensus", "certificates", "descriptors", "circuit")
                or (not edge and boot.phase == self.last_phase and now - self.last_time < BOOTSTRAP_REPORT_SECONDS)):
            return None
        self.first_seen.add(boot.progress)
        self.remaining -= 1
        self.last_time, self.last_phase = now, boot.phase
        consensus, descriptors, certs = _public_sizes(directory)
        result = dict(cpu_ms=_child_cpu_ms(boot.pid), consensus_64k=consensus, descriptors_64k=descriptors,
                      certs_present=certs, polls=self.polls, poll_max_ms=self.peak_ms if self.polls else None)
        self.polls = self.peak_ms = 0
        return result


class Session:
    def __init__(self, root: Path, timeout: int, reuse_public_directory: bool = False,
                 *, via_nym: bool = False):
        self.root = root
        self.timeout = timeout
        self.via_nym = via_nym
        self.chain = None
        self.reuse_public_directory = reuse_public_directory
        self.public = None
        self.cancelled = StopRequest()
        self.parent_pid = os.getppid()
        self.child = None
        self.bootstrap = None
        self.bridged = False
        self.bridge_options = None
        self.directory = None
        self.lock = None
        self.public_lock = None
        self.watcher = select.poll()
        self.watcher.register(1, select.POLLHUP | select.POLLERR | select.POLLNVAL)

    def notify(self, state: str, **details) -> None:
        if self.via_nym:
            details["viaNym"] = True
        if state in ("starting", "bootstrapping"):
            details["phase"] = self.bootstrap.phase
        if state == "bootstrapping" and self.bootstrap.problem:
            details["tor_bootstrap"] = dict(self.bootstrap.problem, **details.get("tor_bootstrap", {}))
        if state == "starting" and self.reuse_public_directory:
            details["directorySeeded"] = bool(self.public and self.public.seeded)
        if state not in ("blocked", "stopped") and self.cancelled.is_set():
            raise Cancelled
        emit(state, self.child.pid if self.child else None,
             self.bootstrap.progress if self.bootstrap else 0, **details)

    def check(self, until: float, *, awaiting_control: bool = False) -> None:
        if self.cancelled.is_set():
            raise Cancelled
        if self.parent_pid != os.getppid() or self.watcher.poll(0):
            raise Blocked("owner_closed")
        if self.child and self.child.poll() is not None:
            raise Blocked("tor_exited")
        # Checking either process can itself run a pending signal handler.
        if self.cancelled.is_set():
            raise Cancelled
        if not (self.bootstrap and self.bootstrap.ready) and time.monotonic() >= until:
            # A transport digest or local seed read may exhaust the budget
            # before Tor even exists. No bridge has been contacted then.
            if awaiting_control or self.child is None:
                raise Blocked("control_startup_timeout")
            raise Blocked("bridge_bootstrap_timeout" if self.bridged else "bootstrap_timeout")

    def deadline(self, until: float) -> float:
        end = time.monotonic() + CONTROL_SECONDS
        return end if self.bootstrap.ready else min(end, until)

    def query_status(self, control: Control, until: float, deadline: float) -> dict[str, str]:
        boot = self.bootstrap
        directory = boot.phase in ("consensus", "certificates", "descriptors")
        entering_directory = boot.bridged and boot.phase in ("bridge", "handshake", "directory")
        # The same busy event loop can hold the last GETINFO at 95%
        # while building a circuit. A pinned listener is necessary here;
        # the check below still requires a fresh answer before admission.
        circuit = boot.phase == "circuit"
        if self.via_nym or boot.ready or not boot.inode or not (directory or entering_directory or circuit):
            return control.command(QUERY, deadline)
        # Keep one in-flight request. Waits recheck the owner, cancellation,
        # process and listener without issuing a second command mid-frame.
        def check_wait():
            self.check(until)
            if kernel_listener() != boot.inode:
                raise Blocked("listener_changed")

        bound = min(until, time.monotonic() + DIRECTORY_POLL_SECONDS)
        try:
            fields = control.command(QUERY, bound, check_wait)
        except Blocked as exc:
            if str(exc) != "control_timeout":
                raise
            self.check(until)
            if circuit:
                raise Blocked("control_circuit_timeout") from None
            reason = "control_directory_timeout" if directory else "control_bootstrap_timeout"
            raise Blocked(reason) from None
        if time.monotonic() >= deadline and fields.get("status/circuit-established") == "1":
            # A delayed reply may describe a circuit that has already gone
            # away. Validate it without mutating the live bootstrap state,
            # then require a fresh read within the ordinary control budget.
            check_wait()
            sample = Bootstrap(boot.pid, boot.bridged)
            sample.inode = boot.inode
            if sample.observe(fields, boot.inode) == "ready":
                self.check(until)
                return control.command(QUERY, self.deadline(until), check_wait)
        return fields

    def connect(self, until: float) -> Control:
        path = self.directory / "control"
        while True:
            # Networking is still disabled. Wait for both local files before
            # creating a socket, and do not ascribe this delay to the bridge.
            self.check(until, awaiting_control=True)
            sock = None
            try:
                info = path.lstat()
                if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.geteuid():
                    raise Blocked("control_identity")
                cookie = read_cookie(self.directory / "cookie")
                self.check(until, awaiting_control=True)
                sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                sock.settimeout(max(0.001, min(0.5, self.deadline(until) - time.monotonic())))
                sock.connect(str(path))
                break
            except OSError as exc:
                if sock is not None:
                    sock.close()
                if exc.errno not in (errno.ENOENT, errno.ECONNREFUSED):
                    raise Blocked("control_unavailable") from exc
                self.cancelled.wait(max(0.0, min(0.1, until - time.monotonic())))
            except BaseException:
                if sock is not None:
                    sock.close()
                raise
        try:
            self.check(until, awaiting_control=True)
            check_peer(sock, self.child.pid)
            # A sliced read can hit the outer deadline in its owner check
            # before the command's own timeout fires. Attribute those waits
            # to local startup until Tor acknowledges network enablement.
            starting = True
            def owner_check():
                self.check(until, awaiting_control=starting)
            control = Control(sock, wait_check=owner_check, cancelled=self.cancelled)
            def before_enable():
                if self.chain:
                    self.chain.check()
                owner_check()
            # The same Unix peer must be present on both sides of readiness.
            # There is no second connection or automatic replay on failure.
            seeded = self.public is not None and self.public.seeded is True
            control.wait_for_protocol(until, before_enable, seeded=seeded)
            check_peer(sock, self.child.pid)
            control.authorize(self.child.pid, cookie, until, before_enable,
                              self.bridge_options, via_nym=self.via_nym)
            starting = False
            return control
        except BaseException:
            sock.close()
            raise

    def run(self) -> None:
        until = time.monotonic() + self.timeout
        self.check(until)
        if self.via_nym != (self.root == CHAIN_ROOT):
            raise Blocked("chain_runtime")
        try:
            self.lock = lock_runtime(self.root)
        except OSError:
            raise Blocked("runtime_unavailable") from None
        if self.via_nym:
            check_chain_service(self.root, self.lock)
            self.chain = ChainBoundary(self.parent_pid)
            self.chain.check(before_launch=True)
            self.check(until)
        if kernel_listener() is not None:
            raise Blocked("listener_conflict")
        binding = (boot_public_binding() if self.reuse_public_directory
                   and self.root == TOR_ROOT and not self.via_nym else None)
        # A private link can be revoked while hashing the pinned transport
        # (up to 80 MiB) or filtering the directory. Yield at each bounded
        # block without a parent syscall per descriptor on emulated CPUs.
        next_owner_check = 0.0

        def check_preflight():
            nonlocal next_owner_check
            if self.cancelled.is_set():
                raise Cancelled
            now = time.monotonic()
            if now >= next_owner_check or now >= until:
                self.check(until)
                next_owner_check = now + 0.1

        selection = chain_bridge() if self.via_nym else read_bridge_settings()
        if selection is not None:
            self.bridged = True
            prepare_transport(selection.method, check=check_preflight)
            self.bridge_options = selection.options
        del selection
        self.check(until)
        self.directory = Path(tempfile.mkdtemp(dir=self.root, prefix="s-"))
        if self.reuse_public_directory and private_tmpfs(self.root, self.lock):
            retained = open_boot_public(binding, install_to=self.directory, check=check_preflight)
            if retained is not None:
                self.public, self.public_lock = retained
                self.public.recover_local(self.root, self.lock, self.directory, check=check_preflight)
            else:
                self.public = PublicDirectory(self.root, self.lock, binding=binding)
                self.public.install(self.directory, check=check_preflight)
        self.check(until)
        try:
            seeded = bool(self.public and self.public.seeded)
            if self.chain:
                self.chain.check(before_launch=True)
                self.check(until)
                self.child = launch(self.directory, seeded=seeded, via_nym=True)
            else:
                self.child = launch(self.directory, seeded=seeded)
        except PermissionError:
            raise Blocked("tor_launch_denied") from None
        self.bootstrap = Bootstrap(self.child.pid, self.bridged)
        self.check(until, awaiting_control=True)
        # Initialization includes the wait for this child's local control
        # socket. Do not report an elapsed hint until an actual observation.
        last_phase_hint = phase_started = time.monotonic()
        reported_phase = self.bootstrap.phase
        self.notify("starting")
        control = self.connect(until)
        self.bridge_options = None
        next_heartbeat = None
        last_public_checkpoint = None
        saved = False
        awaiting_first_bind = not self.via_nym
        timing = (DirectoryTiming() if not self.via_nym and self.root == TOR_ROOT
                  and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1" else None)
        try:
            while True:
                self.check(until)
                deadline = self.deadline(until)
                if self.chain:
                    control.check_chain_config(deadline, active=True)
                poll_started = (time.monotonic() if not self.via_nym and self.bootstrap.inode
                                and not self.bootstrap.ready else None)
                fields = self.query_status(control, until, deadline)
                received = time.monotonic()
                self.check(until)
                inode = kernel_listener()
                self.check(until)
                # A slow start can produce several exact 0% samples while
                # neither Tor nor the kernel has a listener. Only a first
                # bind straddling GETINFO and /proc merits another status
                # read, on the same peer within this poll's original deadline.
                opening_sample = awaiting_first_bind and self.bootstrap.starting_without_listener(fields)
                awaiting_first_bind = opening_sample and inode is None
                if opening_sample and inode is not None:
                    opening = inode
                    if time.monotonic() >= deadline:
                        raise Blocked("control_timeout")
                    fields = control.command(QUERY, deadline)
                    received = time.monotonic()
                    self.check(until)
                    inode = kernel_listener()
                    self.check(until)
                    if inode != opening:
                        raise Blocked("listener_changed")
                    if time.monotonic() >= deadline:
                        raise Blocked("control_timeout")
                transition = self.bootstrap.observe(fields, inode, defer_ready=True)
                ready_candidate = self.bootstrap.ready or transition == "ready"
                if self.chain:
                    self.chain.check(ready=ready_candidate)
                self.check(until)
                now = time.monotonic()
                # A timely GETINFO can age out while this process is descheduled
                # during local verification. Never turn it into a new lease or
                # a checkpoint after a stale kernel/parent observation.
                if ready_candidate and not 0 <= now - received < CONTROL_SECONDS:
                    raise Blocked("control_timeout")
                if self.bootstrap.phase != reported_phase:
                    reported_phase, phase_started = self.bootstrap.phase, now
                    last_phase_hint = now
                if timing is not None and not ready_candidate:
                    timing.read(poll_started, received)
                if transition:
                    details = {}
                    # Progress can advance repeatedly within a long phase.
                    # A progress-only update must not postpone the first
                    # elapsed hint. Only a new phase resets its clock.
                    elapsed = now - phase_started
                    if (transition == "bootstrapping"
                            and (self.bootstrap.problem or elapsed >= BOOTSTRAP_REPORT_SECONDS)):
                        details["tor_bootstrap"] = {"phase_seconds": max(0, int(elapsed))}
                        last_phase_hint = now
                    if timing is not None and not ready_candidate:
                        report = timing.sample(self.bootstrap, self.directory, now)
                        if report is not None:
                            details["directoryTiming"] = report
                            self.check(until)
                    self.notify(transition, **details)
                    if transition == "ready":
                        self.bootstrap.ready = True
                        next_heartbeat = now + HEARTBEAT_SECONDS
                elif (not self.bootstrap.ready and self.bootstrap.announced
                      and now - last_phase_hint >= BOOTSTRAP_REPORT_SECONDS):
                    # Waiting is not progress or a lease. Emit it only after
                    # this poll's full ownership/listener/circuit checks.
                    details = {"tor_bootstrap": {"phase_seconds": max(0, int(now - phase_started))}}
                    if timing is not None:
                        report = timing.sample(self.bootstrap, self.directory, now)
                        if report is not None:
                            details["directoryTiming"] = report
                            self.check(until)
                    self.notify("bootstrapping", **details)
                    last_phase_hint = now
                elif self.bootstrap.ready and next_heartbeat is not None and now >= next_heartbeat:
                    # Only a fresh, fully verified observation can renew the
                    # broker lease. Never replay missed intervals after a stall.
                    self.notify("heartbeat")
                    next_heartbeat = now + HEARTBEAT_SECONDS
                if (self.public and self.bootstrap.ready
                        and (last_public_checkpoint is None or self.public.checkpoint_due(
                            now - last_public_checkpoint, saved=saved,
                            directory=None if self.via_nym else self.directory))):
                    # All ordinary ownership, control, listener and circuit checks
                    # above have passed for this observation. A seed is data, never
                    # a lease: the next attempt still needs its own complete proof.
                    self.check(until)
                    saved = False
                    if self.child.returncode is None and self.child.poll() is None:
                        bound = min(next_heartbeat, time.monotonic() + PUBLIC_CHECKPOINT_BUDGET)
                        saved = self.public.checkpoint(self.directory, bound, cancelled=self.cancelled)
                    self.check(until)
                    # Tor may not have finished writing its public cache at the
                    # first ready observation. Retry only this local snapshot,
                    # never the connection, and never in a tight polling loop.
                    last_public_checkpoint = time.monotonic()
                wake_at = next_heartbeat if next_heartbeat is not None else until
                # Count time spent getting a timely directory/circuit sample
                # towards this poll interval. Adding a full sleep afterwards
                # can miss the final pre-cutoff circuit. Anchor only this
                # poll, never replay missed intervals or accelerate a delayed
                # completion recheck, a warning or a live heartbeat.
                if (poll_started is not None and next_heartbeat is None and received < deadline
                        and self.bootstrap.problem is None and self.bootstrap.phase in (
                            "directory", "consensus", "certificates", "descriptors", "circuit")):
                    wake_at = min(wake_at, poll_started + POLL_SECONDS)
                self.cancelled.wait(min(POLL_SECONDS, max(0.0, wake_at - time.monotonic())))
        finally:
            control.sock.close()

    def cleanup(self, *, graceful: bool = False) -> bool:
        self.bridge_options = None
        deadline = time.monotonic() + 6
        try:
            if self.child and not reap(self.child):
                return False  # Keep the exact directory for unresolved ownership.
            if self.child and self.bridged and not transports_reaped(deadline):
                return False
            if self.directory:
                if (graceful and self.public and self.child and self.child.returncode == 0
                        and self.bootstrap and self.bootstrap.ready):
                    # A live checkpoint may have replaced the startup seed.
                    # Revalidate its current inode before publishing the final
                    # public files flushed by this positively reaped Tor.
                    if (self.public.checkpoint(self.directory, deadline)
                            and not self.via_nym and self.public_lock is None):
                        self.public.retain_on_close(self.directory, deadline)
                shutil.rmtree(self.directory)
            return True
        except OSError:
            return False
        finally:
            if self.public_lock is not None:
                os.close(self.public_lock)
                self.public_lock = None
            if self.lock is not None:
                os.close(self.lock)

    def supervise(self) -> int:
        failure = None
        try:
            self.run()
            failure = "unexpected_stop"
        except Cancelled:
            pass
        except Blocked as exc:
            if not self.cancelled.is_set() or str(exc) not in {"control_closed", "control_timeout", "tor_exited"}:
                failure = str(exc)
        except OSError:
            if not self.cancelled.is_set():
                failure = "system_error"
        except Exception:
            failure = "internal_error"
        finally:
            # Withdraw the lease before waiting for the child. Only a positive
            # reap allows deletion, and only of this instance's fresh directory.
            if failure:
                info = {"reason": failure}
                if self.child and self.child.poll() is not None:
                    info["exitCode"] = self.child.returncode
                try:
                    self.notify("blocked", **info)
                except Blocked:
                    pass
            clean = self.cleanup(graceful=failure is None)
        try:
            if not clean:
                self.notify("blocked", reason="cleanup_unconfirmed")
                return 2
            if not failure:
                self.notify("stopped", reason="cancelled")
                return 0
        except Blocked:
            return 2 if not clean else 1
        return 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-dir", type=Path, required=True)
    parser.add_argument("--bootstrap-timeout", type=int, default=240)
    parser.add_argument("--via-nym", action="store_true",
                        help="Require the dedicated isolated chain service and pinned public meek_lite")
    parser.add_argument("--reuse-public-directory", action="store_true",
                        help="Reuse selected public Tor directory material on private tmpfs in this guest boot")
    args = parser.parse_args()
    if not sys.platform.startswith("linux") or not 1 <= args.bootstrap_timeout <= 600:
        emit("blocked", None, 0, reason="unsupported_runtime", **({"viaNym": True} if args.via_nym else {}))
        return 1
    os.umask(0o077)
    mode = os.fstat(1).st_mode
    if stat.S_ISFIFO(mode) or (args.via_nym and stat.S_ISSOCK(mode)):
        os.set_blocking(1, False)
    session = Session(args.runtime_dir, args.bootstrap_timeout, args.reuse_public_directory, via_nym=args.via_nym)
    session.cancelled.take_signals()
    return session.supervise()


if __name__ == "__main__":
    raise SystemExit(main())
