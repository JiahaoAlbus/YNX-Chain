"""Contract controls for the selected synthetic owner frame CI step."""
import importlib.util
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('selected_frame', ROOT / 'scripts/verify/pq-selected-frame-safe-check.py')
selected = importlib.util.module_from_spec(spec)
spec.loader.exec_module(selected)


class SelectedFrameSafeCI(unittest.TestCase):
    def test_exact_cases_and_both_original_jobs(self):
        names = [name for cases in selected.GROUPS.values() for name in cases]
        self.assertEqual(len(names), 5)
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(selected.GROUPS['internal/consensus'], ['TestPQLabSelectedOpenPublicNoWhole'])
        for package, cases in selected.GROUPS.items():
            source = '\n'.join(path.read_text() for path in (ROOT / package).glob('*test.go'))
            for name in cases:
                self.assertEqual(source.count('func ' + name + '('), 1)
        workflow = (ROOT / '.github/workflows/chain-core.yml').read_text()
        hook = ('        run: |\n'
                '          python3 -B -m unittest discover -s scripts/verify -p test_pq_selected_frame_safe_ci.py -v\n'
                '          python3 -B scripts/verify/pq-selected-frame-safe-check.py\n')
        for job in ('integration-state-capture', 'verify'):
            block = re.findall(r'(?ms)^  ' + job + r':\n.*?(?=^  [A-Za-z0-9_-]+:\n|\Z)', workflow)
            self.assertEqual(len(block), 1)
            self.assertEqual(block[0].count(hook), 1)
        for path in ('scripts/verify/pq-selected-frame-safe-check.py', 'scripts/verify/test_pq_selected_frame_safe_ci.py'):
            self.assertEqual(workflow.count('      - "' + path + '"\n'), 2)

    def test_gate_rejects_missing_duplicate_skipped_and_foreign(self):
        package = 'internal/ynxbatch'
        identity = 'github.com/JiahaoAlbus/YNX-Chain/' + package
        names = selected.GROUPS[package]
        rows = ([{'Action': 'start', 'Package': identity}] +
                [{'Action': action, 'Package': identity, 'Test': name}
                 for name in names for action in ('run', 'pass')] +
                [{'Action': 'pass', 'Package': identity}])
        def stream(events):
            return b''.join((json.dumps(event) + '\n').encode() for event in events)
        self.assertEqual(selected.original.validate(stream(rows), package, names)['testsRun'], 4)
        for changed in (rows[:-2] + rows[-1:], rows + [rows[1]],
                        rows + [{'Action': 'skip', 'Package': identity, 'Test': names[0]}],
                        rows + [{'Action': 'fail', 'Package': identity, 'Test': names[0] + '/late'}],
                        rows + [{'Action': 'output', 'Package': 'foreign'}]):
            with self.assertRaises(RuntimeError):
                selected.original.validate(stream(changed), package, names)


if __name__ == '__main__':
    unittest.main()
