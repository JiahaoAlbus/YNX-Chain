#!/usr/bin/env python3
"""DATA boundaries and actual unprivileged refusals. Never install or sign."""
import base64
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

spec = importlib.util.spec_from_file_location("managed_scope_install", Path(__file__).with_name("managed_scope_install.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def value(text):
    return m.digest(text.encode())


def encoded(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def b64(raw):
    return base64.b64encode(raw).decode()


class Checks(unittest.TestCase):
    def setUp(self):
        now = int(time.time())
        components = {k: value(k) for k in ("manifest", "nym", "probe", "successor", "proofResponse")}
        self.old = dict(schema="P05_MEASUREMENT_NETWORK_SCOPE_1", mode="nym", scopeID=str(uuid.uuid4()),
                        parentCodeHash="b"*40, buildNumber="79", deviceBinding=value("device"),
                        bindingSHA256=value("binding"), componentSHA256=components, issuedAt=now-1, expiresAt=now+100,
                        purpose="nym-directory-only", decisionPublicKeySHA256=value("decision"),
                        reviewPublicKeySHA256=value("review"), host="review.example.org", surface="resources",
                        responseSHA256=components["proofResponse"], peers=["192.0.2.1:443"])
        self.index = dict(schema="P05_NYM_STAGE_JOURNAL_1", ownerAudit=value("audit"),
                          priorScopeID=self.old["scopeID"], priorRunID=str(uuid.uuid4()),
                          priorQuestionSHA256=value("prior"), priorEpoch=str(uuid.uuid4()).upper(),
                          providerGeneration=str(uuid.uuid4()).upper())
        closure = dict(schema="P05_OBSERVED_CONTROL_CLOSURE_V1", runID=self.index["priorRunID"],
                       epoch=self.index["priorEpoch"], providerGeneration=self.index["providerGeneration"],
                       rootAuditTokenSHA256=self.index["ownerAudit"], mode="nym",
                       ownerControlClosed=True, preparationControlClosed=True, state="closed-deny-only")
        # Partial DTOs suffice for parser/correlation tests. These unsigned
        # bytes deliberately cannot pass the separate Swift signature check.
        stage = dict(schema="YNX_NYM_MEASUREMENT_CONTINUATION_1", sequence=2,
                     operation="nym-profile-init", components=components,
                     profileID="ynx-route-bundled-"+self.old["scopeID"],
                     previousRequestSHA256=m.stage_digest(self.old, self.index["priorRunID"]),
                     previousResultSHA256=value("previous result"),
                     previousRootClosureSHA256=m.digest(encoded(closure)))
        self.new = dict(self.old, purpose="nym-profile-init", scopeID=str(uuid.uuid4()), nymStage=b64(encoded(stage)))
        self.raw = encoded(self.new)
        self.index["digest"] = m.digest(self.raw)
        self.used = self.index["priorQuestionSHA256"].encode()
        self.marker = m.digest(self.raw).encode()

    def test_intake_requires_distinct_release_identifier_before_execution(self):
        opts = SimpleNamespace(team="ABCDEFGHIJ", intake_sha256=value("intake"))
        with patch.object(m, "verify_binary", side_effect=m.Refused("halt")) as check, \
                patch.object(m, "create_at"), patch.object(m, "run", side_effect=AssertionError), \
                self.assertRaises(m.Refused):
            m.stage_verified(opts, -1, Path("/never"), self.raw, b"x"*64, "nym.network-measurement.json")
        check.assert_called_once_with(m.INTAKE, opts.team, opts.intake_sha256,
                                      m.SERVICE_ID + ".evidence-intake")

    def test_wire(self):
        self.assertEqual(m.parse_scope(self.raw, "nym"), self.new)
        for bad in (self.raw + b"\n", self.raw[:-1]+b',"schema":"P05_MEASUREMENT_NETWORK_SCOPE_1"}',
                    encoded(dict(self.new, purpose="single-https-get")), encoded(dict(self.new, nymStage=None)),
                    encoded(dict(self.new, expiresAt=self.new["issuedAt"]+301)),
                    encoded(dict(self.new, expiresAt=self.new["issuedAt"])),
                    encoded(dict(self.new, schema="P05_MEASUREMENT_SCOPE_1")),
                    encoded(dict(self.new, schema="P05_ROUTE_EVIDENCE_1")),
                    encoded(dict(self.new, scopeID="../local")),
                    encoded(dict(self.new, surface="dns")), b"x"*8193):
            with self.assertRaises((m.Refused, ValueError, TypeError)):
                m.parse_scope(bad, "nym")
        with self.assertRaises(m.Refused):
            m.parse_scope(self.raw, "tor")

    def test_envelope_boundaries(self):
        for invalid in (b"", b"x"*63, b"x"*65):
            with self.assertRaises(m.Refused):
                m.envelope(encoded(dict(payload=b64(self.raw), signature=b64(invalid))))
        with self.assertRaises(m.Refused):
            m.envelope(encoded(dict(payload=b64(self.raw), signature=b64(b"x"*64), purpose="new")))

    def test_review_correlation_only(self):
        m.correlate(self.old, self.new, self.raw, encoded(self.index), self.used, self.marker)
        for field in m.INDEX:
            changed = dict(self.index)
            changed[field] = {"priorScopeID": str(uuid.uuid4()), "priorRunID": str(uuid.uuid4()),
                              "priorEpoch": str(uuid.uuid4()).upper(),
                              "providerGeneration": str(uuid.uuid4()).upper()}.get(field, value("changed"))
            with self.assertRaises((m.Refused, ValueError)):
                m.correlate(self.old, self.new, self.raw, encoded(changed), self.used, self.marker)
        for used, marker in ((b"", self.marker), (self.used, b"broken"), (self.marker, self.used)):
            with self.assertRaises(m.Refused):
                m.correlate(self.old, self.new, self.raw, encoded(self.index), used, marker)

    def test_no_changed_inheritance(self):
        for field, change in (("expiresAt", self.new["expiresAt"]+1), ("issuedAt", self.new["issuedAt"]-1),
                              ("deviceBinding", value("elsewhere")), ("host", "other.example.org"),
                              ("buildNumber", "80"), ("parentCodeHash", "f"*40), ("purpose", "nym-runtime-proof")):
            changed = dict(self.old)
            changed[field] = change
            with self.assertRaises(m.Refused):
                m.correlate(changed, self.new, self.raw, encoded(self.index), self.used, self.marker)

    def test_stale_full_stage_or_missing_journal(self):
        old_id, new_id = self.old["scopeID"], self.new["scopeID"]
        files = {old_id: self.used, old_id + ".next": self.marker, new_id + ".request.json": self.raw,
                 new_id + ".index": encoded(self.index)}
        for invalid in files:
            altered = dict(files)
            altered[invalid] = b"{}"
            with patch.object(m.os, "listdir", return_value=list(altered)), \
                    patch.object(m, "read_at", side_effect=lambda _, name, *args: altered[name]), \
                    self.assertRaises((m.Refused, KeyError, ValueError)):
                m.successor_request(-1, self.old, self.marker.decode())
        stage = m.unpack(m.blob(self.new["nymStage"], 4096), 4096)
        for field in ("previousRootClosureSHA256", "previousRequestSHA256"):
            changed = dict(self.new, nymStage=b64(encoded(dict(stage, **{field: value("bad")}))))
            raw = encoded(changed)
            index = dict(self.index, digest=m.digest(raw))
            with self.assertRaises(m.Refused):
                m.correlate(self.old, changed, raw, encoded(index), self.used, index["digest"].encode())

    def test_preimage_and_replay(self):
        m.compare_current(None, "absent")
        m.compare_current(self.raw, m.digest(self.raw))
        for pair in ((self.raw, "absent"), (None, m.digest(self.raw)), (self.raw, value("other")), (None, "")):
            with self.assertRaises(m.Refused):
                m.compare_current(*pair)
        key = self.old["scopeID"]
        for collision in (key, key+".next", "seen-"+key, key+".index", key+".request.json"):
            def deny(_, name, **kw):
                return b"reserved" if name == collision else None
            with patch.object(m, "read_at", deny), self.assertRaises(m.Refused):
                m.check_unspent(1, 2, self.old)

    def test_metadata_refusals(self):
        base = dict(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_gid=0, st_nlink=1)
        for update in (dict(st_uid=1), dict(st_gid=80), dict(st_nlink=2),
                       dict(st_mode=stat.S_IFLNK | 0o600), dict(st_mode=stat.S_IFIFO | 0o600),
                       dict(st_mode=stat.S_IFREG | 0o640), dict(st_mode=stat.S_IFREG | 0o4600)):
            with self.assertRaises(m.Refused):
                m.validate_meta(SimpleNamespace(**dict(base, **update)))
        for leaf in ("..", "etc/file", "/absolute", "bad\0"):
            with self.assertRaises(m.Refused):
                m.check_name(leaf)

    def test_unknown_blocks_authority_only(self):
        for pending in (m.ISSUER_PENDING, m.KEY_PENDING, m.PAUSE, "nym-scope-transition.json"):
            with patch.object(m, "marker_exists", side_effect=lambda _, name: name == pending):
                for op in ("draft", "export", "install"):
                    with self.assertRaises(m.Refused):
                        m.allow_scope_action(-1, op, "nym")
                for op in ("revoke", "status", "service-check"):
                    m.allow_scope_action(-1, op, "nym")
        with patch.object(m.os, "stat", side_effect=PermissionError):
            with self.assertRaises(m.Refused):
                m.allow_scope_action(-1, "install", "tor")

    def test_protective_operations_never_clear_an_old_or_changed_marker(self):
        for name in (m.ISSUER_PENDING, "tor-scope-transition.json", "nym-scope-transition.json"):
            with patch.object(m, "marker_exists", return_value=True), \
                    patch.object(m, "create_at", side_effect=AssertionError), \
                    patch.object(m, "read_at", side_effect=AssertionError), \
                    patch.object(m, "move", side_effect=AssertionError):
                owned = m.begin_protection(-1, name, b"request")
                self.assertIsNone(owned)
                m.finish_protection(-1, owned, -1, "archive")
            with patch.object(m, "marker_exists", return_value=False), \
                    patch.object(m, "create_at") as create, \
                    patch.object(m, "read_at", return_value=b"other"), \
                    patch.object(m, "move", side_effect=AssertionError):
                owned = m.begin_protection(-1, name, b"request")
                create.assert_called_once_with(-1, name, b"request")
                with self.assertRaises(m.Refused):
                    m.finish_protection(-1, owned, -1, "archive")

    def test_marker_symlink_blocks_without_following(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.symlink("missing", Path(tmp) / m.ISSUER_PENDING)
            fd = os.open(tmp, m.DIRECTORY)
            try:
                self.assertEqual(m.barriers(fd, "tor"), [m.ISSUER_PENDING])
                m.allow_scope_action(fd, "revoke", "tor")
                self.assertTrue((Path(tmp) / m.ISSUER_PENDING).is_symlink())
            finally:
                os.close(fd)

    def test_status_stale_and_cli(self):
        with self.assertRaises(m.Refused):
            m.get_options(["revoke", "--mode", "nym", "--team", "ABCDEFGHIJ", "--service-sha256", value("svc"),
                           "--expect", "absent"])
        output = io.StringIO()
        with contextlib.redirect_stderr(output):
            self.assertEqual(m.main(["status", "--mode", "should-never-appear"]), 1)
        self.assertNotIn("should-never-appear", output.getvalue())

    def test_no_root_writes_or_processes(self):
        # Never grant or emulate authority, even under a root CI process.
        with contextlib.ExitStack() as stack:
            if os.getuid() == 0:
                stack.enter_context(patch.object(m.os, "getuid", return_value=1))
            runner = stack.enter_context(patch.object(m.subprocess, "run", side_effect=AssertionError))
            opened = stack.enter_context(patch.object(m.os, "open", side_effect=AssertionError))
            error = stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
            self.assertEqual(m.main(["status", "--mode", "nym"]), 1)
            self.assertIn("macos-administrator-required", error.getvalue())
            for fn, args in ((m.create_at, (-1, "file", self.raw)), (m.move, (-1, "old", -1, "new", m.SWAP)),
                             (m.run, (["never"],))):
                with self.assertRaises(m.Refused):
                    fn(*args)
            runner.assert_not_called()
            opened.assert_not_called()

    @unittest.skipUnless(sys.platform == "darwin" and os.getuid() != 0, "unprivileged Darwin-only metadata")
    def test_local_acl_parser_and_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base/"sample").write_bytes(b"sample")
            os.link(base/"sample", base/"link")
            os.symlink(base/"sample", base/"second")
            fd = os.open(base, m.DIRECTORY)
            try:
                m.no_acl(fd)
                for name in ("link", "second"):
                    with self.assertRaises(m.Refused):
                        m.read_at(fd, name)
            finally:
                os.close(fd)


if __name__ == "__main__":
    unittest.main()
