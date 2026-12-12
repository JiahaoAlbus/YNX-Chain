#!/usr/bin/env python3
"""QA-only DOMAIN:443 relay through one numeric loopback SOCKS5 upstream; no direct fallback."""
import argparse
import asyncio
import ipaddress
import hashlib
import json
from pathlib import Path
import signal


def allowed(host, domains):
    if not host or len(host) > 253 or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789-.' for c in host): return False
    try: ipaddress.ip_address(host); return False
    except ValueError: pass
    return any(host == d or host.endswith('.' + d) for d in domains) and not host.endswith('.localhost')


class Guard:
    def __init__(self, port, domains, record):
        self.port, self.domains, self.record = port, domains, record
        self.tasks, self.count = set(), 0

    async def handle(self, r, w):
        task = asyncio.current_task(); self.tasks.add(task); self.count += 1
        row = dict(connection=self.count, state='rejected', toRoute=0, fromRoute=0)
        upstream = None; pumps = []
        try:
            if self.count > 100: raise ValueError('connection budget exhausted')
            version, count = await r.readexactly(2); methods = await r.readexactly(count)
            if version != 5 or 0 not in methods: raise ValueError('no-auth SOCKS5 required')
            w.write(b'\x05\x00'); await w.drain()
            head = await r.readexactly(4)
            if head != b'\x05\x01\x00\x03': raise ValueError('IP/UDP/BIND rejected: DOMAIN CONNECT only')
            size = (await r.readexactly(1))[0]; raw = await r.readexactly(size); host = raw.decode('ascii'); port = await r.readexactly(2)
            row.update(requestedHostSHA256=hashlib.sha256(host.encode()).hexdigest(), requestedPort=int.from_bytes(port,'big'),domainBytes=size)
            if port != b'\x01\xbb' or not allowed(host, self.domains): raise ValueError('unapproved DOMAIN:443')
            row.update(host=host, domainBytes=size, remoteDNS=True, port=443)
            remote, upstream = await asyncio.wait_for(asyncio.open_connection('127.0.0.1', self.port), 5)
            upstream.write(b'\x05\x01\x00'); await upstream.drain()
            if await remote.readexactly(2) != b'\x05\x00': raise ValueError('upstream negotiation failed')
            upstream.write(head + bytes([size]) + raw + port); await upstream.drain()
            reply = await remote.readexactly(4)
            if reply[:2] != b'\x05\x00': raise ValueError('upstream CONNECT refused')
            if reply[3] == 1: tail = await remote.readexactly(6)
            elif reply[3] == 4: tail = await remote.readexactly(18)
            elif reply[3] == 3:
                n = await remote.readexactly(1); tail = n + await remote.readexactly(n[0] + 2)
            else: raise ValueError('bad upstream reply')
            w.write(reply + tail); await w.drain(); row['state'] = 'forwarded_unverified'; self.record(dict(row, event='connect'))
            async def pump(src, dst, field):
                while True:
                    data = await asyncio.wait_for(src.read(65536), 60)
                    if not data: return
                    row[field] += len(data)
                    if row[field] > 8*1024*1024: raise ValueError('stream budget exhausted')
                    dst.write(data); await dst.drain()
            pumps = [asyncio.create_task(pump(r, upstream, 'toRoute')), asyncio.create_task(pump(remote, w, 'fromRoute'))]
            done, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
            for item in done: item.result()
        except (ValueError, OSError, UnicodeError, asyncio.IncompleteReadError, asyncio.TimeoutError) as error:
            row['error'] = str(error)[:160]
            try: w.write(b'\x05\x01\x00\x01' + bytes(6)); await w.drain()
            except (OSError, ConnectionError): pass
        finally:
            for item in pumps: item.cancel()
            await asyncio.gather(*pumps, return_exceptions=True)
            w.close()
            if upstream: upstream.close()
            self.record(dict(row, event='closed')); self.tasks.discard(task)

    async def stop(self):
        for task in list(self.tasks): task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


async def main(a):
    a.output.mkdir(parents=True, exist_ok=False)
    with (a.output/'connections.jsonl').open('w') as log:
        def record(row): log.write(json.dumps(row)+'\n'); log.flush()
        guard = Guard(a.upstream_port, a.allow_domain, record)
        stop = asyncio.Event()
        for sig in [signal.SIGINT, signal.SIGTERM]: asyncio.get_running_loop().add_signal_handler(sig, stop.set)
        server = await asyncio.start_server(guard.handle, '127.0.0.1', a.port)
        print(json.dumps({'pid':__import__('os').getpid(),'listen':'127.0.0.1:'+str(a.port),'upstream':'127.0.0.1:'+str(a.upstream_port),'class':'QA TCP guard; not platform/readiness proof'}),flush=True)
        try: await asyncio.wait_for(stop.wait(), a.seconds)
        except asyncio.TimeoutError: pass
        finally: server.close(); await server.wait_closed(); await guard.stop()


if __name__ == '__main__':
    p=argparse.ArgumentParser(); p.add_argument('--port',type=int,default=1088); p.add_argument('--upstream-port',type=int,default=1087)
    p.add_argument('--allow-domain',action='append',required=True); p.add_argument('--output',type=Path,required=True); p.add_argument('--seconds',type=int,default=600)
    a=p.parse_args()
    if not 1<=a.port<=65535 or not 1<=a.upstream_port<=65535 or not 1<=a.seconds<=1200: p.error('invalid bounded loopback operation')
    asyncio.run(main(a))
