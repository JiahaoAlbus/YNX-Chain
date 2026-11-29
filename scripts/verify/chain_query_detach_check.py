#!/usr/bin/env python3
"""Run the ledger return-value isolation controls on this exact CI source."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = 'github.com/JiahaoAlbus/YNX-Chain/internal/chain'
CHILDREN = {
    'TestQueryResultsDoNotAliasLedger': ('transaction', 'durability', 'recent', 'latest', 'height', 'hash', 'logs', 'produced'),
    'TestPendingQueryResultsDoNotAliasLedger': (),
    'TestNonDurableQueryResultsDoNotAliasLedger': ('memory_only', 'uncertain'),
    'TestQueryClonePreservesNilAndTime': (),
    'TestMutationResultsDoNotAliasLedger': ('faucet', 'faucet_replay', 'faucet_batch', 'transfer', 'signed', 'signed_replay'),
    'TestDetachedQueryConcurrentMutation': (),
    'TestPQOriginalResultsDoNotAliasLedger': ('migration', 'transfer', 'action_stake', 'revocation'),
    'TestPQRevocationUncertainResultsDoNotAliasLedger': (),
    'TestLatestBlockPositionMatchesCommitted': (),
    'TestResourceOriginalResultsDoNotAliasLedger': ('resource_pool_create', 'resource_pool_fund', 'resource_pool_policy_update', 'resource_pool_status_update', 'resource_sponsorship_consume'),
    'TestResourceUnknownResultAndSliceShape': (),
    'TestPQResourceOriginalReplayDoesNotAliasLedger': ('resource_delegation_create', 'resource_rental_create'),
}
GROUPS = {
    'internal/chain': CHILDREN,
    'internal/api': {'TestEVMRPCSubset': (), 'TestEVMRPCBatch': ()},
    'cmd/ynx-chaind': {'TestReplicationPollingReportsFailureRecoveryAndRestart': ()},
}


def validate(raw, package=PACKAGE, children=CHILDREN):
    if not raw or len(raw) > 8 * 1024 * 1024 or not raw.endswith(b'\n'):
        raise ValueError('incomplete or oversized original Go test stream')
    rows = [json.loads(line) for line in raw.splitlines()]
    if any(not isinstance(row, dict) or row.get('Action') in ('fail', 'skip', 'build-fail') or
           ('Package' in row and row['Package'] != package) or
           (row.get('Test') and row.get('Package') != package) or
           (row.get('Package') == package and row.get('Action') not in ('start', 'run', 'output', 'pass'))
           for row in rows):
        raise ValueError('Go test failed, skipped, or changed package')
    boundaries = [(i, row['Action']) for i, row in enumerate(rows)
                  if row.get('Package') == package and not row.get('Test') and row.get('Action') in ('start', 'pass')]
    if len(boundaries) != 2 or [action for _, action in boundaries] != ['start', 'pass'] or boundaries[-1][0] != len(rows) - 1:
        raise ValueError('Go package lifecycle differs')
    if any(row.get('Action') != 'build-output' or not isinstance(row.get('ImportPath'), str) or
           not isinstance(row.get('Output'), str) or row.get('Test') or 'Package' in row
           for row in rows[:boundaries[0][0]]) or any(row.get('Package') != package for row in rows[boundaries[0][0]:]):
        raise ValueError('Go build prefix or package stream differs')
    names = set(children)
    names.update(parent + '/' + child for parent, items in children.items() for child in items)
    if {row['Test'] for row in rows if row.get('Test')} != names:
        raise ValueError('Go test set differs')
    positions = {}
    for name in names:
        found = [(i, row['Action']) for i, row in enumerate(rows)
                 if row.get('Test') == name and row.get('Action') in ('run', 'pass')]
        if len(found) != 2 or [action for _, action in found] != ['run', 'pass'] or not boundaries[0][0] < found[0][0] < found[1][0] < boundaries[1][0]:
            raise ValueError('Go test lifecycle differs: ' + name)
        positions[name] = (found[0][0], found[1][0])
    for parent, items in children.items():
        for child in items:
            start, end = positions[parent + '/' + child]
            if not positions[parent][0] < start < end < positions[parent][1]:
                raise ValueError('Go child lifecycle differs: ' + parent + '/' + child)
    if any(row.get('Test') and not positions[row['Test']][0] <= i <= positions[row['Test']][1]
           for i, row in enumerate(rows)):
        raise ValueError('Go test output outside lifecycle')


def main():
    source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    if source != os.environ.get('GITHUB_SHA') or subprocess.check_output(['git', 'status', '--porcelain'], cwd=ROOT).strip():
        raise RuntimeError('ledger controls require the exact clean workflow source')
    for package, children in GROUPS.items():
        names = '^(' + '|'.join(children) + ')$'
        with tempfile.TemporaryFile() as output:
            result = subprocess.run(['go', 'test', '-mod=readonly', '-json', '-p', '1', '-count=1',
                                     '-timeout=120s', '-run', names, './' + package], cwd=ROOT, stdout=output)
            output.seek(0)
            raw = output.read(8 * 1024 * 1024 + 1)
        print(raw.decode('utf-8', errors='replace'), end='', flush=True)
        if result.returncode:
            raise RuntimeError('ledger return-value controls failed: ' + package)
        validate(raw, 'github.com/JiahaoAlbus/YNX-Chain/' + package, children)
    if subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip() != source or subprocess.check_output(['git', 'status', '--porcelain'], cwd=ROOT).strip():
        raise RuntimeError('ledger control source changed while running')
    print('ledger return-value controls passed on exact workflow source', flush=True)


if __name__ == '__main__':
    main()
