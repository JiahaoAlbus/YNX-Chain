"""Refresh a healthy public seed after confirmed graceful retirement, offline only."""
import importlib.util
import os
from pathlib import Path
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('tor_retirement_cases', Path(__file__).with_name('test_tor_session.py'))
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
tor = cases.tor


class RetirementFileTests(unittest.TestCase):
    setUp = cases.PublicDirectoryTests.setUp
    fresh = cases.PublicDirectoryTests.fresh
    save = cases.PublicDirectoryTests.save

    def make_session(self, public):
        session = tor.Session(self.root, 30, True)
        session.lock = os.dup(self.lock)
        session.public = public
        session.directory = self.session
        session.bootstrap = Mock(ready=True)
        session.child = Mock(returncode=0)
        session.child.poll.return_value = 0
        return session

    def update_cache(self, delta):
        with patch.object(tor.time, 'time', return_value=time.time() + delta):
            updated, _ = cases.public_sample_files()
        for name, raw in zip(tor.PUBLIC_FILES, updated):
            cases.write_fixture(self.cache / name, raw)
        return updated

    def test_cold_start_checkpoint_then_graceful_flush_updates_latest_public_seed(self):
        public = self.fresh()
        self.assertIsNone(public.load())
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 1))
        self.assertIsNone(public.previous)  # The retained installer cursor predates this checkpoint.
        updated = self.update_cache(60)
        session = self.make_session(public)
        self.assertTrue(session.cleanup(graceful=True))
        self.assertEqual(self.fresh().load(), updated)
        self.assertFalse(self.session.exists())

    def test_warm_seed_replaced_by_checkpoint_then_retirement_can_update_again(self):
        self.save()
        public = self.fresh()
        self.assertEqual(public.load(), self.docs)
        self.update_cache(60)
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 1))
        updated = self.update_cache(90)
        session = self.make_session(public)
        self.assertTrue(session.cleanup(graceful=True))
        self.assertEqual(self.fresh().load(), updated)

    def test_expired_old_seed_does_not_force_cold_retry_when_graceful_flush_is_current(self):
        public = self.fresh()
        public.load()
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 1))
        future = time.time() + 2401
        with patch.object(tor.time, 'time', return_value=future):
            updated, _ = cases.public_sample_files()
            for name, raw in zip(tor.PUBLIC_FILES, updated):
                cases.write_fixture(self.cache / name, raw)
            session = self.make_session(public)
            self.assertTrue(session.cleanup(graceful=True))
            self.assertEqual(self.fresh().load(), updated,
                             'the next explicit reconnect needs the current public seed, not expired earlier data')

    def test_clean_exit_uses_final_flush_after_an_incomplete_compaction(self):
        public = self.fresh()
        public.load()
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 1))
        (self.cache / (tor.MICRODESCS + '.new')).unlink()
        self.assertFalse(public.checkpoint(self.session, time.monotonic() + 1))
        with patch.object(tor, 'read_public', wraps=tor.read_public) as read:
            self.assertFalse(public.checkpoint(self.session, time.monotonic() + 1))
            read.assert_not_called()
        # A clean shutdown can leave the new records in the main file even
        # though the journal is still absent. Detect that change on cleanup.
        updated = self.update_cache(60)
        session = self.make_session(public)
        self.assertTrue(session.cleanup(graceful=True))
        self.assertEqual(self.fresh().load(), updated)
        self.assertFalse(self.session.exists())

    def test_foreign_replacement_is_preserved_after_checkpoint_and_retirement(self):
        public = self.fresh()
        public.load()
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 1))
        self.update_cache(60)
        cases.write_fixture(self.file, b'UNKNOWN-REPLACEMENT-MUST-STAY')
        session = self.make_session(public)
        self.assertTrue(session.cleanup(graceful=True))
        self.assertEqual(self.file.read_bytes(), b'UNKNOWN-REPLACEMENT-MUST-STAY')


    def test_failed_retirement_never_promotes_failed_session_cache(self):
        public = self.fresh()
        public.load()
        public.checkpoint(self.session, time.monotonic() + 1)
        before = self.file.read_bytes()
        self.update_cache(60)
        session = self.make_session(public)
        session.child.returncode = 1
        session.child.poll.return_value = 1
        with patch.object(public, 'checkpoint') as checkpoint:
            self.assertTrue(session.cleanup(graceful=False))
        checkpoint.assert_not_called()
        self.assertEqual(self.file.read_bytes(), before)

    def test_unknown_reap_keeps_owned_directory_and_does_not_publish(self):
        public = self.fresh()
        public.load()
        public.checkpoint(self.session, time.monotonic() + 1)
        before = self.file.read_bytes()
        session = self.make_session(public)
        with patch.object(tor, 'reap', return_value=False), \
             patch.object(public, 'checkpoint') as checkpoint:
            self.assertFalse(session.cleanup(graceful=True))
        checkpoint.assert_not_called()
        self.assertTrue(self.session.is_dir())
        self.assertEqual(self.file.read_bytes(), before)

    def test_reap_consuming_cleanup_budget_does_not_add_unbounded_cache_work(self):
        public = self.fresh()
        public.load()
        public.checkpoint(self.session, time.monotonic() + 1)
        before = self.file.read_bytes()
        session = self.make_session(public)
        clock = [0.0]
        def reap(child):
            clock[0] = 7.0
            return True
        with patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
             patch.object(tor, 'reap', side_effect=reap), \
             patch.object(tor, 'read_public') as read:
            self.assertTrue(session.cleanup(graceful=True))
        read.assert_not_called()
        self.assertEqual(self.file.read_bytes(), before)


class RetirementLifecycleTests(unittest.TestCase):
    fixture = cases.LifecycleTests.fixture

    def test_actual_supervisor_stop_flushes_latest_public_data_after_live_checkpoint(self):
        session, child, launch, listener, control, events, untouched = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321]
        first, _ = cases.public_sample_files()
        with patch.object(tor.time, 'time', return_value=time.time() + 60):
            latest, _ = cases.public_sample_files()
        def write(directory, docs):
            for name, raw in zip(tor.PUBLIC_FILES, docs):
                cases.write_fixture(directory / 'cache' / name, raw)
        def start(directory, *, seeded):
            self.assertFalse(seeded)
            (directory / 'cache').mkdir(mode=0o700)
            write(directory, first)
            return child
        launch.side_effect = start
        observations = [0]
        def observe(*args):
            observations[0] += 1
            if observations[0] == 2:
                self.assertTrue((session.root / tor.PUBLIC_NAME).is_file())
                session.cancelled.set()
            return cases.observation()
        control.command.side_effect = observe
        def orderly_exit():
            # Simulates the documented Tor SIGTERM flush, not a Tor network test.
            write(session.directory, latest)
            child.returncode = 0
            child.poll.return_value = 0
        child.terminate.side_effect = orderly_exit
        with patch.object(tor, 'private_tmpfs', return_value=True):
            self.assertEqual(session.supervise(), 0)
        fd = os.open(session.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            self.assertEqual(tor.PublicDirectory(session.root, fd).load(), latest)
        finally:
            os.close(fd)
        self.assertEqual(events[-1], ('stopped', {'reason': 'cancelled'}))
        self.assertEqual([state for state, _ in events].count('starting'), 1)
        self.assertEqual(untouched.read_text(), 'retain')
        self.assertFalse(session.directory.exists())


if __name__ == '__main__':
    unittest.main()
