#!/usr/bin/env python3
"""Non-Linux stub control; this does not compile or execute Linux clone3."""
import ctypes
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class UnsupportedHostControl(unittest.TestCase):
    def test_native_library_exposes_only_unavailable_stub(self):
        if sys.platform.startswith('linux'):
            self.skipTest('Linux clone3 candidate has not been qualified')
        clang = shutil.which('clang')
        if clang is None:
            self.skipTest('host C compiler unavailable')
        source = Path(__file__).with_name('pq-atomic-birth.c')
        with tempfile.TemporaryDirectory() as directory:
            output = str(Path(directory) / 'unsupported.so')
            subprocess.run([clang, '-shared', '-fPIC', '-std=c11', '-Wall', '-Wextra',
                            '-Werror', str(source), '-o', output], check=True, timeout=20)
            library = ctypes.CDLL(output)
            library.pq_atomic_birth_unavailable.restype = ctypes.c_int
            self.assertEqual(library.pq_atomic_birth_unavailable(), -1)
            with self.assertRaises(AttributeError):
                getattr(library, 'pq_atomic_birth')


if __name__ == '__main__':
    unittest.main()
