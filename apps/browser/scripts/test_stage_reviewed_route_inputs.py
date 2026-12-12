"""Source staging checks without signing, compiling or granting a route."""
import argparse
import hashlib
from pathlib import Path
import plistlib
import runpy
import struct
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
stage = runpy.run_path(str(HERE / "stage-reviewed-route-inputs.py"))
TEAM = "TESTTEAM00"
DECISION = "a" * 64
REVIEW = "b" * 64
refused = stage["refused"]


class StageTests(unittest.TestCase):
    def test_normal_template_add_match_conflict_diagnostic(self):
        original = (HERE.parent / "native/AppBundle/Info.plist").read_bytes()
        normal = plistlib.loads(original)
        normal.pop(stage["TEAM"], None)
        normal = plistlib.dumps(normal)
        output = stage["bind_template"](normal, TEAM)
        expected = dict(plistlib.loads(normal), YNXReviewedTeamIdentifier=TEAM)
        self.assertEqual(plistlib.loads(output), expected)
        self.assertEqual(stage["bind_template"](output, TEAM), output)
        with self.assertRaises(refused):
            stage["bind_template"](output, "OTHERTEAM0")
        expected["YNXPublicSearchDiagnostic"] = False
        with self.assertRaises(refused):
            stage["bind_template"](plistlib.dumps(expected), TEAM)

    def test_peer_identity_and_separate_key(self):
        info = dict(CFBundleIdentifier=stage["review"]["IDENTIFIER"], YNXReviewedTeamIdentifier=TEAM,
                    YNXDecisionPublicKeySHA256=DECISION, YNXReviewPublicKeySHA256=REVIEW)
        stage["verify_peer_info"](info, TEAM, DECISION, REVIEW)
        for field in info:
            with self.subTest(field=field), self.assertRaises(refused):
                stage["verify_peer_info"](dict(info, **{field: "different"}), TEAM, DECISION, REVIEW)
        with self.assertRaises(refused):
            stage["verify_peer_info"](dict(info, YNXReviewPublicKeySHA256=DECISION), TEAM, DECISION, DECISION)

    def test_staged_source_names_digests_and_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            file = root / stage["SOURCE"]
            file.parent.mkdir(parents=True)
            file.write_bytes(b"owned test source")
            expected = {str(stage["SOURCE"]): {"sha256": stage["digest"](file.read_bytes()), "executable": False}}
            stage["check_stage"](root, expected)
            extra = file.with_name("extra.swift")
            extra.write_bytes(b"")
            with self.assertRaises(refused): stage["check_stage"](root, expected)
            extra.unlink()
            cache = root / stage["ROOT"] / "native/.build"
            cache.mkdir()
            with self.assertRaises(refused): stage["check_stage"](root, expected)
            stage["check_stage"](root, expected, after_build=True)
            file.write_bytes(b"changed")
            with self.assertRaises(refused): stage["check_stage"](root, expected, after_build=True)

    @unittest.skipUnless(sys.platform == "darwin", "macOS Mach-O section reader")
    def test_read_unsigned_section_only(self):
        # A non-runnable single-section layout tests byte extraction only; the
        # production staging action verifies the real signature before this step.
        info = dict(CFBundleIdentifier=stage["review"]["IDENTIFIER"], YNXReviewedTeamIdentifier=TEAM,
                    YNXDecisionPublicKeySHA256=DECISION, YNXReviewPublicKeySHA256=REVIEW)
        payload = plistlib.dumps(info) + b"\0"
        offset = 32 + 72 + 80
        header = struct.pack("<8I", 0xfeedfacf, 0x01000007, 3, 2, 1, 152, 0, 0)
        segment = struct.pack("<2I16s4Q4I", 25, 152, b"__TEXT", 0, offset+len(payload), 0, offset+len(payload), 5, 5, 1, 0)
        section = struct.pack("<16s16s2Q8I", b"__info_plist", b"__TEXT", offset, len(payload), offset, 0, 0, 0, 0, 0, 0, 0)
        with tempfile.TemporaryDirectory() as t:
            root = Path(t).resolve()
            executable = root / "fixture"
            executable.write_bytes(header + segment + section + payload)
            args = argparse.Namespace(issuer_executable=executable, issuer_sha256=hashlib.sha256(executable.read_bytes()).hexdigest(),
                                      team_id=TEAM, public_key_sha256=DECISION, review_public_key_sha256=REVIEW)
            stage["embedded_issuer"](args, root)


if __name__ == "__main__":
    unittest.main()
