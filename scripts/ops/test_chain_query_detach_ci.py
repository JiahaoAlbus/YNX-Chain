"""Controls for the original ledger return-value isolation CI stream."""
import ast
import copy
import json
import re
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts/verify'))
import chain_query_detach_check as check


def stream(rows):
    return b''.join((json.dumps(row) + '\n').encode() for row in rows)


def valid_events():
    rows = [{'Action': 'start', 'Package': check.PACKAGE}]
    for parent, children in check.CHILDREN.items():
        rows.append({'Action': 'run', 'Package': check.PACKAGE, 'Test': parent})
        for child in children:
            for action in ('run', 'pass'):
                rows.append({'Action': action, 'Package': check.PACKAGE, 'Test': parent + '/' + child})
        rows.append({'Action': 'pass', 'Package': check.PACKAGE, 'Test': parent})
    rows.append({'Action': 'pass', 'Package': check.PACKAGE})
    return rows


class ChainQueryDetachCIControls(unittest.TestCase):
    def test_account_activity_ci_requires_each_original_event(self):
        raw = (ROOT / '.github/workflows/chain-core.yml').read_text()
        job = raw.split('  integration-ide-fee:\n', 1)[1].split('\n  contract-tooling-scope:', 1)[0]
        self.assertEqual(job.count('      - name: Verify bounded account activity observations\n'), 1)
        step = job.split('      - name: Verify bounded account activity observations\n', 1)[1].split('\n      - name:', 1)[0]
        self.assertNotIn('continue-on-error:', step)
        self.assertIn('from chain_query_detach_check import validate', step)
        self.assertIn('if ! go test -mod=readonly -json -p 1 -count=1', step)
        expected = {
            'TestGatewayAccountActivityOriginalHistoryContinuation': ('source', 'head', 'other-account', 'member-without-outer', 'upper-below-migration', 'duplicate-page'),
            'TestGatewayAccountActivityRequiresSnapshot': (),
            'TestGatewayAccountActivityAdmissionBounded': (),
            'TestGatewayAccountActivityLoopbackHTTP': ('first_continuation', 'unknown_oversize', 'busy_cancel'),
            'TestGatewayAccountActivityExactIntegers': ('closed_original_schema', 'all_original_fields_and_boundaries', 'loopback_negotiation_and_continuation'),
            'TestGatewayAccountActivityUnknownOuterKeepsContinuation': (),
            'TestGatewayAccountActivityMixedWholeContinuation': ('missing_original_index', 'duplicate_original_index'),
            'TestGatewayAccountActivityRejectsReorderedRowsAndOversize': ('swap-current-next', 'swap-previous-current'),
            'TestGatewayAccountActivityRejectsRedirectAndAbsentIndex': ('comet-missing-index', 'comet-missing-index-zero', 'comet-duplicate-index', 'comet-redirect', 'block-redirect'),
            'TestGatewayTransactionHistoryLargePageContinuation': (),
        }
        assignment = step.split('          children = ', 1)[1].split('\n          validate(', 1)[0]
        self.assertEqual(ast.literal_eval(assignment), expected)
        selector = re.search(r"tests='([^']+)'", step).group(1)
        self.assertTrue(all(re.fullmatch(selector, name) for name in expected))
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway'
        rows = [{'Action': 'start', 'Package': package}]
        for name, children in expected.items():
            rows.append({'Action': 'run', 'Package': package, 'Test': name})
            for child in children:
                rows.extend({'Action': action, 'Package': package, 'Test': name + '/' + child} for action in ('run', 'pass'))
            rows.append({'Action': 'pass', 'Package': package, 'Test': name})
        rows.append({'Action': 'pass', 'Package': package})
        check.validate(stream(rows), package, expected)
        for changed in ([rows[0], rows[-1]], rows[:-1] + [{'Action':'skip','Package':package,'Test':next(iter(expected))}] + rows[-1:]):
            with self.assertRaises(ValueError):
                check.validate(stream(changed), package, expected)
        new_test = 'TestGatewayAccountActivityExactIntegers'
        missing = [row for row in rows if row.get('Test') != new_test and not row.get('Test', '').startswith(new_test + '/')]
        missing_schema = [row for row in rows if row.get('Test') != new_test + '/closed_original_schema']
        skipped = rows[:-1] + [{'Action': 'skip', 'Package': package, 'Test': new_test + '/all_original_fields_and_boundaries'}] + rows[-1:]
        for changed in (missing, missing_schema, skipped):
            with self.assertRaises(ValueError):
                check.validate(stream(changed), package, expected)

    def test_workflow_selects_and_requires_the_controls(self):
        raw = (ROOT / '.github/workflows/chain-core.yml').read_text()
        for path in ('scripts/verify/chain_query_detach_check.py', 'scripts/ops/test_chain_query_detach_ci.py'):
            self.assertEqual(raw.count('      - "' + path + '"\n'), 2)
        job = raw.split('  integration-state-capture:\n', 1)[1].split('\n  integration-ide-fee:', 1)[0]
        self.assertEqual(job.count('python3 -B -m unittest scripts.ops.test_chain_query_detach_ci -v'), 1)
        self.assertEqual(job.count('python3 -B scripts/verify/chain_query_detach_check.py'), 1)
        self.assertNotIn('continue-on-error:', job)
        self.assertEqual(job.count('\n    if:'), 1)
        self.assertNotIn('\n        if:', job)

    def test_exact_event_set_rejects_missing_duplicate_skip_and_foreign(self):
        original = valid_events()
        check.validate(stream(original))
        child = next(i for i, row in enumerate(original) if '/' in row.get('Test', '') and row['Action'] == 'run')
        mutations = [original[:child] + original[child + 1:], original[:-1] + [original[child]] + original[-1:],
                     original[:-1] + [{'Action': 'skip', 'Package': check.PACKAGE, 'Test': 'hidden'}] + original[-1:],
                     original[:-1] + [{'Action': 'output', 'Package': 'foreign/package'}] + original[-1:],
                     original[:-1] + [{'Action': 'pause', 'Package': check.PACKAGE, 'Test': original[child]['Test']}] + original[-1:]]
        missing_package = copy.deepcopy(original)
        del missing_package[child]['Package']
        mutations.append(missing_package)
        mutations.append(original[:-1] + [{'Action': 'output', 'ImportPath': 'foreign/module', 'Output': 'unexpected'}] + original[-1:])
        for rows in mutations:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                check.validate(stream(rows))

    def test_child_outside_parent_truncation_and_late_output_fail(self):
        original = valid_events()
        rows = copy.deepcopy(original)
        parent = next(i for i, row in enumerate(rows) if row.get('Test') == 'TestQueryResultsDoNotAliasLedger' and row['Action'] == 'pass')
        child = next(i for i, row in enumerate(rows) if row.get('Test') == 'TestQueryResultsDoNotAliasLedger/transaction' and row['Action'] == 'pass')
        rows.insert(parent + 1, rows.pop(child))
        for data in (stream(rows), stream(original)[:-1], stream(original + [{'Action': 'output', 'Package': check.PACKAGE}])):
            with self.subTest(data=data[-80:]), self.assertRaises(ValueError):
                check.validate(data)

    def test_other_package_keeps_its_own_exact_test_set(self):
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/api'
        names = check.GROUPS['internal/api']
        rows = [{'Action': 'start', 'Package': package}]
        rows += [{'Action': action, 'Package': package, 'Test': name} for name in names for action in ('run', 'pass')]
        rows.append({'Action': 'pass', 'Package': package})
        check.validate(stream(rows), package, names)
        with self.assertRaises(ValueError):
            check.validate(stream(rows), check.PACKAGE, names)

    def test_ethereum_original_identity_ci_requires_every_route_and_response(self):
        raw = (ROOT / '.github/workflows/chain-core.yml').read_text()
        job = raw.split('  integration-ide-fee:\n', 1)[1].split('\n  contract-tooling-scope:', 1)[0]
        self.assertEqual(job.count('      - name: Verify PQ Ethereum original read identity\n'), 1)
        step = job.split('      - name: Verify PQ Ethereum original read identity\n', 1)[1].split('\n      - name:', 1)[0]
        self.assertNotIn('if:', step)
        self.assertNotIn('continue-on-error:', step)
        self.assertIn('-run "$tests" ./internal/bftgateway', step)
        self.assertIn('from chain_query_detach_check import validate', step)
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway'
        parent = 'TestPQEthereumUnknownPreservesRequestedReadIdentity'
        for name in (parent, 'TestPQEthereumGatewayFullMemberTypesOriginalAndColdRead',
                     'TestPQEthereumGatewayUnknownReadsOriginalWithoutResubmission',
                     'TestPQEthereumGatewayRejectsChangedIndexGasTypeAndFee'):
            self.assertEqual(step.count(name), 2)
        cases = tuple(kind + '_' + route for kind in ('empty', 'malformed', 'other-valid-envelope') for route in ('native', 'abci'))
        for case in cases:
            self.assertIn("'" + case + "'", step)
        expected = {parent: cases, 'TestPQEthereumGatewayFullMemberTypesOriginalAndColdRead': (),
                    'TestPQEthereumGatewayUnknownReadsOriginalWithoutResubmission': (),
                    'TestPQEthereumGatewayRejectsChangedIndexGasTypeAndFee': (
                        'original-index', 'block-order', 'block-gas', 'type', 'fee', 'missing-original')}
        assignment = step.split('          children = ', 1)[1].split('\n          validate(', 1)[0]
        self.assertEqual(ast.literal_eval(assignment), expected)
        rows = [{'Action': 'start', 'Package': package}]
        for name, children in expected.items():
            rows.append({'Action': 'run', 'Package': package, 'Test': name})
            for child in children:
                rows.extend({'Action': action, 'Package': package, 'Test': name + '/' + child} for action in ('run', 'pass'))
            rows.append({'Action': 'pass', 'Package': package, 'Test': name})
        rows.append({'Action': 'pass', 'Package': package})
        check.validate(stream(rows), package, expected)
        for changed in (rows[:3] + rows[4:], rows[:-1] + [rows[2]] + rows[-1:],
                        rows[:-1] + [{'Action': 'skip', 'Package': package, 'Test': parent + '/extra'}] + rows[-1:]):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                check.validate(stream(changed), package, expected)


if __name__ == '__main__':
    unittest.main()
