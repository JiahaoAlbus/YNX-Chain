#!/usr/bin/python3
"""Production response policy and page restoration with real WKDownload conversion.

Only destination choice and unrelated UI/registry are isolated public fixtures.
Never launches the installed Browser or presents a SavePanel.
"""
import argparse
import hashlib
import json
import os
import platform
import subprocess
import tempfile
import threading
import sys
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, type=Path)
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
    'private func markDownloadNavigation(',
    'private func restorePageAfterDownloadConversion(',
    'private func reportNavigationFailure(',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:',
    'func webView(_ webView: WKWebView, decidePolicyFor navigationResponse:',
    'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
    'func webView(_ webView: WKWebView, navigationResponse:',
    'func webView(_ webView: WKWebView, navigationAction:',
]
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)
(out / 'Probe.swift').write_bytes((ROOT / 'DownloadResponseContinuityProbe.swift').read_bytes())
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
(out / 'controller.swift').write_bytes(raw)
(out / 'BrowserPageFinder.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift').read_bytes())
corePins = {}
for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift']:
    data = (NATIVE / 'Sources/YNXBrowserCore' / name).read_bytes()
    (out / name).write_bytes(data)
    corePins[name] = hashlib.sha256(data).hexdigest()
signatures.append('private func rejectsStoppedCallback(')
methods = [block(s) for s in signatures]
(out / 'Actual.swift').write_text('import AppKit\nimport WebKit\nextension ActualController {\n' + '\n'.join(methods) + '\n func reportFailureFixture(_ error: Error, from view: WKWebView,navigation: WKNavigation?) { reportNavigationFailure(error,from:view,navigation:navigation) }\n}\n')

class Fixture(BaseHTTPRequestHandler):

    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            pass

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path in ('/redirect', '/attachmentRedirect'):
            self.send_response(302)
            self.send_header('Location', '/binary' if self.path == '/redirect' else '/mixedattachment')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        data = (
            b'<title>Original document</title>' + b''.join(
                ('<a id="' + k + '" href="/' + k + '">' + k + '</a>').encode()
                for k in ['binary', 'redirect', 'attachment', 'attachmentRedirect', 'inline']
            ) if self.path == '/origin'
            else b'<title>Inline document</title>' if self.path == '/inline'
            else b'owned-file-bytes'
        )
        self.send_response(200)
        self.send_header(
            'Content-Type',
            'text/html' if self.path in ('/origin', '/inline')
            else 'text/plain' if self.path in ('/attachment', '/mixedattachment')
            else 'application/x-owned-unsupported',
        )
        if self.path == '/attachment':
            self.send_header('Content-Disposition', 'attachment; filename="owned.txt"')
        if self.path == '/mixedattachment':
            self.send_header('Content-Disposition', 'AtTaChMeNt \t ; filename="owned.txt"')
        if self.path == '/inline':
            self.send_header('Content-Disposition', 'inline; filename="attachment.txt"')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_):
        pass
processes = []

def run(label, argv, env):
    p = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    try:
        (a, b) = p.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        p.kill()
        (a, b) = p.communicate()
    (out / (label + '.stdout')).write_bytes(a)
    (out / (label + '.stderr')).write_bytes(b)
    processes.append({
        'name': label,
        'pid': p.pid,
        'exit': p.returncode,
        'reaped': p.poll() is not None,
    })
    return (p.returncode, a)
with tempfile.TemporaryDirectory(prefix='p05-response-', dir='/tmp') as tmp:
    alias = Path(tmp) / 'work'
    alias.symlink_to(out)
    env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    (code, _) = run('compile', [
        '/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
        '-target', platform.machine() + '-apple-macosx14.0',
        '-module-cache-path', str(alias / 'module-cache'), '-parse-as-library',
        str(alias / 'Probe.swift'), str(alias / 'Actual.swift'),
        str(alias / 'Omnibox.swift'), str(alias / 'BrowserSession.swift'),
        str(alias / 'BrowserDownloadDecision.swift'), str(alias / 'BrowserPageFinder.swift'), '-o', str(alias / 'probe'),
    ], env)
    requests = []
    observed = None
    if code == 0:
        with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
            server.requests = requests
            t = threading.Thread(target=server.serve_forever)
            t.start()
            try:
                (code, a) = run('probe', [
                    str(alias / 'probe'),
                    'http://127.0.0.1:' + str(server.server_port),
                    str(alias / 'files'),
                ], env)
                for line in a.decode().splitlines():
                    if line.startswith('RESULT '):
                        observed = json.loads(line[7:])
            finally:
                server.shutdown()
                t.join()
                server.server_close()
text = source.read_text()
drift = any((block(s) != m for (s, m) in zip(signatures, methods)))
failures = []
saved = []
if observed:
    rows = observed['observations']
    if len(rows) != 9:
        failures.append('Nine actual WK scenarios required')
    for row in rows:
        if row['pending'] or row['failed'] or row['home']:
            failures.append('Wrong source-page state ' + row['kind'])
        if row['kind'] == 'inline':
            if (
                row['registered'] != 0 or row['finished'] != 0
                or row['documentTitle'] != 'Inline document'
                or not row['tabURL'].endswith('/inline')
            ):
                failures.append('Inline response incorrectly forced to download')
            continue
        if (
            row['registered'] != 1 or row['documentTitle'] != 'Original document'
            or not row['tabURL'].endswith('/origin')
            or row['tabURL'] != row['webViewURL']
        ):
            failures.append('Source document was lost ' + row['kind'])
        if any((e != {'code': 102, 'domain': 'WebKitErrorDomain'} for e in row['navigationErrors'])):
            failures.append('Unexpected navigation failure')
        if row['cancel']:
            if row['finished'] != 0 or row['fileExists'] or (not row['downloadErrors']):
                failures.append('Cancelled download produced a completion or file')
        else:
            path = out / 'files' / (row['kind'] + '-save')
            if (
                row['finished'] != 1 or row['downloadErrors']
                or not path.is_file() or path.read_bytes() != b'owned-file-bytes'
            ):
                failures.append('Saved bytes or finish count wrong ' + row['kind'])
            else:
                saved.append({
                    'kind': row['kind'],
                    'bytes': path.stat().st_size,
                    'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                })
else:
    failures.append('Actual probe did not complete; see preserved stderr')
result = {
    'status': 'PASS' if code == 0 and not drift and not failures else 'FAIL',
    'failures': failures,
    'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'methodSHA256': dict(zip(
        signatures, [hashlib.sha256(m.encode()).hexdigest() for m in methods],
    )),
    'coreSnapshotSHA256': corePins,
    'selectedMethodDrift': drift,
    'processes': processes,
    'observed': observed,
    'savedFiles': saved,
    'requests': requests,
    'productionSourceChangedOutsideSelectedMethods': source.read_bytes() != raw,
    'visibleGUI': False,
    'installedApp': 'NOT_RUN',
    'destinationChoice': 'isolated owned fixture only; not a real SavePanel acceptance',
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
