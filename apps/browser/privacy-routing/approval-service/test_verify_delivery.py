"""Pre-install checks with unsigned, non-runnable input only."""
import json
from pathlib import Path
import plistlib
import runpy
import struct
import sys
import tempfile
import unittest

tool = runpy.run_path(str(Path(__file__).resolve().with_name("verify-delivery.py")))
TEAM = "TESTTEAM00"
LABEL = TEAM + "." + tool["IDENTIFIER"]
digest = tool["review"]["digest"]


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.stage = root / "stage"
        self.stage.mkdir()
        self.payload = root / "payload"
        self.job = self.payload / "Library/LaunchDaemons" / (LABEL + ".plist")
        self.job.parent.mkdir(parents=True)
        fields = {"Label": LABEL, "ProgramArguments": [str(tool["EXECUTABLE"])], "UserName": "root",
                  "MachServices": {LABEL: True}, "ProcessType": "Background", "ThrottleInterval": 10, "Umask": 63}
        self.job.write_bytes(plistlib.dumps(fields))
        self.job.chmod(0o644)
        self.issuer = self.payload / tool["EXECUTABLE"].relative_to("/")
        self.issuer.parent.mkdir(parents=True)
        self.issuer.write_bytes(b"unsigned non-runnable")
        self.decision = "a" * 64
        self.reviewer = "b" * 64
        source = tool["stage"]["SOURCE"]
        self.binding = {"schema": "YNX_REVIEWED_ROUTE_APPROVER_1", "teamID": TEAM, "identifier": tool["IDENTIFIER"],
                        "sourceName": source.name, "issuerSHA256": digest(self.issuer.read_bytes()),
                        "generatedSourceSHA256": "c" * 64, "approvalPublicKeySHA256": self.decision,
                        "issuerArchitecture": "arm64", "codeDirectoryHash": "f" * 40}
        self.receipt = {"schema": tool["stage"]["STAGE_SCHEMA"], "teamID": TEAM, "buildNumber": 70,
                        "sourceCommit": "e" * 40, "issuerReviewPublicKeySHA256": self.reviewer,
                        "files": {str(source): {"sha256": self.binding["generatedSourceSHA256"]}}}
        self.pin()

    def pin(self):
        raw = json.dumps(self.binding).encode()
        (self.stage / "binding.json").write_bytes(raw)
        self.receipt["bindingSHA256"] = digest(raw)
        raw = json.dumps(self.receipt).encode()
        (self.stage / "stage.json").write_bytes(raw)
        self.stage_sha = digest(raw)

    def verify(self):
        return tool["verify"](self.stage, self.stage_sha, self.payload)

    def test_stage_and_compiled_peer_are_pinned(self):
        (self.stage / "binding.json").write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            self.verify()
        self.binding["teamID"] = "OTHERTEAM0"
        self.pin()
        with self.assertRaisesRegex(ValueError, "does not match"):
            self.verify()
        self.stage_sha = "0" * 64
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            self.verify()

    def test_job_label_program_type_extra_arguments_and_environment(self):
        fields = plistlib.loads(self.job.read_bytes())
        for edit in ({"Label": "other"}, {"ProgramArguments": [str(tool["EXECUTABLE"]), "--extra"]},
                     {"ProgramArguments": ["/tmp/other"]}, {"MachServices": {LABEL: 1}},
                     {"UserName": "nobody"}, {"EnvironmentVariables": {"TEST": "extra"}}):
            self.job.write_bytes(plistlib.dumps(dict(fields, **edit)))
            with self.subTest(edit=edit), self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                self.verify()

    def test_reject_symlink_and_changed_issuer_before_reading_macho(self):
        backing = self.job.with_name("job-copy")
        self.job.rename(backing)
        self.job.symlink_to(backing)
        with self.assertRaises(OSError):
            self.verify()
        self.job.unlink()
        backing.rename(self.job)
        self.issuer.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            self.verify()

    def test_writable_launch_daemon_job_is_refused(self):
        self.job.chmod(0o666)
        with self.assertRaisesRegex(ValueError, "world-writable"):
            self.verify()

    @unittest.skipUnless(sys.platform == "darwin", "requires the macOS signature verifier")
    def test_matching_job_and_embedded_identity_still_require_real_signature(self):
        info = dict(CFBundleIdentifier=tool["IDENTIFIER"], YNXReviewedTeamIdentifier=TEAM,
                    YNXDecisionPublicKeySHA256=self.decision, YNXReviewPublicKeySHA256=self.reviewer)
        data = plistlib.dumps(dict(info, CFBundleVersion="70")) + b"\0"
        offset = 32 + 72 + 80
        size = offset + len(data)
        header = struct.pack("<8I", 0xfeedfacf, 0x0100000c, 0, 2, 1, 152, 0, 0)
        segment = struct.pack("<2I16s4Q4I", 25, 152, b"__TEXT", 0, size, 0, size, 5, 5, 1, 0)
        section = struct.pack("<16s16s2Q8I", b"__info_plist", b"__TEXT", offset, len(data), offset, 0, 0, 0, 0, 0, 0, 0)
        self.issuer.write_bytes(header + segment + section + data)
        self.issuer.chmod(0o700)
        self.binding["issuerSHA256"] = digest(self.issuer.read_bytes())
        self.pin()
        with self.assertRaisesRegex(ValueError, "Issuer signature, Developer ID, Team or signing identifier rejected"):
            self.verify()
        self.receipt["issuerReviewPublicKeySHA256"] = self.decision
        self.pin()
        with self.assertRaisesRegex(ValueError, "separate review key"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
