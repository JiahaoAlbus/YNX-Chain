"""Isolated serialization and rejection checks, without a release identity or private key."""
import argparse
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
SPEC = spec_from_file_location("prepare_route_approver", HERE / "prepare-route-approver.py")
review = module_from_spec(SPEC)
SPEC.loader.exec_module(review)
PRODUCTION_SOURCE = HERE.parent / "native/Sources/YNXBrowserCore" / review.SOURCE_NAME
# RFC 8032, section 7.1, TEST 1. Only the public verification bytes are used.
PUBLIC = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
TEST_TEAM = "TESTTEAM00"


class PrepareTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="ynx-review-test-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.src = self.root / review.SOURCE_NAME
        self.src.write_bytes(PRODUCTION_SOURCE.read_bytes())
        self.key = self.root / "public.raw"
        self.key.write_bytes(PUBLIC)
        self.binary = self.root / "unsigned"
        self.binary.write_bytes(b"not a signed Mach-O")
        self.binary.chmod(0o700)
        self.args = argparse.Namespace(source=self.src, source_sha256=review.digest(self.src.read_bytes()),
            issuer_executable=self.binary, issuer_sha256=review.digest(self.binary.read_bytes()),
            public_key=self.key, public_key_sha256=review.digest(PUBLIC), team_id=TEST_TEAM,
            architecture=None, output_directory=self.root / "prepared")

    def expect_rejected(self, reason):
        with self.assertRaisesRegex(review.Refused, reason):
            review.prepare(self.args)
        self.assertFalse(self.args.output_directory.exists())

    def test_only_empty_reviewed_table_replaced(self):
        original = self.src.read_bytes()
        encoded = review.prepare_source(original, TEST_TEAM, "a" * 40, PUBLIC)
        prefix, suffix = original.split(review.EMPTY)
        self.assertTrue(encoded.startswith(prefix) and encoded.endswith(suffix))
        entry = encoded[len(prefix):len(encoded) - len(suffix)]
        self.assertEqual(entry.count(b".init("), 1)
        self.assertIn(review.IDENTIFIER.encode(), entry)
        self.assertIn(b"0xd7, 0x5a", entry)
        for changed in (encoded, original + review.EMPTY, original.replace(review.EMPTY, b"")):
            with self.assertRaisesRegex(review.Refused, "exactly one empty"):
                review.prepare_source(changed, TEST_TEAM, "a" * 40, PUBLIC)

    def test_rejects_invalid_review_fields(self):
        for bad in (b"", bytes(32), b"a" * 31, b"a" * 33, PUBLIC.hex().encode()):
            with self.subTest(length=len(bad)), self.assertRaisesRegex(review.Refused, "32-byte"):
                review.validate_public_key(bad)
        for team, cdhash in (("INVALID", "1" * 40), (TEST_TEAM, "A" * 40)):
            with self.assertRaisesRegex(review.Refused, "signature fields"):
                review.prepare_source(self.src.read_bytes(), team, cdhash, PUBLIC)

    @unittest.skipUnless(sys.platform == "darwin", "macOS release tool")
    def test_each_input_must_match_independent_digest(self):
        for field in ("source_sha256", "public_key_sha256", "issuer_sha256"):
            with self.subTest(field=field), patch.object(self.args, field, "0" * 64):
                self.expect_rejected("mismatch")

    @unittest.skipUnless(sys.platform == "darwin", "macOS release tool")
    def test_real_unsigned_input_rejected(self):
        self.expect_rejected("Issuer signature, Developer ID, Team or signing identifier rejected")

    def test_identity_requirement_checks_all_slices_team_and_identifier(self):
        # Record the actual requirement up to the system boundary. No fake success.
        with patch.object(review, "system_tool", side_effect=review.Refused("rejected")) as command:
            with self.assertRaisesRegex(review.Refused, "rejected"):
                review.inspect_issuer(self.binary, TEST_TEAM, None)
        args = command.call_args.args[0]
        self.assertIn("--all-architectures", args)
        self.assertIn("--strict", args)
        requirement = next(value for value in args if value.startswith("-R="))
        for required in ('anchor apple generic', f'identifier "{review.IDENTIFIER}"',
                         f'certificate leaf[subject.OU] = "{TEST_TEAM}"',
                         'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
                         'certificate leaf[field.1.2.840.113635.100.6.1.13] exists'):
            self.assertIn(required, requirement)

    def test_replacement_and_symlinks_rejected(self):
        _, identity = review.snapshot(self.key, review.digest(PUBLIC), limit=32)
        next_file = self.root / "replacement"
        next_file.write_bytes(PUBLIC)
        next_file.replace(self.key)
        with self.assertRaisesRegex(review.Refused, "changed"):
            review.unchanged(self.key, identity)
        link = self.root / "linked-key"
        link.symlink_to(self.key)
        linked_dir = self.root / "linked-folder"
        linked_dir.symlink_to(self.root, target_is_directory=True)
        for linked in (link, linked_dir / self.key.name):
            with self.assertRaises(OSError):
                review.snapshot(linked, review.digest(PUBLIC), limit=32)
        with self.assertRaises(OSError):
            with review.directory_fd(linked_dir):
                pass

    @unittest.skipUnless(sys.platform == "darwin", "macOS exclusive directory publication")
    def test_private_atomic_output_and_collision(self):
        # Only inert data tests the filesystem publication helper.
        out = self.args.output_directory
        with review.directory_fd(out.parent) as parent:
            review.publish(parent, out.name, b"// publication test\n", b"{}\n")
            self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o700)
            for child in out.iterdir():
                self.assertEqual(stat.S_IMODE(child.stat().st_mode), 0o600)
            self.assertEqual(json.loads((out / "binding.json").read_bytes()), {})
            for destination in (out, self.root / "empty", self.root / "symlink"):
                if destination.name == "empty":
                    destination.mkdir()
                if destination.name == "symlink":
                    destination.symlink_to(self.root / "does-not-exist")
                with self.assertRaises(FileExistsError):
                    review.publish(parent, destination.name, b"changed", b"changed")
            self.assertEqual((out / review.SOURCE_NAME).read_bytes(), b"// publication test\n")
            self.assertFalse(any(self.root.glob(".route-review-*")))


if __name__ == "__main__":
    unittest.main()
