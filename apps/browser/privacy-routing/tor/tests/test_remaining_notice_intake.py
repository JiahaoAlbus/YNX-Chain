"""Final-three notice-byte delta only; actual saved originals, no vendor/network run.

Usage: test_remaining_notice_intake.py PRIOR_TOR NEW_TOR EVIDENCE CACHE ROOT_CRATE
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

TOR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOR))
import remaining_notice_intake as intake
import license_supply as gate
sys.path.insert(0, str(TOR.parents[1] / 'scripts'))
from privacy_backend_supply import read_supply


class FinalThreeOriginalNotices(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prior = read_supply('tor', PRIOR)
        cls.files = read_supply('tor', NEW)
        cls.ledger = json.loads(cls.files[gate.COVERAGE_PATH][0])
        cls.proofs = {p['name']: p for p in cls.ledger['remainingThreeNoticeResolution']['proofs']}

    def test_complete_notice_gate_still_grants_no_legal_or_production_approval(self):
        report = gate.require_release_license_coverage(self.files)
        self.assertEqual(report['coverageSHA256'], gate.COMPLETE_NOTICE_COVERAGE_SHA256)
        self.assertEqual(report['dependenciesWithNoticeBytes'], 431)
        self.assertEqual(report['unknownDependencies'], [])
        self.assertTrue(report['noticeCoverageComplete'])
        self.assertEqual(report['legalClearance'], 'UNKNOWN')
        self.assertFalse(report['productionIsolationAdmitted'])
        self.assertEqual(self.ledger['workspaceLicenseExceptions'],
                         json.loads(self.prior[gate.COVERAGE_PATH][0])['workspaceLicenseExceptions'])

    def test_objc_exact_submodule_sources_and_explicit_option_keep_sdk_caveat(self):
        for name in ['objc2-core-foundation', 'objc2-io-kit']:
            proof = self.proofs[name]
            self.assertEqual(proof['publishedVCS']['git']['sha1'], intake.OBJC_COMMIT)
            self.assertEqual(proof['generatedSubmoduleCommit'], intake.GENERATED)
            self.assertTrue(proof['sourceFilesMatchedToExactTrees'])
            refs = proof['noticeFiles']
            statement, terms = [self.files[ref][0] for ref in refs]
            self.assertIn(b'license, at your option.', statement)
            self.assertIn(b'unclear whether distributing derived works', statement)
            self.assertIn(b'http://www.apache.org/licenses/', terms)
            self.assertEqual(hashlib.sha256(terms).hexdigest(),
                             'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30')
        cf = self.proofs['objc2-core-foundation']['sourceFilesMatchedToExactTrees']
        self.assertIn('src/retained/forwarding_impls.rs', {p['path'] for p in cf})

    def test_void_same_version_source_matches_without_relicensing_published_expression(self):
        proof = self.proofs['void']
        self.assertTrue(proof['allPublishedFilesMatchReleaseTag'])
        self.assertEqual(proof['identicalRustGitBlobSHA1'], '3b6287c1b240756a2c6150e114c5bb4b1b2f0206')
        self.assertEqual(proof['licensedSameVersionSourceCommit'], intake.VOID_SOURCE)
        self.assertEqual(proof['publishedExpression'], 'MIT')
        self.assertEqual(proof['upstreamExpression'], 'MIT / Apache-2.0')
        self.assertEqual(proof['selectedCommonAlternative'], 'MIT')
        original = next(self.files[r][0] for r in proof['noticeFiles'] if 'LICENSE-MIT' in r)
        self.assertTrue(original.startswith(b'Copyright (c) 2015 The rust-void Developers\n'))
        self.assertIn(b'The above copyright notice and this permission notice', original)

    def test_vendor_manifest_configuration_and_modes_are_unchanged(self):
        for name in ['arti', 'lyrebird', 'manifest.json', 'public-bridges.json']:
            self.assertEqual(self.files[name], self.prior[name])
        self.assertEqual(len(self.files) - len(self.prior), 6)

    def test_changed_original_or_wrong_submodule_is_rejected(self):
        for name in ['inherited/Apache-2.0.txt', 'initial/objc-submodule-tree.body',
                     'source-links/void-head-Cargo-blob.body']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / 'evidence'
                shutil.copytree(EVIDENCE, path, ignore=lambda _d, names: [n for n in names if n in
                    {'Tor', 'candidate', 'resource-stage', 'consumer-source', 'source'}])
                with (path / name).open('ab') as out:
                    out.write(b'changed')
                with self.assertRaisesRegex(ValueError, 'byte mismatch'):
                    intake.prepare(PRIOR / gate.COVERAGE_PATH, path, CACHE, ROOT_CRATE)

    def test_wrong_locked_crate_is_rejected_before_candidate_output(self):
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp)
            name = 'objc2-core-foundation-0.3.2.crate'
            (cache / name).write_bytes((CACHE / name).read_bytes() + b'changed')
            with self.assertRaisesRegex(ValueError, 'byte mismatch'):
                intake.prepare(PRIOR / gate.COVERAGE_PATH, EVIDENCE, cache, ROOT_CRATE)

    def test_missing_notice_or_self_rehashed_substitute_and_ledger_only_swap_refuse(self):
        reference = self.proofs['void']['noticeFiles'][0]
        for mode in ['missing', 'changed', 'ledgerOnly']:
            with self.subTest(mode=mode):
                files = dict(self.files)
                if mode == 'missing':
                    del files[reference]
                elif mode == 'changed':
                    data = files[reference][0] + b'changed'
                    files[reference] = data, 0o644, hashlib.sha256(data).hexdigest()
                else:
                    files = dict(self.prior)
                    files[gate.COVERAGE_PATH] = self.files[gate.COVERAGE_PATH]
                with self.assertRaises(ValueError):
                    gate.require_release_license_coverage(files)

    def test_previous_supply_does_not_inherit_complete_status(self):
        with self.assertRaises(gate.LicenseCoverageUnavailable) as error:
            gate.require_release_license_coverage(self.prior)
        self.assertEqual(len(error.exception.report['unknownDependencies']), 3)
        changed = dict(self.files)
        ledger = json.loads(changed[gate.COVERAGE_PATH][0]); ledger['legalClearance'] = 'APPROVED'
        raw = intake.encode(ledger)
        changed[gate.COVERAGE_PATH] = raw, 0o644, hashlib.sha256(raw).hexdigest()
        with self.assertRaisesRegex(ValueError, 'unreviewed'):
            gate.require_release_license_coverage(changed)


if __name__ == '__main__':
    if len(sys.argv) < 6:
        raise SystemExit(__doc__)
    PRIOR, NEW, EVIDENCE, CACHE, ROOT_CRATE = map(Path, sys.argv[1:6]); del sys.argv[1:6]
    unittest.main()
