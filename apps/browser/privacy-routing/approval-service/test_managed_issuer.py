#!/usr/bin/env python3
"""Offline rejection checks. No signing, service control, real keychain or installation."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("managed_issuer", Path(__file__).with_name("managed_issuer.py"))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
m = d.m


def data(value):
    return (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()


def h(field):
    return m.digest(field.encode())


class Boundaries(unittest.TestCase):
    def setUp(self):
        self.team = "ABCDEFGHIJ"
        path, raw = d.job(self.team)
        self.r = {field: h(field) for field in d.HASHES}
        self.r.update(teamID=self.team, buildNumber=79, sourceCommit="a"*40, codeDirectoryHash="b"*40,
                      programPath=str(m.SERVICE), launchDaemonPath=str(path), routes=["nym", "tor"],
                      installed=False, notarized=False, activated=False, privacyApproved=False,
                      launchDaemonSHA256=m.digest(raw))
        self.binding = dict(schema="YNX_REVIEWED_ROUTE_APPROVER_1", identifier=m.SERVICE_ID,
                            teamID=self.team, issuerSHA256=self.r["issuerSHA256"], codeDirectoryHash="b"*40,
                            approvalPublicKeySHA256=h("online"))
        self.stage = dict(schema="YNX_APPROVER_BUILD_SOURCE_2", buildNumber=79, sourceCommit="a"*40,
                          teamID=self.team, bindingSHA256=m.digest(data(self.binding)),
                          issuerReviewPublicKeySHA256=h("offline"))
        self.r["stageSHA256"] = m.digest(data(self.stage))
        self.raw = data(self.r)

    def test_original_receipt_shape(self):
        self.assertEqual(d.parse_receipt(self.raw, m.digest(self.raw), self.team), self.r)
        with self.assertRaises(m.Refused):
            d.parse_receipt(self.raw, h("other"), self.team)
        malformed = self.raw[:-2] + b',"teamID":"ABCDEFGHIJ"}'
        with self.assertRaises(m.Refused):
            d.parse_receipt(malformed, m.digest(malformed), self.team)

    def test_wrong_package_shape(self):
        for field, val in (("installed", True), ("privacyApproved", True), ("daemonOverride", True),
                           ("teamID", "KLMNOPQRST"), ("buildNumber", True), ("routes", []),
                           ("programPath", "/other"), ("launchDaemonPath", "/other"),
                           ("launchDaemonSHA256", h("changed")), ("providerSHA256", "0"*64)):
            bad = data(dict(self.r, **{field: val}))
            with self.assertRaises(m.Refused):
                d.parse_receipt(bad, m.digest(bad), self.team)

    def test_release_binding_and_no_key_reuse(self):
        keys = d.release_keys(self.r, data(self.stage), data(self.binding))
        self.assertEqual(keys, (h("online"), h("offline")))
        for field, val in (("identifier", "other"), ("issuerSHA256", h("other")),
                           ("approvalPublicKeySHA256", h("offline")), ("codeDirectoryHash", "c"*40)):
            binding = data(dict(self.binding, **{field: val}))
            stage = data(dict(self.stage, bindingSHA256=m.digest(binding)))
            with self.assertRaises(m.Refused):
                d.release_keys(dict(self.r, stageSHA256=m.digest(stage)), stage, binding)
        with self.assertRaises(m.Refused):
            d.release_keys(self.r, data(self.stage), data(dict(self.binding, codeDirectoryHash="c"*40)))

    def test_explicit_actions(self):
        for action in ("prepare", "install", "start", "stop", "restart"):
            with self.assertRaises(m.Refused):
                d.options([action])
            with self.assertRaises(m.Refused):
                d.options([action, "--idle-confirmed", "--authorize", "something-else"])
        base = ["install", "--team", self.team, "--authorize", "install", "--idle-confirmed",
                "--tool-sha256", h("tool"), "--receipt", m.digest(self.raw), "--decision-sha256", h("public")]
        for suffix in ([], ["--expect", "any"], ["--expect", "0"*64]):
            with self.assertRaises(m.Refused):
                d.options(base + suffix)
        self.assertEqual(d.options(base + ["--expect", "absent"]).expect, "absent")

    def test_no_system_calls_unprivileged(self):
        with contextlib.ExitStack() as stack:
            if os.getuid() == 0:
                stack.enter_context(patch.object(m.os, "getuid", return_value=1))
            run = stack.enter_context(patch.object(m.subprocess, "run", side_effect=AssertionError))
            opened = stack.enter_context(patch.object(m.os, "open", side_effect=AssertionError))
            err = stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
            self.assertEqual(d.main(["prepare", "--idle-confirmed", "--authorize", "prepare"]), 1)
            self.assertIn("macos-administrator-required", err.getvalue())
            self.assertEqual(d.main(["verify", "--receipt", h("old"), "--team", self.team]), 1)
            self.assertNotIn(self.team, err.getvalue())
            run.assert_not_called()
            opened.assert_not_called()

    def test_no_published_secret_selector(self):
        # Structural contract only. Real System.keychain rights require managed Mac acceptance.
        code = Path(__file__).with_name("ManagedDecisionKey.swift").read_text()
        for forbidden in ("kSecReturnData", "SecKeychainItemCopyContent", "SecItemDelete", "SecKeychainUnlock",
                          "SecKeychainItemDelete", "signingKey", "base64EncodedString"):
            self.assertNotIn(forbidden, code)
        self.assertIn("SecKeychainSetUserInteractionAllowed(false)", code)
        self.assertIn('kSecUseKeychain:keychain,kSecAttrAccess:access,kSecValueData:secret', code)
        self.assertIn("withUnsafeMutableBytes", code)
        self.assertIn("try candidate.replace(daemon)", code)
        self.assertLess(code.index("try candidate.replace(daemon)"), code.index("try candidate.rename(to:req.active)"))
        self.assertLess(code.index("try old.replace(nil)"), code.index("try old.rename(to:req.retired)"))
        self.assertIn("let actual = applications", code)
        self.assertIn("CFArrayGetCount(list) == (allowed == nil ? 0 : 1)", code)
        self.assertIn("try check(apps.isEmpty)", code)
        self.assertIn("!tags.contains(kSecACLAuthorizationAny", code)

    def test_pause_and_unknown_precedence(self):
        for marker in (m.ISSUER_PENDING, m.KEY_PENDING, "tor-scope-transition.json", "nym-scope-transition.json"):
            with patch.object(m, "marker_exists", side_effect=lambda _, name: name == marker):
                for action in ("install", "start", "restart"):
                    with self.assertRaises(m.Refused):
                        d.deployment_barrier(-1, action)
                d.deployment_barrier(-1, "stop")
                d.deployment_barrier(-1, "verify")
        with patch.object(m, "marker_exists", side_effect=lambda _, name: name == m.PAUSE):
            with patch.object(m, "read_at", return_value=m.PAUSE_VALUE):
                d.deployment_barrier(-1, "start")
                d.deployment_barrier(-1, "install")
                with self.assertRaises(m.Refused):
                    d.deployment_barrier(-1, "restart")
            with patch.object(m, "read_at", return_value=b"partial"):
                with self.assertRaises(m.Refused):
                    d.deployment_barrier(-1, "start")
                d.deployment_barrier(-1, "stop")

    def test_protective_stop_still_needs_authorization(self):
        args = ["stop", "--team", self.team, "--receipt", m.digest(self.raw)]
        with self.assertRaises(m.Refused):
            d.options(args)
        self.assertEqual(d.options(args + ["--authorize", "stop"]).action, "stop")


if __name__ == "__main__":
    unittest.main()
