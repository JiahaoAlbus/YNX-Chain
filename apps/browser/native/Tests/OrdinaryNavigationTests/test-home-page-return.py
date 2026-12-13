#!/usr/bin/python3
"""Real AppKit actions and nonpersistent WK Home/Search/page-history continuity."""
from local_search_inputs import include_local_search, local_search_changed
import argparse
import hashlib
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
parser.add_argument('--controller', type=Path)
parser.add_argument('--pending-history-delta', action='store_true')
parser.add_argument('--failed-anchor-delta', action='store_true')
parser.add_argument('--module-cache', type=Path)
args = parser.parse_args()
source = args.controller or NATIVE / 'Sources/YNXBrowserNative/main.swift'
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
signatures += [
    '@objc private func showHomeAction()', '@objc private func showSearchAction()',
    'private func openHomeTab(', 'private func activate(', 'private func navigateTab(',
    'private func keepsDisplayedDocument(', '@objc private func goForward()',
    '@objc private func newTabAction()', '@objc private func focusAddress()', '@objc private func reload()',
]
if 'private func recoverableFailureView(' in text:
    signatures.append('private func recoverableFailureView(')
if 'private func provisionalReturnView(' in text:
    signatures.append('private func provisionalReturnView(')
signatures.append('private func rejectsStoppedCallback(')
signatures += ['private func canOperateTabs()', 'private func stoppableWebView()', '@objc private func stopLoading()']
if 'private func loadingPageView()' in text:
    signatures.append('private func loadingPageView()')
if 'private func clearNextAddressSearch()' in text:
    signatures.append('private func clearNextAddressSearch()')
if 'private func stoppableState(' in text:
    signatures.append('private func stoppableState(')
methods = [block(signature) for signature in signatures]
back_line = next(line.strip() for line in text.splitlines() if line.strip().startswith('backButton?.isEnabled ='))
forward_line = next(line.strip() for line in text.splitlines() if line.strip().startswith('forwardButton?.isEnabled ='))
chrome = block('private func refreshChrome()')
address_block = chrome[chrome.index('guard let id = activeID'):chrome.index(back_line)].strip()
factory = block('private func makeWebView(configuration:')
observers = factory[factory.index('documentURLObservers['):factory.index('return view')]
extension = ('import AppKit\nimport WebKit\nextension ActualSessionController {\n'
             + '\n'.join(methods) + '\n'
             + 'func openHomeFixture() { openHomeTab(isPrivate: false) }\n'
             + 'func navigateFixture(_ url: URL) { navigateTab(url) }\n'
             + 'func activateFixture(_ id: UUID) { activate(id) }\n'
             + 'func observeFixtureDocument(_ view: WKWebView) {\n' + observers + '\n}\n'
             + 'func dispatchFixture(_ name: String) {\n let button = name == "back" ? backButton! : name == "forward" ? forwardButton! : NSButton()\n button.target = self\n switch name {\n case "home": button.action = #selector(showHomeAction)\n case "search": button.action = #selector(showSearchAction)\n case "back": button.action = #selector(goBack)\n case "reload": button.action = #selector(reload)\n case "newtab": button.action = #selector(newTabAction)\n default: button.action = #selector(goForward)\n }\n button.performClick(nil)\n }\n'
             + 'func refreshChrome() {\n' + address_block + '\n' + back_line + '\n' + forward_line + '\n}\n}\n')
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)
(out / 'Actual.swift').write_text(extension)
(out / 'Probe.swift').write_bytes((ROOT / 'HomePageReturnProbe.swift').read_bytes())
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
(out / 'controller.swift').write_bytes(raw)
(out / 'BrowserPageFinder.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift').read_bytes())
core_pins = {}
for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift']:
    data = (NATIVE / 'Sources/YNXBrowserCore' / name).read_bytes()
    (out / name).write_bytes(data)
    core_pins[name] = hashlib.sha256(data).hexdigest()
(out / 'BrowserChromeComponents.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserChromeComponents.swift').read_bytes())


class Fixture(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            pass

    def do_GET(self):
        if self.path == '/_release-slow':
            self.server.slow_release.set()
            self.send_response(204)
            self.end_headers()
            return
        if self.path == '/_stats':
            payload = json.dumps(self.server.requests).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        self.server.requests.append({'method': 'GET', 'path': self.path})
        if self.path == '/anchor-failure':
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            self.connection.close()
            return
        if self.path == '/slow-history':
            self.server.slow_release.clear()
            self.server.slow_release.wait(8)
        payload = ('<title>Owned '+self.path+'</title><form method="POST" action="/submitted"><input id="draft" name="q" value="owned"></form><a id="jump" href="#section">jump</a><div id="section">section</div>').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        self.server.requests.append({'method': 'POST', 'path': self.path, 'body': body.decode('ascii')})
        payload = b'<title>Owned POST</title><input id="draft" value="owned"><a id="jump" href="#section">jump</a><div id="section">section</div>'
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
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
    argv.insert(-2, str(alias / 'BrowserChromeComponents.swift'))
    search_pins = include_local_search(argv, alias)
    code, _ = run('compile', argv, env)
    if code == 0:
        with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
            server.requests = requests
            server.post_counts = {}
            server.slow_release = threading.Event()
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                probe_args = [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), str(alias / 'files'), '--expect-fixed']
                if args.pending_history_delta:
                    probe_args.append('--pending-history-delta')
                if args.failed_anchor_delta:
                    probe_args.append('--failed-anchor-delta')
                code, stdout = run('probe', probe_args, env)
                for line in stdout.decode().splitlines():
                    if line.startswith('RESULT '):
                        observed = json.loads(line[7:])
            finally:
                server.slow_release.set()
                server.shutdown()
                thread.join()
                server.server_close()
text = source.read_text()
drift = local_search_changed(search_pins) or any(block(signature) != method for signature, method in zip(signatures, methods))
new_factory = block('private func makeWebView(configuration:')
new_observers = new_factory[new_factory.index('documentURLObservers['):new_factory.index('return view')]
drift = drift or observers != new_observers or any(line not in text for line in [address_block, back_line, forward_line])
failures = []
if not observed or code != 0:
    failures.append('Actual AppKit/WK probe failed; see preserved stdout/stderr')
elif args.failed_anchor_delta:
    rows = observed.get('observations', [])
    if len(rows) != 2 or not all(row.get('passed') is True for row in rows):
        failures.append('Failed navigation could not return to the retained fragment/document')
    for path in ['/anchor-source-get', '/anchor-source-post']:
        if sum(row['method'] == 'GET' and row['path'] == path for row in requests) != 1:
            failures.append('Retained source document reloaded: ' + path)
    if sum(row['method'] == 'POST' for row in requests) != 1 or any(row['method'] == 'GET' and row['path'] == '/submitted' for row in requests):
        failures.append('Retained POST was replayed or converted to GET')
elif args.pending_history_delta:
    rows = observed.get('observations', [])
    if [row.get('scenario') for row in rows] != ['GET-anchor', 'POST-anchor', 'GET-first']:
        failures.append('Expected GET history, retained POST and first-document cases')
    for row in rows:
        for key in ['backEnabled', 'sameWK', 'sameDocument', 'draftKept', 'historyKept',
                    'backgroundSelectionKept', 'noLoadingSurface', 'nextBackForwardCorrect']:
            if row.get(key) is not True:
                failures.append('Pending Back lost the committed document or history: ' + key)
        if row.get('allowsAutomaticRestore') != (row.get('scenario') != 'POST-anchor'):
            failures.append('Pending Back changed the committed request replay boundary')
elif not args.pending_history_delta:
    rows = observed['observations']
    if len(rows) != 5:
        failures.append('Expected four source-document cases and real history/tab controls')
    for row in rows[:4]:
        for key in ['homeStayedOnSourceTab', 'backEnabledOnHome', 'homeShown', 'returnedToSourceTab',
                    'sourceViewShownAfterBack', 'sameWKView', 'sameWKHistory', 'sameURL', 'anchorAddressTracked']:
            if row.get(key) is not True:
                failures.append('Home did not preserve source document: ' + key)
        if row['tabs'] != 1 or row['sourceDraft'] != 'retained-draft' or row['searchDraft'] != 'native-search-draft':
            failures.append('Home created another tab or lost a draft')
        if row['searchFocused'] != (row['action'] == 'search') or not row['addressAfterBack'].endswith('#section'):
            failures.append('Search focus or committed address is wrong')
    if rows and not all(rows[-1].get(key) is True for key in ['GETHistoryBackForwardCorrect', 'explicitNewTabPreserved',
                                                            'nativeHomeIsTabLocal', 'homeNavigationClearsSurface']):
        failures.append('Real WK Back/Forward or tab controls failed')
expected = [
    {'method': 'GET', 'path': '/form'}, {'method': 'GET', 'path': '/form'},
    {'method': 'POST', 'path': '/submitted', 'body': 'q=owned'},
    {'method': 'GET', 'path': '/form'}, {'method': 'GET', 'path': '/form'},
    {'method': 'POST', 'path': '/submitted', 'body': 'q=owned'},
]
if not args.pending_history_delta and not args.failed_anchor_delta and (requests[:6] != expected or any(row['method'] != 'GET' or row['path'] not in ['/one', '/two', '/three'] for row in requests[6:])):
    failures.append('Home, Reload or Back replayed a request or POST')
if not args.pending_history_delta and not args.failed_anchor_delta and not {'/one', '/two', '/three'}.issubset({row['path'] for row in requests[6:]}):
    failures.append('Real GET page-history control did not execute')
if args.pending_history_delta:
    get_case = [{'method': 'GET', 'path': path} for path in ['/history-source', '/other', '/slow-history']]
    post_case = [get_case[0], {'method': 'POST', 'path': '/submitted', 'body': 'q=owned'}] + get_case[1:]
    if requests != get_case + post_case + get_case:
        failures.append('Back/Forward replayed a slow request, original document or POST')
if '!homeOverlayTabIDs.contains(id)' not in block('private func pageDocument('):
    failures.append('Hidden website incorrectly remains selectable as the displayed Home page')
result = {
    'status': 'PASS' if observed and code == 0 and not drift and not failures else 'FAIL',
    'mode': 'failed-anchor-delta' if args.failed_anchor_delta else 'pending-history-delta' if args.pending_history_delta else 'original-home-return',
    'failures': failures,
    'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'backEnableProductionLine': back_line,
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'observed': observed, 'requests': requests, 'processes': processes, 'selectedMethodDrift': drift,
    'coreSnapshotSHA256': core_pins,
    'chromeSnapshotSHA256': hashlib.sha256((out / 'BrowserChromeComponents.swift').read_bytes()).hexdigest(),
    'URLAndTitleObserversSHA256': hashlib.sha256(observers.encode()).hexdigest(),
    'installedApp': 'NOT_RUN', 'visibleGUI': False,
    'scope': 'Actual NSButton dispatch, Chrome address/search controls, ordinary production Home/Back/Forward/navigation/render methods and URL/title observers; real nonpersistent WK and numeric loopback. Key-window gate and Home/page-host wrappers are isolated shells, not installed-app GUI acceptance.',
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
