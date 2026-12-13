#!/usr/bin/python3
"""Same-source native bookmarks across cold processes and a private Cancel boundary."""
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
import uuid

ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, type=Path)
parser.add_argument('--source-root', type=Path, default=NATIVE)
parser.add_argument('--phase', choices=['site-information'])
parser.add_argument('--module-cache', type=Path)
args = parser.parse_args()
phases = [args.phase] if args.phase else ['add', 'read-delete', 'private-empty', 'library-pages', 'site-information']
NATIVE = args.source_root.resolve()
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
signatures += [
    '@objc private func bookmarkAction()', 'private func pageDocument(',
    'private func selectLibrary(', 'private func refreshLibrary()',
    '@objc private func showBookmarks()', '@objc private func openLibraryPage(',
    'private func navigate(_ input:', 'private func searchDocuments(', '@objc private func showSecurity()',
]
if 'private func loadingPageView()' in text:
    signatures.append('private func loadingPageView()')
for signature in ['@objc private func changeLibraryPage(', 'private func openSavedPage(']:
    if signature in text:
        signatures.append(signature)
signatures.append('@objc private func showHistory()')
if 'private func clearNextAddressSearch()' in text:
    signatures.append('private func clearNextAddressSearch()')
if 'private func resolveOrdinaryInput(' in text:
    signatures += ['private func resolveOrdinaryInput(', 'private var effectiveLocalPort:', 'private var pendingLocalPort:']
if 'private func stoppableState(' in text:
    signatures.append('private func stoppableState(')
methods = [block(signature) for signature in signatures]
choice = block('private struct SearchEngineChoice').removeprefix('private ')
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
extension = ('import AppKit\nimport WebKit\n' + choice + '\n' + block('struct PermissionRecord:') + '\ntypealias VisitRecord = BrowserVisitRecord\n' + block('final class LibraryPageButton:') + '\nextension ActualBookmarkController {\n'
             + '\n'.join(methods) + '\n'
             + 'func openHomeFixture() { openHomeTab(isPrivate: isPrivateWindow) }\n'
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
func clickBookmarkFixture() {{
    let button = NSButton()
    button.target = self
    button.action = #selector(bookmarkAction)
    button.performClick(nil)
}}
func showBookmarksFixture() {{ showBookmarks() }}
func showHistoryFixture() {{ showHistory() }}
func showSecurityFixture() {{ showSecurity() }}
func searchFixture(_ input: String) -> Bool {{ navigate(input, embedded:true) }}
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
site_info_line = next(line.strip() for line in block('private func buildChrome()').splitlines() if 'let siteInfo = symbolButton(' in line)
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'files').mkdir(mode=0o700)
(out / 'Actual.swift').write_text(extension)
(out / 'Probe.swift').write_bytes((ROOT / 'BookmarkLifecycleProbe.swift').read_bytes())
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
(out / 'controller.swift').write_bytes(raw)
(out / 'BrowserPageFinder.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift').read_bytes())
core_pins = {}
for name in ['Omnibox.swift', 'BrowserSession.swift', 'BrowserDownloadDecision.swift']:
    data = (NATIVE / 'Sources/YNXBrowserCore' / name).read_bytes()
    (out / name).write_bytes(data)
    core_pins[name] = hashlib.sha256(data).hexdigest()
(out / 'BrowserChromeComponents.swift').write_bytes((NATIVE / 'Sources/YNXBrowserNative/BrowserChromeComponents.swift').read_bytes())

selection_source = (NATIVE / 'Sources/YNXBrowserCore/PageSelection.swift').read_text()
def selection_block(signature):
    start = selection_source.index(signature)
    end = selection_source.index('{', start) + 1
    depth = 1
    while depth:
        depth += (selection_source[end] == '{') - (selection_source[end] == '}')
        end += 1
    return selection_source[start:end]
selection_excerpt = ('import Foundation\n' + selection_block('public struct BrowserPageDocument:')
                     + '\npublic enum BrowserPageSelectionStore {\n'
                     + selection_block('public static func canonicalOrigin(') + '\n}\n')
(out / 'BookmarkDocument.swift').write_text(selection_excerpt)


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path == '/site-failure':
            self.close_connection = True
            return
        if self.path == '/site-slow':
            self.server.release.wait(timeout=2)
        payload = ("<title>Owned bookmark page</title><h1>" + self.path + "</h1>").encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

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
observed = []
suite = "com.ynx.browser.qa.bookmarks." + str(uuid.uuid4())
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
        str(alias / 'BrowserDownloadDecision.swift'), str(alias / 'BookmarkDocument.swift'), str(alias / 'BrowserPageFinder.swift'), '-o', str(alias / 'probe'),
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
                for phase in phases:
                    code, stdout = run(phase, [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), suite, phase], env)
                    phase_observed = None
                    for line in stdout.decode().splitlines():
                        if line.startswith('RESULT '):
                            phase_observed = json.loads(line[7:])
                    if phase_observed:
                        observed.append(phase_observed)
                    if code or not phase_observed:
                        break
            finally:
                cleanup_code, _ = run('cleanup', [str(alias / 'probe'), 'http://127.0.0.1:' + str(server.server_port), suite, 'cleanup'], env)
                if code == 0:
                    code = cleanup_code
                server.release.set()
                server.shutdown()
                thread.join()
                server.server_close()
text = source.read_text()
drift = local_search_changed(search_pins) or any(block(signature) != method for signature, method in zip(signatures, methods))
drift = drift or block('private struct SearchEngineChoice').removeprefix('private ') != choice
new_factory = block('private func makeWebView(configuration:')
new_observers = new_factory[new_factory.index('documentURLObservers['):new_factory.index('return view')]
drift = drift or observers != new_observers or any(line not in text for line in [address_block, back_line, forward_line, site_info_line])
failures = []
if code != 0 or len(observed) != len(phases) or not all(item.get('status') == 'PASS' for item in observed):
    failures.append('Actual native bookmark cold-process flow incomplete; see retained stdout/stderr')
if len({item.get('pid') for item in observed}) != len(phases):
    failures.append('Each selected phase must use a distinct process')
expected_requests = ([] if args.phase else ['/bookmark', '/bookmark', '/private', '/saved/60', '/saved/60']) + ['/site-information', '/site-slow', '/site-failure']
# WebKit may retry an idempotent GET when a loopback peer closes before headers.
# Bound that observed failure-only suffix; no other target or retry is permitted.
expected_prefix = expected_requests[:-1]
failure_requests = requests[len(expected_prefix):]
if (requests[:len(expected_prefix)] != expected_prefix or not 1 <= len(failure_requests) <= 4
        or any(path != '/site-failure' for path in failure_requests)):
    failures.append('Unexpected navigation while adding, reading or deleting bookmarks')
result = {
    'status': 'PASS' if code == 0 and len(observed) == len(phases) and not drift and not failures
              and 'symbolButton("info.circle",' in site_info_line else 'FAIL',
    'phases': phases, 'siteInfoSymbolLine': site_info_line,
    'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'nativeSourceRoot': str(NATIVE),
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'coreSnapshotSHA256': core_pins,
    'documentExcerptSHA256': hashlib.sha256(selection_excerpt.encode()).hexdigest(),
    'selectedMethodDrift': drift, 'processes': processes, 'observed': observed,
    'requests': requests, 'failures': failures, 'ownedSuite': suite,
    'suiteCleaned': any(p['name'] == 'cleanup' and p['exit'] == 0 for p in processes),
    'scope': 'Exact native bookmark action, page-document admission, native library render/link and ordinary navigation methods. Actual NSButton dispatch and nonpersistent WK HTTP. Selected independent processes read one fresh owned UserDefaults suite. Site information uses real loopback HTTP, pending/cancel/failure callbacks; saved/crashed state and address draft are controlled local inputs. HTTPS success is not exercised or inferred. Unordered key-window gate and NSAlert Cancel response are test doubles; no real GUI modal/private-confirmation acceptance claimed.',
    'installedApp': 'NOT_RUN', 'visibleGUI': False, 'userProfileTouched': False,
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
