"""Terminal-observer controls and Linux-owned-TCP integration.

Fake epoll tests exercise only ownership and dispatch, not Linux semantics.
Real kernel cases require Linux and use only fresh 127.0.0.1 fixture sockets.
"""
import asyncio
from contextlib import suppress
from pathlib import Path
import select
import socket
import struct
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from guest import proxy
import test_nym_active_retirement as active

LINUX = sys.platform.startswith("linux") and hasattr(select, "epoll")
ERR, HUP, ET = 8, 16, 1 << 31


class OwnedSocket:
    next_fd = 4100

    def __init__(self):
        OwnedSocket.next_fd += 1
        self.fd = OwnedSocket.next_fd
        self.family, self.type = socket.AF_INET, socket.SOCK_STREAM
        self.copies = []

    def getsockname(self):
        return "127.0.0.1", 1

    def getpeername(self):
        return "127.0.0.1", 2

    def dup(self):
        result = OwnedSocket()
        self.copies.append(result)
        return result

    def fileno(self):
        return self.fd

    def close(self):
        self.fd = -1


class Poller:
    def __init__(self):
        self.targets = {}
        self.events = []
        self.closed = self.failed = False
        self.calls = []

    def fileno(self):
        return 7100

    def register(self, descriptor, flags):
        self.targets[descriptor] = flags

    def unregister(self, descriptor):
        self.targets.pop(descriptor)

    def poll(self, timeout, count):
        self.calls.append((timeout, count))
        if self.failed:
            raise OSError("fixture must not escape")
        result, self.events = self.events, []
        return result

    def close(self):
        self.closed = True


class KernelOwnershipControls(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sockets = [OwnedSocket(), OwnedSocket()]
        self.writers = [Mock(get_extra_info=Mock(return_value=item)) for item in self.sockets]
        self.poller = Poller()
        loop = asyncio.get_running_loop()
        for name in ("add_reader", "remove_reader"):
            context = patch.object(loop, name)
            context.start()
            self.addCleanup(context.stop)
        for name, value in (("epoll", Mock(return_value=self.poller)),
                            ("EPOLLERR", ERR), ("EPOLLHUP", HUP), ("EPOLLET", ET)):
            context = patch.object(select, name, value, create=True)
            context.start()
            self.addCleanup(context.stop)
        self.observer = proxy._NymKernelTerminal(*self.writers)
        self.addCleanup(self.observer.close)
        self.copies = [item.copies[0] for item in self.sockets]
        self.client, self.backend = [item.fileno() for item in self.copies]

    def reclaimed(self):
        self.assertFalse(self.observer.watching)
        self.assertEqual(self.observer.targets, {})
        self.assertTrue(self.poller.closed)
        self.assertTrue(all(item.fileno() == -1 for item in self.copies))
        self.assertFalse(self.observer.cleanup_failed)

    async def test_no_payload_or_rdhup_interest_and_no_periodic_poll(self):
        self.assertEqual(set(self.poller.targets.values()), {ET})
        self.assertEqual(self.poller.calls, [])
        await asyncio.sleep(0)
        self.assertEqual(self.poller.calls, [])
        self.assertFalse(self.observer.done.done())

    async def test_err_alone_is_not_terminal_and_later_hup_is(self):
        self.poller.events = [(self.client, ERR)]
        self.observer.ready()
        self.assertFalse(self.observer.done.done())
        self.assertTrue(self.observer.watching)
        self.assertEqual(self.poller.calls, [(0, 2)])
        self.poller.events = [(self.client, ERR | HUP)]
        self.observer.ready()
        self.assertEqual(await self.observer.done, "client")
        self.reclaimed()

    async def test_orderly_backend_hup_detaches_without_truncating_reader(self):
        self.poller.events = [(self.backend, HUP)]
        self.observer.ready()
        self.assertFalse(self.observer.done.done())
        self.assertTrue(self.observer.watching)
        self.assertNotIn(self.backend, self.poller.targets)
        self.assertEqual(self.copies[1].fileno(), -1)
        self.assertIn(self.client, self.poller.targets)

    async def test_backend_error_and_hup_are_an_io_failure_not_client_cancel(self):
        self.poller.events = [(self.backend, ERR | HUP)]
        self.observer.ready()
        with self.assertRaises(proxy._NymBackendTransportLost):
            await self.observer.done
        self.reclaimed()

    async def test_backend_io_failure_is_not_replaced_by_same_batch_client_hup(self):
        self.poller.events = [(self.client, HUP), (self.backend, ERR | HUP)]
        self.observer.ready()
        with self.assertRaises(proxy._NymBackendTransportLost):
            await self.observer.done
        self.reclaimed()

    async def test_poll_failure_is_unknown_observation_and_closes_only_owned_resources(self):
        self.poller.failed = True
        self.observer.ready()
        with self.assertRaises(proxy._NymKernelObservationFailed) as caught:
            await self.observer.done
        self.assertNotIn("fixture", str(caught.exception))
        self.reclaimed()
        self.assertTrue(all(item.fileno() != -1 for item in self.sockets))

    async def test_constructor_failure_reclaims_new_duplicates_without_touching_active_observer(self):
        calls = self.observer.loop.add_reader.call_count
        with patch.object(select, "epoll", side_effect=OSError("fixture must not escape")):
            with self.assertRaises(proxy._NymKernelObservationFailed) as caught:
                proxy._NymKernelTerminal(*self.writers)
        self.assertNotIn("fixture", str(caught.exception))
        self.assertTrue(all(item.copies[-1].fileno() == -1 for item in self.sockets))
        self.assertTrue(all(item.fileno() != -1 for item in self.copies))
        self.assertEqual(self.observer.loop.add_reader.call_count, calls)
        self.assertTrue(self.observer.watching)
        self.assertFalse(self.observer.done.done())

    async def test_unexpected_event_is_not_misreported_as_terminal(self):
        self.poller.events = [(self.client, 0x2000)]  # RDHUP was never requested.
        self.observer.ready()
        with self.assertRaises(proxy._NymKernelObservationFailed):
            await self.observer.done
        self.reclaimed()

    async def test_close_is_idempotent_and_never_closes_original_socket(self):
        self.observer.close()
        self.observer.close()
        self.assertTrue(self.observer.done.cancelled())
        self.reclaimed()
        self.assertTrue(all(item.fileno() != -1 for item in self.sockets))


class DataDispatchControls(active.NymActiveRetirement):
    # Reuse the real owned TCP relay fixture, but explicitly inject only the
    # extra observation outcome. This does not test a kernel HUP on macOS.
    async def asyncSetUp(self):
        self.kernels = []
        self.phase_errors = []
        data_phase = proxy._nym_data_phase
        async def observe_phase(*args):
            try:
                return await data_phase(*args)
            except BaseException as error:
                self.phase_errors.append(error)
                raise
        context = patch.object(proxy, "_nym_data_phase", side_effect=observe_phase)
        context.start()
        self.addCleanup(context.stop)
        def observe(*_writers):
            future = asyncio.get_running_loop().create_future()
            kernel = Mock(done=future)
            kernel.close.side_effect = lambda: future.cancel() if not future.done() else None
            self.kernels.append(kernel)
            def own_result():
                if future.done() and not future.cancelled():
                    future.exception()
            self.addCleanup(own_result)
            return kernel
        context = patch.object(proxy, "_nym_kernel_terminal", side_effect=observe, create=True)
        context.start()
        self.addCleanup(context.stop)
        await super().asyncSetUp()
        self.assertEqual(len(self.kernels), 1, "data phase did not attach the local terminal observer")
        self.kernel, = self.kernels
        self.kernel_future = self.kernel.done

    async def test_injected_terminal_outcome_reclaims_paused_client_and_backlog(self):
        await self.backpressured_upload(bytes(384 * 1024))
        await self.wait_for(lambda: not self.wr.transport.is_reading())
        self.kernel_future.set_result("client")
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertEqual(self.up_wr.transport.get_write_buffer_size(), 0)
        self.assertTrue(self.up_wr.is_closing())
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (1, 0, 0))
        self.kernel.close.assert_called_once()

    async def test_completed_transfer_error_keeps_its_original_first_cause(self):
        failure = ConnectionResetError("owned fixture read")
        self.up_rd.set_exception(failure)
        self.kernel_future.set_exception(OSError("fixed observer failure"))
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertEqual(self.phase_errors, [failure])
        self.assertTrue(self.wr.is_closing())
        self.kernel.close.assert_called_once()

    async def test_known_backend_close_error_reclaims_a_blocked_client_sink(self):
        self.start(asyncio.get_running_loop().sock_sendall(self.backend, bytes(65536)))
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()["streamCounts"]["client_write_wait"] == 1)
        self.assertFalse(self.kernel_future.done())
        # The kernel outcome is deliberately still unknown. The actual backend
        # connection_lost carries OSError even if its ERR bit was already read.
        self.backend.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        self.backend.close()
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertTrue(self.wr.is_closing())
        self.assertEqual(self.wr.transport.get_write_buffer_size(), 0)
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (1, 0, 0))
        self.kernel.close.assert_called_once()

    async def test_normal_backend_close_keeps_buffered_response(self):
        payload = bytes(range(256)) * 768
        # Every byte is already in this owned StreamReader before ordinary
        # transport close; completion of wait_closed alone must not discard it.
        self.up_rd.feed_data(payload)
        self.up_rd.feed_eof()
        self.up_wr.close()
        await asyncio.wait_for(self.up_wr.wait_closed(), 1)
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()["streamCounts"]["client_write_wait"] == 1)
        self.assertFalse(self.job.done())
        actual = await asyncio.wait_for(self.consume(self.browser), 1)
        self.assertEqual(actual, b"\x05\x00" + proxy._OK + payload)
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.kernel.retire_backend.assert_called()
        self.kernel.close.assert_called_once()
        self.assertEqual((self.relay.total, self.relay.rejected), (1, 0))

    async def test_injected_observation_failure_reclaims_only_current_flow(self):
        await self.backpressured_upload(bytes(384 * 1024))
        self.kernel_future.set_exception(OSError("fixed observation failure"))
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertTrue(self.up_wr.is_closing())
        self.assertEqual(self.up_wr.transport.get_write_buffer_size(), 0)
        self.assertEqual(self.relay.generation, 0)
        self.assertEqual(self.relay.rejected, 0)
        self.kernel.close.assert_called_once()
        # No shared-route stop. A separate valid resource uses a distinct
        # pending observation and completes under the unchanged route.
        front, browser = await active.loopback_pair()
        back, backend = await active.loopback_pair()
        rd, wr = await asyncio.open_connection(sock=front)
        up_rd, up_wr = await asyncio.open_connection(sock=back)
        browser.setblocking(False)
        backend.setblocking(False)
        second = None
        try:
            self.opened.return_value = up_rd, up_wr
            await asyncio.get_running_loop().sock_sendall(browser, active.REQUEST)
            self.relay.accept(rd, wr)
            second, = self.relay.tasks
            await self.wait_for(lambda: len(self.kernels) == 2)
            self.assertFalse(self.kernels[1].done.done())
            payload = b"valid-next-resource"
            await asyncio.get_running_loop().sock_sendall(backend, payload)
            backend.shutdown(socket.SHUT_WR)
            self.assertEqual(await asyncio.wait_for(self.consume(browser), 1),
                             b"\x05\x00" + proxy._OK + payload)
            await asyncio.wait_for(asyncio.shield(second), 1)
            self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (2, 0, 0))
            self.kernels[1].close.assert_called_once()
        finally:
            if second is not None:
                second.cancel()
                await asyncio.gather(second, return_exceptions=True)
            for writer in (wr, up_wr):
                if not writer.is_closing():
                    writer.transport.abort()
            browser.close()
            backend.close()
            for writer in (wr, up_wr):
                with suppress(OSError):
                    await writer.wait_closed()


@unittest.skipUnless(LINUX, "Linux epoll kernel cases require actual Linux")
class LinuxKernelIntegration(active.NymActiveRetirement):
    async def asyncSetUp(self):
        self.observers = []
        self.phase_errors = []
        data_phase = proxy._nym_data_phase
        async def observe_phase(*args):
            try:
                return await data_phase(*args)
            except BaseException as error:
                self.phase_errors.append(error)
                raise
        context = patch.object(proxy, "_nym_data_phase", side_effect=observe_phase)
        context.start()
        self.addCleanup(context.stop)
        original = proxy._NymKernelTerminal
        def observe(*writers):
            result = original(*writers)
            self.observers.append(result)
            return result
        context = patch.object(proxy, "_NymKernelTerminal", side_effect=observe)
        context.start()
        self.addCleanup(context.stop)
        await super().asyncSetUp()
        self.kernel, = self.observers
        self.copies = [item[1] for item in self.kernel.targets.values()]

    def reclaimed(self):
        self.assertFalse(self.kernel.watching)
        self.assertEqual(self.kernel.targets, {})
        self.assertTrue(self.kernel.poller.closed)
        self.assertFalse(self.kernel.cleanup_failed)
        self.assertTrue(all(item.fileno() == -1 for item in self.copies))

    async def test_real_peer_reset_while_client_reading_is_paused(self):
        await self.backpressured_upload(bytes(384 * 1024))
        await self.wait_for(lambda: not self.wr.transport.is_reading())
        await self.terminate_browser()
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertEqual(self.up_wr.transport.get_write_buffer_size(), 0)
        self.assertTrue(self.up_wr.is_closing())
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (1, 0, 0))
        self.reclaimed()

    async def test_real_reset_after_valid_client_fin(self):
        await asyncio.get_running_loop().sock_sendall(self.browser, b"owned-request")
        self.browser.shutdown(socket.SHUT_WR)
        self.assertEqual(await asyncio.wait_for(self.consume(self.backend), 1), b"owned-request")
        self.assertFalse(self.wr.is_closing())
        self.assertFalse(self.job.done())
        await self.terminate_browser()
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertTrue(self.up_wr.is_closing())
        self.reclaimed()

    async def test_real_backend_reset_while_response_reader_is_paused(self):
        self.start(asyncio.get_running_loop().sock_sendall(self.backend, bytes(384 * 1024)))
        await self.wait_for(lambda: self.relay.nym_flow_snapshot()["streamCounts"]["client_write_wait"] == 1
                            and not self.up_wr.transport.is_reading())
        self.backend.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        self.backend.close()
        await asyncio.wait_for(asyncio.shield(self.job), 1)
        self.assertTrue(self.wr.is_closing())
        self.assertEqual(self.wr.transport.get_write_buffer_size(), 0)
        self.assertEqual(len(self.phase_errors), 1)
        self.assertIsInstance(self.phase_errors[0], OSError)
        self.assertNotIsInstance(self.phase_errors[0], proxy._NymKernelObservationFailed)
        self.assertEqual((self.relay.total, self.relay.rejected, self.relay.generation), (1, 0, 0))
        self.reclaimed()


if __name__ == "__main__":
    if "--require-linux" in sys.argv:
        sys.argv.remove("--require-linux")
        if not LINUX:
            print('{"state":"unsupported","reason":"linux-epoll-required"}')
            raise SystemExit(77)
    unittest.main()
