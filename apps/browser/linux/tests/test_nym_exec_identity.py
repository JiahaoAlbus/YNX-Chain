"""Offline exec identity: DATA comparisons, no Nym or proc namespace changes."""
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace as NS
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / 'nym_session.py'
spec = importlib.util.spec_from_file_location('identity_under_test', SOURCE)
nym = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nym)


def info(ino=23, dev=6):
    return NS(st_dev=dev, st_ino=ino, st_uid=0, st_mode=0o100755, st_nlink=1,
              st_size=1000, st_mtime_ns=1, st_ctime_ns=1)


def metadata():
    return dict(stage='directory', sameDevice=True, sameInode=False, sourceFDMatches=True,
                procFDMatches=True, observedIsController=True, procSelfPIDMatches=True,
                childBirthMatches=True, childState='not_reaped', launchElapsedMs=1)


class ExecIdentityControls(unittest.TestCase):
    def child(self, actual, *, startup=None, diag_error=False, missing=False, timeout=False):
        expected = info()
        proc = NS(pid=123, returncode=None, stdout=io.BytesIO(), stderr=io.BytesIO())
        proc.poll = lambda: proc.returncode
        def wait(timeout=None):
            if timeout is not None and timeout_flag:
                raise subprocess.TimeoutExpired('DATA', timeout)
            proc.returncode = 0
            return 0
        timeout_flag = timeout
        proc.wait = mock.Mock(side_effect=wait)
        owner = NS(environment={}, supply=NS(fd=7, stat=expected), root='/', chain_upstream=False)
        observed_paths = []
        def read_stat(path, *args, **kwargs):
            if str(path) == '/proc/123/exe':
                observed_paths.append(str(path))
                if missing:
                    raise FileNotFoundError()
                # Any later read WOULD match: it must never be used to pass.
                return actual if len(observed_paths) == 1 else expected
            return expected
        with mock.patch.object(nym.subprocess, 'Popen', return_value=proc), \
             mock.patch.object(nym, 'process_birth', return_value=(os.getpid(), os.getpgrp(), 'DATA')), \
             mock.patch.object(Path, 'stat', read_stat), \
             mock.patch.object(nym, 'exec_identity_observation', side_effect=RuntimeError('DATA only') if diag_error else None,
                               return_value=metadata()) as diagnostic:
            try:
                result = nym.Child(owner, ['pinned-DATA', '--no-banner', 'ynx-reviewed-directory'], 4096, startup)
                error = None
            except Exception as caught:
                result, error = owner.child, caught
            for thread in result.threads:
                thread.join(timeout=1)
        self.assertTrue(all(result.eof))
        self.assertTrue(all(not thread.is_alive() for thread in result.threads))
        return result, error, diagnostic, observed_paths

    def test_first_mismatch_rejects_even_if_a_later_view_would_match(self):
        child, error, diagnostic, reads = self.child(info(ino=24))
        self.assertIsInstance(error, nym.Blocked)
        self.assertEqual(str(error), 'backend_executable_mismatch')
        self.assertEqual(reads, ['/proc/123/exe'])
        diagnostic.assert_called_once()
        self.assertEqual(child.exec_identity, metadata())

    def test_device_mismatch_also_stays_rejected(self):
        _, error, _, reads = self.child(info(dev=7))
        self.assertEqual(str(error), 'backend_executable_mismatch')
        self.assertEqual(len(reads), 1)

    def test_matching_path_does_not_probe_or_add_new_admission(self):
        child, error, diagnostic, reads = self.child(info())
        self.assertIsNone(error)
        diagnostic.assert_not_called()
        self.assertIsNone(child.exec_identity)
        self.assertEqual(len(reads), 1)

    def test_diagnostic_failure_cannot_mask_original_refusal(self):
        child, error, _, _ = self.child(info(ino=24), diag_error=True)
        self.assertEqual(str(error), 'backend_executable_mismatch')
        self.assertIsNone(child.exec_identity)

    def test_missing_mm_original_wait_is_only_for_exit_never_match(self):
        _, error, diagnostic, reads = self.child(info(), missing=True)
        self.assertIsNone(error)  # Existing finite reaped command path only.
        diagnostic.assert_not_called()
        self.assertEqual(len(reads), 1)
        _, error, _, _ = self.child(info(), missing=True, startup=mock.Mock())
        self.assertEqual(str(error), 'runtime_exited_before_identity')
        _, error, _, _ = self.child(info(), missing=True, timeout=True)
        self.assertEqual(str(error), 'backend_executable_unconfirmed')

    def test_observation_only_exports_equalities_not_identity_values(self):
        expected, observed = info(), info(ino=24)
        proc = NS(pid=123, poll=lambda: None)
        with mock.patch.object(nym.os, 'fstat', return_value=expected), \
             mock.patch.object(Path, 'stat', new=lambda path: observed if str(path)=='/proc/self/exe' else expected), \
             mock.patch.object(Path, 'read_text', return_value=str(os.getpid())+' (DATA) 0'), \
             mock.patch.object(nym, 'process_birth', return_value=('birth',)), \
             mock.patch.object(nym.time, 'monotonic', return_value=2):
            value = nym.exec_identity_observation(proc, expected, 7, observed, ('birth',), 1, 'directory')
        self.assertEqual(value, dict(metadata(), launchElapsedMs=1000))
        self.assertNotIn('123', json.dumps(value))
        self.assertEqual(set(value), nym.EXEC_IDENTITY_BOOL_FIELDS | {'stage','childState','launchElapsedMs'})

    def test_failed_proc_reads_are_unknown_not_false_admission(self):
        with mock.patch.object(nym.os, 'fstat', side_effect=OSError()), \
             mock.patch.object(Path, 'stat', side_effect=OSError()), \
             mock.patch.object(Path, 'read_text', side_effect=OSError()), \
             mock.patch.object(nym, 'process_birth', side_effect=FileNotFoundError()):
            value = nym.exec_identity_observation(NS(pid=123,poll=lambda: 1), info(), 7, info(ino=24), (),
                                                  nym.time.monotonic(), 'directory')
        self.assertEqual(value['childState'], 'reaped')
        self.assertTrue(all(value[key] is None for key in nym.EXEC_IDENTITY_BOOL_FIELDS-{'sameDevice','sameInode'}))

    def test_stage_codec_never_relays_arguments(self):
        for command, stage in [('ynx-reviewed-directory','directory'),('init','initializing'),
                               ('list-gateways','gateway_list'),('add-gateway','gateway_add'),('switch-gateway','gateway_switch')]:
            self.assertEqual(nym.exec_stage(['pinned',command,'DATA identity'],None),stage)
        self.assertEqual(nym.exec_stage(['pinned','DATA private'],None),'unknown')
        self.assertEqual(nym.exec_stage(['pinned','run'],mock.Mock()),'runtime')

    def test_blocked_frame_is_strict_and_cannot_appear_on_ready(self):
        values = []
        with mock.patch.object(nym.os,'write',side_effect=lambda fd,raw: values.append(json.loads(raw)) or len(raw)):
            nym.emit('blocked',123,0,'backend_executable_mismatch',exec_identity=metadata())
        self.assertEqual(values[0]['execIdentity'],metadata())
        for bad in [dict(metadata(),sameDevice=None),dict(metadata(),sourceFDMatches=1),dict(metadata(),launchElapsedMs=True),
                    dict(metadata(),stage='secret'),dict(metadata(),path='DATA'),dict(metadata(),childState='live')]:
            with self.assertRaisesRegex(nym.Blocked,'^exec_identity_metadata$'):
                nym.emit('blocked',123,0,'backend_executable_mismatch',exec_identity=bad)
        with self.assertRaisesRegex(nym.Blocked,'^exec_identity_metadata$'):
            nym.emit('ready',123,100,exec_identity=metadata())

    def test_normal_caller_preserves_first_cause_and_cleanup(self):
        with tempfile.TemporaryDirectory() as root:
            session = nym.Session(Path(root).resolve(),180)
            session.child = NS(process=NS(pid=123),exec_identity=metadata())
            session.run = mock.Mock(side_effect=nym.Blocked('backend_executable_mismatch'))
            session.cleanup = mock.Mock(return_value=True)
            values = []
            with mock.patch.object(nym.os,'write',side_effect=lambda fd,raw: values.append(json.loads(raw)) or len(raw)):
                self.assertEqual(session.supervise(),1)
            self.assertEqual(values[0]['reason'],'backend_executable_mismatch')
            self.assertEqual(values[0]['execIdentity'],metadata())
            session.cleanup.assert_called_once()


if __name__ == '__main__':
    unittest.main()
