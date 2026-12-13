#!/usr/bin/python3
"""Exercise production tab navigation and scroll lifecycle without user pasteboards or visible windows."""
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


def block(signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


signatures = [
    'private func canOperateTabs()', 'private func makeTabMenu()',
    '@objc private func selectNextTab()', '@objc private func selectPreviousTab()',
    'private func selectAdjacentTab(', '@objc private func selectNumberedTab(',
    'func validateMenuItem(', 'private func activate(', 'private func refreshTabStrip()',
    'private func revealActiveTab()', 'private func attachToPageHost(',
    '@objc private func selectTab(', '@objc private func closeSpecifiedTab(',
    'private func closeTab(', 'private func retireWindowWebContent()',
    '@objc private func closeTabAction()', 'func controlTextDidChange(', 'func controlTextDidEndEditing(',
    'func control(_ control: NSControl, textView:', 'private func showAddressFeedback(',
    'private func resolveOrdinaryInput(', 'private func clearNextAddressSearch()',
    'private var activeAddressChoice:', 'private var addressSearchProvider:',
    'private var embeddedByDefault:', 'private var addressUsesEmbeddedSearch:',
    'private func submitAddressText(', 'private func activeWebView()',
]
if 'private func closeTabFromControls(' in text:
    signatures.append('private func closeTabFromControls(')
methods = [block(signature) for signature in signatures]
choice = block('private struct SearchEngineChoice').removeprefix('private ')
close_menu_line = next(line.strip() for line in block('private func buildMenu()').splitlines()
                       if 'withTitle: "Close Tab"' in line)
wrappers = '''
func tabMenuFixture() -> NSMenu { makeTabMenu() }
func activateFixture(_ id: UUID) { activate(id) }
func attachFixture(_ view: NSView) { attachToPageHost(view) }
func closeFixture(_ id: UUID) { closeTab(id) }
func retireFixture() { retireWindowWebContent() }
func refreshTabStripFixture() { refreshTabStrip() }
func nextFixture() { selectNextTab() }
func numberFixture(_ item: NSMenuItem) { selectNumberedTab(item) }
'''
wrappers += ('func closeTabMenuFixture() -> NSMenu {\n let fileMenu = NSMenu()\n'
             + close_menu_line + '\n fileMenu.items[0].target = self\n return fileMenu\n}\n')
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
presentation = block('private struct PresentedTab:').removeprefix('private ')
(out / 'Actual.swift').write_text('import AppKit\nimport WebKit\n' + presentation + '\n' + choice + '\n' + block('final class TabButton:') + '\n' + block('final class TabCloseButton:') + '\nextension ActualTabController {\n' + '\n'.join(methods) + '\n' + wrappers + '\n}\n')
(out / 'controller.swift').write_bytes(raw)
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
sources = {
    'Probe.swift': ROOT / 'TabNavigationProbe.swift',
    'BrowserPageFinder.swift': NATIVE / 'Sources/YNXBrowserNative/BrowserPageFinder.swift',
    'BrowserChromeComponents.swift': NATIVE / 'Sources/YNXBrowserNative/BrowserChromeComponents.swift',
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
with tempfile.TemporaryDirectory(prefix='p05-tab-navigation-', dir='/tmp') as temporary:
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
drift = local_search_changed(search_pins) or any(block(signature) != method for signature, method in zip(signatures, methods))
drift = drift or block('private struct SearchEngineChoice').removeprefix('private ') != choice
drift = drift or any(hashlib.sha256(path.read_bytes()).hexdigest() != pins[name]
                     for name, path in sources.items())
result = {
    'status': 'PASS' if code == 0 and observed and observed['status'] == 'PASS' and not drift else 'FAIL',
    'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'sourcePins': pins,
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'selectedMethodDrift': drift, 'processes': processes, 'observed': observed,
    'closeMenuProductionLine': close_menu_line,
    'fixtureBoundary': 'Unordered AppKit window provides key/visibility/sheet gates; production menu/activation/close/scroll and address dispatch methods, actual native address field and ten nonpersistent WK documents. Search preferences and dispatch destination are isolated; no installed App acceptance.',
    'installedApp': 'NOT_RUN', 'clipboardRead': False, 'clipboardWritten': False,
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
