import asyncio
import unittest
from socks_flow_guard import Guard, allowed


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests=[]; self.events=[]
        async def upstream(r,w):
            self.assertEqual(await r.readexactly(3),b'\x05\x01\x00'); w.write(b'\x05\x00'); await w.drain()
            self.requests.append(await r.readexactly(5+len('synthetic-leak.test')+2))
            w.write(b'\x05\x00\x00\x01'+bytes(6)); await w.drain()
            payload=await r.read(20); w.write(payload); await w.drain(); w.close()
        self.fake=await asyncio.start_server(upstream,'127.0.0.1',0)
        self.guard=Guard(self.fake.sockets[0].getsockname()[1],['synthetic-leak.test'],self.events.append)
        self.server=await asyncio.start_server(self.guard.handle,'127.0.0.1',0)
        self.port=self.server.sockets[0].getsockname()[1]
    async def asyncTearDown(self):
        self.server.close(); self.fake.close(); await self.server.wait_closed(); await self.fake.wait_closed(); await self.guard.stop()
    async def connect(self,req):
        r,w=await asyncio.open_connection('127.0.0.1',self.port); w.write(b'\x05\x01\x00'); await w.drain()
        self.assertEqual(await r.readexactly(2),b'\x05\x00'); w.write(req); await w.drain(); return r,w
    async def test_domain_transmitted_unchanged_through_only_upstream(self):
        h=b'synthetic-leak.test'; req=b'\x05\x01\x00\x03'+bytes([len(h)])+h+b'\x01\xbb'
        r,w=await self.connect(req); self.assertEqual((await r.readexactly(10))[:2],b'\x05\x00')
        w.write(b'public-fixture'); await w.drain(); self.assertEqual(await r.readexactly(14),b'public-fixture'); self.assertEqual(self.requests,[req]); w.close(); await w.wait_closed()
    async def test_ip_udp_and_unapproved_domain_never_open_upstream(self):
        for req in [b'\x05\x01\x00\x01',b'\x05\x03\x00\x03',b'\x05\x01\x00\x03\x09localhost\x01\xbb']:
            r,w=await self.connect(req); self.assertEqual((await r.readexactly(10))[1],1); w.close(); await w.wait_closed()
        self.assertEqual(self.requests,[])
    async def test_dead_upstream_is_refused_without_destination_fallback(self):
        self.fake.close(); await self.fake.wait_closed(); h=b'synthetic-leak.test'
        r,w=await self.connect(b'\x05\x01\x00\x03'+bytes([len(h)])+h+b'\x01\xbb'); self.assertEqual((await r.readexactly(10))[1],1); w.close(); await w.wait_closed(); self.assertEqual(self.requests,[])
    def test_domain_suffix_and_ip_restrictions(self):
        self.assertFalse(allowed('127.0.0.1',['127.0.0.1'])); self.assertFalse(allowed('duckduckgo.com.evil.test',['duckduckgo.com'])); self.assertTrue(allowed('links.duckduckgo.com',['duckduckgo.com']))


if __name__=='__main__': unittest.main()
