"""Private relay link for the experimental Nym → Tor transport.

The Tor broker and its children are in a loopback-only namespace. A socket
from that namespace, never a host-network socket, is lent to the uplink
worker. It can forward just one pinned public bridge origin through a
separately owned Nym session. No service accepts a URL or engine selection.
"""
import array
import asyncio
import json
import os
import socket
import stat

from guest.route import peer, uptime

CHANNEL = "/run/ynx-uplink.sock"
ENTRY = ("127.0.0.1", 19052)
STALE = 2.2


class Coupling:
    def __init__(self, owner):
        self.owner = owner
        self.channel = None
        self.listener = None
        self.monitor = None
        self.confirmed = asyncio.Event()
        self.last = 0
        self.claimed = False

    def active(self):
        return (self.confirmed.is_set() and self.claimed and not self.owner.end.is_set()
                and 0 <= uptime() - self.last < STALE and self.monitor is not None
                and not self.monitor.done())

    def attach(self):
        if [i for _, i in socket.if_nameindex()] != ["lo"]:
            raise OSError("chain namespace required")
        meta = os.lstat(CHANNEL)
        if (not stat.S_ISSOCK(meta.st_mode) or meta.st_mode & 0o077
                or meta.st_uid != os.geteuid()):
            raise OSError("untrusted activation socket")
        self.channel = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.channel.settimeout(1.0)
        self.channel.connect(CHANNEL)
        if peer(self.channel)[:2] != (1, 0):
            raise OSError("untrusted activation peer")
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(ENTRY)
        self.listener.listen(16)
        self.listener.setblocking(False)
        fds = array.array("i", [self.listener.fileno()])
        payload = b"attach:uplink"
        if self.channel.sendmsg([payload], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, fds)]) != len(payload):
            raise OSError("cannot attach bridge port")
        # SCM_RIGHTS lends the uplink a reference to the same listener. Keep
        # the non-inheritable parent descriptor until revoke(): ChainBoundary
        # verifies its socket inode before starting Tor and on every renewal.
        # Only the uplink accepts traffic. Never shutdown() its shared socket
        # here; closing the session channel revokes its accepted streams too.
        self.channel.setblocking(False)
        self.last = uptime()

    def ingest(self, raw):
        msg = json.loads(raw)
        now = uptime()
        if (not isinstance(msg, dict) or msg.get("mode") != "uplink"
                or type(msg.get("stamp")) not in (int, float)
                or not self.last <= msg["stamp"] <= now + 0.05
                or not 0 <= now - msg["stamp"] < STALE or now - self.last >= STALE):
            raise ValueError("invalid uplink notification")
        self.last = msg["stamp"]
        state = msg["state"]
        if state == "ready":
            self.claimed = True
            self.confirmed.set()
        elif state in ("stopping", "blocked"):
            self.claimed = False
            why = msg.get("reason")
            self.owner.stop(why if isinstance(why, str) and why.isascii()
                            and why.replace("_", "").isalnum() and len(why) <= 62 else "uplink_lost")
        elif self.claimed or state not in ("starting", "bootstrapping", "checking"):
            raise ValueError("uplink generation changed")
        else:
            phase = msg.get("phase")
            if state == "checking":
                phase = "proof"
            self.owner.mark("bootstrapping", progress=0, phase="nym_" + (
                phase if phase in ("gateway", "checking_gateway", "directory", "initializing", "proof") else "starting"))

    async def watch(self):
        loop = asyncio.get_running_loop()
        try:
            while not self.owner.end.is_set():
                frame = await asyncio.wait_for(loop.sock_recv(self.channel, 2048), STALE)
                if not frame or len(frame) >= 2048:
                    break
                self.ingest(frame)
        except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError):
            pass
        finally:
            self.claimed = False
            self.owner.stop("uplink_lost")

    async def connect(self):
        self.attach()
        self.monitor = asyncio.create_task(self.watch())
        cancel = asyncio.create_task(self.owner.end.wait())
        ready = asyncio.create_task(self.confirmed.wait())
        try:
            await asyncio.wait((cancel, ready), timeout=315, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in (cancel, ready):
                task.cancel()
            await asyncio.gather(cancel, ready, return_exceptions=True)
        if not self.active():
            self.owner.stop("uplink_timeout")
            return False
        return True

    def revoke(self):
        self.claimed = False
        if self.channel is not None:
            try:
                self.channel.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if self.listener is not None:
            self.listener.close()
            self.listener = None

    async def close(self):
        self.revoke()
        if self.monitor:
            self.monitor.cancel()
            await asyncio.gather(self.monitor, return_exceptions=True)
        for endpoint in (self.channel, self.listener):
            if endpoint is not None:
                endpoint.close()
        self.channel = self.listener = self.monitor = None
