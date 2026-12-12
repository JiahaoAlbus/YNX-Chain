import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from privacy_backend_supply import read_supply


class BackendPackageIntakeTests(unittest.TestCase):
    def test_changed_backend_cannot_be_blessed_by_edited_manifest(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            (root / 'arti').write_bytes(b'replacement binary')
            (root / 'manifest.json').write_text(json.dumps({'artiSHA256': '0' * 64}))
            with self.assertRaisesRegex(ValueError, 'fixed backend byte mismatch'):
                read_supply('tor', root)

    def test_existing_profile_is_not_a_supply_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            (root / 'private_identity.pem').write_text('synthetic private profile marker')
            with self.assertRaisesRegex(ValueError, 'unreviewed backend supply file'):
                read_supply('nym', root)

    def test_symlinked_binary_is_rejected_before_hash_or_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            outside = root / 'outside'
            outside.write_bytes(b'synthetic bytes')
            supplied = root / 'supply'
            supplied.mkdir()
            (supplied / 'nym-socks5-client').symlink_to(outside)
            with self.assertRaisesRegex(ValueError, 'unsafe supply file'):
                read_supply('nym', supplied)

    def test_empty_or_group_writable_intake_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            with self.assertRaisesRegex(ValueError, 'incomplete backend supply'):
                read_supply('tor', root)
            item = root / 'manifest.json'
            item.write_text('{}')
            item.chmod(0o666)
            with self.assertRaisesRegex(ValueError, 'unsafe supply file'):
                read_supply('tor', root)

    def test_hardlinked_intake_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            supplied = root / 'supply'
            supplied.mkdir()
            outside = root / 'notice.txt'
            outside.write_text('{}')
            os.link(outside, supplied / 'manifest.json')
            with self.assertRaisesRegex(ValueError, 'unsafe supply file'):
                read_supply('tor', supplied)


if __name__ == '__main__':
    unittest.main()
