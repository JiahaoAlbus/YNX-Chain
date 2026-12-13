#!/usr/bin/env python3
"""Offline structural and refusal checks. No credentials, signing or system operations."""
import contextlib
import importlib.util
import io
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("managed_sidecars", Path(__file__).with_name("managed_sidecars.py"))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)


def binary(size):
    # Deliberately not a valid executable or signature. Exercise the bounded
    # layout comparison only. The real codesign check is separate.
    image = bytearray(512 + size)
    struct.pack_into("<8I", image, 0, 0xfeedfacf, 0x0100000c, 0, 2, 2, 88, 0, 0)
    struct.pack_into("<II16sQQQQ", image, 32, 0x19, 72, b"__LINKEDIT", 4096, 16384, 256, 256+size)
    struct.pack_into("<4I", image, 104, 0x1d, 16, 512, size)
    return image


class Tests(unittest.TestCase):
    def test_only_signature_tail_may_differ(self):
        a, b = binary(128), binary(4096)
        self.assertEqual(s.image_hash(a), s.image_hash(b))
        b[222] = 1
        self.assertNotEqual(s.image_hash(a), s.image_hash(b))

    def test_offsets_and_lengths(self):
        for field in (0, 4, 12, 16, 20, 32, 36, 40, 72, 80, 104, 108, 112, 116):
            malformed = binary(128)
            malformed[field] ^= 1
            with self.assertRaises(s.Refused):
                s.image_hash(malformed)
        for data in (b"", binary(128)[:-1], binary(128)+b"x"):
            with self.assertRaises(s.Refused):
                s.image_hash(data)

    def test_unreviewed_or_disabled_build(self):
        for bad in (b'{"state":"DISABLED","identity":{}}', b'{"state":"x","state":"y"}'):
            with self.assertRaises(s.Refused):
                s.intake_metadata(bad, "ABCDEFGHIJ")

    def test_public_pins_separate(self):
        team = "ABCDEFGHIJ"
        build = dict(identity=dict(CFBundleIdentifier=s.SERVICE, YNXReviewedTeamIdentifier=team,
                                   CFBundleVersion="79", YNXDecisionPublicKeySHA256="a"*64,
                                   YNXReviewPublicKeySHA256="b"*64), state="AWAITING_DEVELOPER_ID",
                     inputs=dict.fromkeys(("Evidence.swift","MeasurementScope.swift","EvidenceIntake.swift"), "c"*64),
                     outputs=dict.fromkeys(("ReleasePins.swift", "evidence-intake", s.SERVICE), "d"*64),
                     installed=False, activation=False, approval=False)
        self.assertEqual(s.intake_metadata(s.raw_json(build), team)["buildNumber"], "79")
        with self.assertRaises(s.Refused):
            s.intake_metadata(s.raw_json(build), "OTHER")
        build["identity"]["YNXReviewPublicKeySHA256"] = "a"*64
        with self.assertRaises(s.Refused):
            s.intake_metadata(s.raw_json(build), team)

    def test_file_replacement_and_link_refusal(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            s.write_new(base/"first",b"public")
            (base/"link").symlink_to(base/"first")
            with self.assertRaises(s.Refused):
                s.snapshot(base/"link",s.sha(b"public"))
            with self.assertRaises(FileExistsError):
                s.write_new(base/"first",b"new")
            self.assertEqual((base/"first").read_bytes(),b"public")

    def test_no_authority_or_signing_selector(self):
        with patch.object(s.subprocess, "run", side_effect=AssertionError) as call, \
                contextlib.redirect_stderr(io.StringIO()) as error:
            for op in ("sign", "install", "activate"):
                self.assertEqual(s.main([op, "--identity", "hidden"]), 1)
            self.assertNotIn("hidden", error.getvalue())
            call.assert_not_called()


if __name__ == "__main__":
    unittest.main()
