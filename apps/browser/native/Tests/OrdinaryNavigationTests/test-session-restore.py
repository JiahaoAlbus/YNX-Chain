#!/usr/bin/python3
"""Run actual ordinary session restoration against real loopback WK form POSTs."""
from local_search_inputs import include_local_search, local_search_changed
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import tempfile
import threading
import time

def block(text, signature):
    start = text.index(signature); end = text.index('{', start) + 1; depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}'); end += 1
    return text[start:end]

class Fixture(BaseHTTPRequestHandler):
    def handle(self):
        try: super().handle()
        except ConnectionResetError: pass
    def do_GET(self): self.respond(b'')
    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        if length > 128: self.send_error(400); return
        self.respond(self.rfile.read(length))
    def respond(self, body):
        if self.path == '/_stats':
            payload = json.dumps({'count': len(self.server.requests)}).encode()
        else:
            self.server.requests.append(dict(method=self.command, path=self.path, body=body.decode('ascii')))
            if self.path == '/fail-post':
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR); self.connection.close(); return
            if self.path == '/redirect':
                self.send_response(303); self.send_header('Location', '/get-final')
                self.send_header('Content-Length', '0'); self.end_headers(); return
            if self.path.startswith('/form'):
                target = {'/form': '/search', '/form-redirect': '/redirect', '/form-fail': '/fail-post'}[self.path]
                payload = ('<title>Owned form</title><form action="'+target+'" method="POST"><input name="q" value="owned"></form>').encode()
            else:
                payload = ('<title>Owned '+self.command+' result</title><p>Owned result</p>').encode()
        self.send_response(200); self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json' if self.path == '/_stats' else 'text/html')
        self.send_header('Content-Length', str(len(payload))); self.end_headers()
        try: self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError): pass
    def log_message(self, *_): pass

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--controller', type=Path)
    parser.add_argument('--session', type=Path)
    parser.add_argument('--counterexample', action='store_true')
    parser.add_argument('--module-cache', type=Path)
    args = parser.parse_args(); out = args.output.resolve(); out.mkdir(mode=0o700, parents=True, exist_ok=False)
    here = Path(__file__).resolve().parent; native = here.parents[1]
    source = args.controller or native/'Sources/YNXBrowserNative/main.swift'
    core = args.session or native/'Sources/YNXBrowserCore/BrowserSession.swift'
    raw = source.read_bytes(); text = raw.decode(); coreRaw = core.read_bytes()
    signatures = ['private func restoreTabs()', 'private func activate(', 'private func renderActivePage()', 'private func persistTabs()', 'private func openOrdinarySessionWindows()',
                  'private func navigateTab(', 'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:',
                  'func webView(_ webView: WKWebView, didCommit navigation:', 'func webView(_ webView: WKWebView, didFinish navigation:']
    signatures.append('private func rejectsStoppedCallback(')
    if 'private func recoverableFailureView(' in text:
        signatures.append('private func recoverableFailureView(')
    methods = [block(text, signature) for signature in signatures]
    generated = 'import AppKit\nimport WebKit\nextension ActualSessionController {\n'+'\n'.join(methods)+'''
        func restoreFixture() {
            restoreTabs()
            if let id = activeID ?? tabs.last?.id { activate(id) }
        }
        func persistFixture() { persistTabs() }
        func navigateFixture(_ url: URL) { navigateTab(url) }
        func renderFixture() { renderActivePage() }
    }
'''
    (out/'ActualSessionController.swift').write_text(generated)
    (out/'controller.swift').write_bytes(raw); (out/'BrowserSession.swift').write_bytes(coreRaw)
    probe = here/'SessionRestoreProbe.swift'; shutil.copy2(probe, out/probe.name)
    shutil.copy2(native/'Sources/YNXBrowserCore/Omnibox.swift', out/'Omnibox.swift')
    (out/'tmp').mkdir(mode=0o700); processes = []
    def run(name, argv, env, limit):
        start = time.monotonic(); child = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        timedOut = False
        try: stdout, stderr = child.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timedOut = True; child.terminate()
            try: stdout, stderr = child.communicate(timeout=2)
            except subprocess.TimeoutExpired: child.kill(); stdout, stderr = child.communicate()
        (out/(name+'.stdout')).write_bytes(stdout); (out/(name+'.stderr')).write_bytes(stderr)
        processes.append(dict(name=name, pid=child.pid, exit=child.returncode, timeout=timedOut,
                              reaped=child.poll() is not None, seconds=time.monotonic()-start))
        return child.returncode, stdout
    requests = []; observed = None; failure = None
    with tempfile.TemporaryDirectory(prefix='p05-session-replay-', dir='/tmp') as temporary:
        alias = Path(temporary)/'work'; alias.symlink_to(out)
        env = dict(os.environ, TMPDIR=str(alias/'tmp'))
        argv = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1', '-target', platform.machine()+'-apple-macosx14.0',
                '-module-cache-path', str(args.module_cache or alias / 'module-cache'), '-parse-as-library', str(alias/probe.name),
                str(alias/'ActualSessionController.swift'), str(alias/'BrowserSession.swift'), str(alias/'Omnibox.swift'), '-o', str(alias/'probe')]
        search_pins = include_local_search(argv, alias)
        code, _ = run('compile', argv, env, 60)
        if code: failure = 'Production session fixture compile failed'
        else:
            with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
                server.requests = requests
                thread = threading.Thread(target=server.serve_forever); thread.start()
                try:
                    code, stdout = run('probe', [str(alias/'probe'), 'http://127.0.0.1:'+str(server.server_port)]+(['--counterexample'] if args.counterexample else []), env, 35)
                    for line in stdout.decode(errors='replace').splitlines():
                        if line.startswith('RESULT '): observed = json.loads(line[7:])
                    if code or observed is None: failure = 'Actual WK session regression failed; original stderr preserved'
                finally: server.shutdown(); thread.join(); server.server_close()
    if observed:
        rows = [(r['method'], r['path'], r['body']) for r in requests]
        expected = [('GET','/form',''), ('POST','/search','q=owned'), ('GET','/search','')]
        if not args.counterexample:
            expected += [('GET','/search',''), ('GET','/search',''), ('GET','/form-redirect',''), ('POST','/redirect','q=owned'),
                         ('GET','/get-final',''), ('GET','/get-final',''), ('GET','/form-fail',''), ('POST','/fail-post','q=owned'),
                         ('GET','/form-fail',''), ('GET','/form',''), ('POST','/search','q=owned')]
        if rows != expected: failure = 'Unexpected actual WK HTTP method/body sequence'
    drift = local_search_changed(search_pins) or any(block(source.read_text(), s) != m for s, m in zip(signatures, methods)) or core.read_bytes() != coreRaw
    receipt = dict(status='FAIL' if failure or drift else observed['status'] if observed else 'FAIL', firstCause=failure,
                   sourceDrift=drift, controllerSHA256=hashlib.sha256(raw).hexdigest(), sessionSHA256=hashlib.sha256(coreRaw).hexdigest(),
                   productionMethodSHA256={s:hashlib.sha256(m.encode()).hexdigest() for s,m in zip(signatures,methods)},
                   processes=processes, observed=observed, actualWKHTTPRequests=requests,
                   scope='Actual production profile/action/commit/finish/persist/restore/address methods; unrelated UI/window shell; real nonpersistent WebKit and HTTP form payloads',
                   installedApp='NOT_RUN', visibleGUI=False, publicNetwork=False)
    (out/'RESULT.json').write_text(json.dumps(receipt, indent=2)+'\n'); print(json.dumps(receipt, indent=2))
    return 1 if receipt['status'] == 'FAIL' else 0

if __name__ == '__main__': raise SystemExit(main())
