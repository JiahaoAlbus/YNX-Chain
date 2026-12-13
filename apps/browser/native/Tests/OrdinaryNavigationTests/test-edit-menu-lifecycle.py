#!/usr/bin/python3
"""Exercise production Edit menu and page-find lifecycle without user pasteboards or visible windows."""
from local_search_inputs import include_local_search, local_search_changed
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, type=Path)
parser.add_argument('--module-cache', type=Path)
args = parser.parse_args()
source = NATIVE / 'Sources/YNXBrowserNative/main.swift'
raw = source.read_bytes()
text = raw.decode()


def block(signature, source_text):
    text = source_text
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


signatures = [
    'private func canOperateTabs()', 'private func makeEditMenu()', 'private func bindWindowMenuActions(',
    'private func findablePage()', '@objc private func findInPage()',
    '@objc private func findNext()', '@objc private func findPrevious()',
    'func validateMenuItem(', 'private func attachToPageHost(',
    'private func closeTab(', 'private func retireWindowWebContent()',
    'func windowDidResignKey(',
    'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
    'private func reportNavigationFailure(', 'func webViewWebContentProcessDidTerminate(',
]
signatures.append('private func rejectsStoppedCallback(')
methods = [block(signature, text) for signature in signatures]
menu_source = NATIVE / 'Sources/YNXBrowserNative/BrowserRoutedApplication.swift'
edit_builder = block('static func makeTextEditMenu()', menu_source.read_text())
wrappers = '''
func editMenuFixture() -> NSMenu { makeEditMenu() }
func bindFixture(_ menu: NSMenu) { bindWindowMenuActions(menu) }
func attachFixture(_ view: NSView) { attachToPageHost(view) }
func closeFixture(_ id: UUID) { closeTab(id) }
func retireFixture() { retireWindowWebContent() }
func failureFixture(_ error: Error, view: WKWebView) {
    reportNavigationFailure(error, from: view, navigation: activeID.flatMap { navigationStates[$0]?.navigation })
}
'''
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
(out / 'Actual.swift').write_text('import AppKit\nimport WebKit\nextension ActualMenuController {\n'
                                  + '\n'.join(methods) + '\n' + wrappers + '\n}\n'
                                  + '@MainActor enum RoutedBrowserMenu {\n' + edit_builder + '\n}\n')
(out / 'controller.swift').write_bytes(raw)
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
sources = {
    'Probe.swift': ROOT / 'EditMenuLifecycleProbe.swift',
    'BrowserPageFinder.swift': NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift',
    'BrowserPendingSaveQuitShortcut.swift': NATIVE / 'Sources/YNXBrowserNative/BrowserPendingSaveQuitShortcut.swift',
    'Omnibox.swift': NATIVE / 'Sources/YNXBrowserCore/Omnibox.swift',
    'BrowserSession.swift': NATIVE / 'Sources/YNXBrowserCore/BrowserSession.swift',
}
pins = {}
for name, path in sources.items():
    data = path.read_bytes()
    (out / name).write_bytes(data)
    pins[name] = hashlib.sha256(data).hexdigest()
processes = []


def run(name, argv, env):
    child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=60)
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


observed = None
with tempfile.TemporaryDirectory(prefix='p05-edit-menu-', dir='/tmp') as temporary:
    alias = Path(temporary) / 'work'
    alias.symlink_to(out)
    env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    argv = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
            '-target', platform.machine() + '-apple-macosx14.0',
            '-module-cache-path', str(args.module_cache or alias / 'module-cache'), '-parse-as-library']
    argv += [str(alias / name) for name in ['Probe.swift', 'Actual.swift'] + list(sources)[1:]]
    argv += ['-o', str(alias / 'probe')]
    search_pins = include_local_search(argv, alias)
    code, _ = run('compile', argv, env)
    if code == 0:
        code, stdout = run('probe', [str(alias / 'probe')], env)
        for line in stdout.decode().splitlines():
            if line.startswith('RESULT '):
                observed = json.loads(line[7:])
text = source.read_text()
drift = local_search_changed(search_pins) or any(block(signature, text) != method for signature, method in zip(signatures, methods))
drift = drift or block('static func makeTextEditMenu()', menu_source.read_text()) != edit_builder
drift = drift or any(hashlib.sha256(path.read_bytes()).hexdigest() != pins[name]
                     for name, path in sources.items())
result = {
    'status': 'PASS' if code == 0 and observed and observed['status'] == 'PASS' and not drift else 'FAIL',
    'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'sharedEditMenuSHA256': hashlib.sha256(edit_builder.encode()).hexdigest(), 'sourcePins': pins,
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'selectedMethodDrift': drift, 'processes': processes, 'observed': observed,
    'fixtureBoundary': 'Unordered AppKit window provides key/visibility gates; real menus, native text undo and nonpersistent WK find execute; no installed App acceptance.',
    'installedApp': 'NOT_RUN', 'clipboardRead': False, 'clipboardWritten': False,
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
