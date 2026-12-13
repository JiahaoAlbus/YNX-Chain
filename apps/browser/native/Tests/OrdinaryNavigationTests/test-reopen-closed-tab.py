#!/usr/bin/python3
"""Real AppKit actions and nonpersistent WK user Stop/Reload continuity."""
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
signatures += [
    'private func canOperateTabs()', 'private func rejectsStoppedCallback(',
    'private func stoppableWebView()', 'private func updateLoadingControl()',
    '@objc private func reloadOrStop()', '@objc private func stopLoading()',
    'private func attachToPageHost(', 'private func closeTab(', 'func validateMenuItem(',
]
signatures += [
    'private func beginOrdinarySessionActivity()', 'private func recordClosedTab(', 'private func canReopenClosedTab()',
    '@objc private func reopenClosedTab()', 'private func clearClosedTabHistory()',
    'private func restoreTabs()', 'private func retireWindowWebContent()',
]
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
reopen_line = next(line.strip() for line in block('private func buildMenu()').splitlines() if 'withTitle: "Reopen Closed Tab"' in line)
reopen_modifier_line = next(line.strip() for line in block('private func buildMenu()').splitlines() if line.strip().startswith('reopen.keyEquivalentModifierMask ='))
clear_method = block('@objc private func clearData()')
clear_recovery_lines = [
    next(line.strip() for line in clear_method.splitlines() if line.strip() == 'clearClosedTabHistory()'),
    next(line.strip() for line in clear_method.splitlines() if line.strip() == 'let root = coordinator ?? self'),
    next(line.strip() for line in clear_method.splitlines() if line.strip() == '_ = root.sessionPersistence.clear()'),
    next(line.strip() for line in clear_method.splitlines() if line.strip() == 'defaults.removeObject(forKey: "tabs")'),
    next(line.strip() for line in clear_method.splitlines() if 'removeObject(forKey: BrowserLocalProfile.activeTabKey)' in line),
]
clear_recovery_body = '\n'.join(clear_recovery_lines)
stop_line = next(line.strip() for line in block('private func buildMenu()').splitlines() if 'withTitle: "Stop Loading"' in line)
extension = ('import AppKit\nimport WebKit\nextension ActualReopenController {\n'
             + '\n'.join(methods) + '\n'
             + 'func openHomeFixture() { openHomeTab(isPrivate: false) }\n'
             + 'func navigateFixture(_ url: URL) { navigateTab(url) }\n'
             + 'func activateFixture(_ id: UUID) { activate(id) }\n'
             + 'func observeFixtureDocument(_ view: WKWebView) {\n' + observers + '\n}\n'
             + 'func dispatchFixture(_ name: String) {\n let button = name == "back" ? backButton! : name == "forward" ? forwardButton! : NSButton()\n button.target = self\n switch name {\n case "home": button.action = #selector(showHomeAction)\n case "search": button.action = #selector(showSearchAction)\n case "back": button.action = #selector(goBack)\n case "reload": button.action = #selector(reload)\n case "newtab": button.action = #selector(newTabAction)\n default: button.action = #selector(goForward)\n }\n button.performClick(nil)\n }\n'
             + f'''
func configureStopButtonFixture() {{
    reloadButton!.target = self
    reloadButton!.action = #selector(reloadOrStop)
    window.contentView!.addSubview(reloadButton!)
}}
func commandReopenFixture() -> Bool {{
    let fileMenu = NSMenu()
    {reopen_line}
    {reopen_modifier_line}
    reopen.target = self
    let event = NSEvent.keyEvent(with: .keyDown, location: .zero,
        modifierFlags: [.command, .shift], timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: "T",
        charactersIgnoringModifiers: "t", isARepeat: false, keyCode: 17)!
    return fileMenu.performKeyEquivalent(with: event)
}}
func reloadFixture() {{ reload() }}
func restoreFixture() {{ restoreTabs() }}
func retireContentsFixture() {{ retireWindowWebContent() }}
func reopenAvailableFixture() -> Bool {{ canReopenClosedTab() }}
func clearClosedHistoryFixture() {{ clearClosedTabHistory() }}
func passivePersistenceFixture() {{ persistTabs() }}
func clearRecoveryFixture() {{
    {clear_recovery_body}
}}
func clickReloadStopFixture() {{ reloadButton!.performClick(nil) }}
func stopFixture() {{ stopLoading() }}
func closeFixture(_ id: UUID) {{ closeTab(id) }}
func commandStopFixture() -> Bool {{
    let navigationMenu = NSMenu()
    {stop_line}
    navigationMenu.items[0].target = self
    let event = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: .command,
        timestamp: 0, windowNumber: window.windowNumber, context: nil,
        characters: ".", charactersIgnoringModifiers: ".", isARepeat: false, keyCode: 47)!
    return navigationMenu.performKeyEquivalent(with: event)
}}
func refreshChrome() {{
    updateLoadingControl()
    {address_block}
    {back_line}
    {forward_line}
}}
}}
''')
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)
(out / 'Actual.swift').write_text(extension)
(out / 'Probe.swift').write_bytes((ROOT / 'ReopenClosedTabProbe.swift').read_bytes())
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
        # Closing a provisional fixture page can disconnect before its headers.
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        self.server.requests.append({'method': 'GET', 'path': self.path})
        if self.path == '/never-committed':
            self.server.release.wait(8)
        payload = ("<title>Owned " + self.path + "</title><form method='POST' action='/post-result'><input id='draft' name='q' value='owned'></form>").encode()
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
        self.server.requests.append({'method': 'POST', 'path': self.path, 'body': body.decode()})
        payload = b'<title>Owned POST result</title><input value="post-result">'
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
clear_close_observed = None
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
            server.release = threading.Event()
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                code, stdout = run('probe', [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), str(alias / 'files'), '--expect-fixed'], env)
                for line in stdout.decode().splitlines():
                    if line.startswith('CLEAR_CLOSE '):
                        clear_close_observed = json.loads(line[12:])
                    if line.startswith('RESULT '):
                        observed = json.loads(line[7:])
            finally:
                server.release.set()
                server.shutdown()
                thread.join()
                server.server_close()
text = source.read_text()
drift = local_search_changed(search_pins) or any(block(signature) != method for signature, method in zip(signatures, methods))
new_factory = block('private func makeWebView(configuration:')
new_observers = new_factory[new_factory.index('documentURLObservers['):new_factory.index('return view')]
drift = drift or observers != new_observers or any(line not in text for line in [address_block, back_line, forward_line])
failures = []
if not observed or observed.get('status') != 'PASS' or code != 0:
    failures.append('Actual reopened-tab probe failed; see retained stderr')
if sum(row['method'] == 'POST' for row in requests) != 1:
    failures.append('POST replayed or original submission absent')
if sum(row['method'] == 'GET' and row['path'] == '/post-result' for row in requests) != 1:
    failures.append('Only the explicit later address submission may GET the POST address')
if any(row['path'] == '/legacy' for row in requests):
    failures.append('Unknown legacy request replayed')
result = {
    'status': 'PASS' if observed and code == 0 and not drift and not failures else 'FAIL',
    'coreSnapshotSHA256': core_pins, 'URLAndTitleAndLoadingObserversSHA256': hashlib.sha256(observers.encode()).hexdigest(),
    'clearRecoveryProductionLines': clear_recovery_lines, 'clearCloseObserved': clear_close_observed,
    'reopenMenuProductionLine': reopen_line, 'reopenModifierProductionLine': reopen_modifier_line,
    'failures': failures, 'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'observed': observed, 'requests': requests, 'processes': processes, 'selectedMethodDrift': drift,
    'clearDataBoundary': 'Only original recovery-clear statements execute against a fresh owned suite; no real default WK store, Wallet data, user profile or NSAlert is touched.',
    'scope': 'Actual ordinary closed-tab/menu/navigation/Stop/Reload/failure/render methods; actual native button/address controls and nonpersistent WK with numeric-loopback HTTP. Unordered window provides key gate. Delayed terminal replay uses original WKNavigation objects as explicit callback guard delta; not installed App acceptance.',
    'installedApp': 'NOT_RUN', 'visibleGUI': False,
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
