#!/usr/bin/python3
"""Actual ordinary conversion callbacks with real isolated WKDownload and loopback."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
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
        except ConnectionResetError: self.server.expected_peer_resets += 1
    def do_GET(self):
        self.server.requests.append(self.path)
        payload = b'<a href="/file" download="owned.bin">Download</a>' if self.path == '/link' else b'OWNED_LOCAL_DOWNLOAD_BYTES'
        self.send_response(200); self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type','text/html' if self.path == '/link' else 'application/octet-stream')
        if self.path == '/file': self.send_header('Content-Disposition','attachment; filename="owned.bin"')
        self.send_header('Content-Length',str(len(payload))); self.end_headers()
        try: self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError): pass
    def log_message(self, *_): pass

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--counterexample',action='store_true')
    args = parser.parse_args(); args.output.mkdir(mode=0o700,parents=True,exist_ok=False)
    out = args.output.resolve(); here = Path(__file__).resolve().parent
    source = here.parents[1]/'Sources/YNXBrowserNative/main.swift'
    raw = source.read_bytes(); text = raw.decode(); probe = here/'DownloadConversionOwnershipProbe.swift'
    (out/'main-before-or-after.swift').write_bytes(raw); (out/probe.name).write_bytes(probe.read_bytes())
    methods = [block(text, s) for s in ['func webView(_ webView: WKWebView, navigationResponse:', 'func webView(_ webView: WKWebView, navigationAction:']]
    (out/'ActualConversionDelegates.swift').write_text('import WebKit\nextension ActualConversionController {\n'+'\n'.join(methods)+'\n}\n')
    (out/'tmp').mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix='p05-conversion-',dir='/tmp') as alias:
        path = Path(alias)/'evidence'; path.symlink_to(out)
        env = dict(os.environ,TMPDIR=str(path/'tmp'))
        command = ['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-target',platform.machine()+'-apple-macosx14.0',
                   '-module-cache-path',str(path/'module-cache'),'-parse-as-library',str(path/probe.name),str(path/'ActualConversionDelegates.swift'),'-o',str(path/'probe')]
        started = time.monotonic(); compiled = subprocess.run(command,env=env,capture_output=True,timeout=60)
        (out/'compile.stdout').write_bytes(compiled.stdout); (out/'compile.stderr').write_bytes(compiled.stderr)
        result = None; requests = []
        if compiled.returncode == 0:
            with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
                server.requests = requests; server.expected_peer_resets = 0
                thread = threading.Thread(target=server.serve_forever); thread.start()
                try:
                    argv = [str(path/'probe'),'http://127.0.0.1:'+str(server.server_port)] + (['--counterexample'] if args.counterexample else [])
                    result = subprocess.run(argv,env=env,capture_output=True,timeout=30)
                finally: server.shutdown(); thread.join(); server.server_close()
        (out/'probe.stdout').write_bytes(result.stdout if result else b'NOT_RUN')
        (out/'probe.stderr').write_bytes(result.stderr if result else b'NOT_RUN')
    current = source.read_bytes()
    signatures = ['func webView(_ webView: WKWebView, navigationResponse:', 'func webView(_ webView: WKWebView, navigationAction:']
    drift = any(block(current.decode(), signature) != method for signature, method in zip(signatures, methods))
    observation = json.loads(result.stdout) if result and result.returncode==0 else None
    receipt = dict(status=observation['status'] if observation and not drift else 'FAIL',
                   controllerSHA256=hashlib.sha256(raw).hexdigest(),methodSHA256=[hashlib.sha256(m.encode()).hexdigest() for m in methods],
                   compileCommand=command,compileExit=compiled.returncode,probeExit=result.returncode if result else None,
                   seconds=time.monotonic()-started,observed=observation,actualLoopbackRequests=requests,sourceDrift=drift,
                   controllerChangedOutsideMethods=current!=raw,expectedPeerResets=server.expected_peer_resets if result else 0,
                   probeSHA256=hashlib.sha256(probe.read_bytes()).hexdigest(),driverSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                   scope='Only actual main.swift didBecome methods; real nonpersistent WKDownload transitions; registry/panel public shells',
                   installedBrowser='NOT_RUN',visibleGUI=False,publicNetwork=False)
    (out/'RESULT.json').write_text(json.dumps(receipt,indent=2)+'\n'); print(json.dumps(receipt,indent=2))
    return 0 if observation and not drift else 1

if __name__=='__main__': raise SystemExit(main())
