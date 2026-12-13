#!/usr/bin/env python3
"""Offline recipe regression: synthetic profile metadata + real system-tool negatives.

Never signs code, selects a real identity, launches the product or activates an NE.
The mocked CMS/codesign positives exercise correspondence only, not Apple trust.
"""
import argparse
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
import reviewed_signing as signing

HERE = Path(__file__).resolve().parent
TEAM = "ABCDEFGHIJ"
PREFIX = "1234567890"  # Deliberately different from Team, as legitimate legacy prefixes can be.
LEAF = b"SYNTHETIC_PUBLIC_DER_NOT_A_CERTIFICATE"
OUTPUT = None
CHILDREN = []


def profile(identifier):
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    return {"TeamIdentifier": [TEAM], "ApplicationIdentifierPrefix": [PREFIX], "Platform": ["OSX"],
            "CreationDate": now - timedelta(hours=1), "ExpirationDate": now + timedelta(hours=1),
            "DeveloperCertificates": [LEAF], "Entitlements": dict(signing.required_entitlements(identifier), **{
                signing.TEAM: TEAM, signing.APP_ID: PREFIX + "." + identifier})}


class RecipeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="case-", dir=OUTPUT))
        self.app = self.root / "YNX Route Filter Host.app"
        self.ext = self.app / "Contents/Library/SystemExtensions" / (signing.PROVIDER + ".systemextension")
        for bundle in (self.app, self.ext):
            (bundle / "Contents").mkdir(parents=True, exist_ok=True)
        # Execute the actual builder's metadata statements, never its xcrun/build path.
        source = (HERE / "build.py").read_text()
        metadata = source[source.index("    common = "):source.index("    sdk = ")]
        from types import SimpleNamespace
        exec(compile(textwrap.dedent(metadata), "actual-build-metadata", "exec"), {
            "args": SimpleNamespace(output=self.root, team_id=TEAM, build_number="78",
                                    synthetic_acceptance=False, synthetic_provider_self_fault=False),
            "network_pins": None,
            "app": self.app, "ext": self.ext, "HOST": signing.HOST, "PROVIDER": signing.PROVIDER, "plistlib": plistlib})
        for bundle, identifier in ((self.ext, signing.PROVIDER), (self.app, signing.HOST)):
            (bundle / "Contents/embedded.provisionprofile").write_bytes(plistlib.dumps(profile(identifier)))
        self.calls = []
        self.actual_entitlements = {
            identifier: dict(signing.required_entitlements(identifier), **{signing.TEAM: TEAM, signing.APP_ID: PREFIX + "." + identifier})
            for identifier in (signing.HOST, signing.PROVIDER)}
        self.extracted_leaf = LEAF

    def fake_tool(self, argv, data=None):
        self.calls.append(list(argv))
        if argv[:3] == ["/usr/bin/security", "cms", "-D"]:
            return data  # Explicit synthetic decode only; not CMS/signature proof.
        if "--entitlements" in argv and "--display" in argv:
            identifier = signing.PROVIDER if argv[-1] == str(self.ext) else signing.HOST
            return plistlib.dumps(self.actual_entitlements[identifier])
        if "--extract-certificates" in argv:
            prefix = argv[argv.index("--extract-certificates") + 1]
            Path(prefix + "0").write_bytes(self.extracted_leaf)
        return b""

    def run_fake(self, mode="check", identity=None):
        with patch.object(signing, "tool", self.fake_tool):
            return signing.run_reviewed(self.root, TEAM, mode, identity)

    def mutate_profile(self, identifier, callback):
        bundle = self.ext if identifier == signing.PROVIDER else self.app
        path = bundle / "Contents/embedded.provisionprofile"
        value = plistlib.loads(path.read_bytes()); callback(value); path.write_bytes(plistlib.dumps(value))

    def assert_before_sign_rejected(self):
        with self.assertRaises(signing.Refused):
            self.run_fake("sign", "SYNTHETIC_IDENTITY_NEVER_LOOKED_UP")
        self.assertFalse(any("--sign" in argv for argv in self.calls))

    def test_actual_builder_templates_and_legacy_prefix(self):
        result = self.run_fake()
        self.assertFalse(result["productionRouteAdmission"])
        self.assertFalse(result["codeSignaturesChecked"])
        with patch.object(signing, "tool", self.fake_tool):
            reviews = signing.prepare_inputs(self.root, TEAM)
        self.assertEqual({item.effective[signing.APP_ID] for item in reviews}, {PREFIX + "." + signing.HOST, PREFIX + "." + signing.PROVIDER})

    def test_host_provider_profile_swap_rejected_before_sign(self):
        a = self.app / "Contents/embedded.provisionprofile"; b = self.ext / "Contents/embedded.provisionprofile"
        one, two = a.read_bytes(), b.read_bytes(); a.write_bytes(two); b.write_bytes(one)
        self.assert_before_sign_rejected()

    def test_wrong_top_level_team(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x.update(TeamIdentifier=["ZZZZZZZZZZ"]))
        self.assert_before_sign_rejected()

    def test_wrong_entitlement_team(self):
        self.mutate_profile(signing.HOST, lambda x: x["Entitlements"].update({signing.TEAM: "ZZZZZZZZZZ"}))
        self.assert_before_sign_rejected()

    def test_expired_and_future_profiles(self):
        for field, value in (("ExpirationDate", datetime(2000, 1, 1)), ("CreationDate", datetime(2099, 1, 1))):
            with self.subTest(field=field):
                (self.ext / "Contents/embedded.provisionprofile").write_bytes(plistlib.dumps(profile(signing.PROVIDER)))
                self.mutate_profile(signing.PROVIDER, lambda x: x.update({field: value}))
                self.assert_before_sign_rejected()

    def test_missing_restricted_permission(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"].pop(signing.NE))
        self.assert_before_sign_rejected()

    def test_packet_permission_cannot_replace_content_filter(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"].update({signing.NE: ["packet-tunnel-provider-systemextension"]}))
        self.assert_before_sign_rejected()

    def test_profile_may_authorize_more_than_claimed(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"][signing.NE].append("dns-proxy-systemextension"))
        self.assertFalse(self.run_fake()["productionRouteAdmission"])

    def test_install_integer_is_not_boolean(self):
        self.mutate_profile(signing.HOST, lambda x: x["Entitlements"].update({signing.INSTALL: 1}))
        self.assert_before_sign_rejected()

    def test_install_permission_must_be_on_host_profile(self):
        self.mutate_profile(signing.HOST, lambda x: x["Entitlements"].pop(signing.INSTALL))
        self.assert_before_sign_rejected()

    def test_wildcard_profile_resolves_to_exact_signed_app_id(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"].update({signing.APP_ID: PREFIX + ".com.ynxweb4.browser.routefilter.*"}))
        self.assertFalse(self.run_fake()["productionRouteAdmission"])

    def test_wildcard_wrong_prefix_or_mid_pattern_rejected(self):
        for value in ("ZZZZZZZZZZ.*", PREFIX + ".com.*.provider"):
            with self.subTest(value=value):
                self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"].update({signing.APP_ID: value}))
                self.assert_before_sign_rejected()

    def test_mac_app_id_key_not_ios_only(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x["Entitlements"].update({"application-identifier": x["Entitlements"].pop(signing.APP_ID)}))
        self.assert_before_sign_rejected()

    def test_non_macos_profile(self):
        self.mutate_profile(signing.PROVIDER, lambda x: x.update(Platform=["iOS"]))
        self.assert_before_sign_rejected()

    def test_profile_requires_allowed_signing_certificate(self):
        self.mutate_profile(signing.HOST, lambda x: x.update(DeveloperCertificates=[]))
        self.assert_before_sign_rejected()

    def test_template_extra_entitlement_rejected(self):
        path = self.root / "provider.entitlements.plist"
        value = plistlib.loads(path.read_bytes()); value[signing.INSTALL] = True; path.write_bytes(plistlib.dumps(value))
        self.assert_before_sign_rejected()

    def test_info_bundle_id_and_mach_service_mismatch(self):
        path = self.ext / "Contents/Info.plist"; original = path.read_bytes()
        for key in ("CFBundleIdentifier", "NetworkExtension"):
            value = plistlib.loads(original); value[key] = "wrong"; path.write_bytes(plistlib.dumps(value))
            with self.subTest(key=key):
                self.assert_before_sign_rejected()

    def test_wrong_team_requirement_or_identifier_cannot_be_injected(self):
        for team, identifier in (("NOT_CONFIGURED", signing.HOST), (TEAM, 'bad" or true')):
            with self.assertRaises(signing.Refused):
                signing.requirement(team, identifier)

    def test_post_sign_verification_uses_each_specific_identity(self):
        result = self.run_fake("verify")
        requirements = [a for argv in self.calls for a in argv if a.startswith("-R=")]
        self.assertEqual(requirements, ["-R" + signing.requirement(TEAM, signing.PROVIDER), "-R" + signing.requirement(TEAM, signing.HOST)])
        self.assertTrue(all("--strict" in argv and "--all-architectures" in argv for argv in self.calls if "--verify" in argv))
        self.assertTrue(result["codeSignaturesChecked"])
        self.assertFalse(result["activated"])

    def test_signed_team_or_permission_mismatch_rejected(self):
        original = deepcopy(self.actual_entitlements[signing.PROVIDER])
        for key, value in ((signing.TEAM, "ZZZZZZZZZZ"), (signing.NE, ["packet-tunnel-provider-systemextension"])):
            with self.subTest(key=key):
                self.actual_entitlements[signing.PROVIDER] = deepcopy(original)
                self.actual_entitlements[signing.PROVIDER][key] = value
                with self.assertRaises(signing.Refused):
                    self.run_fake("verify")

    def test_actual_leaf_must_be_in_corresponding_profile(self):
        self.extracted_leaf = b"OTHER_SYNTHETIC_CERTIFICATE"
        with self.assertRaisesRegex(signing.Refused, "signer-not-in-corresponding-profile"):
            self.run_fake("verify")

    def test_profile_replacement_after_preflight_rejected(self):
        with patch.object(signing, "tool", self.fake_tool):
            review = signing.prepare_inputs(self.root, TEAM)[0]
            target = review.bundle / "Contents/embedded.provisionprofile"
            target.write_bytes(target.read_bytes() + b"changed")
            with self.assertRaises(signing.Refused):
                signing.verify_signed(review, self.root)

    def test_generated_recipe_is_exact_closed_helper_and_does_not_execute(self):
        result = signing.write_recipe(self.root, TEAM)
        body = (self.root / "sign-reviewed.sh").read_text()
        self.assertIn("exec /usr/bin/python3 ", body)
        self.assertIn('--sign --output ', body)
        self.assertIn('--identity "$IDENTITY"', body)
        self.assertEqual(result["validationSourceSHA256"], hashlib.sha256((HERE / "reviewed_signing.py").read_bytes()).hexdigest())
        self.assertFalse(self.calls)

    def test_transferred_recipe_uses_only_its_own_copy(self):
        original = self.root / "build output"
        original.mkdir()
        signing.write_recipe(original, TEAM)
        received = self.root / "交付 holder's copy"
        shutil.copytree(original, received)
        # Record arguments instead of touching codesign, profiles or a keychain.
        recorder = "import json, sys\nprint(json.dumps([__file__, *sys.argv[1:]]))\n"
        for folder in (original, received):
            (folder / "reviewed-signing.py").write_text(recorder)
        expected = [str(received / "reviewed-signing.py"), "--sign", "--output",
                    str(received), "--team-id", TEAM, "--identity", "test label"]
        for with_source in (True, False):
            if not with_source:
                original.rename(self.root / "retained build output")
            with self.subTest(build_path_exists=with_source):
                call = subprocess.run([str(received / "sign-reviewed.sh")], cwd=self.root,
                                      env={"IDENTITY": "test label", "PATH": "/usr/bin:/bin"},
                                      capture_output=True, timeout=10)
                self.assertEqual(call.returncode, 0, call.stderr)
                self.assertEqual(json.loads(call.stdout), expected)

    def test_sign_command_body_is_inside_out_and_checks_before_host(self):
        # Only record-only tool doubles may reach --sign in this regression.
        prepared = {}
        def record(argv, data=None):
            if "--sign" in argv:
                prepared[argv[-1]] = plistlib.loads(Path(argv[argv.index("--entitlements") + 1]).read_bytes())
                self.assertIn("--timestamp", argv)
                self.assertIn("runtime", argv)
                self.assertNotIn("--deep", argv)
            return self.fake_tool(argv, data)
        with patch.object(signing, "tool", record):
            result = signing.run_reviewed(self.root, TEAM, "sign", "SYNTHETIC_RECORD_ONLY_IDENTITY")
        provider_sign = next(i for i, a in enumerate(self.calls) if "--sign" in a and a[-1] == str(self.ext))
        provider_verify = next(i for i, a in enumerate(self.calls) if "--verify" in a and a[-1] == str(self.ext))
        host_sign = next(i for i, a in enumerate(self.calls) if "--sign" in a and a[-1] == str(self.app))
        host_verify = next(i for i, a in enumerate(self.calls) if "--verify" in a and a[-1] == str(self.app))
        self.assertLess(provider_sign, provider_verify)
        self.assertLess(provider_verify, host_sign)
        self.assertLess(host_sign, host_verify)
        self.assertEqual(prepared[str(self.ext)], self.actual_entitlements[signing.PROVIDER])
        self.assertEqual(prepared[str(self.app)], self.actual_entitlements[signing.HOST])
        self.assertFalse(result["productionRouteAdmission"])

    def test_fifo_symlink_and_oversize_profile_rejected_without_wait(self):
        for kind in ("fifo", "symlink", "oversize"):
            path = self.root / kind
            if kind == "fifo": os.mkfifo(path, 0o600)
            elif kind == "symlink": path.symlink_to(self.root / "host.entitlements.plist")
            else: path.write_bytes(b"x" * 129)
            with self.subTest(kind=kind), self.assertRaises((signing.Refused, OSError)):
                signing.read_regular(path, maximum=128)

    def test_growth_or_atomic_replacement_during_read_rejected(self):
        actual_read = os.read
        for replace in (False, True):
            path = self.root / ("replace" if replace else "grow"); path.write_bytes(b"original")
            changed = [False]
            def read(fd, length):
                data = actual_read(fd, length)
                if not changed[0]:
                    changed[0] = True
                    if replace:
                        other = self.root / "other"; other.write_bytes(b"original"); other.replace(path)
                    else:
                        with path.open("ab") as stream: stream.write(b"more")
                return data
            with self.subTest(replace=replace), patch.object(signing.os, "read", read), self.assertRaises(signing.Refused):
                signing.read_regular(path)

    def test_real_system_cms_rejects_plain_plist(self):
        with self.assertRaises(signing.Refused):
            signing.decode_profile(plistlib.dumps(profile(signing.HOST)))

    def test_real_codesign_rejects_wrong_team_and_bundle_requirement(self):
        with self.assertRaises(signing.Refused):
            signing.tool(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R" + signing.requirement(TEAM, signing.HOST), "/usr/bin/true"])


class PackagedHostTests(unittest.TestCase):
    # Reuse the actual builder metadata fixture without inheriting/rerunning its old suite.
    fake_tool = RecipeTests.fake_tool
    mutate_profile = RecipeTests.mutate_profile

    def setUp(self):
        RecipeTests.setUp(self)
        for bundle, name in ((self.app, "YNXFilterHost"), (self.ext, "YNXPrivacyFilter")):
            (bundle / "Contents/MacOS").mkdir()
            (bundle / "Contents/MacOS" / name).write_bytes(b"INERT_SYNTHETIC_BYTES_" + name.encode())
        self.provider = self.ext / "Contents/MacOS/YNXPrivacyFilter"
        self.expected = hashlib.sha256(self.provider.read_bytes()).hexdigest()

    def run_fake(self):
        with patch.object(signing, "tool", self.fake_tool):
            return signing.verify_packaged_host(self.app, TEAM, self.expected)

    def copy_app(self):
        copied = self.root / "separate-copy" / self.app.name
        copied.parent.mkdir()
        shutil.copytree(self.app, copied)
        self.app = copied
        self.ext = copied / "Contents/Library/SystemExtensions" / (signing.PROVIDER + ".systemextension")
        self.provider = self.ext / "Contents/MacOS/YNXPrivacyFilter"

    def info(self, mutate):
        path = self.ext / "Contents/Info.plist"
        value = plistlib.loads(path.read_bytes()); mutate(value); path.write_bytes(plistlib.dumps(value))

    def test_copy_needs_no_external_build_templates(self):
        self.copy_app()
        (self.root / "host.entitlements.plist").unlink()
        (self.root / "provider.entitlements.plist").unlink()
        # Preserve the actual old API dependency failure, not a purported signature failure.
        with self.assertRaises(FileNotFoundError):
            signing.run_reviewed(self.app.parent, TEAM, "verify")
        result = self.run_fake()
        self.assertEqual(result["providerExecutableSHA256"], self.expected)
        self.assertFalse(result["localSigningPerformed"] or result["installed"] or result["activated"])
        self.assertFalse(any("--sign" in call for call in self.calls))

    def test_source_and_copy_reviews_are_stable_and_do_not_mutate_bundle(self):
        source = self.run_fake()
        self.copy_app()
        before = {str(p.relative_to(self.app)): p.read_bytes() for p in self.app.rglob("*") if p.is_file()}
        copied = self.run_fake()
        self.assertEqual(source, copied)
        self.assertEqual(before, {str(p.relative_to(self.app)): p.read_bytes() for p in self.app.rglob("*") if p.is_file()})
        self.assertEqual(copied["hostExecutableSHA256"], hashlib.sha256((self.app / "Contents/MacOS/YNXFilterHost").read_bytes()).hexdigest())
        self.assertEqual(set(copied), {"schema", "team", "hostIdentifier", "providerIdentifier", "hostExecutableSHA256",
            "providerExecutableSHA256", "codeSignaturesChecked", "signingClass", "syntheticAcceptanceCompiled",
            "localSigningPerformed", "profileView", "installed", "activated", "notarization", "productionRouteAdmission"})

    def test_explicit_developer_id_team_and_identity_requirements(self):
        self.run_fake()
        checks = [call for call in self.calls if "--verify" in call and "--deep" not in call]
        self.assertEqual([next(a for a in call if a.startswith("-R=")) for call in checks], [
            "-R" + signing.developer_id_requirement(TEAM, identifier) for identifier in (signing.PROVIDER, signing.HOST)])
        for call in checks:
            self.assertIn("--strict", call); self.assertIn("--all-architectures", call)
        text = signing.developer_id_requirement(TEAM, signing.HOST)
        self.assertIn("anchor apple generic", text)
        self.assertIn("1.2.840.113635.100.6.2.6] exists", text)
        self.assertIn("1.2.840.113635.100.6.1.13] exists", text)
        self.assertNotIn("1.2.840.113635.100.6.1.14", text)

    def test_provider_digest_mismatch_precedes_tools(self):
        self.expected = "0" * 64
        with self.assertRaisesRegex(signing.Refused, "provider-executable-sha256-mismatch"):
            self.run_fake()
        self.assertEqual(self.calls, [])

    def test_only_explicit_false_normal_build_marker_is_accepted(self):
        original = (self.ext / "Contents/Info.plist").read_bytes()
        for marker in (True, 0, 1, "false", None):
            (self.ext / "Contents/Info.plist").write_bytes(original)
            self.info(lambda value: value.pop("YNXSyntheticAcceptanceCompiled") if marker is None else value.update(YNXSyntheticAcceptanceCompiled=marker))
            with self.subTest(marker=marker), self.assertRaisesRegex(signing.Refused, "normal-provider-build-required"):
                self.run_fake()
        self.assertFalse(any("--verify" in call for call in self.calls))

    def test_self_fault_marker_is_rejected_by_presence(self):
        for marker in (False, True, 0, "false"):
            self.info(lambda value: value.update(YNXSyntheticProviderSelfFaultTesting=marker))
            with self.subTest(marker=marker), self.assertRaisesRegex(signing.Refused, "normal-provider-build-required"):
                self.run_fake()

    def test_profiles_still_require_corresponding_role_team_and_validity(self):
        original = (self.ext / "Contents/embedded.provisionprofile").read_bytes()
        mutations = [lambda value: value.update(Entitlements=profile(signing.HOST)["Entitlements"]),
                     lambda value: value.update(TeamIdentifier=["ZZZZZZZZZZ"]),
                     lambda value: value.update(ExpirationDate=datetime(2000, 1, 1)),
                     lambda value: value["Entitlements"].update({signing.NE: ["packet-tunnel-provider-systemextension"]})]
        for mutate in mutations:
            (self.ext / "Contents/embedded.provisionprofile").write_bytes(original)
            self.mutate_profile(signing.PROVIDER, mutate)
            with self.assertRaises(signing.Refused):
                self.run_fake()

    def test_actual_signed_entitlements_and_profile_signer_are_not_inferred(self):
        self.actual_entitlements[signing.HOST][signing.INSTALL] = 1
        with self.assertRaisesRegex(signing.Refused, "signed-entitlements-mismatch"):
            self.run_fake()
        self.actual_entitlements[signing.HOST][signing.INSTALL] = True
        self.extracted_leaf = b"DIFFERENT_SYNTHETIC_DER"
        with self.assertRaisesRegex(signing.Refused, "signer-not-in-corresponding-profile"):
            self.run_fake()

    def test_both_executable_digests_are_rechecked_after_signature_tools(self):
        for target in (self.provider, self.app / "Contents/MacOS/YNXFilterHost"):
            original = target.read_bytes(); changed = [False]
            def mutate(argv, data=None):
                result = self.fake_tool(argv, data)
                if "--deep" in argv and not changed[0]:
                    target.write_bytes(original + b"CHANGED"); changed[0] = True
                return result
            with self.subTest(target=target.name), patch.object(signing, "tool", mutate), self.assertRaisesRegex(signing.Refused, "packaged-executable-replaced"):
                signing.verify_packaged_host(self.app, TEAM, self.expected)
            target.write_bytes(original)

    def test_fifo_and_linked_provider_cannot_wait_or_substitute(self):
        original = self.provider.read_bytes()
        self.provider.unlink(); os.mkfifo(self.provider)
        with self.assertRaises(signing.Refused): self.run_fake()
        self.provider.unlink()
        other = self.root / "other-executable"; other.write_bytes(original); self.provider.symlink_to(other)
        with self.assertRaisesRegex(signing.Refused, "packaged-host-file-or-tool-unavailable"): self.run_fake()

    def test_missing_profile_and_linked_internal_bundle_directory_refuse(self):
        path = self.app / "Contents/embedded.provisionprofile"; raw = path.read_bytes(); path.unlink()
        with self.assertRaisesRegex(signing.Refused, "packaged-host-file-or-tool-unavailable"): self.run_fake()
        path.write_bytes(raw)
        folder = self.ext / "Contents/MacOS"; moved = self.ext / "Contents/other-folder"
        folder.rename(moved); folder.symlink_to(moved)
        with self.assertRaisesRegex(signing.Refused, "bundle-directory-not-local"): self.run_fake()

    def test_real_cms_rejects_synthetic_profile_in_new_entry(self):
        with self.assertRaisesRegex(signing.Refused, "system-tool-rejected"):
            signing.verify_packaged_host(self.app, TEAM, self.expected)

    def test_real_codesign_rejects_inert_bundle_with_cms_boundary_explicit(self):
        # Synthetic profile decoding alone is doubled; standard codesign must reject.
        with patch.object(signing, "decode_profile", signing.plist), self.assertRaisesRegex(signing.Refused, "system-tool-rejected"):
            signing.verify_packaged_host(self.app, TEAM, self.expected)

    def test_existing_recipe_verify_api_remains_compatible(self):
        with patch.object(signing, "tool", self.fake_tool):
            result = signing.run_reviewed(self.root, TEAM, "verify")
        self.assertTrue(result["codeSignaturesChecked"])
        self.assertFalse(result["productionRouteAdmission"])


def main():
    global OUTPUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--only-sign-command-control", action="store_true", help="Only the record-only signing command-order control, no system tool calls")
    selection.add_argument("--only-packaged-host-controls", action="store_true", help="Only new copied normal Host verifier controls; no signing/activation")
    args = parser.parse_args(); OUTPUT = args.output.resolve(); OUTPUT.mkdir(mode=0o700, parents=True, exist_ok=False)
    inputs = {HERE / name: (HERE / name).read_bytes() for name in ("build.py", "reviewed_signing.py", Path(__file__).name)}
    original_popen = subprocess.Popen
    def owned(argv, *a, **kw):
        if "--sign" in argv:
            raise AssertionError("Test must never invoke real signing")
        child = original_popen(argv, *a, **kw); CHILDREN.append((list(argv), child))
        index = len(CHILDREN); original_communicate = child.communicate
        def captured(*args, **kwargs):
            stdout, stderr = original_communicate(*args, **kwargs)
            (OUTPUT / ("tool-" + str(index) + ".stdout")).write_bytes(stdout or b"")
            (OUTPUT / ("tool-" + str(index) + ".stderr")).write_bytes(stderr or b"")
            return stdout, stderr
        child.communicate = captured
        return child
    stream = io.StringIO()
    with patch.object(signing.subprocess, "Popen", owned):
        if args.only_sign_command_control:
            suite = unittest.TestSuite([RecipeTests("test_sign_command_body_is_inside_out_and_checks_before_host")])
        elif args.only_packaged_host_controls:
            suite = unittest.defaultTestLoader.loadTestsFromTestCase(PackagedHostTests)
        else:
            suite = unittest.TestSuite([unittest.defaultTestLoader.loadTestsFromTestCase(cls) for cls in (RecipeTests, PackagedHostTests)])
        result = unittest.TextTestRunner(stream=stream, verbosity=2).run(suite)
    (OUTPUT / "tests.stderr").write_text(stream.getvalue())
    drift = [str(p) for p, raw in inputs.items() if p.read_bytes() != raw]
    report = {"schema": "P05_NE_SIGNING_RECIPE_REGRESSION_V1", "passed": result.wasSuccessful() and not drift,
              "testsRun": result.testsRun, "failures": len(result.failures), "errors": len(result.errors), "sourceDrift": drift,
              "selection": "new-sign-command-only" if args.only_sign_command_control else "packaged-host-only" if args.only_packaged_host_controls else "all-current",
              "sourceSHA256": {str(p): hashlib.sha256(raw).hexdigest() for p, raw in inputs.items()},
              "realToolChildren": [{"argv": argv, "pid": p.pid, "wait": p.returncode, "reaped": p.returncode is not None} for argv, p in CHILDREN],
              "positiveScope": "Synthetic profile metadata and record-only system tool doubles; not Apple trust/profile authorization",
              "negativeScope": "Real security CMS rejects plain plist; real codesign rejects exact wrong Team/bundle requirement; local file controls",
              "signing": "NOT_RUN", "installed": False, "activated": False, "GUI": "NOT_RUN", "NEWholeWindow": "NOT_TESTED"}
    (OUTPUT / "RESULT.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"passed": report["passed"], "tests": result.testsRun, "receipt": str(OUTPUT / "RESULT.json")}))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
