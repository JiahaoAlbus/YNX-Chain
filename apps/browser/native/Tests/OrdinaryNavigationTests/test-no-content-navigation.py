#!/usr/bin/env python3
"""Actual ordinary HTTP 204 navigation using the existing local WK controller fixture."""
from local_search_inputs import include_local_search
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = Path(__file__).resolve().parent
NATIVE = HERE.parents[1]


def block(text, signature):
    a = text.index(signature); b = text.index('{', a) + 1; depth = 1
    while depth:
        depth += (text[b] == '{') - (text[b] == '}'); b += 1
    return text[a:b]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--controller', type=Path)
    p.add_argument('--module-cache', type=Path)
    args = p.parse_args(); out = args.output.absolute(); out.mkdir(mode=0o700, parents=True, exist_ok=False)
    source = args.controller or NATIVE/'Sources/YNXBrowserNative/main.swift'
    raw = source.read_bytes(); text = raw.decode()
    fixture = HERE/'FailedDownloadReturnProbe.swift'; probe = HERE/'NoContentNavigationProbe.swift'
    declarations = fixture.read_text().split('@main @MainActor enum FailedDownloadReturnProbe {')[0]
    declarations = declarations.replace('var finishes = 0, failures:', 'var startedNavigations: [WKNavigation] = []\n  var finishes = 0, failures:')
    declarations = declarations.replace('    controller.webView(view, didStartProvisionalNavigation: navigation)',
        '    if let navigation { startedNavigations.append(navigation) }\n    controller.webView(view, didStartProvisionalNavigation: navigation)')
    names = ['@objc private func goBack()', 'private func renderActivePage()', 'private func persistTabs()',
             'private func openOrdinarySessionWindows()', 'private func reportNavigationFailure(',
             'func webView(_ webView: WKWebView, decidePolicyFor navigationAction:',
             'func webView(_ webView: WKWebView, didCommit navigation:',
             'func webView(_ webView: WKWebView, didFinish navigation:',
             'func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation:',
             'func webView(_ webView: WKWebView, didFail navigation:',
             'func webView(_ webView: WKWebView, decidePolicyFor navigationResponse:',
             'func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation:',
             'func webView(_ webView: WKWebView, navigationResponse:',
             'func webView(_ webView: WKWebView, navigationAction:',
             'private func markDownloadNavigation(', 'private func restorePageAfterDownloadConversion(',
             'private func recoverableFailureView(', 'private func provisionalReturnView(',
             'private func rejectsStoppedCallback(', 'private func canOperateTabs()',
             'private func stoppableWebView()', '@objc private func stopLoading()', 'private func loadingPageView()']
    if 'private func finishNavigationWithoutDocument(' in text: names.append('private func finishNavigationWithoutDocument(')
    if 'private func stoppableState(' in text: names.append('private func stoppableState(')
    methods = '\n'.join(block(text, name) for name in names)
    back = next(x.strip() for x in text.splitlines() if x.strip().startswith('backButton?.isEnabled ='))
    (out/'Actual.swift').write_text('import AppKit\nimport WebKit\nextension ActualSessionController {\n'+methods+
        '\nfunc refreshChrome() { guard let id=activeID else {return}; '+back+' }\n}\n')
    (out/'Probe.swift').write_text(probe.read_text().replace('// FIXTURE_DECLARATIONS', declarations))
    (out/'controller.swift').write_bytes(raw); inputs = {str(source): hashlib.sha256(raw).hexdigest()}
    for f in [fixture, probe, Path(__file__), NATIVE/'Sources/YNXBrowserNative/BrowserPageFinder.swift'] + [NATIVE/'Sources/YNXBrowserCore'/n for n in ['Omnibox.swift','BrowserSession.swift','BrowserDownloadDecision.swift']]:
        data=f.read_bytes(); (out/f.name).write_bytes(data); inputs[str(f)]=hashlib.sha256(data).hexdigest()
    requests=[]; steps=[]; failure=None; observed=None

    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*a): pass
        def do_GET(self): self.respond()
        def do_POST(self):
            body=self.rfile.read(int(self.headers.get('Content-Length','0')))
            if body != b'owned=value': self.send_error(400); return
            self.respond()
        def respond(self):
            requests.append({'method':self.command,'path':self.path})
            payload=b'<title>Owned document</title><input value="initial"><a href="/no-content">Continue</a>'
            if self.path=='/form': payload=b'<title>Owned form</title><form method="POST" action="/post-document"><input name="owned" value="value"></form>'
            code=204 if self.path=='/no-content' else 200
            self.send_response(code);self.send_header('Cache-Control','no-store');self.send_header('Content-Type','text/html');self.send_header('Content-Length',str(0 if code==204 else len(payload)));self.end_headers()
            if code!=204:self.wfile.write(payload)
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler);server.daemon_threads=True
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    try:
        (out/'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ordinary-no-content-') as tmp:
            alias=Path(tmp)/'work';alias.symlink_to(out)
            env=dict(os.environ,TMPDIR=str(alias/'tmp')+'/',PYTHONDONTWRITEBYTECODE='1')
            argv=['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(args.module_cache or out/'cache'),'-parse-as-library',str(alias/'Probe.swift'),str(alias/'Actual.swift')]+[str(alias/n) for n in ['Omnibox.swift','BrowserSession.swift','BrowserDownloadDecision.swift','BrowserPageFinder.swift']]+['-o',str(alias/'probe')]
            inputs.update(include_local_search(argv, alias))
            for name, command, limit in [('compile',argv,60),('probe',[str(alias/'probe'),'http://127.0.0.1:'+str(server.server_port)],30)]:
                with (out/(name+'.stdout')).open('xb') as stdout,(out/(name+'.stderr')).open('xb') as stderr:
                    child=subprocess.Popen(command,stdout=stdout,stderr=stderr,stdin=subprocess.DEVNULL,env=env,start_new_session=True)
                    step={'name':name,'pid':child.pid,'argv':command};steps.append(step)
                    try:child.wait(timeout=limit)
                    finally:
                        if child.poll() is None:
                            try:os.killpg(child.pid,signal.SIGTERM)
                            except ProcessLookupError:pass
                            try:child.wait(timeout=2)
                            except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);child.wait(timeout=2)
                        step.update(originalWait=child.returncode,reaped=True)
                if name=='probe':
                    for line in (out/'probe.stdout').read_text().splitlines():
                        if line.startswith('RESULT '):observed=json.loads(line[7:])
                if child.returncode:raise RuntimeError(name+'-failed')
    except BaseException as error:failure=type(error).__name__+':'+str(error)
    finally:
        server.shutdown();server.server_close();thread.join(2)
        expected=([{'method':'GET','path':'/document'},{'method':'GET','path':'/no-content'},
                   {'method':'GET','path':'/document'},{'method':'GET','path':'/form'},
                   {'method':'POST','path':'/post-document'},{'method':'GET','path':'/no-content'},
                   {'method':'GET','path':'/no-content'}] * 2)
        if requests != expected and failure is None: failure='unexpected-request-sequence-or-write-replay'
        drift=[name for name,digest in inputs.items() if hashlib.sha256(Path(name).read_bytes()).hexdigest()!=digest]
        if drift and failure is None: failure='input-source-drift'
        result={'status':'FAIL' if failure else 'PASS','firstCause':failure,'sourceSHA256':hashlib.sha256(raw).hexdigest(),'inputs':inputs,'steps':steps,'observed':observed,'requests':requests,'exactRequestSequence':requests==expected,'sourceDrift':drift,'sourceUnchanged':source.read_bytes()==raw,'serverClosed':not thread.is_alive(),'installedApp':'NOT_TESTED','publicNetwork':False,'qualification':'NOT_TESTED'}
        (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
    return 1 if failure else 0


if __name__=='__main__':raise SystemExit(main())
