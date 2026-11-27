#!/usr/bin/env python3
"""Source/status controls; these do not execute Linux clone3."""
import importlib.util
from pathlib import Path
import re
import struct
import unittest

spec = importlib.util.spec_from_file_location('birth_status', Path(__file__).with_name('pq-atomic-birth-status.py'))
birth_status = importlib.util.module_from_spec(spec)
spec.loader.exec_module(birth_status)


def guarded_linux_source(source):
    """Static contract control only; it does not execute a Linux binary."""
    marker = 'int pq_atomic_birth(const struct pq_birth_request *r, struct pq_birth_result *out) {'
    if source.count(marker) != 1:
        return False
    body = source.split(marker, 1)[1].split('\n#else', 1)[0]
    gate = re.search(r'^    EARLY_ERROR\(ENOTSUP\);$', body, re.MULTILINE)
    finite = re.search(r'if \(\(rlim_t\)r->file_limit == RLIM_INFINITY\s*\|\|\s*'
                       r'\(uint64_t\)\(rlim_t\)r->file_limit != r->file_limit\) EARLY_ERROR\(EINVAL\);', body)
    if gate is None or finite is None or finite.end() >= gate.start():
        return False
    for action in ('CHECK_FD(r->cwd_fd)', 'pipe2(p,', 'pthread_sigmask(', 'R(SYS_clone3,'):
        if action not in body or body.index(action) <= gate.end():
            return False
    return 'getenv(' not in body


class StatusControls(unittest.TestCase):
    def test_linux_source_has_finite_limit_and_unconditional_early_refusal(self):
        source = Path(__file__).with_name('pq-atomic-birth.c').read_text()
        self.assertTrue(guarded_linux_source(source))
        self.assertFalse(guarded_linux_source(source.replace('    EARLY_ERROR(ENOTSUP);', '', 1)))
        self.assertFalse(guarded_linux_source(source.replace('RLIM_INFINITY', '0', 1)))
        self.assertFalse(guarded_linux_source(source.replace('    EARLY_ERROR(ENOTSUP);',
                                                            '    if (getenv("ENABLE")) EARLY_ERROR(ENOTSUP);', 1)))

    def test_fragmented_original_failure_requires_eof(self):
        stream = birth_status.ExecStatus()
        frame = struct.pack('=Ii', 12, 13)
        self.assertEqual(stream.feed(frame[:3])['state'], 'PENDING')
        self.assertEqual(stream.feed(frame[3:])['state'], 'PENDING')
        result = stream.eof()
        self.assertEqual(result['state'], 'ERROR')
        self.assertEqual(result['failure'], {'stage': 12, 'errno': 13})
        self.assertFalse(result['execProven']); self.assertFalse(result['businessReady'])
        result['failure']['errno'] = 99
        self.assertEqual(stream.snapshot()['failure']['errno'], 13)
        with self.assertRaises(ValueError): stream.eof()

    def test_empty_eof_does_not_assert_exec(self):
        result = birth_status.ExecStatus().eof()
        self.assertEqual(result['state'], 'EOF_NO_REPORTED_ERROR')
        self.assertFalse(result['execProven']); self.assertFalse(result['businessReady'])

    def test_truncated_malformed_extra_and_failed_read_remain_unknown(self):
        for data in (b'\x01', struct.pack('=Ii', 0, 1), struct.pack('=Ii', 1, 0),
                     struct.pack('=Ii', 13, 1)):
            with self.subTest(data=data):
                stream = birth_status.ExecStatus(); stream.feed(data)
                self.assertEqual(stream.eof()['state'], 'UNKNOWN')
        stream = birth_status.ExecStatus()
        self.assertEqual(stream.feed(b'X' * 1024 * 1024)['state'], 'UNKNOWN')
        self.assertLessEqual(len(stream._data), 8)
        with self.assertRaises(ValueError): stream.feed(b'x')
        failed = birth_status.ExecStatus().read_failed(OSError('original status read failure'))
        self.assertEqual(failed['state'], 'UNKNOWN')
        self.assertEqual(failed['ioFailure'], {'errorType': 'OSError', 'message': 'original status read failure'})


if __name__ == '__main__':
    unittest.main()
