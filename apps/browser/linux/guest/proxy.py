"""SOCKS5 in the VM. Standard resolves here. Privacy modes forward the hostname."""
import asyncio
import errno
import ipaddress
import socket
import ssl
from contextlib import suppress
from types import MappingProxyType

from search.engines import normalize_host

CLIENT_TIMEOUT = {"standard": 22, "tor": 65, "nym": 125, "chain": 125, "uplink": 125}
# Namespace-local addresses. Uplink is a separate backend, never a window.
PORTS = {"tor": 19051, "nym": 19052, "chain": 19051, "uplink": 19053}
_REJECT = b"\x05\x02\x00\x01" + bytes(6)
_OK = b"\x05\x00\x00\x01" + bytes(6)

# Only these fixed fields cross the optional local broker diagnostics boundary.
# No exception text, addresses, peer bytes or per-destination identifiers.
CONNECT_PHASES = frozenset({
    "backend_open", "method_write", "method_reply", "connect_write", "connect_reply", "bound_address",
})
CONNECT_CAUSES = frozenset({
    "relay_deadline", "io_timeout", "backend_reply", "backend_protocol",
    "backend_unavailable", "backend_io", "local_policy", "connect_failed",
})
MAX_CONNECT_MS = 600_000  # Saturate the observation only. CLIENT_TIMEOUT governs the actual operation.


# A standard CONNECT has one wire REP. Keep more specific local observations
# separate from both the wire and the privacy-backend diagnostic vocabulary.
STANDARD_FAILURE_REPS = MappingProxyType({
    "dns_nonpublic": 2, "literal_nonpublic": 2, "dns_empty": 2, "dns_failed": 1,
    "network_unreachable": 3, "host_unreachable": 4, "connection_refused": 5,
    "deadline": 1, "connect_failed": 1,
})


class SocksFailure(OSError):
    """A fixed, non-identifying failure; None means no CONNECT reply is due."""
    def __init__(self, rep, category, *, standard_cause=None):
        super().__init__(category)
        self.rep = rep
        self.category = category
        self.standard_cause = standard_cause


def direct_failure(error):
    # These are destination connect errors, never errors reaching our proxy.
    # DNS and local deadlines have no unambiguous RFC 1928 REP of their own.
    if isinstance(error, socket.gaierror):
        return SocksFailure(1, "dns_failed")
    if isinstance(error, TimeoutError):
        return SocksFailure(1, "deadline")
    rep = {errno.ENETUNREACH: 3, errno.EHOSTUNREACH: 4,
           errno.ECONNREFUSED: 5}.get(error.errno, 1)
    return SocksFailure(rep, "destination_connect")


async def target(reader, writer, mode):
    # SOCKS5 CONNECT only. No BIND, UDP ASSOCIATE or local DNS for privacy modes.
    version, n = await reader.readexactly(2)
    if version != 5 or not n or 0 not in await reader.readexactly(n):
        writer.write(b"\x05\xff")
        raise SocksFailure(None, "client_negotiation")
    writer.write(b"\x05\x00")
    await writer.drain()
    head = await reader.readexactly(4)
    if head[0] != 5 or head[2] != 0:
        raise SocksFailure(1, "client_protocol")
    if head[1] != 1:
        raise SocksFailure(7, "unsupported_command")
    if head[3] == 3:
        n, = await reader.readexactly(1)
        raw = (await reader.readexactly(n)).decode("ascii")
    elif mode == "standard" and head[3] in (1, 4):
        raw = str(ipaddress.ip_address(await reader.readexactly(4 if head[3] == 1 else 16)))
    elif head[3] in (1, 4):
        raise SocksFailure(2, "local_policy")
    else:
        raise SocksFailure(8, "unsupported_address")
    try:
        ip = ipaddress.ip_address(raw)
    except ValueError:
        pass
    else:
        if mode != "standard":
            raise SocksFailure(2, "local_policy")
        if not ip.is_global or ip.is_multicast:
            raise SocksFailure(2, "local_policy", standard_cause="literal_nonpublic")
    name = normalize_host(raw)
    if name.endswith(".onion") and mode not in ("tor", "chain"):
        raise SocksFailure(2, "local_policy")
    if mode != "standard":
        try:
            ipaddress.ip_address(name)
        except ValueError:
            pass
        else:
            raise SocksFailure(2, "local_policy")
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
    try:
        endpoints = await resolve_public(name, port)
    except OSError as error:
        # Preserve even legacy REP mappings for resolver OS errors. A resolver
        # refusing a lookup does not prove that the destination refused a dial.
        failure = direct_failure(error)
        if failure.rep == 1:
            failure.standard_cause = "deadline" if isinstance(error, TimeoutError) else "dns_failed"
        raise failure from None
    candidates = []
    excluded = "dns_empty"
    for family, _, _, _, address in endpoints:
        ip = ipaddress.ip_address(address[0])
        if not ip.is_global or ip.is_multicast:
            if excluded == "dns_empty":
                excluded = "dns_nonpublic"
        elif getattr(ip, "ipv4_mapped", None):
            # Public IPv4-mapped IPv6 is also excluded, but is not evidence
            # that the system returned only non-public addresses.
            excluded = None
        elif (family, address[0]) not in candidates:
            candidates.append((family, address[0]))
    if not candidates:
        raise SocksFailure(2, "local_policy", standard_cause=excluded)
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
    failures = []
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
                except OSError as error:
                    failures.append(direct_failure(error))
        # Mixed address-family failures cannot honestly identify one peer cause.
        replies = {failure.rep for failure in failures}
        if len(replies) == 1:
            failure = failures[0]
            # Different failures can share REP 01. Only report a timeout
            # if every eligible destination actually timed out.
            if all(item.category == "deadline" for item in failures):
                failure.standard_cause = "deadline"
            else:
                failure.standard_cause = {3: "network_unreachable", 4: "host_unreachable",
                                          5: "connection_refused"}.get(failure.rep, "connect_failed")
            raise failure
        raise SocksFailure(1, "destination_connect", standard_cause="connect_failed")
    finally:
        for job in jobs:
            job.cancel()
        for result in await asyncio.gather(*jobs, return_exceptions=True):
            if isinstance(result, tuple) and result is not chosen:
                result[1].close()


async def backend(mode, name, port, current, phase=lambda _step: None):
    if mode not in PORTS or not current():
        raise OSError("transport lost")
    name = normalize_host(name)
    if mode not in ("tor", "chain") and name.endswith(".onion"):
        raise SocksFailure(2, "local_policy")
    # Do not resolve, rewrite or reuse a remote destination at this layer.
    raw = name.encode("ascii")
    if not 1 <= len(raw) <= 253 or not 1 <= port <= 65535:
        raise ValueError("invalid destination")
    phase("backend_open")
    try:
        rd, wr = await asyncio.open_connection("127.0.0.1", PORTS[mode],
                                              family=socket.AF_INET, flags=socket.AI_NUMERICHOST)
    except OSError as error:
        category = "deadline" if isinstance(error, TimeoutError) else "backend_unavailable"
        raise SocksFailure(1, category) from None
    try:
        if not current():
            raise OSError("listener changed")
        phase("method_write")
        wr.write(b"\x05\x01\x00")
        await wr.drain()
        phase("method_reply")
        if await rd.readexactly(2) != b"\x05\x00":
            raise SocksFailure(1, "backend_protocol")
        if not current():
            raise OSError("route changed")
        phase("connect_write")
        wr.write(b"\x05\x01\x00\x03" + bytes([len(raw)]) + raw + port.to_bytes(2, "big"))
        await wr.drain()
        phase("connect_reply")
        response = await rd.readexactly(4)
        if response[0] != 5 or response[2] != 0 or response[3] not in (1, 3, 4):
            raise SocksFailure(1, "backend_protocol")
        if response[1] != 0:
            # A failed CONNECT has no stream to relay. Do not wait for a
            # bound-address tail before reporting a peer's standard REP.
            rep = response[1] if 1 <= response[1] <= 8 else 1
            category = "backend_reply" if 1 <= response[1] <= 8 else "backend_protocol"
            raise SocksFailure(rep, category)
        phase("bound_address")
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
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        wr.close()
        raise SocksFailure(1, "backend_protocol") from None
    except BaseException:
        # Includes cancellation/deadline while waiting for the peer. Never
        # leave that connection alive or attempt an ordinary/direct fallback.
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


class _PrivateConnect:
    """One deadline per private CONNECT. Never shared across concurrent streams."""
    def __init__(self, budget):
        self.clock = asyncio.get_running_loop().time
        self.started = self.clock()
        self.budget = budget
        self.timer = asyncio.timeout_at(self.started + budget)
        self.phase = "backend_open"
        self.overrun = False

    def check(self):
        # Buffered reads and drain() may finish without yielding to the timer
        # callback. Do not forward a late destination or acknowledge late success.
        if self.clock() >= self.timer.when():
            self.overrun = True
            raise TimeoutError

    def enter(self, phase):
        self.check()
        self.phase = phase

    def report(self, error, category, rep):
        if (type(rep) is not int or not 1 <= rep <= 8
                or type(self.phase) is not str or self.phase not in CONNECT_PHASES):
            return None
        if category == "deadline":
            # ETIMEDOUT from a local socket can precede the relay's own timer.
            cause = "relay_deadline" if self.overrun or self.timer.expired() else "io_timeout"
        elif type(category) is str and category in (
                "backend_reply", "backend_protocol", "backend_unavailable", "local_policy"):
            cause = category
        elif isinstance(error, OSError) and not isinstance(error, SocksFailure):
            cause = "backend_io"
        else:
            cause = "connect_failed"
        elapsed = max(0, min(MAX_CONNECT_MS, round((self.clock() - self.started) * 1000)))
        return {"phase": self.phase, "cause": cause, "rep": rep,
                "elapsed_ms": elapsed, "budget_ms": round(self.budget * 1000)}


class Relay:
    """Only the fixed Standard mode has a call site for ordinary connections."""
    def __init__(self, mode, ready, identity, bridge_target=None, *, qa_failure=None, connect_failure=None,
                 standard_failure=None):
        if mode not in ("standard", *PORTS):
            raise ValueError("mode")
        if mode == "uplink":
            if (type(bridge_target) is not tuple or len(bridge_target) != 2
                    or bridge_target[1] != 443 or normalize_host(bridge_target[0]) != bridge_target[0]):
                raise ValueError("pinned bridge origin required")
        elif bridge_target is not None:
            raise ValueError("unexpected bridge target")
        if qa_failure is not None and not callable(qa_failure):
            raise ValueError("QA observer")
        if connect_failure is not None and not callable(connect_failure):
            raise ValueError("connect observer")
        if standard_failure is not None and not callable(standard_failure):
            raise ValueError("standard observer")
        self._standard_failure = standard_failure if mode == "standard" else None
        self._qa_failure = qa_failure
        self._connect_failure = connect_failure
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
        attempt = report = None
        standard_deadline = None
        stage = "client"
        def allowed():
            return generation == self.generation and self._ready()
        def current():
            return allowed() and self._identity()
        try:
            async with asyncio.timeout(12):
                host, port = await target(rd, wr, self.mode)
            if self.mode == "uplink" and (host, port) != self.bridge_target:
                raise SocksFailure(2, "local_policy")
            if not current():
                return
            stage = "connect"
            if self.mode == "standard":
                standard_deadline = asyncio.get_running_loop().time() + CLIENT_TIMEOUT[self.mode]
                async with asyncio.timeout_at(standard_deadline):
                    r, upstream = await standard(host, port)
            elif self.mode in PORTS:
                attempt = _PrivateConnect(CLIENT_TIMEOUT[self.mode])
                async with attempt.timer:
                    r, upstream = await backend(self.mode, host, port, current, attempt.enter)
            else:
                raise ValueError("mode")
            if not current():
                return
            if attempt is not None:
                attempt.check()
            # A buffered connect or synchronous identity check may return after
            # the budget without yielding to asyncio's timeout callback.
            if standard_deadline is not None and asyncio.get_running_loop().time() >= standard_deadline:
                raise TimeoutError
            active = True
            self.total += 1
            wr.write(_OK)
            await wr.drain()
            tasks = [asyncio.create_task(transfer(rd, upstream, allowed)),
                     asyncio.create_task(transfer(r, wr, allowed))]
            # TLS, WebSocket and downloads can all stream until EOF or cancellation.
            await asyncio.gather(*tasks)
        except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as error:
            if not active:
                self.rejected += 1
                if isinstance(error, SocksFailure):
                    rep, category = error.rep, error.category
                elif isinstance(error, TimeoutError):
                    rep, category = (1 if stage == "connect" else None), "deadline"
                else:
                    rep = 1 if stage == "connect" else None
                    category = "connect_failed" if stage == "connect" else "client_protocol"
                # Stale epochs close silently, not with a new peer failure.
                if current():
                    if attempt is not None and self._connect_failure is not None:
                        with suppress(Exception):
                            report = attempt.report(error, category, rep)
                    if self._qa_failure is not None:
                        with suppress(Exception):
                            self._qa_failure(stage, category, rep)
                    if self._standard_failure is not None and type(rep) is int:
                        # Synchronous, fixed vocabulary only. Publish before the
                        # wire reply so the UI cannot race ahead of its broker.
                        cause = error.standard_cause if isinstance(error, SocksFailure) else category
                        if type(cause) is str and STANDARD_FAILURE_REPS.get(cause) == rep and current():
                            with suppress(Exception):
                                self._standard_failure(cause, rep)
                        if not current():
                            return
                    if rep is not None:
                        with suppress(OSError):
                            wr.write(b"\x05" + bytes([rep]) + b"\x00\x01" + bytes(6))
        finally:
            if upstream is not None:
                upstream.close()
            for t in tasks:
                t.cancel()
            wr.close()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            # A bounded local observer must not delay the wire reply or own a stream.
            if report is not None:
                with suppress(Exception):
                    self._connect_failure(report)
