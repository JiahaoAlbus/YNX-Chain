#!/usr/bin/python3
"""Actual production Back/render/failure chain with owned loopback POST failures."""
import hashlib
from local_search_inputs import include_local_search, local_search_changed
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import socket
import signal
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, type=Path)
parser.add_argument('--module-cache', type=Path)
args = parser.parse_args()
source = NATIVE / 'Sources/YNXBrowserNative/main.swift'
raw = source.read_bytes()
text = raw.decode()


def block(signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


signatures = [
    '@objc private func goBack()',
    'private func renderActivePage()',
    'private func persistTabs()',
    'private func openOrdinarySessionWindows()',
    'private func reportNavigationFailure(',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:',
    'func webView(_ webView: WKWebView, didCommit navigation:',
    'func webView(_ webView: WKWebView, didFinish navigation:',
    'func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, didFail navigation:',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationResponse:',
    'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, navigationResponse:',
    'func webView(_ webView: WKWebView, navigationAction:',
    'private func markDownloadNavigation(',
    'private func restorePageAfterDownloadConversion(',
]
if 'private func recoverableFailureView(' in text:
    signatures.append('private func recoverableFailureView(')
if 'private func provisionalReturnView(' in text:
    signatures.append('private func provisionalReturnView(')
signatures.append('private func rejectsStoppedCallback(')
signatures += ['private func canOperateTabs()', 'private func stoppableWebView()', '@objc private func stopLoading()']
if 'private func loadingPageView()' in text:
    signatures.append('private func loadingPageView()')
if 'private func stoppableState(' in text:
    signatures.append('private func stoppableState(')
methods = [block(signature) for signature in signatures]
back_line = next(line.strip() for line in text.splitlines() if line.strip().startswith('backButton?.isEnabled ='))
extension = ('import AppKit\nimport WebKit\nextension ActualSessionController {\n'
             + '\n'.join(methods) + '\n'
             + 'func backFixture() { goBack() }\n'
             + 'func returnAvailableFixture(_ id: UUID) -> Bool { recoverableFailureView(for: id) != nil }\n'
             + 'func refreshChrome() {\n guard let id = activeID else { return }\n ' + back_line + '\n }\n}\n')
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)
(out / 'Actual.swift').write_text(extension)
(out / 'Probe.swift').write_bytes((ROOT / 'FailedDownloadReturnProbe.swift').read_bytes())
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
(out / 'controller.swift').write_bytes(raw)
(out / 'BrowserPageFinder.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift').read_bytes())
core_pins = {}
for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift']:
    data = (NATIVE / 'Sources/YNXBrowserCore' / name).read_bytes()
    (out / name).write_bytes(data)
    core_pins[name] = hashlib.sha256(data).hexdigest()


class Fixture(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            pass

    def do_GET(self):
        self.server.requests.append({'method': 'GET', 'path': self.path})
        if self.path == '/no-form':
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        target = '/export' if self.path == '/form' else '/same'
        payload = ('<title>Owned download form</title><form method="POST" action="' + target
                   + '"><input name="q" value="owned"></form>').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        self.server.requests.append({'method': 'POST', 'path': self.path, 'body': body.decode('ascii')})
        count = self.server.post_counts.get(self.path, 0) + 1
        self.server.post_counts[self.path] = count
        if count == 1:
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        payload = b'owned-retried-download'
        self.send_response(200)
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Content-Disposition', 'attachment; filename="owned.bin"')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


processes = []


def run(name, argv, env):
    child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=45)
    except subprocess.TimeoutExpired:
        timed_out = True
        os.killpg(child.pid, signal.SIGTERM)
        try:
            stdout, stderr = child.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            stdout, stderr = child.communicate()
    (out / (name + '.stdout')).write_bytes(stdout)
    (out / (name + '.stderr')).write_bytes(stderr)
    processes.append({'name': name, 'pid': child.pid, 'exit': child.returncode,
                      'reaped': child.poll() is not None, 'timedOut': timed_out})
    return child.returncode, stdout


requests = []
observed = None
with tempfile.TemporaryDirectory(prefix='p05-form-return-', dir='/tmp') as temporary:
    alias = Path(temporary) / 'work'
    alias.symlink_to(out)
    env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    argv = [
        '/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
        '-target', platform.machine() + '-apple-macosx14.0',
        '-module-cache-path', str(args.module_cache or alias / 'module-cache'), '-parse-as-library',
        str(alias / 'Probe.swift'), str(alias / 'Actual.swift'),
        str(alias / 'BrowserSession.swift'), str(alias / 'Omnibox.swift'),
        str(alias / 'BrowserDownloadDecision.swift'), str(alias / 'BrowserPageFinder.swift'), '-o', str(alias / 'probe'),
    ]
    search_pins = include_local_search(argv, alias)
    code, _ = run('compile', argv, env)
    if code == 0:
        with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
            server.requests = requests
            server.post_counts = {}
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                code, stdout = run('probe', [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), str(alias / 'files'), '--expect-fixed'], env)
                for line in stdout.decode().splitlines():
                    if line.startswith('RESULT '):
                        observed = json.loads(line[7:])
            finally:
                server.shutdown()
                thread.join()
                server.server_close()
text = source.read_text()
drift = local_search_changed(search_pins) or any(block(signature) != method for signature, method in zip(signatures, methods))
drift = drift or back_line not in text
expected = [
    {'method': 'GET', 'path': '/form'},
    {'method': 'POST', 'path': '/export', 'body': 'q=retained-input'},
    {'method': 'POST', 'path': '/export', 'body': 'q=retained-input'},
    {'method': 'GET', 'path': '/same'},
    {'method': 'POST', 'path': '/same', 'body': 'q=retained-input'},
    {'method': 'POST', 'path': '/same', 'body': 'q=retained-input'},
]
failures = []
if not observed or code != 0:
    failures.append('Actual WebKit probe failed; original stdout/stderr retained')
elif len(observed['observations']) != 3 or not observed['observations'][-1].get('freshFailureHasNoRecovery'):
    failures.append('Expected both retained-form cases and a fresh failure with no document')
if requests[:6] != expected or len(requests) < 7 or any(row != {'method': 'GET', 'path': '/no-form'} for row in requests[6:]):
    failures.append('Back or retry sent an unexpected request; POST must never become GET')
saved_files = []
for path in sorted((out / 'files').iterdir()):
    data = path.read_bytes()
    if data != b'owned-retried-download':
        failures.append('Retry download bytes differ')
    saved_files.append({'name': path.name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
if len(saved_files) != 2:
    failures.append('Both explicit POST resubmissions must save exactly one owned file')
result = {
    'status': 'PASS' if observed and code == 0 and not drift and not failures else 'FAIL',
    'failures': failures,
    'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'backEnableProductionLine': back_line,
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'observed': observed, 'requests': requests, 'processes': processes, 'selectedMethodDrift': drift,
    'coreSnapshotSHA256': core_pins, 'savedFiles': saved_files,
    'installedApp': 'NOT_RUN', 'visibleGUI': False,
    'scope': 'Actual Back/render/failure/navigation/download conversion methods and exact back-button enable expression. Unrelated UI/window and destination choice are isolated fixtures; nonpersistent WK and numeric loopback only.',
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
