import os
from pathlib import Path
import tempfile
import unittest

from nym_directory_resource_budget import DIRECTORY_BYTES, GIB, require_directory_resources


class ResourceAttribution(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'owned'
        self.root.mkdir(mode=0o700)
        self.sample = dict(rssBytes=12 * 1024**2, memoryFreePercent=41,
                           homeFreeBytes=4 * GIB, WDFreeBytes=32 * GIB)

    def test_other_writer_does_not_consume_owned_budget(self):
        (self.root / 'sample.json').write_text('{}')
        sibling = self.root.parent / 'other-product'
        with sibling.open('wb') as output:
            output.truncate(2 * DIRECTORY_BYTES)
        self.sample['WDFreeBytes'] -= sibling.stat().st_size
        measured = require_directory_resources(self.sample, self.root)
        self.assertEqual(measured['ownedLogicalBytes'], 2)

    def test_owned_overage_stops_even_for_sparse_file(self):
        with (self.root / 'oversized').open('wb') as output:
            output.truncate(DIRECTORY_BYTES + 1)
        with self.assertRaisesRegex(RuntimeError, 'directory-owned-disk-limit'):
            require_directory_resources(self.sample, self.root)

    def test_real_low_capacity_and_memory_stop(self):
        for field, value in [('WDFreeBytes', 16 * GIB - 1), ('homeFreeBytes', 2 * GIB - 1),
                             ('memoryFreePercent', 19), ('rssBytes', GIB + 1)]:
            with self.subTest(field=field), self.assertRaisesRegex(RuntimeError, 'directory-absolute-resource-limit'):
                require_directory_resources(dict(self.sample, **{field: value}), self.root)

    def test_symlink_cannot_hide_or_import_other_files(self):
        (self.root / 'outside').symlink_to(self.root.parent, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'directory-owned-file-type-invalid'):
            require_directory_resources(self.sample, self.root)


if __name__ == '__main__':
    unittest.main()
