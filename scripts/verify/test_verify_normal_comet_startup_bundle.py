#!/usr/bin/env python3
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

from scripts.verify.verify_normal_comet_startup_bundle import inspect_bundle


COMET_EVENTS = 'ynx-comet-process-recovery.jsonl'
PACKAGE = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-comet'
PROCESS = 'TestBootstrapCometProcessCommitsAndColdRestarts'
ABSENT = 'TestBootstrapCometProcessReadBoundAbsentWholeOwner'


def process_events():
    rows = []

    def row(action, name=''):
        event = {'Action': action, 'Package': PACKAGE}
        if name:
            event['Test'] = name
        rows.append(event)

    def run(name, children=()):
        row('run', name)
        for child in children:
            run(f'{name}/{child}')
        row('pass', name)

    row('start')
    row('run', PROCESS)
    run(f'{PROCESS}/native')
    run(f'{PROCESS}/account-pq-whole', (
        'wallet-authorization-after-registration',
        'wallet-authorization-after-whole',
        'wallet-authorization-unavailable',
        'wallet-authorization-cold-restart',
    ))
    row('pass', PROCESS)
    run(ABSENT)
    row('pass')
    return rows


def encode(rows):
    return b''.join(json.dumps(row).encode('utf-8') + b'\n' for row in rows)


class NormalCometStartupBundle(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)

    def inspect(self, events):
        # Placeholders for binary members. inspect_bundle never runs a member
        # or reads embedded Go metadata from these test bytes.
        files = {
            'ynx-comet': b'original local node marker',
            'ynx-consensus-tx': b'original local client marker',
            'ynx-bft-gatewayd': b'original local gateway marker',
            'source.txt': f'commit {"a" * 40}\ntree {"b" * 40}\n'.encode('ascii'),
            'target.json': b'{"GOOS":"linux","GOARCH":"amd64","CGO_ENABLED":"1"}\n',
            'buildinfo.txt': b'build metadata marker\n',
            'ynx-consensus-tx-events.jsonl': b'original client event marker\n',
            COMET_EVENTS: events,
        }
        files['SHA256SUMS'] = ''.join(
            f'{hashlib.sha256(value).hexdigest()}  {name}\n' for name, value in files.items()
        ).encode('ascii')
        archive_path = self.root / 'startup.tar.gz'
        with tarfile.open(archive_path, 'w:gz') as archive:
            for name, value in files.items():
                item = tarfile.TarInfo(name)
                item.size, item.mode = len(value), 0o755 if name.startswith('ynx-') else 0o600
                archive.addfile(item, io.BytesIO(value))
        extracted = Path(tempfile.mkdtemp(dir=self.root))
        return inspect_bundle(archive_path, extracted)

    def test_complete_process_run_is_accepted(self):
        self.assertEqual(self.inspect(encode(process_events()))['scope'], 'single-validator-loopback-integration')

    def test_checksummed_incomplete_process_run_is_rejected(self):
        rows = process_events()
        omitted = f'{PROCESS}/account-pq-whole/wallet-authorization-cold-restart'
        missing = [event for event in rows if event.get('Test') != omitted]
        skipped = [{**event, 'Action': 'skip'} if event.get('Test') == ABSENT and event['Action'] == 'pass' else event
                   for event in rows]
        failed = [{**event, 'Action': 'fail'} if event.get('Test') == ABSENT and event['Action'] == 'pass' else event
                  for event in rows]
        for name, events in (
            ('missing-required-read', encode(missing)),
            ('skipped', encode(skipped)),
            ('failed', encode(failed)),
            ('unfinished-package', encode(rows[:-1])),
            ('unfinished-line', encode(rows)[:-1]),
        ):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Comet process evidence'):
                self.inspect(events)


if __name__ == '__main__':
    unittest.main(verbosity=2)
