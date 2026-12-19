"""No Internet or packet capture. Local scheduler/identity regression tests."""
import asyncio
from pathlib import Path
import os
import socket
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace as NS
from unittest import TestCase, IsolatedAsyncioTestCase
from unittest.mock import Mock, AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import nym_session
from guest import proxy
from ui.browser import LocalStore


class Lifetimes(TestCase):
    def make_child(self, wait, startup=None, executable=None):
        owner = NS(environment={}, supply=NS(fd=12,stat=NS(st_dev=6,st_ino=23)),
                   chain_upstream=False, root='/')
        child = Mock(pid=99)
        child.stdout.read.return_value = child.stderr.read.return_value = b''
        child.wait.side_effect = wait
        child.poll.return_value = 0
        self.owner = owner
        birth = (os.getpid(), os.getpgrp(), '10')
        with patch.object(nym_session, 'process_birth', return_value=birth), \
             patch.object(subprocess, 'Popen', return_value=child), \
             patch.object(Path, 'stat', side_effect=executable or FileNotFoundError()):
            return nym_session.Child(owner,['pinned-client'],100,startup)

    def test_finite_exit_observed_after_proc_exe_disappears(self):
        child = self.make_child([0])
        child.process.wait.assert_called_once_with(timeout=.12)
        self.assertTrue(child.stop())
        self.assertTrue(all(child.eof))

    def test_still_live_no_exe_and_early_runtime_never_admitted(self):
        with self.assertRaisesRegex(nym_session.Blocked, 'executable_unconfirmed'):
            self.make_child(subprocess.TimeoutExpired('sample',.12))
        self.assertTrue(self.owner.child.stop())
        with self.assertRaisesRegex(nym_session.Blocked, 'exited_before_identity'):
            self.make_child([1],startup=Mock())
        self.assertTrue(self.owner.child.stop())
        with self.assertRaisesRegex(nym_session.Blocked, 'executable_mismatch'):
            self.make_child([0],executable=[NS(st_dev=6,st_ino=24)])
        self.assertTrue(self.owner.child.stop())

    def test_session_coalesce_then_close_drains_latest(self):
        with tempfile.TemporaryDirectory() as home:
            store=LocalStore(home)
            busy,go=threading.Event(),threading.Event()
            original=store._write
            def waiting(raw):
                busy.set()
                if not go.wait(2):
                    raise OSError('test timed out')
                original(raw)
            store._write=waiting
            try:
                store.save(wait=False)
                self.assertTrue(busy.wait(1))
                for i in range(25):
                    store.data['active']=i
                    store.save(wait=False)
            finally:
                go.set()
                store.close()
            self.assertFalse(store._writer.is_alive())
            restored=LocalStore(home)
            self.assertEqual(restored.data['active'],24)
            restored.close()

    def test_save_error_and_retry(self):
        with tempfile.TemporaryDirectory() as home:
            store=LocalStore(home)
            try:
                with patch.object(store,'_write',side_effect=OSError('unavailable')):
                    with self.assertRaises(OSError):
                        store.save()
                self.assertFalse(store.path.exists())
                store.save()
                self.assertTrue(store.path.is_file())
            finally:
                store.close()


class StandardOnly(IsolatedAsyncioTestCase):
    async def test_only_pending_dns_shared_cancellation_and_onion(self):
        loop=asyncio.get_running_loop()
        event=asyncio.Event()
        async def resolve(*args,**kwargs):
            await event.wait()
            return ['address']
        with patch.object(loop,'getaddrinfo',side_effect=resolve) as lookup:
            a,b=[asyncio.create_task(proxy.resolve_public('example.org',443)) for _ in range(2)]
            await asyncio.sleep(0)
            a.cancel()
            event.set()
            with self.assertRaises(asyncio.CancelledError): await a
            self.assertEqual(await b,['address'])
            self.assertEqual(lookup.call_count,1)
            await proxy.resolve_public('example.org',443)
            with self.assertRaises(ValueError):
                await proxy.resolve_public('test.onion',443)
            self.assertEqual(lookup.call_count,2)

    async def test_v6_fast_failure_no_delay_or_local_fallback(self):
        def endpoint(family,ip):
            return (family,socket.SOCK_STREAM,6,'',(ip,443))
        result=(Mock(),Mock())
        with patch.object(proxy,'resolve_public',new_callable=AsyncMock) as dns, \
             patch.object(asyncio,'open_connection',side_effect=[OSError(),result]) as connect:
            dns.return_value=[endpoint(socket.AF_INET6,'2606:4700:4700::1111'),
                              endpoint(socket.AF_INET,'127.0.0.1'),endpoint(socket.AF_INET,'1.1.1.1')]
            self.assertIs(await asyncio.wait_for(proxy.standard('example.org',443),.15),result)
            self.assertEqual([a.args[0] for a in connect.call_args_list], ['2606:4700:4700::1111','1.1.1.1'])
            result[1].close.assert_not_called()
