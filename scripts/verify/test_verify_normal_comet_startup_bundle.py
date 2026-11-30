#!/usr/bin/env python3
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from scripts.verify import verify_normal_comet_startup_bundle as verifier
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

    def run_verifier(self, *extra):
        argv = ['verify_normal_comet_startup_bundle.py', str(self.root / 'startup.tar.gz'),
                '--commit', 'a' * 40, '--tree', 'b' * 40, '--goos', 'linux', '--goarch', 'amd64', *extra]
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch('sys.argv', argv), patch.object(verifier, 'verify_binary_builds', return_value='go-fixture'):
            with redirect_stdout(stdout), redirect_stderr(stderr):
                try:
                    verifier.main()
                except SystemExit as error:
                    return error.code, stdout.getvalue(), stderr.getvalue()
        return 0, stdout.getvalue(), stderr.getvalue()

    def test_consumer_rechecks_published_receipt(self):
        self.inspect(encode(process_events()))
        status, original, error = self.run_verifier()
        self.assertEqual((status, error), (0, ''))
        receipt = self.root / 'startup.verification.json'
        receipt.write_bytes(original.encode('ascii'))
        args = ('--verification-receipt', str(receipt))
        digest = json.loads(original)['archiveSHA256']
        self.assertEqual(self.run_verifier(*args, '--archive-sha256', digest), (0, original, ''))
        status, stdout, error = self.run_verifier(*args, '--archive-sha256', 'f' * 64)
        self.assertEqual((status, stdout), (1, ''))
        self.assertIn('archive SHA-256 mismatch', error)

    def test_wrong_archive_pin_refuses_before_unpacking(self):
        # A download can complete with an error page in place of the archive.
        downloaded = b'<!doctype html><title>Download unavailable</title>\n'
        (self.root / 'startup.tar.gz').write_bytes(downloaded)
        wanted = 'a' * 64
        actual = hashlib.sha256(downloaded).hexdigest()
        status, stdout, error = self.run_verifier('--archive-sha256', wanted)
        self.assertEqual((status, stdout), (1, ''))
        self.assertEqual(error, f'archive SHA-256 mismatch: expected {wanted}, archive has {actual}\n')

    def test_stale_or_incomplete_receipt_is_rejected(self):
        self.inspect(encode(process_events()))
        status, original, error = self.run_verifier()
        self.assertEqual((status, error), (0, ''))
        receipt = self.root / 'startup.verification.json'
        for label, raw in (
            ('another archive', original.replace(json.loads(original)['archiveSHA256'], 'f' * 64)),
            ('missing newline', original.rstrip('\n')),
            ('extra bytes', original + ' '),
        ):
            with self.subTest(label=label):
                receipt.write_bytes(raw.encode('ascii'))
                status, stdout, error = self.run_verifier('--verification-receipt', str(receipt))
                self.assertEqual((status, stdout), (1, ''))
                self.assertIn('verification receipt differs from the verified archive', error)


if __name__ == '__main__':
    unittest.main(verbosity=2)
