"""Run through the actual isolated service sockets on an internal Debian guest.

Separate test entry. No UI acceptance, no alternate HTTP fallback.
"""
from pathlib import Path
import asyncio, errno, json, os, socket, ssl, sys, time
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest.route import Controller, check_isolated, BIND


def event(**values):
    print(json.dumps(values, sort_keys=True), flush=True)


def assert_route_absent():
    for family, ip in ((socket.AF_INET, "192.0.2.11"), (socket.AF_INET6, "2001:db8::11")):
        for kind, port in ((socket.SOCK_STREAM, 443), (socket.SOCK_DGRAM, 3478),
                           (socket.SOCK_DGRAM, 443), (socket.SOCK_DGRAM, 53)):
            with socket.socket(family, kind) as s:
                s.settimeout(0.2)
                rc = s.connect_ex((ip, port))
                event(family=family.name, kind=kind.name, port=port, result=errno.errorcode.get(rc, rc))
                assert rc in (errno.ENETUNREACH, errno.EACCES, errno.EPERM, errno.EADDRNOTAVAIL)


async def entry(mode):
    check_isolated()
    assert_route_absent()
    client = Controller(mode)
    shown = None
    limit = time.monotonic() + 720
    try:
        while time.monotonic() < limit:
            ready = client.ready()
            state = client.message
            diagnostic = (state["state"], state.get("progress"), state.get("reason"))
            if diagnostic != shown:
                event(mode=mode, state=diagnostic[0], progress=diagnostic[1], reason=diagnostic[2])
                shown = diagnostic
            if state["state"] == "blocked":
                raise RuntimeError("blocked")
            if ready:
                break
            await asyncio.sleep(.1)
        assert client.ready()
        async with asyncio.timeout(110):
            rd, wr = await asyncio.open_connection(*BIND)
            try:
                wr.write(b"\x05\x01\x00")
                await wr.drain()
                assert await rd.readexactly(2) == b"\x05\x00"
                name = b"www.iana.org"
                wr.write(b"\x05\x01\x00\x03" + bytes([len(name)]) + name + b"\x01\xbb")
                await wr.drain()
                assert (await rd.readexactly(10))[:2] == b"\x05\x00"
                ctx = ssl.create_default_context()
                await wr.start_tls(ctx, server_hostname=name.decode())
                wr.write(b"GET /domains/reserved HTTP/1.1\r\nHost: www.iana.org\r\nConnection: close\r\nAccept-Encoding: identity\r\n\r\n")
                await wr.drain()
                header = await rd.readuntil(b"\r\n\r\n")
                code = int(header.splitlines()[0].split()[1])
                data = await rd.readuntil(b"</title>")
                event(status=code, host=name.decode(), tls=wr.get_extra_info("ssl_object").version(),
                      title=data.split(b"<title>")[-1][:100].decode("ascii", "replace"))
                assert code == 200 and b"IANA-managed Reserved Domains" in data
            finally:
                wr.close()
        client.cancel()
        for _ in range(160):
            if not client.ready() and client.message["state"] == "blocked":
                break
            await asyncio.sleep(.1)
        assert client.message["state"] == "blocked"
        rd, wr = await asyncio.open_connection(*BIND)
        try:
            wr.write(b"\x05\x01\x00")
            await wr.drain()
            assert await asyncio.wait_for(rd.read(2), 1) == b""
        except (ConnectionError, BrokenPipeError):
            pass
        finally:
            wr.close()
        assert_route_absent()
        event(mode=mode, cancelled=True, listenerRejected=True)
    finally:
        client.close()


if __name__ == "__main__":
    asyncio.run(entry(sys.argv[1]))
