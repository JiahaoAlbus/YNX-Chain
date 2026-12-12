#!/usr/bin/env python3
"""Windowless actual WK stop/download probe, extracting the routed page methods."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = Path(__file__).resolve().parent


def declaration(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--page-source', type=Path)
    p.add_argument('--baseline', action='store_true')
    p.add_argument('--module-cache', type=Path)
    args = p.parse_args()
    out = args.output.absolute(); out.mkdir(mode=0o700, parents=True, exist_ok=False)
    source = args.page_source or HERE.parents[1] / 'Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    raw = source.read_bytes(); text = raw.decode()
    fixture = HERE / 'StopLoadingProbe.swift'; fixture_raw = fixture.read_bytes()
    # Baseline support only adds unused fixture state, never Stop behavior.
    current = (HERE.parents[1] / 'Sources/YNXBrowserNative/RoutedBrowserPage.swift').read_text()
    helpers = '\n'.join(declaration(current if args.baseline else text, name) for name in
                        ['@MainActor final class RoutedAddressGETRetry {', '@MainActor final class RoutedPageLoadingState {'])
    signatures = ['private func button(', 'private func navigate(', '@objc private func reload()',
                  'func webView(_ webView: WKWebView, didStartProvisionalNavigation',
                  'func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation',
                  'func webView(_ webView: WKWebView, didCommit', 'func webView(_ webView: WKWebView, didFinish',
                  'func webView(_ webView: WKWebView, didFail navigation:',
                  'func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation:',
                  'private func navigationFailed(', 'private func isSearchWebsite(',
                  'private func invalidateSearchObservation(']
    methods = [declaration(text, name) for name in signatures]
    for name in ['private func observePageLoading(', 'private func updateLoadingControl(',
                 '@objc private func reloadOrStop()', '@objc private func stopLoading()']:
        if name in text: methods.append(declaration(text, name))
    if 'private func observePageLoading(' not in text:
        methods += ['private func observePageLoading(_ web: WKWebView) {}', 'private func updateLoadingControl() {}']
    selector = re.search(r'button\("arrow.clockwise", "重新载入", #selector\((\w+)\)\)', text).group(1)
    generated = fixture_raw.decode().replace('// PRODUCT_HELPERS', helpers).replace('// PRODUCT_METHODS', '\n'.join(methods))
    (out / 'Probe.swift').write_text(generated); (out / 'Page.swift').write_bytes(raw)
    requests, steps = [], []
    release = threading.Event(); stop = threading.Event(); allow_retry = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        def log_message(self, *a): pass
        def do_GET(self):
            requests.append({'method': 'GET', 'path': self.path})
            if self.path.startswith('/retry/') and not allow_retry.is_set():
                self.connection.shutdown(socket.SHUT_RDWR); self.connection.close(); return
            if self.path == '/allow-retry':
                allow_retry.set(); body = b'ok'
            elif self.path == '/deny-retry':
                allow_retry.clear(); body = b'ok'
            elif self.path.startswith('/retry/'):
                body = b'<html><title>Owned recovered response</title>complete</html>'
            elif self.path == '/release-download':
                release.set(); body = b'ok'
            elif self.path == '/attachment':
                release.clear(); body = b'Z' * 8192
            elif self.path.startswith('/stall/'):
                body = b'<html><title>Owned local loading</title>' + b' ' * 4096
            elif self.path.startswith('/ready/'):
                body = b'<html><title>Owned local ready</title>complete</html>'
            else:
                self.send_error(404); return
            self.send_response(200); self.send_header('Content-Length', str(len(body)))
            self.send_header('Content-Type', 'application/octet-stream' if self.path == '/attachment' else 'text/html')
            if self.path == '/attachment': self.send_header('Content-Disposition', 'attachment; filename="owned.bin"')
            self.send_header('Cache-Control', 'no-store'); self.send_header('Connection', 'close'); self.end_headers()
            try:
                if self.path == '/attachment':
                    self.wfile.write(body[:64]); self.wfile.flush(); release.wait(12); self.wfile.write(body[64:])
                elif self.path.startswith('/stall/'):
                    self.wfile.write(body[:64]); self.wfile.flush(); stop.wait(12)
                else: self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError): pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler); server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    failure = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir(); (out / 'files').mkdir()
        with tempfile.TemporaryDirectory(prefix='routed-stop-') as tmp:
            os.symlink(out, Path(tmp) / 'output')
            alias = Path(tmp) / 'output'; env = dict(os.environ, TMPDIR=str(alias / 'tmp')+'/', PYTHONDONTWRITEBYTECODE='1')
            commands = [('compile', [compiler, '-swift-version', '6', '-target', 'arm64-apple-macosx14.0', '-j', '1', '-sdk', sdk,
                        '-module-cache-path', str(args.module_cache or out / 'cache'), '-parse-as-library', str(alias/'Probe.swift'), '-o', str(alias/'probe')], 60, 0),
                        ('probe', [str(alias/'probe'), 'http://127.0.0.1:'+str(server.server_port), str(out/'files'), selector]+(['--baseline'] if args.baseline else []), 35, 1 if args.baseline else 0)]
            for name, argv, limit, expected in commands:
                with (out/(name+'.stdout')).open('xb') as stdout, (out/(name+'.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, stdout=stdout, stderr=stderr, stdin=subprocess.DEVNULL, start_new_session=True, env=env)
                    step = {'name': name, 'pid': child.pid, 'argv': argv}; steps.append(step)
                    print(json.dumps({'phase': name, 'pid': child.pid, 'output': str(out)}), flush=True)
                    try: child.wait(timeout=limit)
                    finally:
                        if child.poll() is None:
                            os.killpg(child.pid, signal.SIGTERM)
                            try: child.wait(timeout=2)
                            except subprocess.TimeoutExpired: os.killpg(child.pid, signal.SIGKILL); child.wait(timeout=2)
                        step.update(originalWait=child.returncode, reaped=True)
                    if child.returncode != expected: raise RuntimeError(name+'-unexpected-exit')
    except BaseException as error: failure = type(error).__name__+':'+str(error)
    finally:
        release.set(); stop.set(); server.shutdown(); server.server_close(); thread.join(2)
        result = {'status': 'FAIL' if failure else ('BUG_REPRODUCED' if args.baseline else 'PASS'), 'firstCause': failure,
                  'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'fixtureSHA256': hashlib.sha256(fixture_raw).hexdigest(),
                  'runnerSHA256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'steps': steps, 'requests': requests,
                  'serverThreadStopped': not thread.is_alive(), 'installedApp': 'NOT_TESTED', 'signedNE': 'NOT_TESTED',
                  'qualification': 'NOT_TESTED', 'traffic': 'OWNED_LOOPBACK_ONLY', 'visibleWindow': False,
                  'currentSourceUnchanged': source.read_bytes() == raw}
        (out/'RESULT.json').write_text(json.dumps(result, indent=2)+'\n'); print(json.dumps(result), flush=True)
    return 1 if failure else 0


if __name__ == '__main__': raise SystemExit(main())
