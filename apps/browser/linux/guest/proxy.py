"""SOCKS5 in the VM. Standard resolves here. Privacy modes forward the hostname."""
import asyncio
import ipaddress
import socket
import ssl
from contextlib import suppress

from search.engines import normalize_host

CLIENT_TIMEOUT = {"standard": 22, "tor": 65, "nym": 125, "chain": 125, "uplink": 125}
# Namespace-local addresses. Uplink is a separate backend, never a window.
PORTS = {"tor": 19051, "nym": 19052, "chain": 19051, "uplink": 19053}
_REJECT = b"\x05\x02\x00\x01" + bytes(6)
_OK = b"\x05\x00\x00\x01" + bytes(6)


async def target(reader, writer, mode):
    # SOCKS5 CONNECT only. No BIND, UDP ASSOCIATE or local DNS for privacy modes.
    version, n = await reader.readexactly(2)
    if version != 5 or not n or 0 not in await reader.readexactly(n):
        writer.write(b"\x05\xff")
        raise ValueError("expected SOCKS5")
    writer.write(b"\x05\x00")
    await writer.drain()
    head = await reader.readexactly(4)
    if head[:3] != b"\x05\x01\x00":
        raise ValueError("expected CONNECT")
    if head[3] == 3:
        n, = await reader.readexactly(1)
        raw = (await reader.readexactly(n)).decode("ascii")
    elif mode == "standard" and head[3] in (1, 4):
        raw = str(ipaddress.ip_address(await reader.readexactly(4 if head[3] == 1 else 16)))
    else:
        raise ValueError("expected remote name")
    name = normalize_host(raw)
    if name.endswith(".onion") and mode not in ("tor", "chain"):
        raise ValueError("onion requires Tor")
    if mode != "standard":
        try:
            ipaddress.ip_address(name)
        except ValueError:
            pass
        else:
            raise ValueError("IP addresses are not allowed here")
    port = int.from_bytes(await reader.readexactly(2), "big")
    if not port:
        raise ValueError("empty port")
    return name, port


_lookups = {}


async def resolve_public(name, port):
    # No TTL or negative caching. Parallel requests from a single page can
    # share the pending OS query, never an answer from a previous navigation.
    if normalize_host(name).endswith(".onion"):
        raise ValueError("unexpected onion name")
    loop = asyncio.get_running_loop()
    key = (loop, name, port)
    task = _lookups.get(key)
    if task is None or task.done():
        task = loop.create_task(loop.getaddrinfo(name, port, type=socket.SOCK_STREAM))
        _lookups[key] = task
        def release(job):
            if _lookups.get(key) is job:
                del _lookups[key]
            if not job.cancelled():
                job.exception()
        task.add_done_callback(release)
    return await asyncio.shield(task)


async def standard(name, port):
    # Host resolution is exclusively for Standard, on the VM's own network.
    # Reject non-global destinations after resolution, then connect numerically.
    if normalize_host(name).endswith(".onion"):
        raise ValueError("unexpected onion name")
    endpoints = await resolve_public(name, port)
    candidates = []
    for family, _, _, _, address in endpoints:
        ip = ipaddress.ip_address(address[0])
        if (ip.is_global and not ip.is_multicast and not getattr(ip, "ipv4_mapped", None)
                and (family, address[0]) not in candidates):
            candidates.append((family, address[0]))
    if not candidates:
        raise OSError("no global endpoint")
    # Keep browser latency bounded on IPv4-only uplinks.
    async def attempt(family, host):
        return await asyncio.open_connection(host, port, family=family, flags=socket.AI_NUMERICHOST)
    # Alternate address families without DNS re-resolution.
    order = []
    while candidates and len(order) < 8:
        j = next((i for i, (family, _) in enumerate(candidates) if order and family != order[-1][0]), 0)
        order.append(candidates.pop(j))
    jobs = []
    chosen = None
    try:
        # A fast network-unreachable response must not charge every new
        # resource a full fallback delay. Stagger only pending connections.
        live = set()
        while order or live:
            if order:
                job = asyncio.create_task(attempt(*order.pop(0)))
                live.add(job)
                jobs.append(job)
            done, live = await asyncio.wait(live, return_when=asyncio.FIRST_COMPLETED,
                                            timeout=0.2 if order else None)
            for item in done:
                try:
                    chosen = item.result()
                    return chosen
                except OSError:
                    pass
        raise OSError("connection failed")
    finally:
        for job in jobs:
            job.cancel()
        for result in await asyncio.gather(*jobs, return_exceptions=True):
            if isinstance(result, tuple) and result is not chosen:
                result[1].close()


async def backend(mode, name, port, current):
    if mode not in PORTS or not current():
        raise OSError("transport lost")
    name = normalize_host(name)
    if mode not in ("tor", "chain") and name.endswith(".onion"):
        raise ValueError("onion requires Tor")
    # Do not resolve, rewrite or reuse a remote destination at this layer.
    raw = name.encode("ascii")
    if not 1 <= len(raw) <= 253 or not 1 <= port <= 65535:
        raise ValueError("invalid destination")
    rd, wr = await asyncio.open_connection("127.0.0.1", PORTS[mode],
                                          family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
    try:
        if not current():
            raise OSError("listener changed")
        wr.write(b"\x05\x01\x00")
        await wr.drain()
        if await rd.readexactly(2) != b"\x05\x00" or not current():
            raise OSError("backend does not support SOCKS5")
        wr.write(b"\x05\x01\x00\x03" + bytes([len(raw)]) + raw + port.to_bytes(2, "big"))
        await wr.drain()
        response = await rd.readexactly(4)
        if response[:3] != b"\x05\x00\x00":
            raise OSError("backend CONNECT failed")
        if response[3] == 3:
            n, = await rd.readexactly(1)
        elif response[3] in (1, 4):
            n = 4 if response[3] == 1 else 16
        else:
            raise OSError("bad backend reply")
        await rd.readexactly(n + 2)
        if not current():
            raise OSError("route changed")
        return rd, wr
    except BaseException:
        wr.close()
        raise


async def verify_https(mode, host, uri, current, phase=lambda _stage: None):
    # Only used in the separate Linux preview. The public server is an
    # ordinary connectivity check and never signs or attests a route.
    phase("socks")
    rd, wr = await backend(mode, host, 443, current)
    try:
        phase("tls")
        ctx = ssl.create_default_context()
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.set_alpn_protocols(["http/1.1"])
        await wr.start_tls(ctx, server_hostname=host, ssl_handshake_timeout=75)
        if not current():
            raise OSError("lost")
        phase("request")
        wr.write(("GET " + uri + " HTTP/1.1\r\nHost: " + host +
                  "\r\nConnection: close\r\nAccept-Encoding: identity\r\n"
                  "User-Agent: YNX-Browser-Linux/0.4\r\n\r\n").encode("ascii"))
        await wr.drain()
        phase("headers")
        headers = await rd.readuntil(b"\r\n\r\n")
        status = headers.split(b"\r\n", 1)[0].split(b" ")
        if status[0] not in (b"HTTP/1.0", b"HTTP/1.1") or status[1] != b"200":
            raise OSError("not a successful response")
        phase("body")
        body = bytearray()
        while len(body) < 48 * 1024:
            data = await rd.read(4096)
            if not data:
                break
            if not current():
                raise OSError("lost")
            body.extend(data)
            if host == "www.iana.org" and b"IANA-managed Reserved Domains" in body:
                return
            if host == "example.com" and b"Example Domain" in body:
                return
        raise OSError("unexpected page content")
    finally:
        wr.close()


async def transfer(reader, writer, allowed):
    while True:
        buf = await reader.read(65536)
        if not buf:
            if writer.can_write_eof():
                writer.write_eof()
            return
        if not allowed():
            raise OSError("unavailable")
        writer.write(buf)
        await writer.drain()


class Relay:
    """Only the fixed Standard mode has a call site for ordinary connections."""
    def __init__(self, mode, ready, identity, bridge_target=None):
        if mode not in ("standard", *PORTS):
            raise ValueError("mode")
        if mode == "uplink":
            if (type(bridge_target) is not tuple or len(bridge_target) != 2
                    or bridge_target[1] != 443 or normalize_host(bridge_target[0]) != bridge_target[0]):
                raise ValueError("pinned bridge origin required")
        elif bridge_target is not None:
            raise ValueError("unexpected bridge target")
        self.bridge_target = bridge_target
        self.mode = mode
        self._ready = ready
        self._identity = identity
        self.tasks = set()
        self.generation = 0
        self.server = None
        self.total = self.rejected = 0

    async def serve(self, listener):
        self.server = await asyncio.start_server(self.accept, sock=listener, limit=65536)

    def stop(self):
        self.generation += 1
        for job in list(self.tasks):
            job.cancel()

    async def shutdown(self):
        if self.server:
            self.server.close()
            await self.server.wait_closed()
        self.stop()
        await asyncio.gather(*self.tasks, return_exceptions=True)

    def accept(self, rd, wr):
        if not self._ready() or len(self.tasks) >= 192:
            self.rejected += 1
            wr.close()
            return
        t = asyncio.create_task(self.run(rd, wr, self.generation))
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)
        t.add_done_callback(lambda _: wr.close())

    async def run(self, rd, wr, generation):
        upstream = None
        tasks = []
        active = False
        def allowed():
            return generation == self.generation and self._ready()
        def current():
            return allowed() and self._identity()
        try:
            async with asyncio.timeout(12):
                host, port = await target(rd, wr, self.mode)
            if self.mode == "uplink" and (host, port) != self.bridge_target:
                raise ValueError("only the pinned bridge is supported")
            if not current():
                return
            async with asyncio.timeout(CLIENT_TIMEOUT[self.mode]):
                if self.mode == "standard":
                    r, upstream = await standard(host, port)
                elif self.mode in PORTS:
                    r, upstream = await backend(self.mode, host, port, current)
                else:
                    raise ValueError("mode")
            if not current():
                return
            active = True
            self.total += 1
            wr.write(_OK)
            await wr.drain()
            tasks = [asyncio.create_task(transfer(rd, upstream, allowed)),
                     asyncio.create_task(transfer(r, wr, allowed))]
            # TLS, WebSocket and downloads can all stream until EOF or cancellation.
            await asyncio.gather(*tasks)
        except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            if not active:
                self.rejected += 1
                with suppress(OSError):
                    wr.write(_REJECT)
        finally:
            if upstream is not None:
                upstream.close()
            for t in tasks:
                t.cancel()
            wr.close()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
