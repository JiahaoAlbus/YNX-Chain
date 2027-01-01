"""Healthy public-directory checkpoint only; no Tor process, network or user data."""
from contextlib import ExitStack
import hashlib
import importlib.util
import os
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

    def test_late_descriptors_survive_abrupt_loss_only_after_fresh_healthy_observation(self):
        # Tor can open a circuit with a still-growing public cache. Shutdown
        # cannot promote a journal observed only after a failed circuit check.
        for circuit in ('0', '1'):
            with self.subTest(circuit=circuit):
                session, child, launch, listener, control, events, _ = self.fixture()
                session.reuse_public_directory = True
                child.returncode = None
                listener.side_effect = [None, 321, 321, 321, 321]
                clock = [0.]
                timeline = iter((1, 6, 10, 11, 15))
                docs, (disk, journal) = cases.public_sample_files()
                initial = tor.public_documents(docs[0], docs[1], disk)
                self.assertNotEqual(initial, docs)
                def start(directory, *, seeded):
                    self.assertFalse(seeded)
                    cache = directory / 'cache'
                    cache.mkdir(mode=0o700)
                    for name, data in zip(tor.PUBLIC_FILES, (docs[0], docs[1], disk)):
                        cases.write_fixture(cache / name, data)
                    return child
                def observe(*args):
                    clock[0] = next(timeline)
                    if clock[0] == 6:
                        cases.write_fixture(session.directory / 'cache' / (tor.MICRODESCS + '.new'), journal)
                    if clock[0] == 11:
                        return cases.observation(circuit=circuit)
                    if clock[0] == 15:
                        raise tor.Blocked('control_closed')
                    return cases.observation()
                launch.side_effect = start
                control.command.side_effect = observe
                with patch.object(tor, 'private_tmpfs', return_value=True), \
                     patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), 1)
                launch.assert_called_once()
                self.assertEqual(events[-1][1]['reason'], 'circuit_lost' if circuit == '0' else 'control_closed')
                self.assertFalse(session.directory.exists())
                fd = os.open(session.root, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    selected = tor.PublicDirectory(session.root, fd).load()
                    self.assertEqual(selected, initial if circuit == '0' else docs)
                finally:
                    os.close(fd)

    def test_latest_directory_survives_loss_near_old_expiry_only_after_a_healthy_poll(self):
        # Directory #1 is valid for 24 more seconds. Tor has replaced it at
        # +4. After an ungraceful exit, the next attempt cannot use #1 at +26.
        self.check_rotated_directory(expires=24, observed=14, lost=26, reopen=26)

    def test_reopen_after_link_loss_before_last_ten_seconds_uses_verified_rotation(self):
        # A full, but aging, first directory will expire before the next
        # ordinary checkpoint. An unexpected loss at +15 leaves no chance
        # to inspect a replacement during the old final ten-second window.
        self.check_rotated_directory(expires=120, observed=11, lost=15, reopen=121)

    def test_renewal_reused_after_loss_well_before_old_expiry(self):
        # The old directory is complete and valid *beyond* the next normal
        # checkpoint. Tor renews it, then the link fails before that checkpoint.
        self.check_rotated_directory(expires=310, observed=11, lost=15, reopen=320)

    def check_rotated_directory(self, *, expires, observed, lost, reopen):
        wall = int(time.time())
        with patch.object(tor.time, 'time', return_value=wall - 2400 + expires):
            old, _ = cases.public_sample_files()
        with patch.object(tor.time, 'time', return_value=wall):
            new, _ = cases.public_sample_files()
        for circuit in ('0', '1'):
            with self.subTest(circuit=circuit):
                session, child, launch, listener, control, events, _ = self.fixture()
                session.reuse_public_directory = True
                child.returncode = None
                listener.side_effect = [None, 321, 321, 321]
                clock = [0.]
                timeline = iter((1, 4, observed, lost))
                def start(directory, *, seeded):
                    self.assertFalse(seeded)
                    (directory / 'cache').mkdir(mode=0o700)
                    for name, data in zip(tor.PUBLIC_FILES, old):
                        cases.write_fixture(directory / 'cache' / name, data)
                    return child
                def observe(*args):
                    clock[0] = next(timeline)
                    if clock[0] == 4:
                        for name, data in zip(tor.PUBLIC_FILES, new):
                            cases.write_fixture(session.directory / 'cache' / name, data)
                    if clock[0] == observed:
                        return cases.observation(circuit=circuit)
                    if clock[0] == lost:
                        raise tor.Blocked('control_closed')
                    return cases.observation()
                launch.side_effect = start
                control.command.side_effect = observe
                with patch.object(tor, 'private_tmpfs', return_value=True), \
                     patch.object(tor.time, 'time', side_effect=lambda: wall + clock[0]), \
                     patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]):
                    self.assertEqual(session.supervise(), 1)
                    launch.assert_called_once()
                    self.assertEqual(events[-1][1]['reason'], 'circuit_lost' if circuit == '0' else 'control_closed')
                    fd = os.open(session.root, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        if circuit == '0':
                            self.assertEqual(tor.PublicDirectory(session.root, fd).load(), old)
                        clock[0] = reopen
                        selected = tor.PublicDirectory(session.root, fd).load()
                        self.assertEqual(selected, None if circuit == '0' else new)
                        fresh = session.root / 'fresh'
                        fresh.mkdir(mode=0o700)
                        cursor = tor.PublicDirectory(session.root, fd)
                        cursor.install(fresh)
                        self.assertEqual(cursor.seeded, circuit == '1')
                        if cursor.seeded:
                            self.assertEqual({f.name for f in fresh.iterdir()}, {'cache'})
                            self.assertEqual(tuple((fresh / 'cache' / f).read_bytes()
                                                   for f in tor.PUBLIC_FILES), cases.installed_docs(new))
                        else:
                            self.assertFalse((fresh / 'cache').exists())
                    finally:
                        os.close(fd)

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

    def test_early_renewal_only_checks_consensus_metadata_on_the_retry_cadence(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
        clock = [10.]
        replacement = self.cache / "new-public"
        cases.write_fixture(replacement, self.docs[0])
        with patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
             patch.object(tor, 'read_public') as read, patch.object(tor, 'public_documents') as scan, \
             patch.object(tor.os, 'stat', wraps=os.stat) as meta:
            def due():
                return cursor.checkpoint_due(clock[0], saved=True, directory=self.session)
            self.assertFalse(due())
            replacement.replace(self.cache / tor.CONSENSUS)
            for elapsed in (10.5, 11., 19.99):
                clock[0] = elapsed
                self.assertFalse(due())
            clock[0] = 20.
            self.assertTrue(due())
            self.assertEqual([call.args[0] for call in meta.call_args_list], [tor.CONSENSUS] * 2)
            self.assertTrue(all(call.kwargs["follow_symlinks"] is False for call in meta.call_args_list))
            read.assert_not_called()
            scan.assert_not_called()

    def test_early_probe_never_follows_links_or_unsafe_replacements(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
        path = self.cache / tor.CONSENSUS
        target = self.cache / "other"
        path.rename(target)
        with patch.object(tor.time, 'monotonic', side_effect=(10, 20, 30, 40, 50)), \
             patch.object(tor, 'read_public') as read:
            def due():
                return cursor.checkpoint_due(11, saved=True, directory=self.session)
            self.assertFalse(due())
            path.symlink_to(target)
            self.assertFalse(due())
            path.unlink()
            os.link(target, path)
            self.assertFalse(due())
            target.unlink()
            path.chmod(0o644)
            self.assertFalse(due())
            path.chmod(0o600)
            moved = self.session / "moved"
            self.cache.rename(moved)
            self.cache.symlink_to(moved, target_is_directory=True)
            self.assertFalse(due())
            read.assert_not_called()
        self.assertEqual(self.fresh().load(), self.docs)

    def test_early_change_never_replaces_a_good_snapshot_with_incomplete_input(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
        before = self.file.stat()
        cases.write_fixture(self.cache / tor.CONSENSUS, self.docs[0][:-24])
        self.assertTrue(cursor.checkpoint_due(10, saved=True, directory=self.session))
        self.assertFalse(cursor.checkpoint(self.session, time.monotonic() + 1))
        self.assertTrue(os.path.samestat(before, self.file.stat()))
        self.assertEqual(self.fresh().load(), self.docs)

    def test_partial_warm_seed_checks_only_generations_until_the_journal_grows(self):
        name = tor.MICRODESCS + '.new'
        journal = self.cache / name
        pending = journal.read_bytes()
        journal.unlink()
        self.save()
        old = self.file.stat()
        warm = self.root / 's-warm'
        warm.mkdir(mode=0o700)
        cursor = self.fresh()
        cursor.install(warm)
        self.assertTrue(cursor.seeded)
        with patch.object(tor, 'read_public', wraps=tor.read_public) as read, \
             patch.object(tor, 'public_documents', wraps=tor.public_documents) as select:
            self.assertTrue(cursor.checkpoint(warm, time.monotonic() + 1))
            self.assertFalse(cursor.checkpoint_due(9.99, saved=True))
            self.assertTrue(cursor.checkpoint_due(10, saved=True))
            self.assertTrue(cursor.checkpoint(warm, time.monotonic() + 1))
            read.assert_not_called()
            select.assert_not_called()
        self.assertTrue(os.path.samestat(old, self.file.stat()))
        cases.write_fixture(warm / 'cache' / name, pending)
        self.assertTrue(cursor.checkpoint_due(10, saved=True))
        self.assertTrue(cursor.checkpoint(warm, time.monotonic() + 1))
        self.assertFalse(cursor.checkpoint_due(299, saved=True))
        self.assertTrue(cursor.checkpoint_due(300, saved=True))
        self.assertEqual(self.fresh().load(), self.docs)
        self.assertNotIn(b'private', self.file.read_bytes())

    def test_missed_or_cancelled_growth_does_not_replace_the_last_partial_seed(self):
        journal = self.cache / (tor.MICRODESCS + '.new')
        pending = journal.read_bytes()
        journal.unlink()
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
        before = self.file.read_bytes()
        cases.write_fixture(journal, pending)
        self.assertTrue(cursor.checkpoint_due(10, saved=True))
        stop = tor.StopRequest()
        stop.set()
        with patch.object(tor, 'read_public', wraps=tor.read_public) as read:
            self.assertFalse(cursor.checkpoint(self.session, time.monotonic() - 1))
            with self.assertRaises(tor.Cancelled):
                cursor.checkpoint(self.session, time.monotonic() + 1, cancelled=stop)
            read.assert_not_called()
        self.assertEqual(self.file.read_bytes(), before)
        self.assertTrue(cursor.checkpoint_due(10, saved=True))

    def test_near_expiry_still_honors_monotonic_retry_floor(self):
        seed = self.fresh()
        seed.load()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
        self.assertFalse(seed.checkpoint_due(299, saved=True))
        self.assertTrue(seed.checkpoint_due(300, saved=True))
        # A wall-clock step cannot accelerate the retry loop or turn a cache
        # hit into a permit. Only a verified local checkpoint can replace it.
        _, expires = tor._consensus_window(self.docs[0], tor._unlimited)
        with patch.object(tor.time, 'time', return_value=expires - 4):
            self.assertFalse(seed.checkpoint_due(9.99, saved=True))
            self.assertTrue(seed.checkpoint_due(10, saved=True))
            before = self.file.stat()
            with patch.object(tor, 'read_public', wraps=tor.read_public) as read:
                self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
            read.assert_not_called()
            self.assertTrue(os.path.samestat(before, self.file.stat()))

    def test_rotation_check_uses_remaining_interval_and_never_rescans_quiet_files(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
        before = self.file.stat()
        _, expires = tor._consensus_window(self.docs[0], tor._unlimited)
        # The next 300-second checkpoint is now 290 seconds away. Only
        # move to the cheap retry cadence if the last seed could expire.
        with patch.object(tor.time, 'time', return_value=expires - 291):
            self.assertFalse(cursor.checkpoint_due(10, saved=True))
        with patch.object(tor.time, 'time', return_value=expires - 290), \
             patch.object(tor, 'read_public', wraps=tor.read_public) as read, \
             patch.object(tor, 'public_documents', wraps=tor.public_documents) as select:
            self.assertFalse(cursor.checkpoint_due(9.99, saved=True))
            self.assertTrue(cursor.checkpoint_due(10, saved=True))
            self.assertTrue(cursor.checkpoint(self.session, time.monotonic() + 1))
            read.assert_not_called()
            select.assert_not_called()
            self.assertTrue(os.path.samestat(before, self.file.stat()))

    def test_stale_consensus_retry_does_not_reread_certificate_or_descriptor_stores(self):
        seed = self.fresh()
        seed.load()
        with patch.object(tor.time, 'time', return_value=time.time() + 2500), \
             patch.object(tor, 'read_public', wraps=tor.read_public) as read:
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
        self.assertEqual([call.args[1] for call in read.call_args_list], [tor.PUBLIC_NAME, tor.CONSENSUS])
        self.assertFalse(self.file.exists())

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
