#!/usr/bin/python3
"""Actual routed response/destination/redirect methods with inert permission and sheet callees.

Reuses the existing fixture definitions, not their old test cohorts. No WebKit
window, real file save, network, backend, credentials or route permission.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


DEST_MAIN = r'''
@main struct Main {
    @MainActor static func main() async {
        var rows: [[String: Any]] = []
        let url = URL(string: "https://public-fixture.invalid/file.txt")!
        for code in [200, 206, 302, 304, 403, 404, 500] {
            for permitted in [true, false] {
                let p = ActualPage(), d = WKDownload(), reply = Counter()
                p.own(d); p.allowed = permitted
                let created = NSSavePanel.created
                let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
                p.download(d, decideDestinationUsing: response, suggestedFilename: "file.txt") { value in reply.count += 1; reply.destination = value }
                let rejected = !(200...299).contains(code) || !permitted
                if rejected {
                    precondition(reply.count == 1 && reply.destination == nil && p.cancellations == 1 && NSSavePanel.created == created)
                    precondition(p.tickets.isEmpty && p.downloads.isEmpty && p.files.isEmpty && !p.blocked == permitted)
                    if !permitted { precondition(p.status.stringValue.isEmpty) } // Protection failure wins.
                } else {
                    precondition(reply.count == 0 && NSSavePanel.created == created + 1 && p.cancellations == 0)
                    NSSavePanel.latest?.complete(.cancel)
                }
                rows.append(["kind":"destination", "status":code, "permitted":permitted, "cancelledBeforeSheet":rejected])
            }
        }
        // Preserve originally permitted non-HTTP file/blob destination handling.
        for scheme in ["blob:https://public-fixture.invalid/public-data", "file:///inert-public-fixture.txt"] {
            let p = ActualPage(), d = WKDownload(), reply = Counter(); p.own(d)
            let count = NSSavePanel.created
            p.download(d, decideDestinationUsing: URLResponse(url: URL(string: scheme)!, mimeType: "text/plain", expectedContentLength: 1, textEncodingName: nil), suggestedFilename: "file.txt") { value in reply.count += 1; reply.destination = value }
            precondition(NSSavePanel.created == count + 1 && reply.count == 0)
            NSSavePanel.latest?.complete(.cancel)
            rows.append(["kind":"nonHTTP", "sheetAfterAuthorization":true])
        }
        // Final destination response, not the original redirect, determines saving.
        let p = ActualPage(), d = WKDownload(), reply = Counter(); p.own(d)
        let count = NSSavePanel.created
        var redirected: WKDownload.RedirectPolicy?
        p.download(d, willPerformHTTPRedirection: HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!, newRequest: URLRequest(url: url.appendingPathComponent("missing"))) { redirected = $0 }
        precondition(redirected == .allow)
        p.download(d, decideDestinationUsing: HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!, suggestedFilename: "error.txt") { value in reply.count += 1; reply.destination = value }
        precondition(reply.count == 1 && reply.destination == nil && p.cancellations == 1 && NSSavePanel.created == count)
        rows.append(["kind":"redirect302-final404", "noSheet":true])
        // The route and the transfer can be withdrawn synchronously inside authorization.
        var unexpected: [String] = []
        for scenario in ["route-lost","ticket-replaced","process-retired","method-write","body","stream","head","get"] {
            let owner = ActualPage(), transfer = WKDownload()
            owner.own(transfer)
            let key = ObjectIdentifier(transfer)
            var request = URLRequest(url: url.appendingPathComponent("redirected"))
            switch scenario {
            case "route-lost": owner.onAuthorize = { owner.session.endpoint = nil }
            case "ticket-replaced": owner.onAuthorize = { owner.tickets[key]! &+= 1 }
            case "process-retired": owner.onAuthorize = { owner.downloads.removeValue(forKey: key) }
            case "method-write": request.httpMethod = "POST"
            case "body": request.httpBody = Data([1])
            case "stream": request.httpBodyStream = InputStream(data: Data([2]))
            case "head": request.httpMethod = "HEAD"
            default: break
            }
            var replies = 0, redirectPolicy: WKDownload.RedirectPolicy?
            owner.download(transfer, willPerformHTTPRedirection: HTTPURLResponse(url: url, statusCode: 307, httpVersion: nil, headerFields: nil)!, newRequest: request) {
                replies += 1; redirectPolicy = $0
            }
            owner.onAuthorize = nil
            let expected: WKDownload.RedirectPolicy = ["head","get"].contains(scenario) ? .allow : .cancel
            if replies != 1 || redirectPolicy != expected { unexpected.append(scenario) }
            rows.append(["kind":scenario, "allowed":redirectPolicy == .allow])
        }
        if !unexpected.isEmpty { print("Incorrect download redirect decisions:", unexpected); exit(1) }
        let reentrant = ActualPage(), late = WKDownload(), lateReply = Counter(); reentrant.own(late)
        let panels = NSSavePanel.created
        reentrant.onAuthorize = { reentrant.session.endpoint = nil }
        reentrant.download(late, decideDestinationUsing: HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!, suggestedFilename: "error.txt") { value in lateReply.count += 1; lateReply.destination = value }
        precondition(lateReply.count == 1 && lateReply.destination == nil && NSSavePanel.created == panels && reentrant.status.stringValue.isEmpty)
        rows.append(["kind":"reentrant-withdrawal-before-HTTP-check", "noSheet":true])
        precondition(RoutedDownloadFileLease.created == 0)
        print(String(decoding: try! JSONSerialization.data(withJSONObject: rows, options: .sortedKeys), as: UTF8.self))
    }
}
@MainActor final class Counter { var count=0;var destination: URL? }
'''

RESPONSE_MAIN = r'''
@main struct Main {
    @MainActor static func main() throws {
        var rows: [[String: Any]] = []
        for mode in ["tor", "nym"] {
            for code in [200, 202, 302, 304, 403, 404] {
                for attachment in [true, false] {
                    for permitted in [true, false] {
                        let p = Subject(mode: mode); p.permitted = permitted
                        let response = HTTPURLResponse(url: URL(string:"https://public-fixture.invalid/file.txt")!, statusCode:code, httpVersion:nil,
                            headerFields:["Content-Type":"text/plain", "Content-Disposition":attachment ? "attachment; filename=public.txt" : "inline"])!
                        var decision: WKNavigationResponsePolicy?
                        p.webView(p.web!, decidePolicyFor:.init(response:response,isForMainFrame:true,canShowMIMEType:true)) { decision=$0 }
                        let expected: WKNavigationResponsePolicy = !permitted || (attachment && !(200...299).contains(code)) ? .cancel : attachment ? .download : .allow
                        precondition(decision == expected)
                        precondition((p.downloadNavigation != nil) == (expected == .download))
                        precondition(p.authorizations == 1)
                        rows.append(["mode":mode,"status":code,"attachment":attachment,"permitted":permitted,"decision":decision!.rawValue])
                    }
                }
            }
        }
        for mode in ["tor", "nym"] {
            for sameOrigin in [true, false] {
                let p = Subject(mode: mode)
                p.web!.url = URL(string:"http://approved-fixture.onion/document")!
                let blob = URL(string: sameOrigin ? "blob:http://approved-fixture.onion/public" : "blob:http://different-fixture.onion/public")!
                var decision: WKNavigationResponsePolicy?
                p.webView(p.web!, decidePolicyFor: .init(response:URLResponse(url:blob,mimeType:"text/plain",expectedContentLength:1,textEncodingName:nil),isForMainFrame:true,canShowMIMEType:false)) { decision=$0 }
                let eligible = mode == "tor" && sameOrigin
                precondition(decision == (eligible ? .download : .cancel))
                rows.append(["mode":mode,"sameOriginOnionBlob":sameOrigin,"decision":decision!.rawValue])
            }
        }
        print(String(decoding:try JSONSerialization.data(withJSONObject:rows,options:.sortedKeys),as:UTF8.self))
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--baseline-page', type=Path, help='Run only archived destination 403/404 save-sheet counterexamples')
    args = parser.parse_args(); out = args.output.absolute(); out.mkdir(mode=0o700, exist_ok=False)
    browser = Path(__file__).resolve().parents[3]
    tor = browser / 'privacy-routing/tor/tests'
    import sys
    sys.path.insert(0, str(tor))
    original = load(tor / 'test_routed_download_destination_admission.py', 'destination_fixture')
    response_fixture = load(Path(__file__).with_name('test_routed_attachment_response.py'), 'response_fixture')
    page = browser / 'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    core = browser / 'native/Sources/YNXBrowserCore/BrowserDownloadDecision.swift'
    if args.baseline_page: page = args.baseline_page
    raw = page.read_bytes(); text = raw.decode(); core_raw = core.read_bytes()
    method = original.segment(text, 'func download(_ download: WKDownload, decideDestinationUsing response:')
    redirect = original.segment(text, 'func download(_ download: WKDownload, willPerformHTTPRedirection response:')
    dest = original.FIXTURE.split('@main struct Probe {', 1)[0]
    dest = dest.replace('@MainActor final class WKDownload: NSObject {}', '@MainActor final class WKDownload: NSObject { enum RedirectPolicy { case allow, cancel } }')
    dest = dest.replace('@MainActor final class ActualPage {', '''enum PrivacyRouteError: Error { case unsafeTarget }
enum PrivacyRouteWebTarget { static func allowsDownloadRedirect(from: URL?, to: URL, mode: String) -> Bool { to.scheme == "https" } }
@MainActor final class ActualPage {
    let mode = "nym"
    func authorize(_ request: URLRequest) throws { try authorizeProtection() }
''')
    main = DEST_MAIN
    if args.baseline_page:
        main = r'''@main struct Main {
            @MainActor static func main() {
                for code in [403,404] {
                    let p=ActualPage(), d=WKDownload();p.own(d)
                    let count=NSSavePanel.created
                    p.download(d,decideDestinationUsing:HTTPURLResponse(url:URL(string:"https://public-fixture.invalid/error")!,statusCode:code,httpVersion:nil,headerFields:nil)!,suggestedFilename:"error.txt") { _ in }
                    precondition(NSSavePanel.created==count+1 && p.cancellations==0)
                    NSSavePanel.latest?.complete(.cancel)
                }
                print("OLD_HTTP_ERROR_SAVE_SHEET_BUG_REPRODUCED 403/404")
            }
        }'''
    dest = dest.replace('__METHOD__', method + '\n' + redirect) + main
    response = response_fixture.SWIFT.split('@main struct Main {', 1)[0]
    omnibox_raw = (browser/'native/Sources/YNXBrowserCore/Omnibox.swift').read_bytes()
    predicates = '\n'.join(original.segment(omnibox_raw.decode(), signature) for signature in [
        'static func isOnionHost(', 'public static func isNavigable(_ url: URL, allowTorOnion:', 'public static func isSameOriginBlobDownload('])
    stub = 'enum BrowserOmnibox { static func isSameOriginBlobDownload(_ url: URL, documentURL: URL?, allowTorOnion: Bool = false) -> Bool { false } }'
    assert stub in response
    response = response.replace(stub, 'enum BrowserOmnibox {\n'+predicates+'\n}')
    response = response.replace('if !permitted { throw PrivacyRouteError.revoked }', 'if !permitted { throw PrivacyRouteError.revoked }; if url.scheme == "blob" { throw PrivacyRouteError.unsafeTarget }')
    response = response.replace('    BEFORE', '').replace('    CURRENT', original.segment(text, 'func webView(_ webView: WKWebView, decidePolicyFor response:')) + RESPONSE_MAIN
    (out / 'destination.swift').write_text(dest); (out / 'response.swift').write_text(response)
    (out / core.name).write_bytes(core_raw); (out / page.name).write_bytes(raw)
    steps = []; failure = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun','--find','swiftc'],text=True,timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True,timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-http-download-',dir='/tmp') as alias:
            os.symlink(out/'tmp',Path(alias)/'tmp'); env=dict(os.environ,TMPDIR=str(Path(alias)/'tmp')+'/')
            for name in (['destination'] if args.baseline_page else ['destination','response']):
                commands=[(name+'-compile',[compiler,'-swift-version','6','-sdk',sdk,'-parse-as-library','-module-cache-path',str(out/'cache'),str(out/core.name),str(out/(name+'.swift')),'-o',str(out/name)],20),
                          (name+'-probe',[str(out/name)],4)]
                for label,argv,limit in commands:
                    with (out/(label+'.stdout')).open('xb') as stdout,(out/(label+'.stderr')).open('xb') as stderr:
                        child=subprocess.Popen(argv,env=env,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,start_new_session=True)
                        row=dict(name=label,PID=child.pid,PGID=child.pid,argv=argv);steps.append(row)
                        try:child.wait(timeout=limit)
                        finally:
                            if child.poll() is None and os.getpgid(child.pid)==child.pid:os.killpg(child.pid,signal.SIGKILL)
                            child.wait(timeout=3);row.update(originalWait=child.returncode,reaped=True)
                        if child.returncode:raise RuntimeError(label+'-failed')
        assert page.read_bytes()==raw and core.read_bytes()==core_raw
    except BaseException as error:
        failure=type(error).__name__+':'+str(error);raise
    finally:
        (out/'RESULT.json').write_text(json.dumps(dict(schema='P05_ROUTED_HTTP_DOWNLOAD_ERRORS_V1',firstFailure=failure,
            pageSHA256=hashlib.sha256(raw).hexdigest(),coreSHA256=hashlib.sha256(core_raw).hexdigest(),
            testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),steps=steps,actualWebKit=False,network=False,
            remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN'),indent=2)+'\n')
    print(json.dumps({'passed':True,'baseline':bool(args.baseline_page),'receipt':str(out/'RESULT.json')}))


if __name__=='__main__':main()
