#!/usr/bin/env python3
"""Exact local synthetic frame/owner-open controls; no Whole or node."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('state_capture_check', ROOT / 'scripts/verify/pq-state-capture-check.py')
original = importlib.util.module_from_spec(spec)
spec.loader.exec_module(original)

GROUPS = {
    'internal/ynxbatch': [
        'TestDecodeSelectedFieldsMatchesOriginalAndDetaches',
        'TestDecodeSelectedFieldsPreservesAllFramingErrors',
        'TestDecodeSelectedFieldsRejectsInvalidSelectionWithoutCopies',
        'TestDecodeSelectedFieldsKeepsFullOwnerLimitAndCopyCost',
    ],
    'internal/consensus': ['TestPQLabSelectedOpenPublicNoWhole'],
}


def main():
    source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    if source != os.environ['GITHUB_SHA'] or subprocess.check_output(['git', 'status', '--porcelain'], cwd=ROOT).strip():
        raise RuntimeError('selected frame controls require exact clean workflow source')
    output = Path(os.environ['RUNNER_TEMP']) / 'pq-selected-frame-controls'
    output.mkdir()
    reports = []
    for package, names in GROUPS.items():
        log = output / (package.replace('/', '-') + '.jsonl')
        with log.open('xb') as stream:
            result = subprocess.run(['go', 'test', '-mod=readonly', '-json', '-p', '1', '-count=1',
                                     '-timeout=120s', '-run', '^(' + '|'.join(names) + ')$', './' + package],
                                    cwd=ROOT, stdout=stream)
        with log.open('rb') as stream:
            raw = stream.read(8 * 1024 * 1024 + 1)
        print(raw.decode(), end='', flush=True)
        if result.returncode:
            raise RuntimeError('selected frame command failed')
        reports.append(original.validate(raw, package, names))
    if sum(item['testsRun'] for item in reports) != 5:
        raise RuntimeError('selected frame control count changed')
    result = {'sourceCommit': source, 'groups': reports, 'testsRun': 5, 'skipped': 0,
              'successful': True, 'syntheticControlsOnly': True, 'normalNodeStarted': False,
              'runtimeQualification': False, 'independentFinality': False}
    with (output / 'RESULT.json').open('x') as stream:
        json.dump(result, stream, sort_keys=True)
        stream.write('\n')
    print(json.dumps(result, sort_keys=True), flush=True)


if __name__ == '__main__':
    main()
