#!/usr/bin/python3
"""Production DOM script and execution world on local, nonpersistent WebKit only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def run(name, argv, expected, limit, out, env, steps):
    started = time.monotonic()
    with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
        child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=stdout,
                                 stderr=stderr, start_new_session=True)
        row = {'name': name, 'pid': child.pid, 'pgid': child.pid, 'argv': argv}
        steps.append(row)
        timed_out = False
        try:
            try:
                child.wait(timeout=limit)
            except subprocess.TimeoutExpired:
                timed_out = True
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=2)
            row.update(originalWait=child.returncode, reaped=True, timedOut=timed_out,
                       seconds=time.monotonic() - started)
        if timed_out or child.returncode != expected:
            raise RuntimeError(name + '-terminal-mismatch')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--page-source', type=Path)
    parser.add_argument('--baseline-source', type=Path, help='Optional preserved page-world pre-image; expected to fail')
    args = parser.parse_args()
    out = args.output.absolute()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    source = args.page_source or HERE.parents[2] / 'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    fixture = HERE / 'SearchHiddenChallengeProbe.swift'
    inputs = {str(path): path.read_bytes() for path in [source, fixture] + ([args.baseline_source] if args.baseline_source else [])}
    (out / 'Page.swift').write_bytes(inputs[str(source)])
    (out / fixture.name).write_bytes(inputs[str(fixture)])
    if args.baseline_source:
        (out / 'Page.before.swift').write_bytes(inputs[str(args.baseline_source)])
    steps = []
    failure = None
    observations = {}
    try:
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-search-world-', dir='/tmp') as alias:
            temporary = Path(alias) / 'tmp'
            temporary.symlink_to(out / 'tmp')
            env = dict(os.environ, TMPDIR=str(temporary) + '/')
            run('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-parse-as-library',
                           '-module-cache-path', str(out / 'module-cache'), str(out / fixture.name),
                           '-o', str(out / 'probe')], 0, 35, out, env, steps)
            if args.baseline_source:
                run('before', [str(out / 'probe'), str(out / 'Page.before.swift'), '--world-isolation-only'],
                    1, 10, out, env, steps)
                observations['before'] = json.loads((out / 'before.stdout').read_bytes())
                assert observations['before']['status'] == 'FAIL' and observations['before']['world'] == 'page'
                assert observations['before']['pageQueryWrapperCalls'] > 0
                assert any(not row['passed'] for row in observations['before']['observations'])
            run('after', [str(out / 'probe'), str(out / 'Page.swift'), '--world-isolation-only'],
                0, 10, out, env, steps)
            observations['after'] = json.loads((out / 'after.stdout').read_bytes())
            assert observations['after']['status'] == 'PASS' and observations['after']['world'] == 'defaultClient'
            assert observations['after']['pageQueryWrapperCalls'] == 0
            assert all(row['passed'] for row in observations['after']['observations'])
        assert all(Path(path).read_bytes() == raw for path, raw in inputs.items())
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
        raise
    finally:
        result = {'schema': 'P05_NYM_SEARCH_DOM_WORLD_DELTA_V1', 'status': 'FAIL' if failure else 'PASS',
                  'firstFailure': failure, 'steps': steps, 'observations': observations,
                  'inputsSHA256': {path: digest(raw) for path, raw in inputs.items()},
                  'runnerSHA256': digest(Path(__file__).read_bytes()),
                  'actualWK': True, 'fixtureScope': 'Shared static DOM with local page compatibility changes; actual production script and selected execution world',
                  'network': False, 'visibleWindow': False, 'challengeSubmission': False,
                  'actualInstalledNymOrTor': False, 'qualification': False,
                  'remainingOwned': [] if all(step.get('reaped') for step in steps) else 'UNKNOWN'}
        (out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'status': 'PASS', 'receipt': str(out / 'RESULT.json')}))


if __name__ == '__main__':
    main()
