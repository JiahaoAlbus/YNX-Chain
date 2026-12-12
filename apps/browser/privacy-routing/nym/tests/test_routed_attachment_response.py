#!/usr/bin/python3
"""Actual shared routed response delegate plus actual Core disposition, offline.

WK/permission doubles exercise the original authorization boundary. No window,
download, profile, authority, vendor or network is created.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile


def block(source, signature):
    start = source.index(signature)
    end = source.index('{', start) + 1
    depth = 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}')
        end += 1
    return source[start:end]


SWIFT = r'''
import Foundation
extension String { static var tor: String { "tor" } }
enum PrivacyRouteError: Error { case unsafeTarget, revoked }
enum WKNavigationResponsePolicy: String { case allow, cancel, download }
@MainActor final class WKWebView { var url: URL? = URL(string: "https://example.invalid/") }
final class Navigation {}
struct WKNavigationResponse { let response: URLResponse; let isForMainFrame: Bool; let canShowMIMEType: Bool }
enum BrowserOmnibox { static func isSameOriginBlobDownload(_ url: URL, documentURL: URL?, allowTorOnion: Bool = false) -> Bool { false } }
struct Check {
    enum State { case failed }
    let state: State
    let reason: String
}
@MainActor final class Subject {
    let status = ResponseStatus()
    struct RetryFixture { func clear() {} }
    let addressGETRetry = RetryFixture()
    let mode: String
    init(mode: String) { self.mode = mode }
    var web: WKWebView? = WKWebView()
    let navigation = Navigation()
    var activeNavigation: ObjectIdentifier? { ObjectIdentifier(navigation) }
    var downloadNavigation: ObjectIdentifier?
    var blocked = false, permitted = true, authorizations = 0
    var siteResponseStatus: Int?
    func finishNoContentNavigation(to url: URL) {} // Covered by the real WebKit response probe.
    func authorize(_ url: URL) throws { authorizations += 1; if !permitted { throw PrivacyRouteError.revoked } }
    var revokeOnSearchObservation = false
    func isSearchWebsite(_ url: URL) -> Bool { url.host == "search.invalid" }
    func recordSearchAvailability(_ check: Check) {
        if revokeOnSearchObservation { blocked = true; web = nil }
    }
    CURRENT
    BEFORE
}
@MainActor final class ResponseStatus { var stringValue = "" }
@main struct Main {
    @MainActor static func main() throws {
        let url = URL(string: "https://example.invalid/public.txt")!
        var rows: [[String: Any]] = []
        for mode in ["tor", "nym"] {
            let observing = Subject(mode: mode)
            observing.revokeOnSearchObservation = true
            let refused = HTTPURLResponse(url: URL(string: "https://search.invalid/")!, statusCode: 403,
                                          httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/html"])!
            var observedDecisions: [WKNavigationResponsePolicy] = []
            observing.webView(observing.web!, decidePolicyFor: .init(response: refused, isForMainFrame: true, canShowMIMEType: true)) {
                observedDecisions.append($0)
            }
            precondition(observing.blocked && observedDecisions == [.cancel], "Retired search response must cancel exactly once")
            rows.append(["mode": mode, "case": "revoked-during-search-observation", "decision": "cancel"])
            for name in ["attachment", "inline", "unshowable", "revoked", "blocked", "wrongWeb", "subframeAttachment", "mixedCaseAttachment"] {
                let subject = Subject(mode: mode)
                subject.blocked = name == "blocked"; subject.permitted = name != "revoked"
                let disposition = name == "inline" ? "inline; filename=public.txt" : name == "mixedCaseAttachment" ? " AtTaChMeNt ; filename=public.txt" : "attachment; filename=public.txt"
                let http = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain", "Content-Disposition": disposition])!
                let response = WKNavigationResponse(response: http, isForMainFrame: name != "subframeAttachment", canShowMIMEType: name != "unshowable")
                var decision: WKNavigationResponsePolicy?, completions = 0
                subject.webView(name == "wrongWeb" ? WKWebView() : subject.web!, decidePolicyFor: response) { decision = $0; completions += 1 }
                let cancel = ["revoked", "blocked", "wrongWeb"].contains(name)
                let expected: WKNavigationResponsePolicy = cancel ? .cancel : name == "inline" ? .allow : .download
                precondition(decision == expected && completions == 1, "Incorrect routed response: \(mode) \(name)")
                let marked = subject.downloadNavigation == subject.activeNavigation
                precondition(marked == (expected == .download && response.isForMainFrame))
                precondition(subject.authorizations == (["blocked", "wrongWeb"].contains(name) ? 0 : 1))
                rows.append(["mode": mode, "case": name, "decision": decision!.rawValue, "downloadMarker": marked, "authorizations": subject.authorizations, "completionCalls": completions])
            }
        }
        let old = Subject(mode: "nym")
        let attachment = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain", "Content-Disposition": "attachment; filename=public.txt"])!
        var oldDecision: WKNavigationResponsePolicy?
        old.webViewBefore(old.web!, decidePolicyFor: .init(response: attachment, isForMainFrame: true, canShowMIMEType: true)) { oldDecision = $0 }
        precondition(oldDecision == .allow && old.downloadNavigation == nil)
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["oldAttachmentWasRendered": true, "rows": rows], options: .sortedKeys), as: UTF8.self))
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    out = args.output.absolute(); out.mkdir(mode=0o700, exist_ok=False)
    browser = Path(__file__).resolve().parents[3]
    page = browser / 'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    core = browser / 'native/Sources/YNXBrowserCore/BrowserDownloadDecision.swift'
    raw = page.read_bytes(); core_raw = core.read_bytes()
    current = block(raw.decode(), 'func webView(_ webView: WKWebView, decidePolicyFor response:')
    new = '''            let shouldDownload = BrowserDownloadDisposition.shouldDownload(canShowMIMEType: response.canShowMIMEType,
                contentDisposition: (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition"))
            if shouldDownload, let http = response.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                addressGETRetry.clear()
                status.stringValue = "下载未开始：网站返回 HTTP \\(http.statusCode)。不会保存错误页面或自动重试。"
                decisionHandler(.cancel); return
            }
            if shouldDownload, response.isForMainFrame { addressGETRetry.clear(); downloadNavigation = activeNavigation }
            decisionHandler(shouldDownload ? .download : .allow)'''
    old = '''            if !response.canShowMIMEType, response.isForMainFrame { downloadNavigation = activeNavigation }
            decisionHandler(response.canShowMIMEType ? .allow : .download)'''
    assert current.count(new) == 1
    before = current.replace(new, old).replace('func webView(', 'func webViewBefore(', 1)
    fixture = out / 'RoutedAttachmentResponse.swift'
    fixture.write_text(SWIFT.replace('CURRENT', current).replace('BEFORE', before))
    (out / core.name).write_bytes(core_raw)
    (out / page.name).write_bytes(raw)
    steps = []; failure = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-attachment-', dir='/tmp') as alias:
            os.symlink(out / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/')
            commands = [('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-module-cache-path', str(out / 'cache'), '-parse-as-library', str(out / core.name), str(fixture), '-o', str(out / 'probe')], 20),
                        ('probe', [str(out / 'probe')], 4)]
            for name, argv, limit in commands:
                with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, env=env, start_new_session=True)
                    step = dict(name=name, PID=child.pid, PGID=child.pid, argv=argv); steps.append(step)
                    try: child.wait(timeout=limit)
                    finally:
                        if child.poll() is None and os.getpgid(child.pid) == child.pid: os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=3); step.update(originalWait=child.returncode, reaped=True)
                    if child.returncode: raise RuntimeError(name + '-failed')
        assert page.read_bytes() == raw and core.read_bytes() == core_raw
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
        raise
    finally:
        report = dict(schema='P05_ROUTED_ATTACHMENT_RESPONSE_DELTA_V1', firstFailure=failure,
                      pageSHA256=hashlib.sha256(raw).hexdigest(), coreSHA256=hashlib.sha256(core_raw).hexdigest(),
                      testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), steps=steps,
                      network=False, actualWK=False, privacyRoute=False, remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN')
        (out / 'RESULT.json').write_text(json.dumps(report, indent=2) + '\n')
    print((out / 'probe.stdout').read_text())


if __name__ == '__main__':
    main()
