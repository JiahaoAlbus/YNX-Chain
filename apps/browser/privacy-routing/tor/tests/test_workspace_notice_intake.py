"""Only the exact workspace notice increment; no build, signature or vendor run."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

TOR = Path(__file__).resolve().parents[1]

def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec); spec.loader.exec_module(value)
    return value

gate = module('workspace_notice_gate', TOR / 'license_supply.py')
intake = module('workspace_notice_intake', TOR / 'workspace_notice_intake.py')
sys.path.insert(0, str(TOR.parents[1] / 'scripts'))
from privacy_backend_supply import read_supply


class WorkspaceNoticeIncrement(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.old = read_supply('tor', SUPPLY)
        cls.report = json.loads((CANDIDATE / 'NOTICE-INTAKE.json').read_bytes())
        cls.files = dict(cls.old)
        for relative in [gate.COVERAGE_PATH] + [p['destinationRelative'] for p in cls.report['appendRecipe']]:
            data = (CANDIDATE / relative).read_bytes()
            cls.files[relative] = (data, 0o644, hashlib.sha256(data).hexdigest())
        cls.ledger = json.loads(cls.files[gate.COVERAGE_PATH][0])

    def test_new_exact_originals_cover_root_and_49_workspace_packages(self):
        result = gate.inspect_supply_license_materials(self.files)
        self.assertEqual(result['coverageSHA256'], gate.WORKSPACE_COVERAGE_SHA256)
        self.assertEqual(result['dependenciesWithNoticeBytes'], 428)
        self.assertEqual(result['rootArtiLicense'], 'BYTES_PRESENT')
        selected = self.report['workspacePackages']
        self.assertEqual(len(selected), 49)
        materials = {x['path']: x for x in self.ledger['materials']}
        for package in selected:
            self.assertEqual(package['publishedVCS']['git']['sha1'], intake.COMMIT)
            self.assertEqual(package['declaredSPDX'], 'MIT OR Apache-2.0')
            self.assertEqual(package['noticeFiles'], self.ledger['arti']['rootLicenseFiles'])
            self.assertEqual(len(package['noticeFiles']), 2)
            for ref in package['noticeFiles']:
                self.assertEqual(materials[ref]['origin']['publishedCommit'], intake.COMMIT)

    def test_remaining_three_refuse_formal_release_not_complete(self):
        with self.assertRaises(gate.LicenseCoverageUnavailable) as failure:
            gate.require_release_license_coverage(self.files)
        report = failure.exception.report
        self.assertEqual({(x['name'], x['version']) for x in report['unknownDependencies']}, intake.REMAINING)
        self.assertFalse(report['noticeCoverageComplete'])
        self.assertFalse(report['productionIsolationAdmitted'])
        self.assertEqual(report['legalClearance'], 'UNKNOWN')

    def test_optional_lgpl_source_exceptions_retained_without_target_expansion(self):
        scope = self.ledger['workspaceLicenseExceptions']
        self.assertTrue(scope['presentInFullCargoLock'])
        self.assertFalse(scope['presentInSelectedTargetClosure'])
        refs = scope['originalDocuments']
        self.assertEqual(len(refs), 5)
        for ref in refs:
            self.assertIn(ref, self.files)
        readme = next(self.files[r][0] for r in refs if 'README.md' in r)
        self.assertIn(b'crates/equix', readme)
        self.assertIn(b'crates/hashx', readme)
        self.assertEqual(len(self.ledger['arti']['closure']['packages']), 431)

    def test_new_material_is_not_inherited_by_old_supply_or_ledger_only_swap(self):
        baseline = gate.inspect_supply_license_materials(self.old)
        self.assertEqual(baseline['coverageSHA256'], gate.COVERAGE_SHA256)
        self.assertEqual(len(baseline['unknownDependencies']), 57)
        mixed = dict(self.old); mixed[gate.COVERAGE_PATH] = self.files[gate.COVERAGE_PATH]
        with self.assertRaises(ValueError):
            gate.inspect_supply_license_materials(mixed)

    def test_missing_or_self_rehashed_changed_original_is_rejected(self):
        ref = self.ledger['arti']['rootLicenseFiles'][0]
        missing = dict(self.files); del missing[ref]
        with self.assertRaises(ValueError):
            gate.inspect_supply_license_materials(missing)
        changed = dict(self.files); data = self.files[ref][0] + b'\nchanged\n'
        changed[ref] = data, 0o644, hashlib.sha256(data).hexdigest()
        with self.assertRaises(ValueError):
            gate.inspect_supply_license_materials(changed)

    def test_claimed_complete_or_substituted_workspace_ledger_is_unreviewed(self):
        altered = json.loads(self.files[gate.COVERAGE_PATH][0]); altered['noticeCoverageComplete'] = True
        raw = intake.encode(altered); files = dict(self.files)
        files[gate.COVERAGE_PATH] = raw, 0o644, hashlib.sha256(raw).hexdigest()
        with self.assertRaisesRegex(ValueError, 'unreviewed'):
            gate.inspect_supply_license_materials(files)

    def test_signed_source_contract_can_select_only_reviewed_new_notice_pin(self):
        # Structural source contract only: these DATA are not a signature receipt.
        contract = module('workspace_notice_source_contract', TOR / 'build_contract.py')
        value = contract.original_contract()
        value.update(schema='ynx-bundled-tor-signed-v2',
            preSignArtiSHA256=contract.ORIGINAL_ARTI, preSignLyrebirdSHA256=contract.ORIGINAL_PT,
            artiSHA256='1' * 64, lyrebirdSHA256='2' * 64,
            artiIdentifier='example.arti', lyrebirdIdentifier='example.lyrebird',
            artiCDHash='1' * 40, lyrebirdCDHash='2' * 40, signingTeamIdentifier='TEST123456',
            artiProjectionSHA256='3' * 64, lyrebirdProjectionSHA256='4' * 64,
            noticeCoverageSHA256=gate.WORKSPACE_COVERAGE_SHA256)
        result = contract.read_contract(contract.encoded(value))
        self.assertEqual(result['noticeCoverageSHA256'], gate.WORKSPACE_COVERAGE_SHA256)
        value['noticeCoverageSHA256'] = '9' * 64
        with self.assertRaisesRegex(ValueError, 'unreviewed-tor-notice-ledger'):
            contract.read_contract(contract.encoded(value))

    def test_wrong_commit_redirect_or_unreaped_receipt_is_not_source_evidence(self):
        url = intake.PRIMARY + 'LICENSE-MIT'
        receipts = json.loads((EVIDENCE / 'PRIMARY-FETCH.json').read_bytes())
        for mutation in ['commit', 'redirect', 'unreaped']:
            changed = json.loads(json.dumps(receipts))
            row = next(r for r in changed['requests'] if r['url'] == url)
            if mutation == 'commit': row['url'] = url.replace(intake.COMMIT, 'main')
            if mutation == 'redirect': row['stdout'] = '200\nhttps://example.invalid/LICENSE-MIT\n'
            if mutation == 'unreaped': row['reaped'] = False
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp); (path / 'receipt.json').write_text(json.dumps(changed))
                with self.assertRaises(ValueError):
                    intake.receipt(path, 'receipt.json', url, intake.ORIGINALS['LICENSE-MIT'][2])


if __name__ == '__main__':
    if len(sys.argv) < 4:
        raise SystemExit('usage: test_workspace_notice_intake.py ORIGINAL_TOR_SUPPLY NEW_CANDIDATE SAVED_PRIMARY_EVIDENCE')
    SUPPLY, CANDIDATE, EVIDENCE = map(Path, sys.argv[1:4]); del sys.argv[1:4]
    unittest.main()
