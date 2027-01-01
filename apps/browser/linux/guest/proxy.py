"""SOCKS5 in the VM. Standard resolves here. Privacy modes forward the hostname."""
import asyncio
import errno
import ipaddress
import select
import socket
import ssl
import sys
import time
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
    "dns_nonpublic": 2, "dns_benchmark": 2, "literal_nonpublic": 2, "dns_empty": 2, "dns_failed": 1,
    "network_unreachable": 3, "host_unreachable": 4, "connection_refused": 5,
    "deadline": 1, "connect_failed": 1,
})
_BENCHMARK_V4 = ipaddress.IPv4Network("198.18.0.0/15")


class SocksFailure(OSError):
    """A fixed, non-identifying failure; None means no CONNECT reply is due."""
    def __init__(self, rep, category, *, standard_cause=None):
        super().__init__(category)
        self.rep = rep
        self.category = category
        self.standard_cause = standard_cause


class _ClientClosed(Exception):
    """The local transport terminated before a private stream could finish."""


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
            # Refine only the all-benchmark IPv4 case. A different exclusion
            # anywhere in the answer must never be overwritten by a later one.
            if excluded in ("dns_empty", "dns_benchmark"):
                benchmark = family == socket.AF_INET and ip in _BENCHMARK_V4
                excluded = "dns_benchmark" if benchmark else "dns_nonpublic"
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


def _close_owned_stream(writer, *, discard=False):
    if discard:
        # close() may retain a write buffer until a stalled peer reads again.
        # Failed or cancelled streams discard it; normal EOF still flushes.
        transport = getattr(writer, "transport", None)
        if transport is not None:
            with suppress(Exception):
                transport.abort()
    writer.close()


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
    except BaseException as error:
        # Cancellation discards an unsent handshake on this owned stream.
        # Never replay it or attempt an ordinary/direct fallback.
        _close_owned_stream(wr, discard=mode in ("nym", "tor")
                            and isinstance(error, (asyncio.CancelledError, _ClientClosed)))
        raise


async def _client_transport_closed(client):
    try:
        await client.wait_closed()
    except OSError:
        # Terminal local I/O errors carry no useful identifying diagnostic.
        # A shielded waiter may outlive CONNECT; never leave its error unowned.
        pass


async def _nym_connect_for_client(name, port, current, phase, client):
    return await _connect_for_client("nym", name, port, current, phase, client)


async def _connect_for_client(mode, name, port, current, phase, client, *, terminal=None):
    # A real connection_lost is terminal. Read EOF alone may be a valid
    # half-close and must not cancel a CONNECT or its reverse response.
    # Shield the shared writer-close waiter: retiring this observation must
    # not cancel the protocol's future used by other cleanup observers.
    if client.is_closing():
        raise _ClientClosed
    closed = terminal if terminal is not None else asyncio.shield(_client_transport_closed(client))

    def still_wanted():
        # A buffered method reply may finish before the close waiter runs.
        # Recheck at the existing backend gates, including before the target.
        if client.is_closing():
            raise _ClientClosed
        return current()
    operation = asyncio.create_task(backend(mode, name, port, still_wanted, phase))
    handed_off = False
    try:
        await asyncio.wait((operation, closed), return_when=asyncio.FIRST_COMPLETED)
        if mode == "tor" and operation.done():
            # Do not erase a real failure racing with local closure. An
            # unclaimed success is still discarded in the finally block.
            operation.result()
        if closed.done() or client.is_closing():
            if closed.done():
                closed.result()  # Preserve cancellation or an unexpected fault.
            raise _ClientClosed
        result = operation.result()
        handed_off = True
        return result
    finally:
        if terminal is None:
            closed.cancel()  # Only the shield, never the protocol's shared future.
        if operation.done():
            result = None
            if not operation.cancelled():
                with suppress(Exception):
                    result = operation.result()
        else:
            operation.cancel()
            result, = await asyncio.gather(operation, return_exceptions=True)
        if not handed_off and isinstance(result, tuple):
            # CONNECT may have completed in the same turn as client closure or
            # cancellation. Its returned socket never acquired another owner.
            _close_owned_stream(result[1], discard=True)
        # No await follows successful handoff: cancellation at such an await
        # could otherwise orphan a socket before the caller receives it.


async def _tor_data_phase(transfers, terminal, client, backend):
    # A transport abort can leave a write blocked even after the opposite
    # transfer has ended. Either read EOF alone still permits a half-close.
    pending = set(transfers)
    downstream = transfers[1]
    backend_closed = asyncio.shield(_backend_transport_closed(backend))
    observers = {terminal, backend_closed}
    kernel = None
    try:
        # Reuse Nym's loopback-only HUP/ERR observer. With reads paused
        # under backpressure, asyncio may not see connection_lost at all.
        # A transport already closed has a close notification to consume.
        kernel = _nym_kernel_terminal(None if client.is_closing() else client,
                                      None if backend.is_closing() else backend)
        if kernel is not None:
            observers.add(kernel.done)
        while pending:
            done, _ = await asyncio.wait(pending | observers, return_when=asyncio.FIRST_COMPLETED)
            for job in transfers:
                if job in done:
                    job.result()
                    pending.remove(job)
            if backend_closed in done:
                # A reset can arrive while drain() is waiting on the browser
                # and the upload is idle. Neither transfer will read it again.
                if backend_closed.result() == "error":
                    raise OSError("owned backend transport ended with error")
                # Clean close may still have buffered bytes in StreamReader.
                observers.discard(backend_closed)
                if kernel is not None and not kernel.done.done():
                    kernel.retire_backend()
            if kernel is not None and kernel.done in done:
                kernel.done.result()  # Preserve backend or observation failure.
                observers.discard(kernel.done)
                # After writing EOF to the browser, its clean HUP may still
                # leave an upload to finish. Tor permits both half-closes.
                if downstream in pending:
                    raise _ClientClosed
            if terminal in done:
                terminal.result()
                if pending:
                    raise _ClientClosed
    finally:
        if kernel is not None:
            kernel.close()
        backend_closed.cancel()  # Retire only the shield, not the protocol's future.


async def verify_https(mode, host, uri, current, phase=lambda _stage: None):
    # Only used in the separate Linux preview. The public server is an
    # ordinary connectivity check and never signs or attests a route.
    phase("socks")
    rd, wr = await backend(mode, host, 443, current)
    cancelled = False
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
    except asyncio.CancelledError:
        cancelled = True
        raise
    finally:
        _close_owned_stream(wr, discard=mode == "nym" and cancelled)


class _RelayStreams:
    """Optional attachment totals. No target, payload, peer or stream identifier."""
    STAGES = ("client_read", "backend_write", "backend_read", "client_write")
    LIMIT = 2**53 - 1
    CONNECT_STAGES = (*sorted(CONNECT_PHASES), "client_ack")
    LIVE_COUNT_LIMIT = 65535
    LIVE_AGE_LIMIT = 86400000

    def __init__(self):
        self.clock = time.monotonic
        self.active = set()
        self.connecting = set()
        self.counts = dict.fromkeys((
            "opened", "closed", "client_read_bytes", "backend_read_bytes",
            "backend_queued_bytes", "client_queued_bytes", "client_eof", "backend_eof",
            "cancelled_directions", "io_errors", "other_errors", "revoked_directions",
            "client_read_errors", "backend_read_errors", "client_write_errors", "backend_write_errors"), 0)
        self.max_wait = dict.fromkeys(self.STAGES, 0)
        self.max_no_payload = 0

    def add(self, key, amount=1):
        self.counts[key] = min(self.LIMIT, self.counts[key] + amount)

    @staticmethod
    def milliseconds(seconds):
        return min(2**31 - 1, max(0, round(seconds * 1000)))

    def snapshot(self):
        now = self.clock()
        waiting = dict.fromkeys(self.STAGES, 0)
        maximum = self.max_wait.copy()
        quiet = self.max_no_payload
        for flow in self.active:
            quiet = max(quiet, self.milliseconds(now - flow.last_payload))
            for stage, since in flow.waiting.values():
                waiting[stage] += 1
                maximum[stage] = max(maximum[stage], self.milliseconds(now - since))
        return dict(self.counts, active=len(self.active), waiting=waiting,
                    max_wait_ms=maximum, max_no_payload_ms=quiet)


    def live_snapshot(self, generation):
        now = self.clock()
        connecting = dict.fromkeys(self.CONNECT_STAGES, 0)
        connection_age = dict.fromkeys(self.CONNECT_STAGES, 0)
        counts = dict.fromkeys(("no_client_bytes", "waiting_first_backend", "backend_bytes_seen",
                               "client_read_wait", "backend_read_wait", "backend_write_wait", "client_write_wait"), 0)
        ages = dict.fromkeys(("first_backend", "backend_after_bytes", "backend_write", "client_write"), 0)
        def increment(target, key):
            target[key] = min(self.LIVE_COUNT_LIMIT, target[key] + 1)
        def age(target, key, since):
            target[key] = min(self.LIVE_AGE_LIMIT, max(target[key], self.milliseconds(now - since)))
        for item in self.connecting:
            if item.generation == generation:
                increment(connecting, item.phase)
                age(connection_age, item.phase, item.since)
        active = 0
        for flow in self.active:
            if flow.generation != generation:
                continue
            active = min(self.LIVE_COUNT_LIMIT, active + 1)
            if flow.first_client is None:
                increment(counts, "no_client_bytes")
            elif flow.first_backend is None:
                increment(counts, "waiting_first_backend")
                age(ages, "first_backend", flow.first_client)
            if flow.first_backend is not None:
                increment(counts, "backend_bytes_seen")
            for stage, since in flow.waiting.values():
                increment(counts, stage + "_wait")
                if stage in ("backend_write", "client_write"):
                    age(ages, stage, since)
                elif stage == "backend_read" and flow.first_backend is not None:
                    age(ages, "backend_after_bytes", since)
        return dict(schema=1, state="observed", connecting=connecting,
                    maxConnectingWaitMs=connection_age, activeStreams=active,
                    streamCounts=counts, maxWaitMs=ages)


class _RelayConnect:
    def __init__(self, totals, generation):
        self.totals, self.generation = totals, generation
        self.phase, self.since = "backend_open", totals.clock()
        totals.connecting.add(self)

    def enter(self, phase):
        if phase in self.totals.CONNECT_STAGES:
            self.phase, self.since = phase, self.totals.clock()

    def finish(self):
        self.totals.connecting.discard(self)


class _RelayFlow:
    def __init__(self, totals, generation=0):
        self.totals = totals
        self.generation = generation
        self.first_client = self.first_backend = None
        self.waiting = {}
        self.last_payload = totals.clock()
        totals.active.add(self)
        totals.add("opened")

    def note(self, source, event, amount=0):
        totals = self.totals
        now = totals.clock()
        previous = self.waiting.pop(source, None)
        if previous is not None:
            stage, since = previous
            totals.max_wait[stage] = max(totals.max_wait[stage], totals.milliseconds(now - since))
        destination = "backend" if source == "client" else "client"
        if event in ("read_wait", "write_wait"):
            stage = source + "_read" if event == "read_wait" else destination + "_write"
            self.waiting[source] = stage, now
        elif event in ("read", "queued"):
            if event == "read" and amount > 0:
                if source == "client" and self.first_client is None:
                    self.first_client = now
                elif source == "backend" and self.first_backend is None:
                    self.first_backend = now
            totals.add(source + "_read_bytes" if event == "read" else destination + "_queued_bytes", amount)
            totals.max_no_payload = max(totals.max_no_payload, totals.milliseconds(now - self.last_payload))
            self.last_payload = now
        elif event == "eof":
            totals.add(source + "_eof")
        elif event in ("read_error", "write_error"):
            totals.add(source + "_read_errors" if event == "read_error" else destination + "_write_errors")
        elif event in ("cancelled_directions", "io_errors", "other_errors", "revoked_directions"):
            totals.add(event)

    def finish(self):
        if self not in self.totals.active:
            return
        for source in tuple(self.waiting):
            self.note(source, "finished")
        self.totals.max_no_payload = max(self.totals.max_no_payload,
            self.totals.milliseconds(self.totals.clock() - self.last_payload))
        self.totals.active.remove(self)
        self.totals.add("closed")


def _stream_note(observer, event, amount=0):
    if observer is not None:
        # Diagnostics cannot alter forwarding, first cause, or cancellation.
        with suppress(Exception):
            observer(event, amount)


async def transfer(reader, writer, allowed, observe=None):
    revoked = False
    try:
        while True:
            where = "read"
            _stream_note(observe, "read_wait")
            buf = await reader.read(65536)
            if not buf:
                _stream_note(observe, "eof")
                where = "write"
                if writer.can_write_eof():
                    writer.write_eof()
                return
            _stream_note(observe, "read", len(buf))
            if not allowed():
                revoked = True
                _stream_note(observe, "revoked_directions")
                raise OSError("unavailable")
            where = "write"
            writer.write(buf)
            _stream_note(observe, "queued", len(buf))
            _stream_note(observe, "write_wait")
            await writer.drain()
            _stream_note(observe, "written")
    except asyncio.CancelledError:
        _stream_note(observe, "cancelled_directions")
        raise
    except OSError:
        if not revoked:
            _stream_note(observe, "io_errors")
            _stream_note(observe, where + "_error")
        raise
    except Exception:
        _stream_note(observe, "other_errors")
        raise


class _NymKernelObservationFailed(OSError):
    """A local observation failed; never evidence of peer reset or route loss."""


class _NymBackendTransportLost(OSError):
    """The owned backend TCP socket has both terminal HUP and an I/O error."""


class _NymKernelTerminal:
    """Linux TCP-only cancellation observation; never reads socket bytes.

    A separate epoll FD watches duplicated, anchored sockets. asyncio watches
    that epoll FD, so the transport retains its own FD callbacks/read policy.
    """
    def __init__(self, client, backend):
        self.loop = asyncio.get_running_loop()
        self.done = self.loop.create_future()
        self.targets = {}
        self.poller = None
        self.watching = False
        self.cleanup_failed = False
        try:
            for role, writer in (("client", client), ("backend", backend)):
                metadata = getattr(writer, "get_extra_info", None)
                original = metadata("socket") if callable(metadata) else None
                if (original is None or original.family not in (socket.AF_INET, socket.AF_INET6)
                        or original.type != socket.SOCK_STREAM):
                    # In-memory/non-TCP streams keep their original close and
                    # I/O behavior; TCP HUP semantics do not apply to them.
                    continue
                if not (ipaddress.ip_address(original.getsockname()[0]).is_loopback
                        and ipaddress.ip_address(original.getpeername()[0]).is_loopback):
                    raise _NymKernelObservationFailed
                owned = original.dup()
                self.targets[owned.fileno()] = role, owned
            if self.targets:
                self.poller = select.epoll()
                for descriptor in self.targets:
                    # ERR/HUP are unmaskable; omit IN/OUT/RDHUP. ET prevents
                    # a persistent ERR-only condition from causing busy wakes.
                    self.poller.register(descriptor, select.EPOLLET)
                self.watching = True
                self.loop.add_reader(self.poller.fileno(), self.ready)
        except Exception:
            self.close()
            raise _NymKernelObservationFailed("local terminal observation unavailable") from None

    def release(self):
        if self.watching:
            self.watching = False
            try:
                self.loop.remove_reader(self.poller.fileno())
            except Exception:
                self.cleanup_failed = True
        for descriptor, (_, owned) in tuple(self.targets.items()):
            try:
                if self.poller is not None:
                    self.poller.unregister(descriptor)
            except Exception:
                self.cleanup_failed = True
            finally:
                try:
                    owned.close()
                except Exception:
                    self.cleanup_failed = True
                self.targets.pop(descriptor)
        if self.poller is not None:
            try:
                self.poller.close()
            except Exception:
                self.cleanup_failed = True

    def settle(self, *, error=None):
        self.release()
        if not self.done.done():
            if error is None:
                self.done.set_result("client")
            else:
                self.done.set_exception(error)

    def retire_backend(self):
        try:
            for descriptor, (role, owned) in tuple(self.targets.items()):
                if role == "backend":
                    self.targets.pop(descriptor)
                    try:
                        self.poller.unregister(descriptor)
                    finally:
                        owned.close()
            if not self.targets:
                self.release()
        except Exception:
            self.cleanup_failed = True
            self.settle(error=_NymKernelObservationFailed("local terminal observation failed"))

    def ready(self):
        if not self.watching or self.done.done():
            return
        try:
            events = self.poller.poll(0, len(self.targets))
            notices = []
            for descriptor, mask in events:
                if descriptor not in self.targets or mask & ~(select.EPOLLHUP | select.EPOLLERR):
                    raise _NymKernelObservationFailed
                notices.append((descriptor, self.targets[descriptor][0], mask))
            # Retain an actual backend failure over cancellation in the same
            # batch; the caller checks already-completed transfer errors first.
            if any(role == "backend" and mask & select.EPOLLHUP and mask & select.EPOLLERR
                   for _, role, mask in notices):
                self.settle(error=_NymBackendTransportLost("owned backend transport ended with error"))
                return
            if any(role == "client" and mask & select.EPOLLHUP for _, role, mask in notices):
                self.settle()
                return
            if any(role == "backend" and mask & select.EPOLLHUP for _, role, mask in notices):
                # Orderly closure can still have unread response bytes. Drop
                # the duplicate and let the original reader/EOF deliver them.
                self.retire_backend()
        except Exception:
            self.settle(error=_NymKernelObservationFailed("local terminal observation failed"))

    def close(self):
        self.release()
        if not self.done.done():
            self.done.cancel()
        elif not self.done.cancelled():
            self.done.exception()  # Own even an exception racing with caller cancellation.


def _nym_kernel_terminal(client, backend):
    if not sys.platform.startswith("linux"):
        return None
    if not callable(getattr(select, "epoll", None)):
        raise _NymKernelObservationFailed("local terminal observation unavailable")
    observer = _NymKernelTerminal(client, backend)
    if not observer.targets:
        observer.close()
        return None
    return observer


async def _backend_transport_closed(backend):
    try:
        await backend.wait_closed()
    except OSError:
        # Return a fixed result so a shielded observer that outlives the data
        # phase can never emit an unowned exception containing local details.
        return "error"
    return "closed"


async def _nym_data_phase(upstream, downstream, client, backend):
    # Observe definite local transport loss even when neither transfer can
    # reach its next read (for example an upload blocked in backend.drain).
    # Read EOF alone is a legal half-close, never this terminal notification.
    closed = asyncio.ensure_future(asyncio.shield(_client_transport_closed(client)))
    pending = {upstream, downstream, closed}
    kernel = backend_closed = None
    try:
        kernel = _nym_kernel_terminal(client, backend)
        if kernel is not None:
            pending.add(kernel.done)
            backend_closed = asyncio.ensure_future(asyncio.shield(_backend_transport_closed(backend)))
            pending.add(backend_closed)
        while True:
            done, _ = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for task in (upstream, downstream):
                if task in done:
                    task.result()  # Preserve a real I/O error racing with closure.
            if backend_closed is not None and backend_closed in done:
                if backend_closed.result() == "error":
                    raise _NymBackendTransportLost("owned backend transport ended with error")
                pending.discard(backend_closed)  # Normal closure still permits buffered reads.
                kernel.retire_backend()  # A duplicate must not prolong the closed original socket.
            if kernel is not None and kernel.done.done():
                kernel.done.result()  # Backend error or observation failure is not cancellation.
                if downstream not in done:
                    raise _ClientClosed
            if closed.done():
                closed.result()  # Do not hide cancellation or an unexpected fault.
            if closed.done() or client.is_closing():
                raise _ClientClosed
            if downstream not in done:
                # A browser half-close still needs the remaining response;
                # continue observing terminal loss while that response waits.
                # A transport observer may wake this loop before either
                # transfer completes. Keep a live upload in the wait set so
                # its later I/O failure cannot be stranded behind a read.
                if upstream in done:
                    pending.discard(upstream)
                continue
            # The pinned Nym SDK joins both socket halves before returning:
            # its EOF terminates this backend, not just a generic read half.
            retired = upstream.cancel() if not upstream.done() else False
            result, = await asyncio.gather(upstream, return_exceptions=True)
            if isinstance(result, BaseException) and not (
                    retired and isinstance(result, asyncio.CancelledError)):
                raise result
            return
    finally:
        if kernel is not None:
            kernel.close()
        if backend_closed is not None:
            backend_closed.cancel()  # Shield only, never the shared protocol future.
        closed.cancel()  # Only the shield; leave the shared close waiter intact.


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
                 standard_failure=None, observe_streams=False, observe_tor_rejections=False):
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
        if type(observe_streams) is not bool or observe_streams and mode != "nym":
            raise ValueError("Nym stream observer")
        if type(observe_tor_rejections) is not bool or observe_tor_rejections and mode != "tor":
            raise ValueError("Tor rejection observer")
        # Development-only cumulative bins, same lifetime as total/rejected.
        # No target, identifier, timing, raw input or exception string is kept.
        self._tor_counts = dict.fromkeys((
            "not_ready", "capacity", "client_eof", "client_timeout", "client_io",
            "client_protocol", "local_policy", "connect", "closed_connect", "closed_stream",
        ), 0) if observe_tor_rejections else None
        self._progress = _RelayStreams() if mode == "nym" else None
        self.streams = self._progress if observe_streams else None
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

    def _tor_count(self, key):
        if self._tor_counts is not None:
            self._tor_counts[key] = min(65535, self._tor_counts[key] + 1)

    def tor_stop_counts(self):
        if self._tor_counts is None:
            return {}
        counts = self._tor_counts.copy()
        # These two are terminal client notifications, never rejections.
        return {"tor_closed_connect": counts.pop("closed_connect"),
                "tor_closed_stream": counts.pop("closed_stream"),
                "tor_rejected_by": counts}

    def nym_flow_snapshot(self):
        if self._progress is None:
            return None
        return self._progress.live_snapshot(self.generation)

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
        ready = self._ready()
        if not ready or len(self.tasks) >= 192:
            self.rejected += 1
            self._tor_count("capacity" if ready else "not_ready")
            wr.close()
            return
        t = asyncio.create_task(self.run(rd, wr, self.generation))
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)
        t.add_done_callback(lambda _: wr.close())

    async def run(self, rd, wr, generation):
        upstream = None
        tasks = []
        active = cancelled = False
        completed = backend_terminal = False
        attempt = report = flow = connection = None
        standard_deadline = tor_terminal = None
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
                if self._progress is not None:
                    with suppress(Exception):
                        connection = _RelayConnect(self._progress, generation)
                def phase(value):
                    attempt.enter(value)  # Original deadline always runs first.
                    if connection is not None:
                        with suppress(Exception):
                            connection.enter(value)
                async with attempt.timer:
                    if self.mode == "nym":
                        r, upstream = await _nym_connect_for_client(host, port, current, phase, wr)
                    elif self.mode == "tor":
                        tor_terminal = asyncio.shield(_client_transport_closed(wr))
                        r, upstream = await _connect_for_client(
                            "tor", host, port, current, phase, wr, terminal=tor_terminal)
                    else:
                        r, upstream = await backend(self.mode, host, port, current, phase)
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
            if connection is not None:
                with suppress(Exception):
                    connection.enter("client_ack")
            wr.write(_OK)
            await wr.drain()
            if connection is not None:
                with suppress(Exception):
                    connection.finish()
            if self._progress is not None:
                with suppress(Exception):
                    flow = _RelayFlow(self._progress, generation)
            up = (lambda event, amount: flow.note("client", event, amount)) if flow else None
            down = (lambda event, amount: flow.note("backend", event, amount)) if flow else None
            if flow is None:
                tasks = [asyncio.create_task(transfer(rd, upstream, allowed)),
                         asyncio.create_task(transfer(r, wr, allowed))]
            else:
                tasks = [asyncio.create_task(transfer(rd, upstream, allowed, up)),
                         asyncio.create_task(transfer(r, wr, allowed, down))]
            # TLS, WebSocket and downloads stream until EOF or cancellation.
            if self.mode == "nym":
                await _nym_data_phase(*tasks, wr, upstream)
                backend_terminal = True
            elif tor_terminal is not None:
                await _tor_data_phase(tasks, tor_terminal, wr, upstream)
            else:
                await asyncio.gather(*tasks)
            completed = True
        except _ClientClosed:
            # A local cancellation is not a backend failure or a SOCKS reply.
            cancelled = True
            self._tor_count("closed_stream" if active else "closed_connect")
        except asyncio.CancelledError:
            cancelled = True
            raise
        except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as error:
            if not active:
                self.rejected += 1
                if self._tor_counts is not None:
                    if stage == "connect":
                        # Includes stale epochs with no reportable peer result.
                        self._tor_count("connect")
                    elif isinstance(error, asyncio.IncompleteReadError):
                        self._tor_count("client_eof")
                    elif isinstance(error, TimeoutError):
                        self._tor_count("client_timeout")
                    elif isinstance(error, SocksFailure) and error.category == "local_policy":
                        self._tor_count("local_policy")
                    elif isinstance(error, OSError) and not isinstance(error, SocksFailure):
                        self._tor_count("client_io")
                    else:
                        self._tor_count("client_protocol")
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
            if tor_terminal is not None:
                tor_terminal.cancel()  # Only this observation, never wait_closed() itself.
            if connection is not None:
                with suppress(Exception):
                    connection.finish()
            # A failed data stream must not leave its other direction flushing.
            # Preserve normal EOF and pre-CONNECT SOCKS rejection replies.
            discard = self.mode in ("nym", "tor") and (
                cancelled or generation != self.generation or active and not completed)
            if upstream is not None:
                # The ended SDK cannot consume more queued client bytes.
                # Keep the browser response's normal flush separate below.
                _close_owned_stream(upstream, discard=discard or backend_terminal)
            for t in tasks:
                t.cancel()
            _close_owned_stream(wr, discard=discard)
            try:
                if tasks:
                    await asyncio.gather(*tasks, return_exceptions=True)
                if self.mode == "nym" and completed and not discard:
                    # Normal close can still be flushing a final sub-high-water
                    # tail. Keep this task/capacity owned until it closes, just
                    # as for drain(), under the original route/stop lifetime.
                    await asyncio.shield(_client_transport_closed(wr))
            except asyncio.CancelledError:
                if self.mode == "nym":
                    # Revocation must not wait for a slow browser to read that
                    # normal-close tail, including cancellation during the join.
                    _close_owned_stream(wr, discard=True)
                raise
            finally:
                # Another stop may cancel this join. Socket abort and transfer
                # cancellation already happened above; always release this
                # owner's accounting, without delaying or hiding cancellation.
                if flow is not None:
                    with suppress(Exception):
                        flow.finish()
            # A bounded local observer must not delay the wire reply or own a stream.
            if report is not None:
                with suppress(Exception):
                    self._connect_failure(report)
