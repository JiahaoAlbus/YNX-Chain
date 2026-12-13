#!/usr/bin/python3
"""Execute production ordinary reload/action policy with real WebKit POSTs."""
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
        length = int(self.headers.get('Content-Length','0'))
        if length > 128: self.send_error(400); return
        self.respond(self.rfile.read(length))
    def respond(self, body):
        if self.path == '/_stats':
            payload = json.dumps({'count':len(self.server.requests)}).encode()
        elif self.path == '/_allow-get-retry':
            self.server.allow_get_retry = True
            payload = b'{}'
        else:
            self.server.requests.append(dict(method=self.command,path=self.path,body=body.decode('ascii')))
            if self.path == '/fail-post' or self.path == '/get-fail' and not self.server.allow_get_retry:
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR); self.connection.close(); return
            if self.path in ('/form','/form-fail'):
                target = '/search' if self.path == '/form' else '/fail-post'
                payload = ('<form action="'+target+'" method="POST"><input name="q" value="owned"></form>').encode()
            else:
                payload = ('<title>Owned '+self.command+' result</title><p id="result">Owned '+self.command+' result</p>').encode()
        self.send_response(200); self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type','application/json' if self.path=='/_stats' else 'text/html')
        self.send_header('Content-Length',str(len(payload))); self.end_headers()
        try: self.wfile.write(payload)
        except (BrokenPipeError,ConnectionResetError): pass
    def log_message(self,*_): pass

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--controller',type=Path)
    parser.add_argument('--counterexample',action='store_true')
    parser.add_argument('--module-cache', type=Path)
    args = parser.parse_args(); out = args.output.resolve(); out.mkdir(mode=0o700,parents=True,exist_ok=False)
    here = Path(__file__).resolve().parent; source = args.controller or here.parents[1]/'Sources/YNXBrowserNative/main.swift'
    raw = source.read_bytes(); text = raw.decode(); probe = here/'ReloadPostProbe.swift'
    signatures = ['@objc private func reload()', 'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:', 'private func reportNavigationFailure(']
    if 'private func confirmFormResubmission(' in text: signatures.append('private func confirmFormResubmission(')
    signatures.append('private func rejectsStoppedCallback(')
    methods = [block(text,signature) for signature in signatures]
    actual = 'import AppKit\nimport WebKit\nextension ActualReloadController {\n'+'\n'.join(methods)+'''
        func performReloadFixture() { reload() }
        func reportFailureFixture(_ error: Error, from view: WKWebView, navigation: WKNavigation?) {
            reportNavigationFailure(error, from: view, navigation: navigation)
        }
    }
'''
    (out/'ActualOrdinaryReload.swift').write_text(actual); (out/'controller.swift').write_bytes(raw)
    shutil.copy2(probe,out/probe.name)
    shutil.copy2(here.parents[1]/'Sources/YNXBrowserNative/BrowserPageFinder.swift',out/'BrowserPageFinder.swift')
    omnibox = here.parents[1]/'Sources/YNXBrowserCore/Omnibox.swift'; shutil.copy2(omnibox,out/'Omnibox.swift')
    (out/'tmp').mkdir(mode=0o700)
    processes = []
    def run(name, argv, env, limit):
        start = time.monotonic(); child = subprocess.Popen(argv,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        timeout = False
        try: stdout,stderr = child.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timeout = True; child.terminate()
            try: stdout,stderr = child.communicate(timeout=2)
            except subprocess.TimeoutExpired: child.kill(); stdout,stderr = child.communicate()
        (out/(name+'.stdout')).write_bytes(stdout); (out/(name+'.stderr')).write_bytes(stderr)
        processes.append(dict(name=name,argv=argv,pid=child.pid,exit=child.returncode,timeout=timeout,reaped=child.poll() is not None,seconds=time.monotonic()-start))
        return child.returncode,stdout
    requests = []; observed = None; failure = None; counterReadback = None
    with tempfile.TemporaryDirectory(prefix='p05-reload-post-',dir='/tmp') as temporary:
        alias = Path(temporary)/'work'; alias.symlink_to(out)
        env = dict(os.environ,TMPDIR=str(alias/'tmp'))
        compile_argv = ['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-target',platform.machine()+'-apple-macosx14.0',
                        '-module-cache-path',str(args.module_cache or alias / 'module-cache'),'-parse-as-library',str(alias/probe.name),
                        str(alias/'ActualOrdinaryReload.swift'),str(alias/'Omnibox.swift'),str(alias/'BrowserPageFinder.swift'),'-o',str(alias/'probe')]
        search_pins = include_local_search(compile_argv, alias)
        code,_ = run('compile',compile_argv,env,60)
        if code: failure = 'Production method fixture compile failed'
        else:
            with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
                server.requests = requests; server.allow_get_retry = False
                thread = threading.Thread(target=server.serve_forever); thread.start()
                try:
                    code,stdout = run('probe',[str(alias/'probe'),'http://127.0.0.1:'+str(server.server_port)]+(['--counterexample'] if args.counterexample else []),env,35)
                    for line in stdout.decode(errors='replace').splitlines():
                        if line.startswith('RESULT '): observed = json.loads(line[7:])
                        if line.startswith('CANCEL_READBACK '): counterReadback = json.loads(line[16:])
                    if code: failure = 'Actual WK regression failed; first stderr and cancellation readback preserved'
                finally: server.shutdown(); thread.join(); server.server_close()
    if observed:
        if args.counterexample:
            expected = [('GET','/form',''),('POST','/search','q=owned'),('GET','/search','')]
        else:
            expected = [('GET','/form',''),('POST','/search','q=owned'),('POST','/search','q=owned'),
                        ('GET','/get',''),('GET','/get',''),('GET','/form-fail',''),('POST','/fail-post','q=owned'),
                        ('GET','/get-fail',''),('GET','/get-fail','')]
        rows = [(r['method'],r['path'],r['body']) for r in requests]
        # WebKit may transparently retry a failed GET before reporting it. The
        # fixture keeps it failed until the explicit retry phase, without mocking
        # success or treating an internal retry as a second user action.
        valid = rows == expected if args.counterexample else rows[:7] == expected[:7] and len(rows[7:]) >= 2 and all(row == ('GET','/get-fail','') for row in rows[7:])
        if not valid: failure = 'Unexpected actual WK request method/body sequence'
    current = source.read_bytes()
    drift = local_search_changed(search_pins) or any(block(current.decode(),signature)!=method for signature,method in zip(signatures,methods))
    receipt = dict(status='FAIL' if failure or drift else observed['status'] if observed else 'FAIL',firstCause=failure,
                   controllerSHA256=hashlib.sha256(raw).hexdigest(),productionMethodSHA256={s:hashlib.sha256(m.encode()).hexdigest()for s,m in zip(signatures,methods)},
                   sourceDrift=drift,controllerChangedOutsideMethods=current!=raw,processes=processes,observed=observed,cancelReadback=counterReadback,
                   actualWKHTTPRequests=requests,fixtureControlRequestsExcluded='/_stats and /_allow-get-retry numeric-loopback fixture controls only; not WK navigation',
                   scope='Actual reload, action policy, confirmation guard and failure handler; public UI/window shell with simulated human alert response; actual nonpersistent WebKit POST and HTTP payloads',
                   installedApp='NOT_RUN',visibleGUI=False,publicNetwork=False)
    (out/'RESULT.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps(receipt,indent=2))
    return 1 if failure or drift or observed is None else 0

if __name__=='__main__':raise SystemExit(main())
