import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from nym_https_download_probe import publish_verified_bytes
import nym_https_download_probe as download


class DownloadBoundary(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.path = Path(self.root.name)
        self.body = b'Public synthetic document\n'
        self.digest = hashlib.sha256(self.body).hexdigest()

    def save(self, body=None):
        return publish_verified_bytes(self.path, self.body if body is None else body,
                                      len(self.body), self.digest)

    def test_owned_document_disk_readback_and_no_overwrite(self):
        result = self.save()
        self.assertTrue(result['independentDiskReadback'])
        self.assertEqual((self.path / 'rfc1928.txt').read_bytes(), self.body)
        self.assertEqual((self.path / 'rfc1928.txt').stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            self.save()
        self.assertFalse((self.path / '.rfc1928.partial').exists())
        self.assertEqual((self.path / 'rfc1928.txt').read_bytes(), self.body)

    def test_truncated_or_wrong_document_never_published(self):
        for body in (self.body[:-1], b'X' * len(self.body)):
            with self.assertRaisesRegex(Exception, 'DOWNLOAD_DOCUMENT_PIN_MISMATCH'):
                self.save(body)
            self.assertEqual(list(self.path.iterdir()), [])

    def test_symlink_directory_and_fifo_temp_are_rejected(self):
        link = self.path / 'link'
        link.symlink_to(self.path, target_is_directory=True)
        with self.assertRaises(OSError):
            publish_verified_bytes(link, self.body, len(self.body), self.digest)
        os.mkfifo(self.path / '.rfc1928.partial', 0o600)
        with self.assertRaises(FileExistsError):
            self.save()
        self.assertFalse((self.path / 'rfc1928.txt').exists())

    def test_file_io_keeps_a_download_first_cause(self):
        with patch.object(download.stage, 'read_rfc_body', return_value=self.body), \
                patch.object(download, 'publish_verified_bytes', side_effect=PermissionError('synthetic disk error')), \
                patch.object(download.sys, 'argv', ['probe', '--output', str(self.path)]), \
                patch.object(download.stage, 'main', side_effect=lambda: download.stage.read_rfc_body(None, lambda: None)):
            with self.assertRaisesRegex(download.stage.PhaseFailure, 'DOWNLOAD_FILE_IO_FAILED'):
                download.main()


if __name__ == '__main__':
    unittest.main()
