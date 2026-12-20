"""Healthy public-directory checkpoint only; no Tor process, network or user data."""
from contextlib import ExitStack
import hashlib
import importlib.util
from pathlib import Path
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('tor_checkpoint_cases', Path(__file__).with_name('test_tor_session.py'))
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
tor = cases.tor


class PublicCheckpointTests(unittest.TestCase):
    fixture = cases.LifecycleTests.fixture

    def ready_then_loss(self, reason='tor_exited'):
        session, child, launch, listener, control, events, untouched = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321, 321]
        docs, _ = cases.public_sample_files()
        def start(directory, *, seeded):
            self.assertFalse(seeded)
            cache = directory / 'cache'
            cache.mkdir(mode=0o700)
            for name, data in zip(tor.PUBLIC_FILES, docs):
                cases.write_fixture(cache / name, data)
            cases.write_fixture(directory / 'cookie', b'NEVER-KEEP-COOKIE')
            data = directory / 'data'
            data.mkdir(mode=0o700)
            cases.write_fixture(data / 'state', b'NEVER-KEEP-GUARD-OR-CIRCUIT-STATE')
            cases.write_fixture(cache / 'cached-descriptors', b'NEVER-KEEP-PRIVATE-BRIDGE')
            return child
        launch.side_effect = start
        queries = [0]
        def observe(*args):
            queries[0] += 1
            if queries[0] == 1:
                return cases.observation()
            child.returncode = 1
            child.poll.return_value = 1
            raise tor.Blocked(reason)
        control.command.side_effect = observe
        with patch.object(tor, 'private_tmpfs', return_value=True):
            self.assertEqual(session.supervise(), 1)
        return session, child, events, docs, untouched

    def test_ready_before_failure_preserves_only_public_seed_for_explicit_retry(self):
        session, child, events, docs, untouched = self.ready_then_loss()
        seed = session.root / tor.PUBLIC_NAME
        self.assertTrue(seed.is_file(), 'a previously authenticated healthy snapshot must survive later Tor loss')
        raw = seed.read_bytes()
        documents = b''.join(docs)
        payload = tor.PUBLIC_SIZES.pack(*map(len, docs)) + documents
        self.assertEqual(raw, tor.PUBLIC_MAGIC + hashlib.sha256(payload).digest() + payload)
        for private in (b'NEVER-KEEP', b'@', b'GUARD', b'CIRCUIT', b'COOKIE'):
            self.assertNotIn(private, documents)
        self.assertFalse(session.directory.exists())
        self.assertEqual(untouched.read_text(), 'retain')
        self.assertEqual(events[-1], ('blocked', {'reason': 'tor_exited', 'exitCode': 1}))
        # The session closed its root fd; use a newly owned fd as the next supervisor does.
        import os
        fd = os.open(session.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            self.assertEqual(tor.PublicDirectory(session.root, fd).load(), docs)
        finally:
            os.close(fd)

    def test_checkpoint_cannot_grant_next_attempt_readiness_or_reuse_identity(self):
        session, _, _, docs, _ = self.ready_then_loss('control_closed')
        retry, child, launch, listener, control, events, _ = self.fixture()
        retry.root = session.root
        retry.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321, 321]
        def start(directory, *, seeded):
            self.assertTrue(seeded)
            self.assertNotEqual(directory, session.directory)
            self.assertEqual({item.name for item in directory.iterdir()}, {'cache'})
            self.assertEqual(tuple((directory / 'cache' / name).read_bytes()
                                   for name in tor.PUBLIC_FILES), cases.installed_docs(docs))
            return child
        launch.side_effect = start
        control.command.side_effect = [cases.observation(100, circuit='0'), tor.Blocked('control_closed')]
        with patch.object(tor, 'private_tmpfs', return_value=True):
            self.assertEqual(retry.supervise(), 1)
        retry.connect.assert_called_once()
        self.assertFalse(any(state in ('ready', 'heartbeat') for state, _ in events))
        self.assertEqual(launch.call_count, 1)

    def test_checkpoint_never_runs_before_authenticated_circuit_ready(self):
        session, child, _, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321, 321]
        control.command.side_effect = [cases.observation(75, 'circuit_create', '0'), tor.Blocked('control_closed')]
        with patch.object(tor, 'private_tmpfs', return_value=True), \
             patch.object(tor.PublicDirectory, 'refresh') as refresh:
            session.supervise()
        refresh.assert_not_called()
        self.assertFalse(any(state == 'ready' for state, _ in events))

    def test_existing_foreign_seed_is_not_overwritten_by_healthy_checkpoint(self):
        session, child, launch, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        foreign = session.root / tor.PUBLIC_NAME
        cases.write_fixture(foreign, b'UNKNOWN-OBJECT-MUST-REMAIN')
        listener.side_effect = [None, 321, 321]
        control.command.side_effect = [cases.observation(), tor.Blocked('control_closed')]
        with patch.object(tor, 'private_tmpfs', return_value=True):
            session.supervise()
        self.assertEqual(foreign.read_bytes(), b'UNKNOWN-OBJECT-MUST-REMAIN')

    def test_blocked_lease_is_emitted_before_cleanup_and_never_restarted(self):
        session, child, _, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321, 321]
        control.command.side_effect = [cases.observation(), tor.Blocked('control_closed')]
        child.terminate.side_effect = lambda: self.assertEqual(events[-1][0], 'blocked')
        with patch.object(tor, 'private_tmpfs', return_value=True):
            session.supervise()
        self.assertEqual(len([state for state, _ in events if state == 'starting']), 1)
        self.assertEqual(events[-1], ('blocked', {'reason': 'control_closed'}))


    def test_cancel_after_ready_does_not_begin_a_checkpoint(self):
        session, child, _, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None, 321]
        def cancel(state, **details):
            events.append((state, details))
            if state == 'ready':
                session.cancelled.set()
        session.notify = cancel
        with patch.object(tor, 'private_tmpfs', return_value=True), \
             patch.object(tor.PublicDirectory, 'checkpoint') as checkpoint:
            self.assertEqual(session.supervise(), 0)
        checkpoint.assert_not_called()
        self.assertEqual(events[-1], ('stopped', {'reason': 'cancelled'}))

    def test_successful_checkpoints_are_bounded_to_five_minutes_and_live_heartbeats(self):
        self.checkpoint_schedule(True, [(1, cases.observation()), (5, cases.observation()),
                                       (301, cases.observation())], [2, 302])

    def test_incomplete_cache_retries_only_local_snapshot_after_ten_seconds(self):
        self.checkpoint_schedule([False, True], [(1, cases.observation()), (5, cases.observation()),
                                                (11, cases.observation())], [2, 12])

    def checkpoint_schedule(self, results, observations, expected_deadlines):
        session, child, _, listener, control, events, _ = self.fixture()
        session.reuse_public_directory = True
        child.returncode = None
        listener.side_effect = [None] + [321] * len(observations)
        clock = [0.0]
        timeline = iter(observations)
        def observe(*args):
            try:
                clock[0], value = next(timeline)
                return value
            except StopIteration:
                raise tor.Blocked('control_closed')
        control.command.side_effect = observe
        answer = {'return_value': results} if isinstance(results, bool) else {'side_effect': results}
        with patch.object(tor, 'private_tmpfs', return_value=True), \
             patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
             patch.object(tor.PublicDirectory, 'checkpoint', **answer) as checkpoint:
            self.assertEqual(session.supervise(), 1)
        self.assertEqual(checkpoint.call_count, 2)
        self.assertEqual([call.args[1] for call in checkpoint.call_args_list], expected_deadlines)
        self.assertEqual(len([state for state, _ in events if state == 'starting']), 1)
        self.assertEqual(len([state for state, _ in events if state == 'ready']), 1)
        self.assertEqual(len([state for state, _ in events if state == 'heartbeat']), 2)


class PublicCheckpointFileTests(unittest.TestCase):
    setUp = cases.PublicDirectoryTests.setUp
    fresh = cases.PublicDirectoryTests.fresh
    save = cases.PublicDirectoryTests.save

    def test_multiple_healthy_snapshots_refresh_public_data_without_stale_cursor(self):
        seed = self.fresh()
        self.assertIsNone(seed.load())
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
        before = self.file.read_bytes()
        now = time.time()
        with patch.object(tor.time, 'time', return_value=now + 60):
            updated, _ = cases.public_sample_files()
        for name, data in zip(tor.PUBLIC_FILES, updated):
            cases.write_fixture(self.cache / name, data)
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
        self.assertNotEqual(self.file.read_bytes(), before)
        self.assertEqual(self.fresh().load(), updated)
        self.assertNotIn(b'private', self.file.read_bytes())

    def test_incomplete_or_unsafe_live_cache_preserves_prior_complete_seed(self):
        self.save()
        before = self.file.read_bytes()
        seed = self.fresh()
        seed.load()
        (self.cache / tor.CERTS).chmod(0o640)
        self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(self.fresh().load(), self.docs)
        (self.cache / tor.CERTS).chmod(0o600)
        (self.cache / tor.CONSENSUS).unlink()
        self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
        self.assertEqual(self.file.read_bytes(), before)

    def test_expired_budget_performs_no_publication_or_cache_read(self):
        self.save()
        before = self.file.read_bytes()
        seed = self.fresh()
        seed.load()
        with patch.object(tor, 'read_public') as read:
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() - 1))
        read.assert_not_called()
        self.assertEqual(self.file.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
