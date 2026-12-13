#!/usr/bin/python3
"""Cold-process ordinary session selection through production lifecycle methods."""
from local_search_inputs import include_local_search, local_search_changed
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import threading
import time
import uuid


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
        payload = ('<title>Owned ' + self.path + '</title><p id="page">' + self.path + '</p>').encode()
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
    parser.add_argument('--session', type=Path)
    parser.add_argument('--module-cache', type=Path)
    args = parser.parse_args()
    here = Path(__file__).resolve().parent
    native = here.parents[1]
    source = args.controller or native / 'Sources/YNXBrowserNative/main.swift'
    session = args.session or native / 'Sources/YNXBrowserCore/BrowserSession.swift'
    out = args.output.resolve()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    raw = source.read_bytes()
    core = session.read_bytes()
    text = raw.decode()
    signatures = [
        'private func activate(', 'private func persistTabs()',
        'private func openOrdinarySessionWindows()', 'private func restoreTabs()',
        'private func renderActivePage()', 'private func openHomeTab(',
        'private func closeTab(', 'func windowWillClose(',
        'func applicationWillTerminate(', 'func windowDidBecomeKey(',
    ]
    methods = [block(text, signature) for signature in signatures]
    launch = block(text, 'func applicationDidFinishLaunching(')
    startup = next(line.strip() for line in launch.splitlines() if 'if tabs.isEmpty { openHomeTab' in line)
    clear = block(text, '@objc private func clearData()')
    clear_lines = [line.strip() for line in clear.splitlines()
                   if line.strip() == '_ = root.sessionPersistence.clear()'
                   or line.strip().startswith('defaults.removeObject(forKey: "tabs")')
                   or 'removeObject(forKey: BrowserLocalProfile.activeTabKey)' in line]
    generated = ('import AppKit\nimport WebKit\nextension ActiveSessionController {\n'
                 + '\n'.join(methods) + '\n'
                 + 'func startupFixture() { restoreTabs(); ' + startup + '; launchCompleted = true }\n'
                 + 'func activateFixture(_ id: UUID) { activate(id) }\n'
                 + 'func renderFixture() { renderActivePage() }\n'
                 + 'func persistFixture() { persistTabs() }\n'
                 + 'func closeFixture(_ id: UUID) { closeTab(id) }\n'
                 + 'func clearFixture() { let root = coordinator ?? self\n'
                 + '\n'.join(clear_lines) + '\n}\n}\n')
    (out / 'Actual.swift').write_text(generated)
    (out / 'driver.py').write_bytes(Path(__file__).read_bytes())
    (out / 'controller.swift').write_bytes(raw)
    (out / 'BrowserSession.swift').write_bytes(core)
    probe = here / 'SessionActiveTabProbe.swift'
    shutil.copy2(probe, out / probe.name)
    shutil.copy2(native / 'Sources/YNXBrowserCore/Omnibox.swift', out / 'Omnibox.swift')
    (out / 'tmp').mkdir(mode=0o700)
    processes = []
    observed = []
    failure = None
    requests = []
    phase_requests = {}

    def run(name, argv, env, limit):
        started = time.monotonic()
        child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timed_out = True
            child.terminate()
            try:
                stdout, stderr = child.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                stdout, stderr = child.communicate()
        (out / (name + '.stdout')).write_bytes(stdout)
        (out / (name + '.stderr')).write_bytes(stderr)
        processes.append(dict(name=name, pid=child.pid, exit=child.returncode,
                              timeout=timed_out, reaped=child.poll() is not None,
                              seconds=time.monotonic() - started))
        for line in stdout.decode(errors='replace').splitlines():
            if line.startswith('RESULT '):
                observed.append(json.loads(line[7:]))
        return child.returncode

    with tempfile.TemporaryDirectory(prefix='p05-active-session-', dir='/tmp') as temp:
        alias = Path(temp) / 'work'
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
            failure = 'Production lifecycle fixture compile failed'
        else:
            suite = 'com.ynx.browser.qa.active-session.' + uuid.uuid4().hex
            with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
                server.requests = requests
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    base = 'http://127.0.0.1:' + str(server.server_port)
                    for phase in ['write-quit', 'read-quit', 'write-close', 'read-close', 'boundaries']:
                        previous = len(observed)
                        first_request = len(requests)
                        code = run(phase, [str(alias / 'probe'), phase, suite, base], env, 35)
                        phase_requests[phase] = requests[first_request:]
                        if code or len(observed) != previous + 1:
                            failure = 'Actual lifecycle phase failed: ' + phase
                            break
                finally:
                    run('cleanup', [str(alias / 'probe'), 'cleanup', suite, base], env, 10)
                    server.shutdown()
                    thread.join()
                    server.server_close()
    expected_requests = {'write-quit': ['/C', '/B'], 'read-quit': ['/B'],
                         'write-close': ['/C', '/A'], 'read-close': ['/A'], 'boundaries': []}
    if not failure and (len(observed) != len(expected_requests) or phase_requests != expected_requests):
        failure = 'Unexpected cold-restore HTTP requests or incomplete phase results'
    drift = local_search_changed(search_pins) or (source.read_bytes() != raw or session.read_bytes() != core)
    receipt = dict(status='FAIL' if failure or drift else 'PASS', firstCause=failure,
                   controllerSHA256=hashlib.sha256(raw).hexdigest(),
                   sessionSHA256=hashlib.sha256(core).hexdigest(), sourceDrift=drift,
                   fixtureSHA256={name: hashlib.sha256((out / name).read_bytes()).hexdigest()
                                  for name in ['driver.py', probe.name, 'Actual.swift', 'Omnibox.swift']},
                   productionMethodSHA256={s: hashlib.sha256(m.encode()).hexdigest()
                                           for s, m in zip(signatures, methods)},
                   processes=processes, observed=observed, actualWKHTTPRequests=requests, requestsByPhase=phase_requests,
                   scope='Production select/save/close/quit/restore; unordered AppKit windows with explicit key-window fixture gates; real nonpersistent WK HTTP restores and isolated cold UserDefaults suite',
                   installedApp='NOT_RUN', visibleGUI=False, publicNetwork=False)
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt, indent=2))
    return 1 if receipt['status'] == 'FAIL' else 0


if __name__ == '__main__':
    raise SystemExit(main())
