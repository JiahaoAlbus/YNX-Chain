"""Cold control, live proof, publication and signal budgets. No sockets or Tor."""
from contextlib import contextmanager
import hashlib
import importlib.util
from pathlib import Path
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("watchdog_cases", Path(__file__).with_name("test_tor_session.py"))
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
tor = cases.tor


@contextmanager
def slow_descriptors(clock, on_digest=None):
    """Simulate a busy emulated CPU without sleeping or starting a guest."""
    original = hashlib.sha256
    def digest(raw=b""):
        if raw.startswith(b"onion-key\n"):
            clock[0] += 0.10
            if on_digest:
                on_digest()
        return original(raw)
    with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
         patch.object(tor.hashlib, "sha256", side_effect=digest):
        yield


class SnapshotWatchdog(unittest.TestCase):
    setUp = cases.PublicDirectoryTests.setUp
    fresh = cases.PublicDirectoryTests.fresh
    save = cases.PublicDirectoryTests.save

    def test_expired_live_budget_yields_inside_descriptor_work(self):
        cursor = self.fresh()
        cursor.load()
        cases.write_fixture(self.cache / tor.MICRODESCS, self.docs[2] * 100)
        clock = [0.0]
        with slow_descriptors(clock):
            self.assertFalse(cursor.checkpoint(self.session, 1.0))
        self.assertLess(clock[0], 2.0)
        self.assertFalse(self.file.exists())

    def test_budget_expiry_during_old_seed_validation_is_not_corruption(self):
        self.save()
        before = self.file.read_bytes()
        cursor = self.fresh()
        cursor.load()
        clock = [0.0]
        with slow_descriptors(clock), patch.object(tor.PublicDirectory, "refresh") as publish:
            self.assertFalse(cursor.checkpoint(self.session, 0.05))
        publish.assert_not_called()
        self.assertEqual(before, self.file.read_bytes())
        self.assertEqual(self.fresh().load(), self.docs)

    def test_graceful_shutdown_respects_remaining_budget_and_preserves_last_good_seed(self):
        self.save()
        before = self.file.read_bytes()
        cursor = self.fresh()
        cursor.load()
        cases.write_fixture(self.cache / tor.MICRODESCS, self.docs[2] * 100)
        session = tor.Session(self.root, 30, True)
        session.public, session.directory = cursor, self.session
        session.bootstrap, session.child = Mock(ready=True), Mock(returncode=0)
        session.child.poll.return_value = 0
        clock = [0.0]
        with slow_descriptors(clock):
            self.assertTrue(session.cleanup(graceful=True))
        self.assertLess(clock[0], 7.0)
        self.assertEqual(before, self.file.read_bytes())
        self.assertFalse(self.session.exists())

    def test_boundary_markers_keep_exact_start_end_and_annotation_rules(self):
        consensus, certs, bodies = self.docs
        # Place complete and adjacent markers across several scan boundaries.
        for offset in (-1, 0, 1, 7, 84):
            pad = b"x" * (65536 - offset - 1) + b"\n"
            padded = consensus.replace(b"\nm ", b"\n" + pad + b"m ", 1)
            padded = padded.replace(b"\ndirectory-signature ", b"\n" + pad + b"directory-signature ")
            stores = pad + bodies + b"@private\nonion-key\nonion-key\n" + bodies + b"onion-key\npartial"
            self.assertEqual(tor.public_documents(padded, certs, stores), (padded, certs, bodies))


class LiveWatchdog(unittest.TestCase):
    fixture = cases.LifecycleTests.fixture

    def test_link_stop_during_checkpoint_revokes_without_publish_or_replay(self):
        session, child, launch, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321]
        docs, _ = cases.public_sample_files()
        def start(directory, *, seeded):
            (directory / "cache").mkdir(mode=0o700)
            for name, raw in zip(tor.PUBLIC_FILES, docs):
                cases.write_fixture(directory / "cache" / name, raw)
            return child
        launch.side_effect = start
        with slow_descriptors([0.0], session.cancelled.set), \
             patch.object(tor, "private_tmpfs", return_value=True):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual([state for state, _ in events], ["starting", "ready", "stopped"])
        self.assertFalse((session.root / tor.PUBLIC_NAME).exists())
        self.assertFalse(session.directory.exists())
        self.assertEqual(control.command.call_count, 1)
        child.terminate.assert_called_once()
        launch.assert_called_once()

    def test_exhausted_snapshot_yields_to_full_live_checks_without_faking_a_pulse(self):
        session, child, launch, listener, control, events, _ = self.fixture()
        child.returncode = None
        session.reuse_public_directory = True
        listener.side_effect = [None, 321, 321, 321]
        docs, _ = cases.public_sample_files()
        def start(directory, *, seeded):
            (directory / "cache").mkdir(mode=0o700)
            for name, raw in zip(tor.PUBLIC_FILES, docs):
                cases.write_fixture(directory / "cache" / name, raw * 100 if name == tor.MICRODESCS else raw)
            return child
        launch.side_effect = start
        clock, observed = [0.0], []
        def query(*args):
            observed.append(clock[0])
            if len(observed) == 2:
                clock[0] = 2.0
            if len(observed) == 3:
                clock[0] = 4.0
                return cases.observation(circuit="0")
            return cases.observation()
        control.command.side_effect = query
        with slow_descriptors(clock), patch.object(tor, "private_tmpfs", return_value=True):
            self.assertEqual(session.supervise(), 1)
        self.assertLess(observed[1], 2.0)
        self.assertEqual([state for state, _ in events], ["starting", "ready", "heartbeat", "blocked"])
        self.assertEqual(events[-1][1]["reason"], "circuit_lost")
        self.assertFalse((session.root / tor.PUBLIC_NAME).exists())
        self.assertEqual(control.command.call_count, 3)
        launch.assert_called_once()

    def test_live_partial_replies_retain_deadline_and_cancel_without_reissue(self):
        for chain in (False, True):
            wire = cases.MemoryControl(b"250-", TimeoutError(), b"process/pid=1024\r\n250 OK\r\n")
            stop = Mock(side_effect=tor.Cancelled)
            control = tor.Control(wire, wait_check=stop)
            with self.assertRaises(tor.Cancelled):
                if chain:
                    control.check_chain_config(time.monotonic() + 2, active=True)
                else:
                    control.command(tor.QUERY, time.monotonic() + 2)
            self.assertEqual(len(wire.requests), 1)
            stop.assert_called_once()

    def test_live_sliced_read_keeps_partial_response_but_not_an_expired_lease(self):
        for expired in (False, True):
            wire = cases.MemoryControl(b"250-process/pid=", TimeoutError(), b"1024\r\n250 OK\r\n")
            clock = [0.0]
            control = tor.Control(wire, wait_check=lambda: clock.__setitem__(0, 2.0 if expired else 0.2))
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                if expired:
                    with self.assertRaisesRegex(tor.Blocked, "control_timeout"):
                        control.command(tor.QUERY, 2.0)
                else:
                    self.assertEqual(control.command(tor.QUERY, 2.0), {"process/pid": "1024"})
            self.assertEqual(wire.requests, [tor.QUERY + b"\r\n"])

    def test_stop_requested_during_poll_sleep_is_latched_without_lock_or_repeat_wait(self):
        stop = tor.StopRequest()
        with patch.object(tor.time, "sleep", side_effect=lambda _: stop.set()) as pause:
            stop.wait(tor.POLL_SECONDS)
            stop.set()
            stop.wait(tor.POLL_SECONDS)
        pause.assert_called_once_with(tor.POLL_SECONDS)
        self.assertTrue(stop.is_set())

    def test_late_complete_getinfo_is_not_a_fresh_lease(self):
        clock = [0.0]
        def late(_):
            clock[0] = 2.1
            return b"250-process/pid=1024\r\n250 OK\r\n"
        wire = cases.MemoryControl()
        wire.recv = late
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
             self.assertRaisesRegex(tor.Blocked, "control_timeout"):
            tor.Control(wire).command(tor.QUERY, 2.0)
        self.assertEqual(wire.requests, [tor.QUERY + b"\r\n"])


if __name__ == "__main__":
    unittest.main()
