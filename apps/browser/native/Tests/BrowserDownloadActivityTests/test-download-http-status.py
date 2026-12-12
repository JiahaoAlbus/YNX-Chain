#!/usr/bin/env python3
"""HTTP error downloads and same-page retries with actual WebKit/production delegates.

Only NSSavePanel destination choice and unrelated presentation are fixtures.
No installed App, persistent website profile or visible window is used.
"""
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import threading
import time

import argparse
HERE = Path(__file__).resolve().parent
NATIVE = HERE.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--source-main', type=Path, help='Retained baseline main.swift for the counterexample only')
args = parser.parse_args()
OUT = args.output.resolve()
OUT.mkdir(mode=0o700, parents=True, exist_ok=False)
(OUT / 'Probe.swift').write_bytes((HERE / 'HTTPDownloadResponseProbe.swift').read_bytes())
(OUT / 'driver.py').write_bytes(Path(__file__).read_bytes())
SOURCE = NATIVE
source_main = args.source_main or NATIVE / 'Sources/YNXBrowserNative/main.swift'
raw = source_main.read_bytes()
text = raw.decode()


def block(signature, source=text):
    start = source.index(signature)
    end = source.index('{', start) + 1
    depth = 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}')
        end += 1
    return source[start:end]


SIGNATURES = [
    'private func markDownloadNavigation(', 'private func restorePageAfterDownloadConversion(',
    'private func rejectsStoppedCallback(', 'private func reportNavigationFailure(',
    'private func connectionDescription(',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationResponse:',
    'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, didCommit navigation:',
    'func webView(_ webView: WKWebView, didFinish navigation:',
    'func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, didFail navigation:',
    'private func registerDownload(', 'private func endOwnedDownloadPanel(', 'private func cancelOwnedDownload(',
    'func webView(_ webView: WKWebView, navigationResponse:',
    'func webView(_ webView: WKWebView, navigationAction:',
    'func downloadDidFinish(', 'func download(_ download: WKDownload, didFailWithError',
]
if 'private func rejectUnsuccessfulDownloadResponse(' in text:
    SIGNATURES.append('private func rejectUnsuccessfulDownloadResponse(')
methods = [block(signature) for signature in SIGNATURES]
destination_signature = 'func download(_ download: WKDownload, decideDestinationUsing'
destination = block(destination_signature)
# Compile the production destination delegate through its actual ownership/HTTP
# gate, stopping exactly where it would create NSSavePanel. Only selection differs.
marker = '        let panel = NSSavePanel()'
assert destination.count(marker) == 1
destination_prefix = destination.split(marker)[0]
brace = destination_prefix.index('{') + 1
destination_prefix = (destination_prefix[:brace] +
    '\n        destinationStatuses.append((response as? HTTPURLResponse)?.statusCode ?? 0)\n' +
    destination_prefix[brace:])
destination_fixture = (destination_prefix +
    '        chooseFixtureDestination(download, activity: activity, ticket: ticket)\n    }')
active_raw = (NATIVE / 'Sources/YNXBrowserNative/main.swift').read_bytes()
snapshot = OUT / 'snapshot'
snapshot.mkdir()
(snapshot / 'main.swift').write_bytes(raw)
(snapshot / 'Actual.swift').write_text(
    'import AppKit\nimport WebKit\nimport YNXBrowserCore\nextension Controller {\n' +
    '\n'.join(methods) + '\n' + destination_fixture +
    '\nfunc feedbackForDisplayedURL(_ url: URL) -> String { connectionDescription(for: tabs[0].id, url: url) }\n' +
    '\nfunc cancelExactFixture(_ key: ObjectIdentifier, activityID: UUID) { cancelOwnedDownload(key, exactActivityID: activityID) }\n}\n')
pins = {}
for rel in ['Sources/YNXBrowserCore/' + name for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift', 'DownloadPersistence.swift']] + ['Sources/YNXBrowserNative/BrowserDownloadActivity.swift', 'Sources/YNXBrowserNative/BrowserPageFinder.swift']:
    data = (SOURCE / rel).read_bytes()
    (snapshot / Path(rel).name).write_bytes(data)
    pins[rel] = hashlib.sha256(data).hexdigest()
(OUT / 'files').mkdir()
(OUT / 'tmp').mkdir()
processes = []


def run(label, argv, environment):
    process = subprocess.Popen(argv, env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        stdout, stderr = process.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        process.kill()
        stdout, stderr = process.communicate()
    (OUT / (label + '.stdout')).write_bytes(stdout)
    (OUT / (label + '.stderr')).write_bytes(stderr)
    processes.append({'label': label, 'pid': process.pid, 'exit': process.returncode, 'reaped': process.poll() is not None})
    (OUT / 'processes.json').write_text(json.dumps(processes, indent=2) + '\n')
    return process.returncode, stdout


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            pass

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path in ('/redirect-error', '/redirect-ok'):
            self.send_response(302)
            self.send_header('Location', '/error-attachment' if self.path == '/redirect-error' else '/ok')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        kinds = ['error-attachment', 'error-link', 'redirect-error', 'redirect-ok', 'error-inline']
        if self.path == '/origin':
            data = b'<title>Origin</title><textarea></textarea>' + b''.join(('<a id="'+key+'" href="/'+key+'"'+(' download="error.html"' if key=='error-link' else '')+'>'+key+'</a>').encode() for key in kinds)
        elif self.path == '/ok':
            data = b'VALID-OWNED-DOWNLOAD'
        else:
            data = b'<title>HTTP error</title><p>ACCESS DENIED; NOT THE REQUESTED FILE</p>'
        status = 404 if self.path in ('/error-attachment','/error-inline') else 403 if self.path == '/error-link' else 200
        self.send_response(status)
        self.send_header('Content-Type', 'application/octet-stream' if self.path in ('/error-attachment','/ok') else 'text/html')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        if self.path in ('/error-attachment','/ok'):
            self.send_header('Content-Disposition', 'attachment; filename="owned.bin"')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


code, observed, requests = 1, None, []
with tempfile.TemporaryDirectory(prefix='p05-download-retry-', dir='/tmp') as temporary:
    alias = Path(temporary) / 'work'
    alias.symlink_to(OUT)
    env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    common = ['/usr/bin/xcrun', 'swiftc', '-j', '1', '-swift-version', '6', '-target', platform.machine() + '-apple-macosx14.0', '-module-cache-path', str(alias / 'module-cache')]
    core = [str(alias / 'snapshot' / name) for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift', 'DownloadPersistence.swift']]
    code, _ = run('compile-core', common + ['-emit-library', '-emit-module', '-module-name', 'YNXBrowserCore', *core, '-emit-module-path', str(alias / 'YNXBrowserCore.swiftmodule'), '-o', str(alias / 'libYNXBrowserCore.dylib')], env)
    if code == 0:
        code, _ = run('compile-probe', common + ['-parse-as-library', '-I', str(alias), '-L', str(alias), '-lYNXBrowserCore', '-Xlinker', '-rpath', '-Xlinker', str(alias), str(alias / 'snapshot/BrowserDownloadActivity.swift'), str(alias / 'snapshot/BrowserPageFinder.swift'), str(alias / 'snapshot/Actual.swift'), str(alias / 'Probe.swift'), '-o', str(alias / 'probe')], env)
    if code == 0:
        server = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
        server.requests, server.downloads = requests, 0
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            code, stdout = run('probe', [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), str(alias / 'files')], env)
            for line in stdout.decode().splitlines():
                if line.startswith('RESULT '):
                    observed = json.loads(line[7:])
        finally:
            (OUT / 'requests.json').write_text(json.dumps(requests, indent=2) + '\n')
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
files = {p.relative_to(OUT / 'files').as_posix(): {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in (OUT / 'files').rglob('*') if p.is_file()}
active_now = source_main.read_text()
drift = any(block(signature, active_now) != method for signature, method in zip(SIGNATURES, methods)) or block(destination_signature, active_now) != destination
failures = []
expected_requests = [
    '/origin', '/error-attachment', '/redirect-ok', '/ok',
    '/origin', '/error-link', '/redirect-ok', '/ok',
    '/origin', '/redirect-error', '/error-attachment', '/redirect-ok', '/ok',
    '/origin', '/redirect-ok', '/ok', '/origin', '/error-inline',
]
if requests != expected_requests:
    failures.append('Unexpected actual requests or an automatic retry')
for kind in ['error-attachment', 'error-link', 'redirect-error', 'redirect-ok']:
    saved = OUT / 'files' / kind / 'cancel.bin'
    if not saved.is_file() or saved.read_bytes() != b'VALID-OWNED-DOWNLOAD':
        failures.append('Valid explicit download bytes differ: ' + kind)
if observed:
    for row in observed['observations']:
        if row['kind'] in ('error-attachment', 'error-link', 'redirect-error'):
            if row['completionRecords'] or row['files'] or row['destinations'] or row['activityPhases'] != ['failed'] or not row['sourcePreserved']:
                failures.append('HTTP error was not rejected before destination choice: ' + row['kind'])
        elif row['kind'] == 'redirect-ok':
            if row['completionRecords'] != 1 or not row['files'] or not row['sourcePreserved']:
                failures.append('Valid redirect download failed')
        elif row['kind'].endswith('-retry'):
            if row['completionRecords'] != 1 or row['activityPhases'] != ['completed', 'failed'] or row['bytes'] != 20:
                failures.append('Explicit retry after HTTP failure did not recover: ' + row['kind'])
        elif row['kind'] == 'error-inline':
            if row['completionRecords'] or row['destinations'] or row['title'] != 'HTTP error':
                failures.append('Renderable HTTP error lost normal page behavior')
            if 'HTTP 404' not in row['fragmentFeedback']:
                failures.append('Same-document anchor lost the HTTP 404 from the displayed page')
else:
    failures.append('No actual WK result')
ok = code == 0 and observed and not failures and not drift
result = {'status': 'PASS' if ok else 'FAIL', 'observation': observed, 'actualRequests': requests, 'files': files, 'processes': processes,
          'failures': failures, 'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'sourcePins': pins, 'sourceDrift': drift,
          'activeMainSHA256AtStart': hashlib.sha256(active_raw).hexdigest(), 'destinationPrefixSHA256': hashlib.sha256(destination_prefix.encode()).hexdigest(),
          'methodSHA256': dict(zip(SIGNATURES, [hashlib.sha256(method.encode()).hexdigest() for method in methods])),
          'productChanged': False, 'installedApp': 'NOT_RUN', 'savePanel': 'NOT_RUN_PROGRAMMATIC_DESTINATION'}
(OUT / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
raise SystemExit(0 if ok else 1)
