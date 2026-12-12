#!/usr/bin/python3
"""Product block/lifecycle bodies, real hidden AppKit editors, inert route/transport.

No protected window, permission, public request, clipboard or shared undo clearing.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / 'RoutedPrivateStateProbe.swift'
METHODS = [
    'func block(_ reason:',
    '@objc private func requestReconnect(',
    'private func load(',
    'private func invalidateSearchObservation(',
    'private func searchObservationIsCurrent(',
    'private func completeSearchObservation(',
    'func webView(_ webView: WKWebView, didFinish',
    'private func navigationFailed(',
    'private func restoreDisplayedDocument(',
    'private func accept(',
    'private func cancelDownload(',
    'private func retireDownload(',
    'func download(_ download: WKDownload, willPerformHTTPRedirection',
]


def block(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def run_step(name, argv, limit, out, env, steps):
    with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, env=env, start_new_session=True)
        step = dict(name=name, argv=argv, PID=child.pid, PGID=child.pid)
        steps.append(step)
        try:
            child.wait(timeout=limit)
        finally:
            if child.poll() is None and os.getpgid(child.pid) == child.pid:
                os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=3)
            listing = subprocess.check_output(['/bin/ps', '-axo', 'pid=,pgid='], text=True, timeout=3)
            members = [int(row.split()[0]) for row in listing.splitlines()
                       if len(row.split()) == 2 and row.split()[1] == str(child.pid)]
            step.update(originalWait=child.returncode, reaped=True, remainingGroupPIDs=members)
        if members:
            raise RuntimeError(name + '-group-not-drained')
        if child.returncode:
            raise RuntimeError(name + '-failed')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--page-source', type=Path)
    parser.add_argument('--before', action='store_true')
    parser.add_argument('--address-editing-only', action='store_true',
                        help='Only async address updates, actual AppKit draft/composition and retirement')
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(mode=0o700, exist_ok=False)
    page = args.page_source or HERE.parents[2] / 'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    raw = page.read_bytes()
    text = raw.decode()
    fixture = FIXTURE.read_bytes()
    signatures = METHODS + ([] if args.before else ['private func clearPrivateAddressInput('])
    methods = '\n'.join(block(text, signature) for signature in signatures)
    swift = fixture.decode().replace('// PRODUCT_METHODS', methods).replace('// PRODUCT_RETIREMENT', block(text, '@MainActor final class RoutedDownloadRetirement'))
    swift += '\n' + block(text, '@MainActor final class RoutedPageLoadingState')
    (out / 'Probe.swift').write_text(swift)
    (out / 'Page.swift').write_bytes(raw)
    steps = []
    failure = None
    result = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-private-state-', dir='/tmp') as alias:
            os.symlink(out / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/', PYTHONDONTWRITEBYTECODE='1')
            run_step('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-parse-as-library', '-module-cache-path', str(out / 'cache'), str(out / 'Probe.swift'), '-o', str(out / 'probe')], 30, out, env, steps)
            flags = (['--before'] if args.before else []) + (['--address-editing-only'] if args.address_editing_only else [])
            run_step('probe', [str(out / 'probe')] + flags, 6, out, env, steps)
        result = json.loads((out / 'probe.stdout').read_text())
        if result['visibleWindows'] != 0:
            raise RuntimeError('visible-window-created')
    except BaseException as error:
        failure = f'{type(error).__name__}:{error}'
    receipt = dict(pageSource=str(page), pageSHA256=hashlib.sha256(raw).hexdigest(), runnerSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), fixtureSHA256=hashlib.sha256(fixture).hexdigest(), steps=steps, firstFailure=failure, probe=result, sourceUnchanged=page.read_bytes() == raw, fixtureUnchanged=FIXTURE.read_bytes() == fixture, remainingOwned=[] if all(s.get('reaped') and not s.get('remainingGroupPIDs') for s in steps) else 'UNKNOWN')
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    passed = bool(result and result.get('passed') and failure is None and receipt['sourceUnchanged'] and receipt['fixtureUnchanged'])
    print(json.dumps(dict(passed=passed, firstFailure=failure, result=str(out / 'RESULT.json'))))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
