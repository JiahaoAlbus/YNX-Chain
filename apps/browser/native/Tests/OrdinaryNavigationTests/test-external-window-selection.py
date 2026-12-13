#!/usr/bin/python3
"""Production external-link dispatch across unordered AppKit windows and real WK."""
from local_search_inputs import include_local_search, local_search_changed
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import tempfile
import threading
import time


def block(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.requests.append(self.path)
        payload = ('<title>Owned external page</title><p id="page">' + self.path + '</p>').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--controller', type=Path)
    parser.add_argument('--module-cache', type=Path)
    args = parser.parse_args()
    here = Path(__file__).resolve().parent
    native = here.parents[1]
    source = args.controller or native / 'Sources/YNXBrowserNative/main.swift'
    out = args.output.resolve()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    raw = source.read_bytes()
    text = raw.decode()
    signatures = [
        'func application(_ application: NSApplication, open urls:',
        'private func ordinaryNavigationController()', 'private func openExternalNavigation(',
        'func applicationShouldHandleReopen(', 'func windowDidBecomeKey(',
        '@objc private func showOrdinaryWindow()', '@objc private func newOrdinaryWindow()',
        'private func createWindow(', 'private func openTab(', 'private func attachTab(',
        'private func activate(', 'private func clearNextAddressSearch()',
    ]
    methods = [block(text, signature) for signature in signatures]
    launch = block(text, 'func applicationDidFinishLaunching(')
    queue_lines = [next(line.strip() for line in launch.splitlines() if line.strip().startswith(prefix))
                   for prefix in ['let externalTargets = queuedExternalNavigations',
                                  'queuedExternalNavigations.removeAll()',
                                  'for target in externalTargets {']]
    wallet = native / 'Sources/YNXBrowserCore/WalletCallbackPolicy.swift'
    bindings = block(wallet.read_text(), 'public struct BrowserWalletCallbackBindings:')
    choice = block(text, 'private struct SearchEngineChoice').removeprefix('private ')
    actual = ('import AppKit\nimport WebKit\n' + choice + '\n' + bindings
              + '\nextension ExternalWindowController {\n' + '\n'.join(methods) + '\n'
              + 'func showOrdinaryFixture() { showOrdinaryWindow() }\n'
              + 'func completeLaunchFixture() { launchCompleted = true\n'
              + '\n'.join(queue_lines) + '\n}\n}\n')
    (out / 'Actual.swift').write_text(actual)
    (out / 'controller.swift').write_bytes(raw)
    (out / 'driver.py').write_bytes(Path(__file__).read_bytes())
    probe = here / 'ExternalWindowSelectionProbe.swift'
    copies = {probe.name: probe,
              'BrowserSession.swift': native / 'Sources/YNXBrowserCore/BrowserSession.swift',
              'Omnibox.swift': native / 'Sources/YNXBrowserCore/Omnibox.swift'}
    for name, path in copies.items():
        shutil.copy2(path, out / name)
    (out / 'tmp').mkdir(mode=0o700)
    processes = []
    observed = None
    failure = None
    requests = []

    def run(name, argv, env, limit):
        nonlocal observed
        started = time.monotonic()
        child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 start_new_session=True)
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                stdout, stderr = child.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                stdout, stderr = child.communicate()
        (out / (name + '.stdout')).write_bytes(stdout)
        (out / (name + '.stderr')).write_bytes(stderr)
        processes.append(dict(name=name, pid=child.pid, exit=child.returncode,
                              timeout=timed_out, reaped=child.poll() is not None,
                              seconds=time.monotonic() - started))
        for line in stdout.decode(errors='replace').splitlines():
            if line.startswith('RESULT '):
                observed = json.loads(line[7:])
        return child.returncode

    with tempfile.TemporaryDirectory(prefix='p05-external-window-', dir='/tmp') as temporary:
        alias = Path(temporary) / 'work'
        alias.symlink_to(out)
        env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
        argv = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
                '-target', platform.machine() + '-apple-macosx14.0',
                '-module-cache-path', str(args.module_cache or alias / 'module-cache'), '-parse-as-library',
                str(alias / probe.name), str(alias / 'Actual.swift'),
                str(alias / 'BrowserSession.swift'), str(alias / 'Omnibox.swift'),
                '-o', str(alias / 'probe')]
        search_pins = include_local_search(argv, alias)
        if run('compile', argv, env, 90):
            failure = 'Production external-window fixture compile failed'
        else:
            with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
                server.requests = requests
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    code = run('probe', [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port)], env, 35)
                    if code or observed is None:
                        failure = 'Actual external-window routing failed; original stderr preserved'
                finally:
                    server.shutdown()
                    thread.join()
                    server.server_close()
    expected = ['/warm-key', '/recent-root', '/recent-child', '/minimized', '/closed-mru',
                '/new-standard', '/cold-one', '/cold-two', '/after-invalid']
    if not failure and sorted(requests) != sorted(expected):
        failure = 'Unexpected actual WK requests or external-link replay'
    drift = local_search_changed(search_pins) or source.read_bytes() != raw
    receipt = dict(status='FAIL' if failure or drift else 'PASS', firstCause=failure,
                   controllerSHA256=hashlib.sha256(raw).hexdigest(), sourceDrift=drift,
                   productionMethodSHA256={s: hashlib.sha256(m.encode()).hexdigest()
                                           for s, m in zip(signatures, methods)},
                   inputSHA256={name: hashlib.sha256((out / name).read_bytes()).hexdigest()
                                for name in ['driver.py', probe.name, 'Actual.swift', 'BrowserSession.swift', 'Omnibox.swift']},
                   processes=processes, observed=observed, actualWKHTTPRequests=requests,
                   scope='Unchanged production URL event, target choice, key notification, tab creation and cold-queue drain. Unordered AppKit windows use explicit key/minimized gates and front/activation spies; real nonpersistent WK loads numeric loopback. Wallet boundary is a dispatch spy, not authorization validation.',
                   installedApp='NOT_RUN', visibleGUI=False, publicNetwork=False,
                   systemLaunchServicesDelivery='NOT_RUN', personalProfile='NOT_USED')
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt, indent=2))
    return 1 if receipt['status'] == 'FAIL' else 0


if __name__ == '__main__':
    raise SystemExit(main())
