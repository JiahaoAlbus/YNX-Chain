#!/usr/bin/env python3
"""Offline controls only. No real profile, system listing, signing or NE operation."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
import filter_deployment_preflight as check
import reviewed_signing as review
import test_reviewed_signing as fixtures

TEAM = fixtures.TEAM
ROW = f"*\t*\t{TEAM}\t{review.PROVIDER} (0.1/77)\tYNX Scoped Route Filter\t[activated enabled]"
HEADER = ("--- com.apple.system_extension.network_extension\n"
          "enabled\tactive\tteamID\tbundleID (version)\tname\t[state]\n")


def listing(*rows):
    return (f"{len(rows)} extension(s)\n" + HEADER + "\n".join(rows)).encode()


class InventoryTests(unittest.TestCase):
    def test_exact_unique_target_only(self):
        other = ROW.replace(review.PROVIDER, review.PROVIDER + ".other")
        for raw, status in (
                (b"0 extension(s)\n", "NOT_LISTED"),
                (listing(other), "NOT_LISTED"),
                (listing(ROW, other), "ACTIVE_ENABLED_METADATA_ONLY"),
                (listing(ROW, ROW), "CONFLICT_MULTIPLE"),
                (listing(ROW.replace(TEAM, "Z" * 10)), "CONFLICT_TEAM"),
                (listing(ROW.replace("/77", "/76")), "CONFLICT_VERSION"),
                (listing(ROW.replace("0.1/", "0.2/")), "CONFLICT_VERSION"),
                (listing(ROW).replace(b"network_extension", b"driver_extension"), "CONFLICT_EXTENSION_CLASS"),
                (listing(ROW.lstrip("*")), "NOT_CONFIRMED_ACTIVE_ENABLED"),
                (listing(ROW.replace("activated enabled", "activated waiting for user")), "NOT_CONFIRMED_ACTIVE_ENABLED"),
                (listing(ROW).replace(b"1 extension", b"2 extension"), "UNKNOWN_INCOMPLETE_LIST"),
                (listing(ROW, "unparseable"), "UNKNOWN_FORMAT"),
                (b"", "UNKNOWN_FORMAT")):
            with self.subTest(status=status):
                self.assertEqual(check.inventory_status(raw, TEAM, "77"), status)
        self.assertEqual(check.inventory_status(listing(ROW), None, "77"), "UNKNOWN_REVIEWED_TEAM_REQUIRED")

    def test_system_rejection_never_becomes_absence_or_success(self):
        for result, error in (
                (subprocess.CompletedProcess([], 1, listing(ROW), b"SENSITIVE"), None),
                (subprocess.CompletedProcess([], 0, b"\xff"), None),
                (None, subprocess.TimeoutExpired("hidden", 8)), (None, PermissionError("hidden"))):
            with patch.object(check.subprocess, "run", return_value=result, side_effect=error) as run:
                state = check.local_inventory(TEAM, "77")
                self.assertTrue(state.startswith("UNKNOWN_"))
                self.assertNotIn("hidden", state)
                run.assert_called_once()
                self.assertEqual(run.call_args.args, (["/usr/bin/systemextensionsctl", "list"],))
                self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)


class OfflineBundleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.app = self.root / check.HOST_NAME
        self.ext = review.bundle_layout(self.app)[0][0]
        self.browser = self.root / "YNX Browser.app"
        self.calls, self.actual_entitlements, self.extracted_leaf = [], {}, fixtures.LEAF
        self.pins = {}
        for bundle, identifier, executable, kind, _ in review.bundle_layout(self.app):
            (bundle / "Contents/MacOS").mkdir(parents=True)
            info = dict(CFBundleIdentifier=identifier, CFBundleExecutable=executable,
                        CFBundlePackageType=kind, CFBundleVersion="77", CFBundleShortVersionString="0.1",
                        YNXReviewedTeamIdentifier=TEAM)
            if identifier == review.HOST:
                info["YNXRouteFilterSetupVersion"] = 1
            else:
                info.update(YNXSyntheticAcceptanceCompiled=False, NetworkExtension={
                    "NEProviderClasses": {"com.apple.networkextension.filter-data": "DataProvider"},
                    "NEMachServiceName": TEAM + "." + identifier})
            binary = b"INERT_TEST_DATA_" + identifier.encode()
            (bundle / "Contents/MacOS" / executable).write_bytes(binary)
            self.pins["hostSHA256" if identifier == review.HOST else "providerSHA256"] = hashlib.sha256(binary).hexdigest()
            (bundle / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
            profile = fixtures.profile(identifier)
            self.actual_entitlements[identifier] = profile["Entitlements"]
            (bundle / "Contents/embedded.provisionprofile").write_bytes(plistlib.dumps(profile))
        (self.browser / "Contents").mkdir(parents=True)
        (self.browser / "Contents/Info.plist").write_bytes(plistlib.dumps(dict(
            CFBundleIdentifier=check.BROWSER_ID, CFBundleVersion="77",
            YNXReviewedTeamIdentifier=TEAM, YNXRouteFilterSetup=self.pins)))
        tools = patch.object(review, "tool", side_effect=self.fake_tool)
        self.tool = tools.start()
        self.addCleanup(tools.stop)
        inventory = patch.object(check.subprocess, "run", return_value=subprocess.CompletedProcess(
            [], 0, listing(ROW, ROW.replace(review.PROVIDER, "private.other.bundle"))))
        inventory.start()
        self.addCleanup(inventory.stop)

    def fake_tool(self, argv, data=None):
        self.assertIn(argv[0], ["/usr/bin/security", "/usr/bin/codesign"])
        if argv[0] == "/usr/bin/security":
            self.assertEqual(argv[1:], ["cms", "-D"])
        else:
            self.assertIn(argv[1], ["--verify", "--display"])
            self.assertNotIn("--sign", argv)
        return fixtures.RecipeTests.fake_tool(self, argv, data)

    def mutate(self, app, **updates):
        path = app / "Contents/Info.plist"
        data = plistlib.loads(path.read_bytes())
        data.update(updates)
        path.write_bytes(plistlib.dumps(data))

    def read(self, expected="INCOMPLETE_OR_CONFLICTING"):
        report = check.inspect(self.root, TEAM, self.pins["hostSHA256"], self.pins["providerSHA256"])
        self.assertEqual(report["staticReview"], expected)
        self.assertEqual(report["scope"], "STAGING_ONLY")
        self.assertTrue(report["sameBinaryEnabled"].startswith("UNKNOWN_"))
        self.assertTrue(report["neFilterConfiguration"].startswith("UNKNOWN_"))
        self.assertIn("OBSERVATION_NEVER_GRANTS_ACCESS", report["authorization"])
        for key in ("productionRouteAdmission", "measurementAuthorized", "activationRequested",
                    "networkAuthorized", "requestGenerated"):
            self.assertIs(report[key], False)
        for private in (str(self.root), TEAM, "private.other.bundle", "SYNTHETIC_PUBLIC_DER"):
            self.assertNotIn(private, json.dumps(report))
        return report

    def test_synthetic_match_still_never_qualifies(self):
        report = self.read("STATIC_MATCH_ONLY")
        self.assertEqual(report["systemInventory"], "ACTIVE_ENABLED_METADATA_ONLY")
        for key in ("host", "provider"):
            for field in ("developerID", "signedEntitlements", "pin", "profileSigner"):
                self.assertEqual(report[key][field], "MATCH")
        self.assertIn("--deep", self.calls[-1])
        self.assertEqual(sum(any(arg.startswith("-R=anchor apple") for arg in call)
                             for call in self.calls), 3)

    def test_untrusted_candidate_never_supplies_own_inputs(self):
        report = check.inspect(self.root)
        self.assertEqual(report["browser"], "MISSING_REVIEWED_INPUT")
        self.assertEqual(report["provider"]["pin"], "MISSING_REVIEWED_PIN")
        self.assertFalse(self.calls)

    def test_missing_profiles_independent_and_stale_versions(self):
        (self.ext / "Contents/embedded.provisionprofile").unlink()
        report = self.read()
        self.assertEqual(report["provider"]["profile"], "MISSING")
        self.assertEqual(report["provider"]["developerID"], "MATCH")
        self.assertEqual(report["provider"]["signedEntitlements"], "NOT_CHECKED")
        self.assertEqual(report["host"]["profileSigner"], "MATCH")
        self.mutate(self.ext, CFBundleVersion="76")
        self.mutate(self.app, CFBundleVersion=77)
        self.mutate(self.browser, CFBundleVersion="077")
        report = self.read()
        self.assertEqual(report["browser"], "WRONG_BROWSER_OR_BUILD")
        self.assertEqual(report["host"]["version"], "REJECTED")
        self.assertEqual(report["provider"]["version"], "REJECTED")

    def test_setup_abi_and_synthetic_provider_are_distinct(self):
        self.mutate(self.app, YNXRouteFilterSetupVersion=True)
        self.mutate(self.ext, YNXSyntheticAcceptanceCompiled=True)
        self.mutate(self.browser, YNXStandardBrowserOnly=True)
        report = self.read()
        self.assertEqual(report["browser"], "SETUP_NOT_SUPPLIED")
        for key in ("host", "provider"):
            self.assertEqual(report[key]["normalBuild"], "REJECTED")
        self.mutate(self.ext, YNXSyntheticAcceptanceCompiled=False, YNXSyntheticProviderSelfFaultTesting=False)
        self.assertEqual(self.read()["provider"]["normalBuild"], "REJECTED")

    def test_browser_pins_provider_hash_and_signer_each_matters(self):
        self.mutate(self.browser, YNXRouteFilterSetup={**self.pins, "hostSHA256": "0" * 64})
        (self.ext / "Contents/MacOS/YNXPrivacyFilter").write_bytes(b"altered")
        self.extracted_leaf = b"WRONG"
        report = self.read()
        self.assertEqual(report["browser"], "BINDING_MISMATCH")
        self.assertEqual(report["provider"]["pin"], "MISMATCH")
        self.assertEqual(report["host"]["profileSigner"], "REJECTED")

    def test_missing_grant_and_invalid_signature(self):
        self.actual_entitlements[review.HOST].pop(review.INSTALL)
        def rejected(argv, data=None):
            if "--verify" in argv and argv[-1] == str(self.ext):
                raise review.Refused("system-tool-rejected")
            return self.fake_tool(argv, data)
        self.tool.side_effect = rejected
        report = self.read()
        self.assertEqual(report["host"]["signedEntitlements"], "REJECTED")
        self.assertEqual(report["provider"]["developerID"], "REJECTED")

    def test_profile_grant_and_extension_class_must_match(self):
        path = self.app / "Contents/embedded.provisionprofile"
        profile = plistlib.loads(path.read_bytes())
        del profile["Entitlements"][review.INSTALL]
        path.write_bytes(plistlib.dumps(profile))
        self.mutate(self.ext, NetworkExtension={})
        report = self.read()
        self.assertEqual(report["host"]["profile"], "REJECTED")
        self.assertEqual(report["provider"]["metadata"], "REJECTED")
        self.assertFalse(any("--deep" in argv for argv in self.calls))

    def test_redirects_and_corrupt_metadata_cannot_qualify(self):
        destination = self.root / "relocated"
        self.ext.rename(destination)
        self.ext.symlink_to(destination)
        (self.app / "Contents/Info.plist").write_bytes(b"<?xml version='1.0'?>\n<plist><dict>")
        report = self.read()
        self.assertIn(report["host"]["metadata"], ("UNKNOWN", "REJECTED"))
        self.assertEqual(report["provider"]["metadata"], "REJECTED")

    def test_change_during_final_check(self):
        def changed(argv, data=None):
            if "--deep" in argv:
                (self.ext / "Contents/MacOS/YNXPrivacyFilter").write_bytes(b"replaced")
            return self.fake_tool(argv, data)
        self.tool.side_effect = changed
        self.read("INPUT_CHANGED")

    def test_cli_status_and_parameter_redaction(self):
        args = ["probe", "--apps-dir", str(self.root), "--team-id", TEAM,
                "--host-sha256", self.pins["hostSHA256"], "--provider-sha256", self.pins["providerSHA256"]]
        with patch.object(sys, "argv", args), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(check.main(), 75)
        with patch.object(sys, "argv", ["probe", "--apps-dir", str(self.root / "empty")]), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(check.main(), 3)
        for option, value in (("--build-number", "077"), ("--team-id", "PRIVATE_INPUT"),
                              ("--host-sha256", "PRIVATE_INPUT"), ("--activate", "PRIVATE_INPUT")):
            with patch.object(sys, "argv", ["probe", option, value]), contextlib.redirect_stderr(io.StringIO()) as errors:
                with self.assertRaises(SystemExit) as raised:
                    check.main()
                self.assertEqual(raised.exception.code, 2)
                self.assertNotIn(value, errors.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=2)
