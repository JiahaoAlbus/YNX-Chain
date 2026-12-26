"""Same-boot public cache file/lifecycle contracts. No Tor, services or network."""
from contextlib import ExitStack
import hashlib
import importlib.util
import io
import os
import pwd
from pathlib import Path
import shutil
import stat
import tempfile
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('boot_cache_cases', Path(__file__).with_name('test_tor_session.py'))
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
tor = cases.tor
BINDING = b'b' * 32
BOOT = b'00000000-0000-0000-0000-000000000001\n'
PASSWD = 'root:x:0:0:root:/root:/bin/sh\nynx-net-tor:x:2000:2000::/run/ynx-tor:/usr/sbin/nologin\n'


class LifecycleTests(unittest.TestCase):
    fixture = cases.LifecycleTests.fixture

    def test_explicit_reopen_after_runtime_removal_can_seed_but_not_grant_readiness(self):
        first, child, launch, listener, _, events, _ = self.fixture()
        retained = tempfile.TemporaryDirectory()
        self.addCleanup(retained.cleanup)
        shared = Path(retained.name)
        first.reuse_public_directory = True
        child.returncode = 0
        listener.side_effect = [None, 321]
        docs, _ = cases.public_sample_files()
        def start(directory, *, seeded):
            self.assertFalse(seeded)
            cache = directory / 'cache'
            cache.mkdir(mode=0o700)
            for name, raw in zip(tor.PUBLIC_FILES, docs):
                cases.write_fixture(cache / name, raw)
            cases.write_fixture(directory / 'cookie', b'NEVER-KEEP-COOKIE')
            (directory / 'data').mkdir(mode=0o700)
            cases.write_fixture(directory / 'data/state', b'NEVER-KEEP-GUARD')
            cases.write_fixture(cache / 'cached-descriptors', b'NEVER-KEEP-BRIDGE')
            return child
        launch.side_effect = start
        def close(state, **fields):
            events.append((state, fields))
            if state == 'ready':
                first.cancelled.set()
        first.notify = close
        with ExitStack() as stack:
            stack.enter_context(patch.object(tor, 'private_tmpfs', return_value=True))
            stack.enter_context(patch.object(tor, 'TOR_ROOT', first.root, create=True))
            stack.enter_context(patch.object(tor, 'BOOT_PUBLIC_ROOT', shared, create=True))
            stack.enter_context(patch.object(tor, 'boot_public_binding', return_value=BINDING, create=True))
            self.assertEqual(first.supervise(), 0)
        self.assertFalse(first.directory.exists())
        # Model systemd's actual RuntimeDirectory removal, not just session cleanup.
        shutil.rmtree(first.root)
        retry, retry_child, retry_launch, retry_listener, control, retry_events, _ = self.fixture()
        retry.reuse_public_directory = True
        retry_child.returncode = None
        retry_listener.side_effect = [None, 321, 321]
        seen = []
        def second(directory, *, seeded):
            seen.append(seeded)
            if seeded:
                self.assertEqual({p.name for p in directory.iterdir()}, {'cache'})
                self.assertEqual(tuple((directory / 'cache' / n).read_bytes() for n in tor.PUBLIC_FILES),
                                 cases.installed_docs(docs))
            return retry_child
        retry_launch.side_effect = second
        control.command.side_effect = [cases.observation(100, circuit='0'), tor.Blocked('control_closed')]
        with patch.object(tor, 'private_tmpfs', return_value=True), \
             patch.object(tor, 'TOR_ROOT', retry.root, create=True), \
             patch.object(tor, 'BOOT_PUBLIC_ROOT', shared, create=True), \
             patch.object(tor, 'boot_public_binding', return_value=BINDING, create=True), \
             patch.object(tor, 'public_documents', wraps=tor.public_documents) as validate:
            self.assertEqual(retry.supervise(), 1)
        # Do not read, hash and filter the same seed again between locking
        # the boot-only directory and preparing this one new Tor process.
        self.assertEqual(validate.call_count, 1)
        self.assertEqual(seen, [True], 'closing the service must not discard the selected public seed')
        self.assertEqual(retry_launch.call_count, 1)
        retry.connect.assert_called_once()
        self.assertFalse(any(s in ('ready', 'heartbeat') for s, _ in retry_events))
        self.assertEqual({p.name for p in shared.iterdir()}, {tor.PUBLIC_NAME})
        self.assertNotIn(b'NEVER-KEEP', (shared / tor.PUBLIC_NAME).read_bytes())

    def test_invalid_configuration_blocks_before_opening_cache_or_launch(self):
        session, _, launch, _, _, _, _ = self.fixture()
        session.reuse_public_directory = True
        with patch.object(tor, 'read_bridge_settings', side_effect=tor.Blocked('bridge_selection_conflict')), \
             patch.object(tor, 'open_boot_public') as retained:
            self.assertEqual(session.supervise(), 1)
        retained.assert_not_called()
        launch.assert_not_called()


class CacheFileTests(unittest.TestCase):
    setUp = cases.PublicDirectoryTests.setUp

    def bound(self, binding=BINDING):
        return tor.PublicDirectory(self.root, self.lock, binding=binding)

    def save(self):
        public = self.bound()
        self.assertIsNone(public.load())
        self.assertTrue(public.checkpoint(self.session, time.monotonic() + 3))

    def test_only_filtered_public_documents_are_reloaded_and_updated(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
            self.assertEqual(self.bound().load(), self.docs)
            raw = self.file.read_bytes()
            # The binding, binary digest and lengths may themselves contain '@'.
            # Authenticate the entire frame and scan its document section.
            documents = b''.join(self.docs)
            payload = tor.PUBLIC_SIZES.pack(*map(len, self.docs)) + documents
            self.assertEqual(raw, tor.PUBLIC_BOOT_MAGIC + BINDING + hashlib.sha256(payload).digest() + payload)
            for private in (b'private-', b'Guard', b'@', b'unconfirmed'):
                self.assertNotIn(private, documents)
            self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)
            self.assertEqual(self.file.stat().st_nlink, 1)
            self.assertTrue(self.bound().load())

    def test_cancel_during_public_scan_stops_before_launch_and_releases_locks(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
        before = self.file.read_bytes()
        retry, _, launch, _, _, events, untouched = cases.LifecycleTests.fixture(self)
        retry.reuse_public_directory = True
        scanned = []
        hash_body = tor._public_hash

        def interrupt(data, check):
            if data.startswith(b'onion-key\n'):
                scanned.append(len(data))
                retry.cancelled.set()
            return hash_body(data, check)

        with patch.object(tor, 'private_tmpfs', return_value=True), \
             patch.object(tor, 'TOR_ROOT', retry.root), \
             patch.object(tor, 'BOOT_PUBLIC_ROOT', self.root), \
             patch.object(tor, 'boot_public_binding', return_value=BINDING), \
             patch.object(tor, '_public_hash', side_effect=interrupt):
            self.assertEqual(retry.supervise(), 0)
        self.assertEqual(len(scanned), 1)
        self.assertEqual(events, [('stopped', {'reason': 'cancelled'})])
        launch.assert_not_called()
        self.assertFalse(retry.directory.exists())
        self.assertEqual(self.file.read_bytes(), before)
        self.assertEqual(untouched.read_text(), 'retain')
        self.assertIsNone(retry.public_lock)

    def test_binding_change_during_seed_copy_cannot_install_stale_input(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
        before = self.file.read_bytes()
        stage = self.root / 's-copy'
        stage.mkdir(mode=0o700)
        cursor = self.bound()
        with patch.object(tor, 'boot_public_binding', side_effect=[BINDING, b'c' * 32]):
            cursor.install(stage)
        self.assertFalse(cursor.seeded)
        self.assertEqual(list(stage.iterdir()), [])
        self.assertEqual(self.file.read_bytes(), before)

    def test_previous_boot_or_configuration_is_not_loaded_or_overwritten(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
        original = self.file.read_bytes()
        with patch.object(tor, 'boot_public_binding', return_value=b'c' * 32):
            mismatch = self.bound(b'c' * 32)
            self.assertIsNone(mismatch.load())
            self.assertFalse(mismatch.writable)
            self.assertFalse(mismatch.checkpoint(self.session, time.monotonic() + 1))
        self.assertEqual(self.file.read_bytes(), original)

    def test_binding_change_during_session_disables_read_and_write(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
            public = self.bound()
            self.assertEqual(public.load(), self.docs)
        original = self.file.read_bytes()
        with patch.object(tor, 'boot_public_binding', return_value=None):
            self.assertIsNone(public.load())
            self.assertFalse(public.checkpoint(self.session, time.monotonic() + 1))
        self.assertEqual(self.file.read_bytes(), original)

    def test_binding_change_before_atomic_publication_preserves_old_seed(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
            public = self.bound()
            self.assertEqual(public.load(), self.docs)
        original = self.file.read_bytes()
        with patch.object(tor, 'boot_public_binding', side_effect=[BINDING, BINDING, b'c' * 32]):
            self.assertFalse(public.checkpoint(self.session, time.monotonic() + 3))
        self.assertEqual(self.file.read_bytes(), original)

    def test_own_format_digest_does_not_skip_expiry_or_selection(self):
        with patch.object(tor, 'boot_public_binding', return_value=BINDING):
            self.save()
            # A valid envelope written by this process is still untrusted input.
            with patch.object(tor.time, 'time', return_value=time.time() + 86400):
                self.assertIsNone(self.bound().load())
            self.assertFalse(self.file.exists())

    def test_symlink_fifo_hardlink_wrong_mode_and_unknown_objects_are_preserved(self):
        for kind in ('symlink', 'fifo', 'hardlink', 'mode', 'unknown'):
            with self.subTest(kind=kind), patch.object(tor, 'boot_public_binding', return_value=BINDING):
                if self.file.exists() or self.file.is_symlink():
                    self.file.unlink()
                target = self.root / ('foreign-' + kind)
                cases.write_fixture(target, b'FOREIGN-MUST-STAY')
                if kind == 'symlink':
                    self.file.symlink_to(target)
                elif kind == 'fifo':
                    os.mkfifo(self.file, 0o600)
                elif kind == 'hardlink':
                    os.link(target, self.file)
                else:
                    cases.write_fixture(self.file, b'UNKNOWN-MUST-STAY')
                    if kind == 'mode':
                        self.file.chmod(0o644)
                before = self.file.lstat()
                public = self.bound()
                self.assertIsNone(public.load())
                self.assertFalse(public.checkpoint(self.session, time.monotonic() + 1))
                self.assertEqual(self.file.lstat().st_ino, before.st_ino)
                self.assertEqual(target.read_bytes(), b'FOREIGN-MUST-STAY')
                self.file.unlink()

    def test_missing_non_tmpfs_busy_or_unsafe_root_is_an_optional_miss(self):
        with patch.object(tor, 'BOOT_PUBLIC_ROOT', self.root.resolve()), \
             patch.object(tor, 'boot_public_binding', return_value=BINDING):
            with patch.object(tor, 'private_tmpfs', return_value=False):
                self.assertIsNone(tor.open_boot_public(BINDING))
            with patch.object(tor, 'private_tmpfs', return_value=True):
                opened = tor.open_boot_public(BINDING)
                self.assertIsNotNone(opened)
                try:
                    self.assertIsNone(tor.open_boot_public(BINDING))
                finally:
                    os.close(opened[1])
                self.root.chmod(0o755)
                self.assertIsNone(tor.open_boot_public(BINDING))
                self.root.chmod(0o700)
            with patch.object(tor, 'lock_runtime', side_effect=FileNotFoundError):
                self.assertIsNone(tor.open_boot_public(BINDING))

    def test_rejected_mount_closes_only_its_new_owned_descriptor(self):
        duplicate = os.dup(self.lock)
        with patch.object(tor, 'boot_public_binding', return_value=BINDING), \
             patch.object(tor, 'lock_runtime', return_value=duplicate), \
             patch.object(tor, 'private_tmpfs', return_value=False):
            self.assertIsNone(tor.open_boot_public(BINDING))
        with self.assertRaises(OSError):
            os.fstat(duplicate)
        os.fstat(self.lock)  # The caller's independent runtime fd is intact.

    def test_new_cache_mount_must_really_be_tmpfs_for_its_opened_inode(self):
        mountinfo = b'42 1 0:1 / /run rw - tmpfs tmpfs rw\n'
        with patch.object(tor, 'BOOT_PUBLIC_ROOT', self.root), \
             patch.object(tor.sys, 'platform', 'linux'), \
             patch.object(Path, 'read_bytes', return_value=b'mnt_id: 42\n'), \
             patch('builtins.open', side_effect=lambda *args, **kwargs: io.BytesIO(mountinfo)):
            self.assertTrue(tor.private_tmpfs(self.root, self.lock))
            mountinfo = mountinfo.replace(b' - tmpfs ', b' - ext4 ')
            self.assertFalse(tor.private_tmpfs(self.root, self.lock))
            mountinfo = b'43 1 0:1 / /run rw - tmpfs tmpfs rw\n'
            self.assertFalse(tor.private_tmpfs(self.root, self.lock))

    def test_changed_binding_is_rejected_before_acquiring_a_lock(self):
        with patch.object(tor, 'boot_public_binding', return_value=b'c' * 32), \
             patch.object(tor, 'lock_runtime') as acquire:
            self.assertIsNone(tor.open_boot_public(BINDING))
        acquire.assert_not_called()


class BindingTests(unittest.TestCase):
    def setup_binding(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(tor.sys, 'platform', 'linux'))
        for name in ('getuid', 'geteuid', 'getgid', 'getegid'):
            stack.enter_context(patch.object(tor.os, name, return_value=2000))
        self.accounts = stack.enter_context(patch.object(Path, 'read_text', autospec=True, return_value=PASSWD))
        stack.enter_context(patch.object(tor.os.path, 'realpath', side_effect=str))
        self.meta = {}
        def metadata(path):
            key = str(path)
            if key not in self.meta:
                mode = stat.S_IFDIR | 0o755 if key in ('/run', '/etc/ynx-browser') else stat.S_IFREG | 0o644
                self.meta[key] = NS(st_mode=mode, st_uid=0, st_gid=0, st_ino=len(self.meta)+1,
                                    st_dev=1, st_size=32, st_mtime_ns=1, st_ctime_ns=1)
            return self.meta[key]
        stack.enter_context(patch.object(Path, 'lstat', metadata))
        self.read = stack.enter_context(patch.object(Path, 'read_bytes', autospec=True, return_value=BOOT))
        return stack

    def test_namespace_uses_only_boot_uid_and_root_metadata_never_bridge_contents(self):
        self.setup_binding()
        first = tor.boot_public_binding()
        self.assertIsNotNone(first)
        self.assertEqual(len(first), 32)
        self.assertEqual(first, tor.boot_public_binding())
        # Only the kernel boot-id is read; no configuration data is read or saved.
        self.assertEqual(self.read.call_count, 2)
        self.assertTrue(all(call.args == (Path('/proc/sys/kernel/random/boot_id'),)
                            for call in self.read.call_args_list))
        self.meta['/etc/ynx-browser/tor-https-bridges.json'].st_ctime_ns += 1
        self.assertNotEqual(tor.boot_public_binding(), first)
        self.read.return_value = BOOT.replace(b'0001', b'0002')
        self.assertNotEqual(tor.boot_public_binding(), first)

    def test_no_nss_call_even_when_an_external_account_backend_would_block(self):
        self.setup_binding()
        with patch.object(pwd, 'getpwnam', side_effect=AssertionError('NSS backend is outside the local contract')) as nss:
            self.assertIsNotNone(tor.boot_public_binding())
        nss.assert_not_called()
        self.assertEqual(self.accounts.call_args.args, (Path('/etc/passwd'),))

    def test_missing_ambiguous_or_malformed_local_account_never_falls_back(self):
        self.setup_binding()
        for rows in ('root:x:0:0::/:/bin/sh\n', PASSWD + PASSWD.splitlines()[1] + '\n',
                     PASSWD + 'other:x:02000:2000::/:/bin/false\n',
                     PASSWD + 'other:x:+2000:2000::/:/bin/false\n',
                     PASSWD + 'other:x: 2000:2000::/:/bin/false\n',
                     PASSWD + '+external-account-source\n',
                     PASSWD.replace(':2000:2000:', ':2000:'),
                     PASSWD.replace(':2000:2000:', ':02000:2000:')):
            with self.subTest(rows=rows), patch.object(pwd, 'getpwnam', side_effect=AssertionError('no NSS')) as nss:
                self.accounts.return_value = rows
                self.assertIsNone(tor.boot_public_binding())
                nss.assert_not_called()
        for error in (OSError('unavailable local table'), UnicodeDecodeError('utf-8', b'\xff', 0, 1, 'invalid')):
            self.accounts.side_effect = error
            with patch.object(pwd, 'getpwnam', side_effect=AssertionError('no NSS')) as nss:
                self.assertIsNone(tor.boot_public_binding())
                nss.assert_not_called()

    def test_wrong_service_uid_unsafe_configuration_and_bad_boot_id_disable_cache(self):
        self.setup_binding()
        self.assertIsNotNone(tor.boot_public_binding())
        self.accounts.return_value = PASSWD.replace(':2000:2000:', ':2001:2000:')
        self.assertIsNone(tor.boot_public_binding())
        self.accounts.return_value = PASSWD.replace(':2000:2000:', ':2000:2001:')
        self.assertIsNone(tor.boot_public_binding())
        self.accounts.return_value = PASSWD
        config = self.meta['/etc/ynx-browser/tor-https-bridges.json']
        config.st_mode = stat.S_IFLNK | 0o777
        self.assertIsNone(tor.boot_public_binding())
        config.st_mode = stat.S_IFREG | 0o666
        self.assertIsNone(tor.boot_public_binding())
        config.st_mode = stat.S_IFREG | 0o644
        self.read.return_value = b'not-a-boot-id'
        self.assertIsNone(tor.boot_public_binding())


if __name__ == '__main__':
    unittest.main()
