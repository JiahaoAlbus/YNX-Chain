"""Controls for the original ledger return-value isolation CI stream."""
import copy
import json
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


if __name__ == '__main__':
    unittest.main()
