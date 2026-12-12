#!/usr/bin/env python3
"""Real nonpersistent WK <a download> action preserves routed document state.

Only numeric-loopback authorization and download destination are QA boundaries.
No protected route, public search, installed Browser, SavePanel or GUI is used.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--native-source', type=Path, default=HERE.parents[2] / 'native')
parser.add_argument('--source-page', type=Path)
parser.add_argument('--response-attachment', action='store_true',
                    help='Exercise both a link and a typed address that become downloads after the response')
args = parser.parse_args()
native = args.native_source.resolve()
page = args.source_page or native / 'Sources/YNXBrowserNative/RoutedBrowserPage.swift'
raw = page.read_bytes()
text = raw.decode()
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)


def block(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


signatures = [
    'private func navigate(_ request:',
    'func webView(_ webView: WKWebView, decidePolicyFor action:',
    'func webView(_ webView: WKWebView, decidePolicyFor response:',
    'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, didCommit navigation:',
    'func webView(_ webView: WKWebView, didFinish navigation:',
    'func webView(_ webView: WKWebView, didFail navigation:',
    'func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation:',
    'private func navigationFailed(', 'private func isSearchWebsite(',
    'private func isSearchResultEndpoint(', 'private func hasSearchQuery(',
    'private func updateSearchNavigationContext(', 'private func invalidateSearchObservation()',
]
methods = [block(text, signature) for signature in signatures]
if 'private func finishNoContentNavigation(' in text:
    signatures.append('private func finishNoContentNavigation(')
    methods.append(block(text, signatures[-1]))
restore = 'private func restoreDisplayedDocument(' if 'private func restoreDisplayedDocument(' in text else 'private func restoreDisplayedDocumentAfterDownload('
if restore in text:
    signatures.append(restore)
    methods.append(block(text, restore))
actual = ('import AppKit\nimport WebKit\n' + block(text, '@MainActor final class RoutedAddressGETRetry {')
          + '\n' + block(text, '@MainActor final class RoutedPageLoadingState {')
          + '\nextension Page {\n' + '\n'.join(methods)
          + '\nfunc navigateFixture(_ request: URLRequest, typed: Bool = false) throws { try navigate(request, in: web!, retryableAddressGET: typed) }\n}\n')
(out / 'Actual.swift').write_text(actual)
(out / 'Probe.swift').write_bytes((HERE / 'RoutedExplicitDownloadProbe.swift').read_bytes())
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
(out / 'RoutedBrowserPage.swift').write_bytes(raw)
core_pins = {}
for name in ['Omnibox.swift', 'BrowserDownloadDecision.swift']:
    data = (native / 'Sources/YNXBrowserCore' / name).read_bytes()
    (out / name).write_bytes(data)
    core_pins[name] = hashlib.sha256(data).hexdigest()


class Fixture(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            self.server.peer_resets += 1

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path == '/no-content':
            self.send_response(204)
            self.end_headers()
            return
        if self.path == '/origin':
            body = b'<title>Source document</title><input id="draft" value="initial"><a id="save" href="/owned.txt" download="owned.txt">Save</a><a id="next" href="/next">Next</a>'
            content_type = 'text/html'
        elif self.path == '/owned.txt':
            body = b'owned-download-bytes'
            content_type = 'application/octet-stream'
        elif self.path == '/next':
            body = b'<title>Next document</title><p>Next real document</p>'
            content_type = 'text/html'
        else:
            self.send_error(404)
            return
        self.send_response(203 if self.path == '/origin' else 200)
        if args.response_attachment and self.path == '/owned.txt':
            self.send_header('Content-Disposition', 'attachment; filename=owned.txt')
        if args.response_attachment and self.path == '/origin':
            body = body.replace(b' download="owned.txt"', b'')
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_):
        pass


processes = []


def run(name, argv, env, limit):
    child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=limit)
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
peer_resets = 0
observed = None
with tempfile.TemporaryDirectory(prefix='p05-explicit-download-', dir='/tmp') as temporary:
    alias = Path(temporary) / 'work'
    alias.symlink_to(out)
    env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    argv = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1', '-parse-as-library',
            '-module-cache-path', str(alias / 'module-cache')]
    argv.extend(str(alias / name) for name in ['Probe.swift', 'Actual.swift', 'Omnibox.swift', 'BrowserDownloadDecision.swift'])
    argv.extend(['-o', str(alias / 'probe')])
    code, _ = run('compile', argv, env, 45)
    if code == 0:
        with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
            server.requests = requests
            server.peer_resets = 0
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                code, stdout = run('probe', [str(alias / 'probe'),
                    'http://127.0.0.1:' + str(server.server_port), str(alias / 'files'),
                    'response' if args.response_attachment else 'explicit'], env, 40)
                for line in stdout.decode().splitlines():
                    if line.startswith('RESULT '):
                        observed = json.loads(line[7:])
            finally:
                server.shutdown()
                thread.join()
                server.server_close()
                peer_resets = server.peer_resets
if args.response_attachment:
    returning = ['/origin', '/owned.txt', '/no-content', '/next']
    expected_requests = returning * 2 + (['/no-content'] + returning) * 2
else:
    expected_requests = ['/origin', '/owned.txt', '/next'] * 2
status = observed.get('status') if observed else 'FAIL'
if code or requests != expected_requests:
    status = 'FAIL'
result = {
    'status': status, 'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'sourceUnchanged': page.read_bytes() == raw,
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'coreSHA256': core_pins, 'processes': processes, 'observed': observed,
    'requests': requests, 'expectedPeerResetsAtTeardown': peer_resets, 'exactRequestSequence': requests == expected_requests,
    'actualWK': True, 'installedApp': False, 'visibleGUI': False,
    'routeBoundary': 'Numeric-loopback authorization/session shells only; no Tor/Nym backend or protected qualification.',
    'downloadBoundary': 'Real WKDownload destination is owned fixture path, not route download persistence or SavePanel acceptance.',
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if status == 'PASS' else 2 if status == 'NOT_TESTED' else 1)
