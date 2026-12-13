"""Unsigned DATA-only file-integrity controls; never creates evidence acceptance.

Run: python3 -B apps/browser/privacy-routing/approval-service/test_verify_observation_files.py
The synthetic reports deliberately have non-production outcome/source values and
zero signature bytes. Swift evidence-intake would reject them. No signer, key,
network, qualification, process capability or original evidence is used.
"""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / 'verify_observation_files.py'
spec = importlib.util.spec_from_file_location('observation_file_checker', SCRIPT)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


class ObservationFileTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='ynx-observation-files-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.archive = self.root / 'archive'
        self.archive.mkdir(mode=0o700)
        self.report = self.root / 'report.json'
        self.body_marker = b'synthetic private observation, never print this body'
        self.observations = {}
        checks = []
        for index, surface in enumerate(sorted(tool.SURFACES)):
            raw = self.body_marker + str(index).encode()
            pin = digest(raw)
            path = self.archive / pin
            path.write_bytes(raw)
            path.chmod(0o600)
            self.observations[surface] = path
            checks.append({'surface': surface, 'result': 'NOT_REVIEWED_DATA',
                           'source': 'test-data-not-installed', 'deviceBinding': 'a' * 64,
                           'bindingSHA256': 'b' * 64, 'observationSHA256': pin,
                           'observedAt': 1, 'firstCause': {'state': 'none'}})
        self.payload = {'schema': 'P05_ROUTE_EVIDENCE_1', 'source': 'test-data-not-installed',
                        'deviceBinding': 'a' * 64,
                        'binding': {'mode': 'nym', 'team': 'DATA000001',
                                    'bundleID': 'com.ynxweb4.browser.route.nym',
                                    'browserSHA256': 'c' * 64, 'browserCodeHash': 'd' * 40,
                                    'helperSHA256': 'e' * 64, 'providerSHA256': 'f' * 64,
                                    'osBuild': 'synthetic-data-only'},
                        'issuedAt': 2, 'expiresAt': 3, 'checks': checks}
        self.write_report()

    def write_report(self):
        envelope = {'schema': 'P05_ROUTE_EVIDENCE_ENVELOPE_1',
                    'payload': base64.b64encode(encoded(self.payload)).decode(),
                    'signature': base64.b64encode(bytes(64)).decode()}
        self.report.write_bytes(encoded(envelope))
        self.report.chmod(0o600)
        self.pin = digest(self.report.read_bytes())

    def verify(self):
        return tool.verify(str(self.report), self.pin, str(self.archive))

    def rejects(self, reason):
        with self.assertRaisesRegex(tool.VerificationError, '^' + reason + '$'):
            self.verify()

    def resolved(self):
        refs = []
        for body in [b'synthetic original failure record', b'synthetic repair and retest record']:
            pin = digest(body)
            path = self.archive / pin
            path.write_bytes(body)
            path.chmod(0o600)
            refs.append(pin)
        self.payload['checks'][0]['firstCause'] = {
            'state': 'resolved', 'recordSHA256': refs[0], 'resolutionSHA256': refs[1]}
        self.write_report()
        return refs

    def test_matches_actual_swift_fifteen_surface_names(self):
        swift = (HERE / 'Evidence.swift').read_text()
        block = swift.split('static let requiredSurfaces = [', 1)[1].split('].sorted()', 1)[0]
        self.assertEqual(set(re.findall(r'"([A-Za-z0-9]+)"', block)), tool.SURFACES)
        self.assertEqual(len(tool.SURFACES), 15)

    def test_fifteen_raw_files_and_resolved_originals_match_without_any_approval(self):
        self.resolved()
        result = self.verify()
        self.assertEqual(result['status'], 'REFERENCED_FILE_BYTES_MATCH_ONLY')
        self.assertEqual(result['observationReferences'], 15)
        self.assertEqual(result['resolvedFirstCauses'], 1)
        self.assertEqual(result['uniqueFilesChecked'], 17)
        self.assertFalse(result['signatureChecked'])
        self.assertFalse(result['semanticApprovalChecked'])
        self.assertFalse(result['artifactAndDeviceBindingChecked'])
        self.assertFalse(result['qualificationGranted'])
        text = json.dumps(result)
        self.assertNotIn('PASS', text)
        self.assertNotIn('synthetic private', text)
        self.assertNotIn('DATA000001', text)
        self.assertNotIn(str(self.archive), text)

    def test_none_state_needs_no_failure_file_and_shared_hash_is_not_new_evidence(self):
        self.assertEqual(self.verify()['uniqueFilesChecked'], 15)
        first = self.payload['checks'][0]['observationSHA256']
        last = self.payload['checks'][-1]['observationSHA256']
        self.payload['checks'][-1]['observationSHA256'] = first
        (self.archive / last).unlink()
        self.write_report()
        self.assertEqual(self.verify()['uniqueFilesChecked'], 14)
        self.assertFalse(self.verify()['semanticApprovalChecked'])

    def test_external_pin_is_of_exact_original_envelope_bytes(self):
        self.report.write_bytes(self.report.read_bytes() + b'\n')
        self.rejects('external-report-pin-mismatch')
        with self.assertRaisesRegex(tool.VerificationError, 'external-report-pin-required'):
            tool.verify(str(self.report), 'A' * 64, str(self.archive))

    def test_missing_or_extra_original_file_is_rejected(self):
        path = next(iter(self.observations.values()))
        raw = path.read_bytes()
        path.unlink()
        self.rejects('evidence-directory-reference-set-mismatch')
        path.write_bytes(raw)
        path.chmod(0o600)
        (self.archive / ('0' * 64)).write_bytes(b'unreferenced')
        self.rejects('evidence-directory-reference-set-mismatch')

    def test_same_filename_changed_observation_bytes_is_rejected(self):
        path = next(iter(self.observations.values()))
        path.write_bytes(path.read_bytes()[:-1] + b'x')
        self.rejects('observation-file-digest-mismatch')

    def test_resolved_first_cause_and_repair_files_are_mandatory(self):
        record, resolution = self.resolved()
        for pin in (record, resolution):
            path = self.archive / pin
            raw = path.read_bytes()
            path.unlink()
            self.rejects('evidence-directory-reference-set-mismatch')
            path.write_bytes(raw)
            path.chmod(0o600)
        path = self.archive / resolution
        path.write_bytes(b'changed resolution')
        self.rejects('observation-file-digest-mismatch')

    def test_unresolved_equal_digest_null_and_path_first_cause_fields_are_rejected(self):
        for cause in [{'state': 'pending'}, {'state': 'none', 'recordSHA256': None},
                      {'state': 'resolved', 'recordSHA256': 'a' * 64, 'resolutionSHA256': 'a' * 64},
                      {'state': 'resolved', 'recordSHA256': '../private-file', 'resolutionSHA256': 'b' * 64}]:
            with self.subTest(cause=cause), self.assertRaises(tool.VerificationError):
                self.payload['checks'][0]['firstCause'] = cause
                self.write_report()
                self.verify()

    def test_duplicate_missing_or_unknown_surface_and_boolean_time_are_rejected(self):
        self.payload['checks'][-1]['surface'] = self.payload['checks'][0]['surface']
        self.write_report()
        self.rejects('observation-surface-set-mismatch')
        self.payload['checks'][-1]['surface'] = 'unknown'
        self.write_report()
        self.rejects('observation-surface-set-mismatch')
        self.payload['checks'].pop()
        self.write_report()
        self.rejects('observation-surface-set-mismatch')

    def test_boolean_time_and_malformed_reference_digest_are_rejected(self):
        self.payload['checks'][0]['observedAt'] = True
        self.write_report()
        self.rejects('report-field-type-mismatch')
        self.payload['checks'][0]['observedAt'] = 1
        self.payload['checks'][0]['observationSHA256'] = '../escape'
        self.write_report()
        self.rejects('report-field-type-mismatch')

    def test_duplicate_json_and_noncanonical_base64_are_rejected(self):
        raw = self.report.read_bytes()
        self.report.write_bytes(raw[:-1] + b',"schema":"P05_ROUTE_EVIDENCE_ENVELOPE_1"}')
        self.pin = digest(self.report.read_bytes())
        self.rejects('duplicate-json-key')
        self.write_report()
        value = json.loads(self.report.read_bytes())
        value['signature'] += '='
        self.report.write_bytes(encoded(value))
        self.pin = digest(self.report.read_bytes())
        self.rejects('invalid-base64')

    def test_existing_symlink_hardlink_and_fifo_inputs_are_rejected(self):
        path = next(iter(self.observations.values()))
        raw = path.read_bytes()
        backing = self.root / 'backing'
        backing.write_bytes(raw)
        path.unlink()
        path.symlink_to(backing)
        self.rejects('input-file-access-rejected')
        path.unlink()
        os.link(backing, path)
        self.rejects('hard-linked-input')
        path.unlink()
        os.mkfifo(path, 0o600)
        self.rejects('unsupported-input-type')

    def test_report_and_archive_aliases_and_traversal_are_rejected(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.archive, target_is_directory=True)
        with self.assertRaises(tool.VerificationError):
            tool.verify(str(self.report), self.pin, str(alias))
        with self.assertRaisesRegex(tool.VerificationError, 'noncanonical-input-path'):
            tool.verify(str(self.root) + '/../' + self.root.name + '/report.json', self.pin, str(self.archive))
        alias.unlink()
        alias.symlink_to(self.report)
        with self.assertRaises(tool.VerificationError):
            tool.verify(str(alias), self.pin, str(self.archive))

    def test_directory_exclusivity_file_mode_and_resource_bounds_are_preserved(self):
        self.archive.chmod(0o755)
        self.rejects('evidence-directory-not-exclusive')
        self.archive.chmod(0o700)
        path = next(iter(self.observations.values()))
        path.chmod(0o666)
        self.rejects('unsafe-input-ownership-or-mode')
        path.chmod(0o600)
        with mock.patch.object(tool, 'FILE_MAXIMUM', 1):
            self.rejects('evidence-byte-limit')
        with mock.patch.object(tool, 'TOTAL_MAXIMUM', 1):
            self.rejects('evidence-byte-limit')

    def test_observed_metadata_drift_is_rejected_without_a_race_program(self):
        inode = next(iter(self.observations.values())).stat().st_ino
        original = tool.os.fstat
        seen = 0

        def changed(fd):
            nonlocal seen
            value = original(fd)
            if value.st_ino == inode:
                seen += 1
                if seen > 1:
                    fields = {name: getattr(value, name) for name in
                              ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_nlink', 'st_size',
                               'st_mtime_ns', 'st_ctime_ns')}
                    fields['st_ctime_ns'] += 1
                    return SimpleNamespace(**fields)
            return value

        with mock.patch.object(tool.os, 'fstat', changed):
            self.rejects('input-file-changed')

    def test_observed_namespace_mismatch_is_rejected_without_replacing_files(self):
        target = next(iter(self.observations.values())).name
        original = tool.os.stat

        def changed(path, *args, **kwargs):
            value = original(path, *args, **kwargs)
            if path == target and kwargs.get('follow_symlinks') is False:
                fields = {name: getattr(value, name) for name in
                          ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_nlink', 'st_size',
                           'st_mtime_ns', 'st_ctime_ns')}
                fields['st_ino'] += 1
                return SimpleNamespace(**fields)
            return value

        with mock.patch.object(tool.os, 'stat', changed):
            self.rejects('input-file-changed')

    def test_actual_cli_returns_only_integrity_status_and_nonzero_rejection(self):
        argv = [sys.executable, '-B', str(SCRIPT), '--report', str(self.report),
                '--report-sha256', self.pin, '--evidence-directory', str(self.archive)]
        child = subprocess.run(argv, capture_output=True, timeout=5)
        self.assertEqual(child.returncode, 0, child.stderr)
        record = json.loads(child.stdout)
        self.assertEqual(record['status'], 'REFERENCED_FILE_BYTES_MATCH_ONLY')
        self.assertFalse(record['qualificationGranted'])
        self.assertNotIn(self.body_marker, child.stdout + child.stderr)
        self.report.write_bytes(b'changed secret input')
        child = subprocess.run(argv, capture_output=True, timeout=5)
        self.assertEqual(child.returncode, 2)
        self.assertEqual(json.loads(child.stdout)['reason'], 'external-report-pin-mismatch')
        self.assertNotIn(b'changed secret input', child.stdout + child.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
