import copy
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wallet_gateway_fixture_artifact as artifact


def fixture():
    rows = [{'name': name, 'path': '/synthetic', 'status': 200, 'body': {}} for name in artifact.ROWS]
    return json.dumps({'alias': 'synthetic', 'address': 'synthetic', 'items': rows}, separators=(',', ':')).encode()


def events(data):
    p, top, validation = artifact.PACKAGE, artifact.TOP, artifact.VALIDATION
    e = [{'Package': p, 'Action': 'start'}, {'Package': p, 'Test': top, 'Action': 'run'}]
    line = 'source.go:1: ' + artifact.MARKER + data.decode() + '\n'
    e.extend([{'Package': p, 'Test': top, 'Action': 'output', 'Output': line[:90]},
              {'Package': p, 'Test': top, 'Action': 'output', 'Output': line[90:]},
              {'Package': p, 'Test': top, 'Action': 'pass'},
              {'Package': p, 'Test': validation, 'Action': 'run'}])
    for name in sorted(artifact.CASES):
        e.extend([{'Package': p, 'Test': name, 'Action': 'run'},
                  {'Package': p, 'Test': name, 'Action': 'pass'}])
    e.extend([{'Package': p, 'Test': validation, 'Action': 'pass'}, {'Package': p, 'Action': 'pass'}])
    return e


def encode(value):
    return b''.join((json.dumps(e, separators=(',', ':')) + '\n').encode() for e in value)


class WalletGatewayArtifactControls(unittest.TestCase):
    def test_checkout_and_go_observations_require_exact_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            harness = root / artifact.HARNESS
            harness.parent.mkdir(parents=True)
            harness.write_bytes(b'synthetic harness')
            head, tree, blob = 'a' * 40, 'b' * 40, 'c' * 40
            def git(argv, **kwargs):
                self.assertEqual(kwargs['cwd'], root)
                self.assertEqual(kwargs['env']['GIT_OPTIONAL_LOCKS'], '0')
                args = argv[1:]
                if args == ['rev-parse', '--show-toplevel']: return (str(root)+'\n').encode()
                if args == ['rev-parse', 'HEAD']: return (head+'\n').encode()
                if args == ['rev-parse', 'HEAD^{tree}']: return (tree+'\n').encode()
                if args == ['status', '--porcelain', '--untracked-files=all']: return b''
                if args == ['rev-parse', 'HEAD:' + artifact.HARNESS]: return (blob+'\n').encode()
                if args == ['hash-object', '--stdin']:
                    self.assertEqual(kwargs['input'], b'synthetic harness')
                    return (blob+'\n').encode()
                raise AssertionError(args)
            with patch.object(artifact.subprocess, 'check_output', side_effect=git):
                observed = artifact.checkout_identity(root, head)
                self.assertEqual(observed['tree'], tree)
                self.assertEqual(observed['harnessSHA256'], hashlib.sha256(b'synthetic harness').hexdigest())
                with self.assertRaises(ValueError): artifact.checkout_identity(root, 'f' * 40)
                with self.assertRaises(ValueError): artifact.checkout_identity(root, 'not-a-commit')
            def version(argv, **kwargs):
                self.assertEqual(argv, ['go', 'version'])
                self.assertEqual(kwargs['env']['GOTOOLCHAIN'], 'local')
                self.assertEqual(kwargs['env']['GOPROXY'], 'off')
                return b'go version go1.26.11 linux/amd64\n'
            with patch.object(artifact.subprocess, 'check_output', side_effect=version):
                self.assertEqual(artifact.go_version(root), 'go version go1.26.11 linux/amd64')

    def test_go_events_require_one_complete_bound_fixture(self):
        data = fixture()
        with patch.object(artifact, 'FIXTURE_SHA256', hashlib.sha256(data).hexdigest()):
            original = events(data)
            self.assertEqual(artifact.fixture_from_events(encode(original)), data)
            build = {'Action': 'build-output', 'ImportPath': artifact.PACKAGE + '.test', 'Output': 'synthetic linker warning\n'}
            self.assertEqual(artifact.fixture_from_events(encode([build] + original)), data)
            mutated = []
            wrong_build = dict(build, ImportPath='foreign.test'); mutated.append([wrong_build] + copy.deepcopy(original))
            named_build = dict(build, Package=artifact.PACKAGE); mutated.append([named_build] + copy.deepcopy(original))
            build_after_start = copy.deepcopy(original); build_after_start.insert(1, copy.deepcopy(build)); mutated.append(build_after_start)
            duplicate = copy.deepcopy(original); duplicate.insert(4, copy.deepcopy(original[2])); mutated.append(duplicate)
            skipped = copy.deepcopy(original); skipped[4]['Action'] = 'skip'; mutated.append(skipped)
            foreign = copy.deepcopy(original); foreign[2].pop('Package'); mutated.append(foreign)
            missing = copy.deepcopy(original); missing.pop(6); mutated.append(missing)
            reorder = copy.deepcopy(original); reorder[-2], reorder[-4] = reorder[-4], reorder[-2]; mutated.append(reorder)
            changed = copy.deepcopy(original); changed[3]['Output'] = changed[3]['Output'].replace('wrapped', 'wrong', 1); mutated.append(changed)
            late = copy.deepcopy(original); fragments = late[2:4]; del late[2:4]
            top_pass = next(i for i, e in enumerate(late) if e.get('Test') == artifact.TOP and e.get('Action') == 'pass')
            late[top_pass+1:top_pass+1] = fragments; mutated.append(late)
            after_package = copy.deepcopy(original); after_package.append({'Package': artifact.PACKAGE, 'Action': 'output', 'Output': 'late\n'}); mutated.append(after_package)
            overlapping = copy.deepcopy(original)
            validation_run = next(i for i, e in enumerate(overlapping) if e.get('Test') == artifact.VALIDATION and e.get('Action') == 'run')
            fixture_pass = next(i for i, e in enumerate(overlapping) if e.get('Test') == artifact.TOP and e.get('Action') == 'pass')
            overlapping.insert(fixture_pass, overlapping.pop(validation_run)); mutated.append(overlapping)
            for case in mutated:
                with self.subTest(case=case), self.assertRaises((ValueError, json.JSONDecodeError)):
                    artifact.fixture_from_events(encode(case))
            with self.assertRaises(ValueError):
                artifact.fixture_from_events(encode(original)[:-1])

    def test_seal_is_exclusive_and_marks_event_binding_unknown(self):
        data = fixture()
        source = {'commit': 'a' * 40, 'tree': 'b' * 40, 'harnessGitBlob': 'c' * 40, 'harnessSHA256': 'd' * 64}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); checkout = root / 'checkout'; checkout.mkdir()
            output = root / 'sealed'; output.mkdir(mode=0o700)
            event_path = root / 'events.jsonl'; event_path.write_bytes(encode(events(data)))
            env = {'RUNNER_TEMP': str(root), 'GITHUB_SHA': 'a' * 40, 'GITHUB_RUN_ID': '12',
                   'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_JOB': 'integration-ide-fee'}
            with patch.object(artifact, 'FIXTURE_SHA256', hashlib.sha256(data).hexdigest()), \
                 patch.object(artifact, 'checkout_identity', return_value=source), \
                 patch.object(artifact, 'go_version', return_value='go version go1.26.11 linux/amd64'):
                for job in ('', 'different'):
                    with self.subTest(job=job), self.assertRaises(ValueError):
                        artifact.seal(checkout, event_path, output, dict(env, GITHUB_JOB=job))
                receipt = artifact.seal(checkout, event_path, output, env)
                self.assertEqual(receipt['eventSourceBinding'], 'UNKNOWN')
                self.assertEqual(receipt['githubJobKey'], 'integration-ide-fee')
                self.assertIs(receipt['authorityGranted'], False)
                self.assertEqual((output / 'fixture.json').read_bytes(), data)
                self.assertEqual((output / 'go-events.jsonl').read_bytes(), event_path.read_bytes())
                self.assertEqual(receipt['events'], {'bytes': event_path.stat().st_size,
                                                     'sha256': hashlib.sha256(event_path.read_bytes()).hexdigest()})
                self.assertEqual(set(os.listdir(output)), {'go-events.jsonl', 'fixture.json', 'receipt.json'})
                saved = (output / 'receipt.json').read_bytes()
                with self.assertRaises(ValueError):
                    artifact.seal(checkout, event_path, output, env)
                self.assertEqual((output / 'receipt.json').read_bytes(), saved)
                # An existing event leaf must not be overwritten, even when
                # no other output was produced in this invocation.
                preexisting = root / 'preexisting'; preexisting.mkdir(mode=0o700)
                (preexisting / 'go-events.jsonl').write_bytes(b'original')
                with self.assertRaises(ValueError):
                    artifact.seal(checkout, event_path, preexisting, env)
                self.assertEqual((preexisting / 'go-events.jsonl').read_bytes(), b'original')
                self.assertEqual(set(os.listdir(preexisting)), {'go-events.jsonl'})
                # Truncated source cannot be sealed or labelled complete.
                truncated = root / 'truncated'; truncated.mkdir(mode=0o700)
                truncated_events = root / 'truncated.jsonl'; truncated_events.write_bytes(event_path.read_bytes()[:-1])
                with self.assertRaises(ValueError):
                    artifact.seal(checkout, truncated_events, truncated, env)
                self.assertEqual(os.listdir(truncated), [])

    def test_partial_write_preserves_first_error_and_never_deletes(self):
        data = fixture(); real_open = os.open
        source = {'commit': 'a' * 40, 'tree': 'b' * 40, 'harnessGitBlob': 'c' * 40, 'harnessSHA256': 'd' * 64}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); checkout = root / 'checkout'; checkout.mkdir()
            output = root / 'sealed'; output.mkdir(mode=0o700)
            event_path = root / 'events.jsonl'; event_path.write_bytes(encode(events(data)))
            env = {'RUNNER_TEMP': str(root), 'GITHUB_SHA': 'a' * 40, 'GITHUB_RUN_ID': '12',
                   'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_JOB': 'integration-ide-fee'}
            first = OSError('original controlled open failure')
            def opened(path, *args, **kwargs):
                if path == 'receipt.json':
                    raise first
                return real_open(path, *args, **kwargs)
            with patch.object(artifact, 'FIXTURE_SHA256', hashlib.sha256(data).hexdigest()), \
                 patch.object(artifact, 'checkout_identity', return_value=source), \
                 patch.object(artifact, 'go_version', return_value='go version go1.26.11 linux/amd64'), \
                 patch.object(artifact.os, 'open', side_effect=opened):
                with self.assertRaises(OSError) as observed:
                    artifact.seal(checkout, event_path, output, env)
            self.assertIs(observed.exception, first)
            self.assertEqual((output / 'go-events.jsonl').read_bytes(), event_path.read_bytes())
            self.assertEqual((output / 'fixture.json').read_bytes(), data)
            self.assertFalse((output / 'receipt.json').exists())
            self.assertTrue(any('UNKNOWN' in note for note in getattr(first, '__notes__', [])))

        # A failure after a short write of the event leaf retains that partial
        # leaf and the first error; no receipt may claim completed output.
        real_write = os.write
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); checkout = root / 'checkout'; checkout.mkdir()
            output = root / 'sealed'; output.mkdir(mode=0o700)
            event_path = root / 'events.jsonl'; event_path.write_bytes(encode(events(data)))
            env = {'RUNNER_TEMP': str(root), 'GITHUB_SHA': 'a' * 40, 'GITHUB_RUN_ID': '12',
                   'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_JOB': 'integration-ide-fee'}
            first = OSError('original controlled event write failure'); calls = []
            def short_then_fail(fd, chunk):
                calls.append(fd)
                if len(calls) == 1:
                    return real_write(fd, chunk[:1])
                raise first
            with patch.object(artifact, 'FIXTURE_SHA256', hashlib.sha256(data).hexdigest()), \
                 patch.object(artifact, 'checkout_identity', return_value=source), \
                 patch.object(artifact, 'go_version', return_value='go version go1.26.11 linux/amd64'), \
                 patch.object(artifact.os, 'write', side_effect=short_then_fail):
                with self.assertRaises(OSError) as observed:
                    artifact.seal(checkout, event_path, output, env)
            self.assertIs(observed.exception, first)
            self.assertEqual((output / 'go-events.jsonl').read_bytes(), event_path.read_bytes()[:1])
            self.assertEqual(set(os.listdir(output)), {'go-events.jsonl'})
            self.assertEqual(len(calls), 2)
            self.assertTrue(any('UNKNOWN' in note for note in getattr(first, '__notes__', [])))

    def test_close_note_failure_marks_unknown_without_retry(self):
        for silent in (False, True):
            class NoteFailure(OSError):
                def add_note(self, note):
                    if not silent:
                        raise OSError('controlled note failure')
            first = NoteFailure('original body error')
            with self.subTest(silent=silent), patch.object(artifact.os, 'close', side_effect=OSError('controlled close')) as close:
                with self.assertRaises(NoteFailure) as observed:
                    with artifact.owned_fd(10001):
                        raise first
            self.assertIs(observed.exception, first)
            self.assertEqual(getattr(first, 'ynxCleanupNoteStatus', None), 'UNKNOWN')
            close.assert_called_once_with(10001)

    def test_directory_close_error_is_unknown_and_not_retried(self):
        data = fixture(); real_open = os.open; real_close = os.close; seen = []; attempts = []
        source = {'commit': 'a' * 40, 'tree': 'b' * 40, 'harnessGitBlob': 'c' * 40, 'harnessSHA256': 'd' * 64}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); checkout = root / 'checkout'; checkout.mkdir()
            output = root / 'sealed'; output.mkdir(mode=0o700)
            event_path = root / 'events.jsonl'; event_path.write_bytes(encode(events(data)))
            env = {'RUNNER_TEMP': str(root), 'GITHUB_SHA': 'a' * 40, 'GITHUB_RUN_ID': '12',
                   'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_JOB': 'integration-ide-fee'}
            first = OSError('controlled directory close failure')
            def opened(path, *args, **kwargs):
                fd = real_open(path, *args, **kwargs)
                if path == output:
                    seen.append(fd)
                return fd
            def closed(fd):
                if seen and fd == seen[0]:
                    attempts.append(fd)
                    real_close(fd)
                    raise first
                return real_close(fd)
            with patch.object(artifact, 'FIXTURE_SHA256', hashlib.sha256(data).hexdigest()), \
                 patch.object(artifact, 'checkout_identity', return_value=source), \
                 patch.object(artifact, 'go_version', return_value='go version go1.26.11 linux/amd64'), \
                 patch.object(artifact.os, 'open', side_effect=opened), \
                 patch.object(artifact.os, 'close', side_effect=closed):
                with self.assertRaises(OSError) as observed:
                    artifact.seal(checkout, event_path, output, env)
            self.assertIs(observed.exception, first)
            self.assertEqual(attempts, seen)
            self.assertEqual((output / 'go-events.jsonl').read_bytes(), event_path.read_bytes())
            self.assertEqual((output / 'fixture.json').read_bytes(), data)
            self.assertTrue(any('UNKNOWN' in note for note in getattr(first, '__notes__', [])))


if __name__ == '__main__':
    unittest.main()
