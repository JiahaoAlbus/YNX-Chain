"""Cold control, live proof, publication and signal budgets. No sockets or Tor."""
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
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

    def test_reconnect_does_not_materialize_a_second_whole_seed_to_check_it(self):
        self.save()
        raw = self.file.read_bytes()
        payload_start = len(tor.PUBLIC_MAGIC) + 32
        class Seed(bytes):
            def __getitem__(self, key):
                if isinstance(key, slice) and key.indices(len(self)) == (payload_start, len(self), 1):
                    raise AssertionError("duplicated complete public payload")
                return super().__getitem__(key)
        with patch.object(tor, "read_public", return_value=(Seed(raw), self.file.stat())):
            self.assertEqual(self.fresh().load(), self.docs)

    def test_reconnect_verifies_stored_descriptors_without_rebuilding_the_store(self):
        self.save()
        verify = tor.public_documents
        def check(*documents, **kwargs):
            selected = verify(*documents, **kwargs)
            self.assertIs(selected[2], documents[2])
            return selected
        covered = set()
        with patch.object(tor, "public_documents", side_effect=check) as verify_call:
            self.assertEqual(self.fresh().load(coverage=covered), self.docs)
        verify_call.assert_called_once()
        self.assertEqual(covered, {line[2:] for line in self.docs[0].splitlines() if line.startswith(b"m ")})

    def test_reconnect_rejects_noncanonical_stores_even_with_matching_frame_hash(self):
        consensus, certs, store = self.docs
        split = store.index(b"onion-key\n", 1)
        first, second = store[:split], store[split:]
        for payload in (second + first, first + first, b"other\n" + store, b"@extra\n" + store,
                        first + b"@extra\n" + second, store + b"@extra\n",
                        store + b"onion-key\nunlisted\n", store[:-1], first + b"onion-key\npartial"):
            with self.subTest(data=payload):
                docs = (consensus, certs, payload)
                body = tor.PUBLIC_SIZES.pack(*map(len, docs)) + b"".join(docs)
                cases.write_fixture(self.file, tor.PUBLIC_MAGIC + hashlib.sha256(body).digest() + body)
                self.assertIsNone(self.fresh().load())
                self.assertFalse(self.file.exists())

    def test_first_directory_checkpoint_does_not_join_inputs_for_hashing(self):
        # Model a public consensus spread over many I/O blocks. A full frame
        # is unnecessary for either the digest or the private staging file.
        consensus, certs, descs = self.docs
        consensus = consensus.replace(b"\nm ", b"\n" + b"x" * 4000 + b"\nm ", 1)
        docs = (consensus, certs, descs)
        cases.write_fixture(self.cache / tor.CONSENSUS, consensus)
        payload = tor.PUBLIC_SIZES.pack(*map(len, docs)) + b"".join(docs)
        digest = hashlib.sha256(payload).digest()
        original = hashlib.sha256
        sources = []
        def record(raw=b""):
            instance = original(raw)
            def update(data):
                self.assertLessEqual(len(data), tor.PUBLIC_IO_BLOCK)
                sources.append(len(data.obj if isinstance(data, memoryview) else data))
                instance.update(data)
            return Mock(update=update, digest=instance.digest)
        seed = self.fresh()
        seed.load()
        with patch.object(tor, "PUBLIC_IO_BLOCK", 64), patch.object(tor.hashlib, "sha256", new=record):
            self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 2))
        self.assertEqual(self.file.read_bytes(), tor.PUBLIC_MAGIC + digest + payload)
        self.assertLessEqual(max(sources), max(map(len, docs)))
        self.assertEqual(self.fresh().load(), docs)

    def test_cancel_during_staged_payload_write_preserves_previous_seed(self):
        self.save()
        before = self.file.read_bytes()
        cases.write_fixture(self.cache / tor.CERTS, self.docs[1].replace(b"public", b"renewed"))
        seed = self.fresh()
        self.assertEqual(seed.load(), self.docs)
        stop = tor.StopRequest()
        writes = []
        original = Path.open
        @contextmanager
        def stage(path, mode, *args, **kwargs):
            with original(path, mode, *args, **kwargs) as stream:
                self.assertEqual(mode, "xb")
                def write(block):
                    self.assertLessEqual(len(block), tor.PUBLIC_IO_BLOCK)
                    writes.append(len(block))
                    count = stream.write(block)
                    if len(writes) == 2:
                        stop.set()
                    return count
                yield Mock(wraps=stream, write=write)
        with patch.object(tor, "PUBLIC_IO_BLOCK", 96), patch.object(Path, "open", new=stage):
            with self.assertRaises(tor.Cancelled):
                seed.checkpoint(self.session, time.monotonic() + 2, cancelled=stop)
        self.assertEqual(len(writes), 2)
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(set(self.root.iterdir()), {self.file, self.session})

    def test_warm_ready_and_retirement_do_not_rebuild_identical_public_seed(self):
        self.save()
        before = self.file.stat()
        warm = self.root / "s-warm"
        warm.mkdir(mode=0o700)
        cursor = self.fresh()
        with patch.object(tor, "public_documents", wraps=tor.public_documents) as validate:
            cursor.install(warm)
            self.assertTrue(cursor.seeded)
            self.assertEqual(validate.call_count, 1)
            self.assertTrue(cursor.checkpoint(warm, time.monotonic()+1))
            self.assertTrue(cursor.checkpoint(warm, time.monotonic()+1))
            self.assertEqual(validate.call_count, 1)
            self.assertTrue(os.path.samestat(before, self.file.stat()))
            # Another controller still imports and checks the actual bytes.
            self.assertEqual(self.fresh().load(), self.docs)
            self.assertEqual(validate.call_count, 2)

    def test_quiet_cold_checkpoint_does_not_reconsume_descriptor_budget(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic()+1))
        before = self.file.stat()
        clock = [0.0]
        with slow_descriptors(clock):
            self.assertTrue(cursor.checkpoint(self.session, 0.05))
        self.assertEqual(clock[0], 0.0)
        self.assertTrue(os.path.samestat(before, self.file.stat()))

    def test_warm_noop_never_conceals_new_journal_or_foreign_replacement(self):
        self.save()
        warm = self.root / "s-warm"
        warm.mkdir(mode=0o700)
        cursor = self.fresh()
        cursor.install(warm)
        journal = warm / "cache" / (tor.MICRODESCS + ".new")
        cases.write_fixture(journal, b"@private\nonion-key\nother\n")
        with patch.object(tor, "public_documents", wraps=tor.public_documents) as validate:
            self.assertTrue(cursor.checkpoint(warm, time.monotonic()+1))
            self.assertEqual(validate.call_count, 2)
        self.assertEqual(self.fresh().load(), self.docs)
        journal.chmod(0o640)
        self.assertFalse(cursor.checkpoint(warm, time.monotonic()+1))
        journal.chmod(0o600)
        self.assertTrue(cursor.checkpoint(warm, time.monotonic()+1))
        foreign = self.root / "unrecognized"
        cases.write_fixture(foreign, b"UNKNOWN")
        foreign.replace(self.file)
        self.assertFalse(cursor.checkpoint(warm, time.monotonic()+1))
        self.assertEqual(self.file.read_bytes(), b"UNKNOWN")

    def test_unchanged_files_still_observe_expiry_cancellation_and_boot_binding(self):
        binding = b"b" * 32
        cursor = tor.PublicDirectory(self.root, self.lock, binding=binding)
        with patch.object(tor, "boot_public_binding", return_value=binding):
            cursor.load()
            self.assertTrue(cursor.checkpoint(self.session, time.monotonic()+1))
            stop = tor.StopRequest()
            stop.set()
            with self.assertRaises(tor.Cancelled):
                cursor.checkpoint(self.session, time.monotonic()+1, cancelled=stop)
        with patch.object(tor, "boot_public_binding", return_value=b"d" * 32):
            self.assertFalse(cursor.checkpoint(self.session, time.monotonic()+1))
        with patch.object(tor, "boot_public_binding", return_value=binding), \
             patch.object(tor.time, "time", return_value=time.time()+2401):
            self.assertFalse(cursor.checkpoint(self.session, time.monotonic()+1))
            self.assertFalse(self.file.exists())

    def test_snapshot_hint_never_accepts_a_new_hardlink_or_a_changed_same_size_source(self):
        cursor = self.fresh()
        cursor.load()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic()+1))
        previous = self.file.read_bytes()
        source = self.cache / tor.CONSENSUS
        os.link(source, self.root / "extra")
        self.assertFalse(cursor.checkpoint(self.session, time.monotonic()+1))
        self.assertEqual(self.file.read_bytes(), previous)
        (self.root / "extra").unlink()
        self.assertTrue(cursor.checkpoint(self.session, time.monotonic()+1))
        original = source.stat()
        # A writer can restore mtime, and tmpfs ctime may share a clock tick.
        replacement = self.cache / "replacement"
        cases.write_fixture(replacement, b"!" + source.read_bytes()[1:])
        os.utime(replacement, ns=(original.st_atime_ns, original.st_mtime_ns))
        replacement.replace(source)
        self.assertFalse(cursor.checkpoint(self.session, time.monotonic()+1))
        self.assertEqual(self.file.read_bytes(), previous)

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

    def test_first_checkpoint_rejects_rotation_between_otherwise_stable_reads(self):
        seed = self.fresh()
        self.assertIsNone(seed.load())
        original = tor.read_public
        def compact(parent, name, limit, **options):
            result = original(parent, name, limit, **options)
            if name == tor.MICRODESCS:
                merged = self.cache / 'merged'
                cases.write_fixture(merged, cases.installed_docs(self.docs)[2])
                merged.replace(self.cache / tor.MICRODESCS)
                (self.cache / (tor.MICRODESCS + '.new')).unlink()
            return result
        with patch.object(tor, 'read_public', side_effect=compact), \
             patch.object(tor, 'public_documents', wraps=tor.public_documents) as scan:
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 3))
        scan.assert_not_called()
        self.assertFalse(self.file.exists())
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.fresh().load(), self.docs)

    def test_journal_created_during_selection_needs_another_snapshot(self):
        journal = self.cache / (tor.MICRODESCS + '.new')
        pending = journal.read_bytes()
        journal.unlink()
        seed = self.fresh()
        seed.load()
        original = tor.public_documents
        def append(*args, **kwargs):
            result = original(*args, **kwargs)
            cases.write_fixture(journal, pending)
            return result
        with patch.object(tor, 'public_documents', side_effect=append):
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertFalse(self.file.exists())
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.fresh().load(), self.docs)

    def test_rotating_journal_cannot_replace_same_consensus_with_partial_coverage(self):
        seed = self.fresh()
        self.assertIsNone(seed.load())
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        before = self.file.stat()
        # The first listed body is already on disk. The second exists only
        # in .new at this instant. A disappearing journal is not a complete
        # snapshot just because the first body matched the consensus.
        journal = self.cache / (tor.MICRODESCS + '.new')
        journal.unlink()
        self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.file.stat().st_ino, before.st_ino)
        self.assertEqual(self.fresh().load(), self.docs)
        # The next explicit reconnect still gets both public bodies.
        warm = self.root / 's-retry'
        warm.mkdir(mode=0o700)
        cursor = self.fresh()
        cursor.install(warm)
        self.assertTrue(cursor.seeded)
        self.assertEqual((warm / 'cache' / tor.MICRODESCS).read_bytes(),
                         cases.installed_docs(self.docs)[2])

    def test_incomplete_compaction_retries_metadata_until_inputs_change(self):
        seed = self.fresh()
        seed.load()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
        before = self.file.stat()
        journal = self.cache / (tor.MICRODESCS + '.new')
        pending = journal.read_bytes()
        journal.unlink()
        self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
        with patch.object(tor, 'read_public', wraps=tor.read_public) as read, \
             patch.object(tor, 'public_documents', wraps=tor.public_documents) as scan:
            for _ in range(2):
                self.assertTrue(seed.checkpoint_due(10, saved=False))
                self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
            self.assertEqual((read.call_count, scan.call_count), (0, 0))
            self.assertTrue(os.path.samestat(self.file.stat(), before))
            # A returned journal must take the full validation path.
            cases.write_fixture(journal, pending)
            self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
            self.assertEqual(scan.call_count, 2)
        self.assertEqual(self.fresh().load(), self.docs)

    def test_incomplete_retry_never_carries_across_expiry_or_a_different_seed(self):
        seed = self.fresh()
        seed.load()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 1))
        (self.cache / (tor.MICRODESCS + '.new')).unlink()
        self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
        stop = tor.StopRequest()
        stop.set()
        with self.assertRaises(tor.Cancelled):
            seed.checkpoint(self.session, time.monotonic() + 1, cancelled=stop)
        replaced = self.root / 'new-generation'
        cases.write_fixture(replaced, self.file.read_bytes())
        replaced.replace(self.file)
        with patch.object(tor, 'public_documents', wraps=tor.public_documents) as scan:
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
            self.assertEqual(scan.call_count, 2)
        with patch.object(tor.time, 'time', return_value=time.time() + 2401):
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 1))
            self.assertFalse(self.file.exists())

    def test_identical_selected_documents_do_not_rewrite_seed_after_live_rotation(self):
        seed = self.fresh()
        seed.load()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        before = self.file.stat()
        # Compaction changes both input generations, not the public bytes.
        cases.write_fixture(self.cache / tor.MICRODESCS, cases.installed_docs(self.docs)[2])
        cases.write_fixture(self.cache / (tor.MICRODESCS + '.new'), b'@private\nonion-key\npartial')
        with patch.object(tor.os, 'replace', wraps=tor.os.replace) as publish:
            self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        publish.assert_not_called()
        self.assertEqual(self.file.stat().st_ino, before.st_ino)
        with patch.object(tor, 'read_public', wraps=tor.read_public) as read:
            self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        read.assert_not_called()
        self.assertEqual(self.fresh().load(), self.docs)

    def test_complete_publication_can_replace_a_smaller_one(self):
        journal = self.cache / (tor.MICRODESCS + '.new')
        pending = journal.read_bytes()
        journal.unlink()
        seed = self.fresh()
        seed.load()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertNotEqual(self.fresh().load()[2], self.docs[2])
        cases.write_fixture(journal, pending)
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.fresh().load(), self.docs)

    def test_new_consensus_is_not_bound_to_old_coverage(self):
        self.save()
        seed = self.fresh()
        self.assertEqual(seed.load(), self.docs)
        with patch.object(tor.time, 'time', return_value=time.time() + 60):
            (consensus, _, _), _ = cases.public_sample_files()
        cases.write_fixture(self.cache / tor.CONSENSUS, consensus)
        (self.cache / (tor.MICRODESCS + '.new')).unlink()
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        got = self.fresh().load()
        self.assertEqual(got[0], consensus)
        self.assertNotEqual(got[2], self.docs[2])

    def test_changed_public_certificate_is_not_a_noop(self):
        self.save()
        seed = self.fresh()
        self.assertEqual(seed.load(), self.docs)
        renewed = self.docs[1].replace(b'public', b'renewed')
        self.assertNotEqual(self.docs[1], renewed)
        cases.write_fixture(self.cache / tor.CERTS, renewed)
        self.assertTrue(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.fresh().load(), (self.docs[0], renewed, self.docs[2]))

    def test_noop_after_compaction_still_rejects_replaced_publication(self):
        self.save()
        seed = self.fresh()
        self.assertEqual(seed.load(), self.docs)
        original = tor.public_documents
        def replace(*args, **kwargs):
            result = original(*args, **kwargs)
            if len(args) == 4:  # Live input includes the journal.
                foreign = self.root / 'foreign'
                cases.write_fixture(foreign, b'unknown')
                foreign.replace(self.file)
            return result
        with patch.object(tor, 'public_documents', side_effect=replace):
            self.assertFalse(seed.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.file.read_bytes(), b'unknown')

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

    def test_early_term_during_script_import_is_not_a_killed_controller(self):
        # Only the isolated test interpreter signals itself. A relative
        # runtime is invalid even if the cancellation were lost.
        exercise = """
import runpy, signal, sys
script = sys.argv[1]
def cancel(event, args):
    if event == 'import' and args[0] == 'argparse':
        print('term', file=sys.stderr, flush=True)
        signal.raise_signal(signal.SIGTERM)
sys.addaudithook(cancel)
sys.argv = [script, '--runtime-dir', 'invalid-relative-path']
runpy.run_path(script, run_name='__main__')
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", exercise, tor.__file__],
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
        self.assertEqual(result.stderr, b"term\n")
        if sys.platform.startswith("linux"):
            self.assertEqual(result.returncode, 0)
            self.assertEqual(json.loads(result.stdout),
                             dict(state="stopped", pid=None, progress=0, reason="cancelled"))
        else:
            # The early handler must not bypass the platform gate.
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout),
                             dict(state="blocked", pid=None, progress=0, reason="unsupported_runtime"))

    def test_imported_uplink_does_not_replace_handlers_and_stop_handoff_is_lossless(self):
        with patch.object(tor.signal, "signal") as install:
            cases.load_session()
            install.assert_not_called()
        for when in ("before", "between", "after"):
            session, _, launch, _, _, events, _ = self.fixture()
            handlers = {}
            def install_handler(signum, callback):
                if when == "between" and signum == tor.signal.SIGINT:
                    tor._startup_cancelled = True
                handlers[signum] = callback
            with patch.object(tor, "_startup_cancelled", when == "before"), \
                 patch.object(tor.signal, "signal", side_effect=install_handler):
                session.cancelled.take_signals()
                self.assertEqual(set(handlers), {tor.signal.SIGINT, tor.signal.SIGTERM})
                if when == "after":
                    handlers[tor.signal.SIGTERM](tor.signal.SIGTERM, None)
                self.assertEqual(session.supervise(), 0)
            launch.assert_not_called()
            self.assertEqual(events, [("stopped", {"reason": "cancelled"})])

    def test_late_listener_proof_cannot_release_ready_or_renew_old_lease(self):
        for during in ("ready", "heartbeat"):
            session, _, launch, listener, control, events, _ = self.fixture()
            clock = [0.0]
            def kernel():
                if not launch.called:
                    return None
                if during == "ready" or control.command.call_count == 2:
                    clock[0] += tor.CONTROL_SECONDS
                return 321
            listener.side_effect = kernel
            control.command.side_effect = [cases.observation(), cases.observation(), tor.Blocked("control_closed")]
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                self.assertEqual(session.supervise(), 1)
            expected = ["starting", "blocked"] if during == "ready" else ["starting", "ready", "blocked"]
            self.assertEqual([e[0] for e in events], expected)
            self.assertEqual(events[-1][1]["reason"], "control_timeout")
            self.assertEqual(control.command.call_count, 1 if during == "ready" else 2)
            launch.assert_called_once()

    def test_stop_while_hashing_lyrebird_yields_before_next_block_and_never_launches(self):
        self.guarded_digest("cancelled", 4)

    def test_owner_lost_while_hashing_lyrebird_stops_without_a_launch(self):
        self.guarded_digest("owner_closed", 4)

    def test_last_lyrebird_block_still_observes_bootstrap_deadline(self):
        # The same deadline is binding, but Tor has not started the bridge.
        self.guarded_digest("control_startup_timeout", 1)

    def guarded_digest(self, reason, blocks):
        session, _, launch, _, _, events, previous = self.fixture()
        clock = [0.0]
        selection = tor.BridgeSelection("webtunnel", b"test")
        directory = Mock(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
        plugin = Mock(st_mode=stat.S_IFREG | 0o755, st_uid=0, st_nlink=1,
                      st_size=blocks * 256 * 1024, st_dev=1, st_ino=1, st_ctime_ns=1)
        def lookup(path, **kwargs):
            return plugin if str(path) == tor.LYREBIRD else directory
        def chunk(fd, size):
            if reason == "cancelled":
                session.cancelled.set()
            elif reason == "owner_closed":
                clock[0] = 0.1
                session.watcher.poll.return_value = [(1, tor.select.POLLHUP)]
            else:
                clock[0] = session.timeout
            return b"x" * size
        with patch.object(tor, "read_bridge_settings", return_value=selection), \
             patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
             patch.object(tor, "lock_runtime", return_value=54), \
             patch.object(tor.os, "stat", side_effect=lookup), \
             patch.object(tor.os, "access", return_value=True), \
             patch.object(tor.os, "open", return_value=55), \
             patch.object(tor.os, "fstat", return_value=plugin), \
             patch.object(tor.os, "close") as close, \
             patch.object(tor.os, "read", side_effect=chunk) as read, \
             patch.object(tor, "check_guest_trust") as trust:
            result = session.supervise()
        self.assertEqual(read.call_count, 1)
        self.assertEqual(result, 0 if reason == "cancelled" else 1)
        self.assertEqual(events, [("stopped" if reason == "cancelled" else "blocked", {"reason": reason})])
        self.assertEqual([call.args[0] for call in close.call_args_list], [55, 54])
        launch.assert_not_called()
        trust.assert_not_called()
        self.assertEqual(previous.read_text(), "retain")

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

    def test_continuous_startup_bytes_do_not_defer_cancel_to_the_end_of_the_frame(self):
        for seeded in (False, True):
            clock = [0.0]
            wire = cases.MemoryControl()
            data = iter(cases.PROTOCOL_INFO)
            stop = tor.StopRequest()
            def receive(_):
                clock[0] = round(clock[0] + 0.1, 1)
                stop.set()
                return bytes([next(data)])
            def check():
                if stop.is_set():
                    raise tor.Cancelled
            wire.recv = receive
            with self.subTest(seeded=seeded), patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                with self.assertRaises(tor.Cancelled):
                    tor.Control(wire).wait_for_protocol(420, check, seeded=seeded)
                self.assertLessEqual(clock[0], 0.20)
                self.assertEqual(wire.requests, [b"PROTOCOLINFO 1\r\n"])

    def test_fragment_progress_preserves_guard_and_absolute_deadline_for_both_readers(self):
        for chain in (False, True):
            for outcome in ("owner_closed", "control_timeout", "success"):
                clock, checks = [0.0], []
                wire = cases.MemoryControl()
                response = (b"250-Socks5Proxy=127.0.0.1:19052\r\n250-UseBridges=1\r\n250 DisableNetwork=0\r\n"
                            if chain else b"250-process/pid=1024\r\n250 OK\r\n")
                parts = iter([response[:2], response[2:5], response[5:7], response[7:]])
                def receive(_):
                    clock[0] = round(clock[0] + 0.1, 1)
                    return next(parts)
                def check():
                    checks.append(clock[0])
                    if outcome == "owner_closed":
                        raise tor.Blocked("owner_closed")
                wire.recv = receive
                control = tor.Control(wire, wait_check=check)
                deadline = 0.3 if outcome == "control_timeout" else 2.0
                def exchange():
                    if chain:
                        control.check_chain_config(deadline, active=True)
                    else:
                        self.assertEqual(control.command(tor.QUERY, deadline), {"process/pid": "1024"})
                with self.subTest(chain=chain, outcome=outcome), \
                     patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]):
                    if outcome == "success":
                        exchange()
                    else:
                        with self.assertRaisesRegex(tor.Blocked, "^" + outcome + "$"):
                            exchange()
                    self.assertEqual(checks, [0.2])
                    self.assertEqual(len(wire.requests), 1)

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
