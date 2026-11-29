#!/usr/bin/env python3
"""Seal synthetic Go fixture DATA. This is not issuer or execution proof.

The event file is supplied by the caller; matching it to the observed checkout
or Go process remains UNKNOWN. Intended for a private directory under the
original CI RUNNER_TEMP, after the original owner has retained its test stream.
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from pq_fresh_client_same_run import note_original

PACKAGE = 'github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway'
TOP = 'TestWalletSameSourceBridgeFixture'
VALIDATION = TOP + 'Validation'
CASES = {VALIDATION + '/' + value for value in ('duplicate', 'missing', 'status', 'body')}
NAMES = (TOP, VALIDATION)
MARKER = 'YNX_WALLET_GATEWAY_SYNTHETIC_V1 '
FIXTURE_SHA256 = '6058153ce7080f6825b4cf404e270d5c1c3752e2e0adc97df0f109d730fca9d9'
ROWS = ('wrapped', 'bare', 'wrong-address', 'missing-balance', 'missing-nonce', 'null-balance',
        'negative-balance', 'duplicate-balance', 'ambiguous-nonce', 'unsafe-balance', 'unsafe-nonce',
        'fractional-balance', 'safe-max', 'missing-account', 'upstream-error', 'chain-id', 'durability')
HARNESS = 'internal/bftgateway/wallet_same_source_bridge_test.go'
MAX_EVENTS = 16 << 20


def need(condition, message):
    if not condition:
        raise ValueError(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def decode(raw):
    def unique(items):
        result = {}
        for key, value in items:
            need(key not in result, 'duplicate JSON key')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite JSON')))


def fixture_from_events(raw):
    """Validate the complete bounded Go event stream, returning exact bytes."""
    need(type(raw) is bytes and 0 < len(raw) <= MAX_EVENTS and raw.endswith(b'\n'), 'incomplete Go JSONL')
    events = [decode(line) for line in raw.splitlines()]
    need(all(type(e) is dict for e in events), 'invalid Go event')
    need(not any(e.get('Action') in ('fail', 'skip', 'build-fail') or
                 ('Package' in e and e['Package'] != PACKAGE) or
                 (e.get('Test') and e.get('Package') != PACKAGE) for e in events), 'Go failure or foreign package')
    boundaries = [(i, e.get('Action')) for i, e in enumerate(events)
                  if e.get('Package') == PACKAGE and not e.get('Test') and e.get('Action') in ('start', 'pass')]
    need(len(boundaries) == 2 and [x[1] for x in boundaries] == ['start', 'pass'] and
         boundaries[1][0] == len(events)-1, 'Go package boundary differs')
    need(all(e.get('Action') == 'build-output' and e.get('ImportPath') == PACKAGE + '.test' and
             'Package' not in e and 'Test' not in e and type(e.get('Output')) is str and e['Output']
             for e in events[:boundaries[0][0]]) and
         all(e.get('Package') == PACKAGE and e.get('Action') in ('start', 'run', 'output', 'pass')
             for e in events[boundaries[0][0]:]),
         'Go build-output prefix differs')
    names = set(NAMES) | CASES
    need({e['Test'] for e in events if e.get('Test')} == names, 'Go test set differs')
    positions = {}
    for name in names:
        found = [(i, e.get('Action')) for i, e in enumerate(events)
                 if e.get('Test') == name and e.get('Action') in ('run', 'pass', 'skip', 'fail')]
        need(len(found) == 2 and [x[1] for x in found] == ['run', 'pass'] and
             boundaries[0][0] < found[0][0] < found[1][0] < boundaries[1][0], 'Go test lifecycle differs')
        positions[name] = (found[0][0], found[1][0])
    # These original top-level tests do not call t.Parallel. The Go runner
    # completes the fixture test before starting its validation test.
    need(positions[TOP][1] < positions[VALIDATION][0], 'Go top-level test order differs')
    for name in CASES:
        need(positions[VALIDATION][0] < positions[name][0] < positions[name][1] < positions[VALIDATION][1],
             'Go subtest outside parent')
    need(all(not e.get('Test') or positions[e['Test']][0] <= i <= positions[e['Test']][1]
             for i, e in enumerate(events)), 'Go test event outside its lifecycle')
    outputs = [e.get('Output', '') for e in events if e.get('Action') == 'output']
    need(all(type(value) is str for value in outputs), 'invalid Go output')
    whole = ''.join(outputs)
    selected = ''.join(e.get('Output', '') for e in events if e.get('Test') == TOP and e.get('Action') == 'output')
    need(whole.count(MARKER) == selected.count(MARKER) == 1, 'fixture marker differs')
    lines = [line.split(MARKER, 1)[1].strip() for line in selected.splitlines() if MARKER in line]
    need(len(lines) == 1, 'fixture marker line differs')
    data = lines[0].encode('utf-8')
    need(len(data) <= 65536 and digest(data) == FIXTURE_SHA256, 'fixture SHA differs')
    fixture = decode(data)
    need(type(fixture) is dict and set(fixture) == {'alias', 'address', 'items'} and
         type(fixture['alias']) is str and type(fixture['address']) is str and
         type(fixture['items']) is list and len(fixture['items']) == len(ROWS), 'fixture shape differs')
    need(all(type(item) is dict and set(item) == {'name', 'path', 'status', 'body'} for item in fixture['items']) and
         tuple(item['name'] for item in fixture['items']) == ROWS, 'fixture rows differ')
    return data


def canonical_dir(path):
    path = Path(path)
    need(path.is_absolute() and path.resolve(strict=True) == path and path.is_dir(), 'canonical directory required')
    return path


def read_regular(path, limit):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with owned_fd(os.open(path, flags)) as fd:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= limit,
             'bounded regular input required')
        parts, size = [], 0
        while True:
            chunk = os.read(fd, min(65536, limit + 1 - size))
            if not chunk:
                break
            parts.append(chunk)
            size += len(chunk)
            need(size <= limit, 'input exceeds bound')
        after = os.fstat(fd)
        key = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        need(key(before) == key(after) == key(os.stat(path, follow_symlinks=False)) and size == before.st_size,
             'input changed during read')
        return b''.join(parts)


@contextlib.contextmanager
def owned_fd(fd):
    first = None
    try:
        yield fd
    except BaseException as error:
        first = error
        raise
    finally:
        try:
            os.close(fd)  # One close attempt; never reuse or retry after UNKNOWN.
        except BaseException as error:
            if first is None:
                raise
            note_original(first, 'additional close failure; cleanup UNKNOWN: ', type(error).__name__)


def checkout_identity(checkout, github_sha):
    checkout = canonical_dir(checkout)
    need(type(github_sha) is str and re.fullmatch('[0-9a-f]{40}', github_sha) is not None, 'GITHUB_SHA required')
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env['GIT_OPTIONAL_LOCKS'] = '0'
    def git(*args, input=None):
        return subprocess.check_output(['git', *args], cwd=checkout, env=env, input=input, timeout=30).decode().strip()
    need(git('rev-parse', '--show-toplevel') == str(checkout), 'Git checkout root differs')
    head = git('rev-parse', 'HEAD')
    tree = git('rev-parse', 'HEAD^{tree}')
    need(head == github_sha and re.fullmatch('[0-9a-f]{40}', tree) is not None and
         git('status', '--porcelain', '--untracked-files=all') == '', 'CI checkout source differs or is dirty')
    raw = read_regular(checkout / HARNESS, 1 << 20)
    blob = git('rev-parse', 'HEAD:' + HARNESS)
    need(blob == git('hash-object', '--stdin', input=raw), 'harness differs from committed object')
    return {'commit': head, 'tree': tree, 'harnessGitBlob': blob, 'harnessSHA256': digest(raw)}


def go_version(checkout):
    env = dict(os.environ, GOTOOLCHAIN='local', GOPROXY='off')
    value = subprocess.check_output(['go', 'version'], cwd=checkout, env=env, timeout=30).decode().strip()
    need(re.fullmatch(r'go version go1\.26\.11 linux/amd64', value) is not None, 'original CI Go version differs')
    return value


def seal(checkout, event_path, output_dir, environ=None):
    env = os.environ if environ is None else environ
    run_id, attempt = env.get('GITHUB_RUN_ID', ''), env.get('GITHUB_RUN_ATTEMPT', '')
    need(re.fullmatch(r'[1-9][0-9]*', run_id) is not None and
         re.fullmatch(r'[1-9][0-9]*', attempt) is not None, 'CI run and attempt required')
    need(env.get('GITHUB_JOB') == 'integration-ide-fee', 'original CI job key required')
    root, output = canonical_dir(env.get('RUNNER_TEMP', '')), canonical_dir(output_dir)
    need(output != root and root in output.parents, 'private output must be beneath RUNNER_TEMP')
    source = checkout_identity(checkout, env.get('GITHUB_SHA'))
    version = go_version(checkout)
    events = read_regular(event_path, MAX_EVENTS)
    fixture = fixture_from_events(events)
    need(checkout_identity(checkout, env.get('GITHUB_SHA')) == source, 'CI checkout changed')
    receipt = {'version': 'YNX-WALLET-GATEWAY-SYNTHETIC-DATA/v1', 'classification': 'synthetic-DATA',
               'checkoutObservation': source, 'goVersionObservation': version,
               'githubRunID': run_id, 'githubRunAttempt': attempt, 'githubJobKey': 'integration-ide-fee',
               'events': {'bytes': len(events), 'sha256': digest(events)},
               'fixture': {'bytes': len(fixture), 'sha256': digest(fixture)},
               'githubContextBinding': 'CALLER_ENVIRONMENT_UNVERIFIED', 'eventSourceBinding': 'UNKNOWN',
               'localOutputCustody': 'NOT_SUPPLIED', 'sourceOnly': True, 'authorityGranted': False,
               'runtimeAuthorized': False, 'independentFinality': False}
    encoded = (json.dumps(receipt, sort_keys=True, separators=(',', ':')) + '\n').encode()
    try:
        with owned_fd(os.open(output, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)) as directory:
            info = os.fstat(directory)
            need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700 and
                 (info.st_dev, info.st_ino) == (output.lstat().st_dev, output.lstat().st_ino) and
                 os.listdir(directory) == [], 'empty caller-owned private output required')
            try:
                pins = {}
                # Retain the original checked event stream itself so the DATA
                # receiver can independently re-parse the exact receipt input.
                # Receipt still says eventSourceBinding UNKNOWN: retaining bytes
                # does not authenticate their producer or CI context.
                for name, data in (('go-events.jsonl', events), ('fixture.json', fixture), ('receipt.json', encoded)):
                    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
                    with owned_fd(fd) as target:
                        view = memoryview(data)
                        while view:
                            count = os.write(target, view)
                            need(count > 0, 'short artifact write')
                            view = view[count:]
                        os.fsync(target)
                        saved = os.fstat(target)
                        current = os.stat(name, dir_fd=directory, follow_symlinks=False)
                        key = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
                        need(stat.S_ISREG(saved.st_mode) and saved.st_uid == os.geteuid() and
                             stat.S_IMODE(saved.st_mode) == 0o600 and saved.st_nlink == 1 and
                             saved.st_size == len(data) and key(saved) == key(current), 'sealed DATA identity differs')
                        pins[name] = (key(saved), data)
                os.fsync(directory)
                for name, (expected, data) in pins.items():
                    with owned_fd(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)) as target:
                        need(key(os.fstat(target)) == key(os.stat(name, dir_fd=directory, follow_symlinks=False)) == expected,
                             'sealed DATA changed')
                        pieces, total = [], 0
                        while True:
                            piece = os.read(target, min(65536, len(data) + 1 - total))
                            if not piece:
                                break
                            pieces.append(piece)
                            total += len(piece)
                            need(total <= len(data), 'sealed DATA grew')
                        need(b''.join(pieces) == data and key(os.fstat(target)) ==
                             key(os.stat(name, dir_fd=directory, follow_symlinks=False)) == expected,
                             'sealed DATA readback differs')
                current = output.lstat()
                need((info.st_dev, info.st_ino) == (current.st_dev, current.st_ino) ==
                     (os.fstat(directory).st_dev, os.fstat(directory).st_ino) and
                     set(os.listdir(directory)) == {'go-events.jsonl', 'fixture.json', 'receipt.json'}, 'sealed DATA directory differs')
            except BaseException as error:
                note_original(error, 'partial synthetic DATA retained; output state UNKNOWN')
                raise
    except BaseException as error:
        note_original(error, 'synthetic DATA output retained or state UNKNOWN at ', output)
        raise
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkout', required=True)
    parser.add_argument('--events', required=True)
    parser.add_argument('--output-dir', required=True)
    args = parser.parse_args()
    print(json.dumps(seal(args.checkout, args.events, args.output_dir), sort_keys=True))


if __name__ == '__main__':
    main()
