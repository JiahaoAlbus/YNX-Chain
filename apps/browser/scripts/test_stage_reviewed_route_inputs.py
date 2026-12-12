"""Source staging checks without signing, compiling or granting a route."""
import argparse
import hashlib
import json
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


class ReleaseManifestTests(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        root = Path(private.name).resolve()
        self.args = argparse.Namespace(action="release-manifest", manifest=root / "release.json",
                                       output_directory=root / "stage")
        repo = root / "repository"
        repo.mkdir()
        issuer = root / "issuer"
        issuer.write_bytes(b"unsigned test input")
        pub = root / "public.key"
        pub.write_bytes(bytes(range(32)))
        self.fields = dict(schema=stage["RELEASE_SCHEMA"], sourceCommit="f" * 40, sourceSHA256="c" * 64,
                           buildNumber=73, teamID=TEAM, repository=str(repo), issuerExecutable=str(issuer),
                           issuerSHA256=stage["digest"](issuer.read_bytes()), publicKey=str(pub),
                           publicKeySHA256=stage["digest"](pub.read_bytes()), reviewPublicKeySHA256=REVIEW)

    def pin(self, raw):
        self.args.manifest.write_bytes(raw)
        self.args.manifest_sha256 = stage["digest"](raw)

    def test_document_maps_to_original_issuer_and_build_inputs(self):
        for arch in (None, "arm64"):
            fields = dict(self.fields)
            if arch:
                fields["architecture"] = arch
            self.pin(json.dumps(fields).encode())
            args, stamp = stage["load_release_manifest"](self.args)
            self.assertEqual(args.architecture, arch)
            for key, name in stage["RELEASE_FIELDS"].items():
                value = getattr(args, name)
                self.assertEqual(str(value) if isinstance(value, Path) else value, fields[key])
            stage["review"]["unchanged"](self.args.manifest, stamp)

    def test_pinned_document_change_duplicate_unknown_or_missing_field(self):
        original = json.dumps(self.fields).encode()
        self.pin(original)
        self.args.manifest.write_bytes(original + b" ")
        with self.assertRaisesRegex(refused, "SHA-256 mismatch"):
            stage["load_release_manifest"](self.args)
        for fields in (dict(self.fields, signingKey="unaccepted"), dict(self.fields, schema="other"),
                       dict(self.fields, buildNumber=True), dict(self.fields, buildNumber=0),
                       dict(self.fields, architecture=[]), {k: v for k, v in self.fields.items() if k != "teamID"}):
            self.pin(json.dumps(fields).encode())
            with self.assertRaises(refused):
                stage["load_release_manifest"](self.args)
        self.pin(original[:-1] + b', "buildNumber": 74}')
        with self.assertRaisesRegex(refused, "Duplicate"):
            stage["load_release_manifest"](self.args)

    def test_path_alias_and_existing_output_refused(self):
        pub = Path(self.fields["publicKey"])
        link = pub.with_name("alias")
        link.symlink_to(pub)
        for path in (str(link), pub.name):
            self.pin(json.dumps(dict(self.fields, publicKey=path)).encode())
            with self.assertRaisesRegex(refused, "absolute"):
                stage["load_release_manifest"](self.args)
        self.pin(json.dumps(self.fields).encode())
        self.args.output_directory.mkdir()
        with self.assertRaisesRegex(refused, "already exists"):
            stage["run"](self.args)


class StageTests(unittest.TestCase):
    def test_normal_template_add_match_conflict_diagnostic(self):
        original = (HERE.parent / "native/AppBundle/Info.plist").read_bytes()
        normal = plistlib.loads(original)
        normal.pop(stage["TEAM"], None)
        normal = plistlib.dumps(normal)
        output = stage["bind_template"](normal, TEAM, 73)
        expected = dict(plistlib.loads(normal), YNXReviewedTeamIdentifier=TEAM, CFBundleVersion="73")
        self.assertEqual(plistlib.loads(output), expected)
        self.assertEqual(stage["bind_template"](output, TEAM, 73), output)
        with self.assertRaises(refused):
            stage["bind_template"](output, "OTHERTEAM0", 73)
        self.assertEqual(plistlib.loads(stage["bind_template"](output, TEAM, 74))["CFBundleVersion"], "74")
        expected["YNXPublicSearchDiagnostic"] = False
        with self.assertRaises(refused):
            stage["bind_template"](plistlib.dumps(expected), TEAM, 73)

    def test_canonical_positive_build(self):
        self.assertEqual(stage["positive_build_number"]("73"), 73)
        for value in ("", "0", "075", "-1", "1.0", "+7", "６", "1_2", " 8", "1\n"):
            with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                stage["positive_build_number"](value)
        raw = (HERE.parent / "native/AppBundle/Info.plist").read_bytes()
        for number in (None, True, 0, -1, "73", 73.0):
            with self.subTest(number=number), self.assertRaises(refused):
                stage["bind_template"](raw, TEAM, number)

    def test_pre_and_post_build_verify_require_pinned_matching_version(self):
        # The stage command's upstream identity checks are outside this metadata-only fixture.
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp).resolve()
            source = out / "source"
            plist = source / stage["PLIST"]
            plist.parent.mkdir(parents=True)
            original = (HERE.parent / "native/AppBundle/Info.plist").read_bytes()
            approved = stage["bind_template"](original, TEAM, 73)
            plist.write_bytes(approved)
            sha = stage["digest"](approved)
            binding = b"{}\n"
            (out / "binding.json").write_bytes(binding)
            receipt = {"schema": stage["STAGE_SCHEMA"], "teamID": TEAM, "buildNumber": 73,
                       "templateOutputSHA256": sha, "bindingSHA256": stage["digest"](binding),
                       "files": {str(stage["PLIST"]): {"sha256": sha, "executable": False}}}
            args = argparse.Namespace(action="verify", output_directory=out, stage_sha256="", after_build=False)

            def pin_manifest(fields):
                raw = json.dumps(fields).encode()
                (out / "stage.json").write_bytes(raw)
                args.stage_sha256 = stage["digest"](raw)

            for after in (False, True):
                args.after_build = after
                pin_manifest(receipt)
                stage["run"](args)
                for wrong in (72, "73", True):
                    pin_manifest(dict(receipt, buildNumber=wrong))
                    with self.assertRaises(refused): stage["run"](args)
                pin_manifest(receipt)
                plist.write_bytes(stage["bind_template"](approved, TEAM, 74))
                with self.assertRaises(refused): stage["run"](args)
                plist.write_bytes(approved)
                (out / "stage.json").write_bytes(json.dumps(dict(receipt, buildNumber=74)).encode())
                with self.assertRaises(refused): stage["run"](args)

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
        payload = plistlib.dumps(dict(info, CFBundleVersion="75")) + b"\0"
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
            args.build_number = 75
            stage["embedded_issuer"](args, root)
            args.build_number = 74
            other = root / "mismatch"
            other.mkdir()
            with self.assertRaisesRegex(refused, "approval service build"):
                stage["embedded_issuer"](args, other)


if __name__ == "__main__":
    unittest.main()
