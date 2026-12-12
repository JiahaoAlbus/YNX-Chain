#!/usr/bin/env python3
"""Execute exact routed authentication callbacks with in-memory Foundation challenges.

No URLSession request, WKWebView, stored credential, client identity or network is used.
WebKit objects and the owned route/protection state are explicit local test doubles.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import time

HERE = Path(__file__).resolve().parent
PAGE = HERE.parents[1] / "Sources/YNXBrowserNative/RoutedBrowserPage.swift"
WEB = "    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,"
DOWNLOAD = "    func download(_ download: WKDownload, didReceive challenge: URLAuthenticationChallenge,"


def method(text, prefix):
    start = text.find(prefix)
    if start < 0:
        return None
    opening = text.index("{", start)
    depth = 0
    for position in range(opening, len(text)):
        if text[position] == "{": depth += 1
        elif text[position] == "}":
            depth -= 1
            if depth == 0: return text[start:position + 1]
    raise ValueError("Incomplete callback source")


FIXTURE = r'''
import Foundation
import Darwin

final class Sender: NSObject, URLAuthenticationChallengeSender, Sendable {
    func use(_ credential: URLCredential, for challenge: URLAuthenticationChallenge) {}
    func continueWithoutCredential(for challenge: URLAuthenticationChallenge) {}
    func cancel(_ challenge: URLAuthenticationChallenge) {}
}
@MainActor final class WKWebView: NSObject {}
@MainActor final class WKDownload: NSObject {}
@MainActor final class HeldSession { var endpoint: Int? = 1 }
enum Refusal: Error { case lost }
@MainActor final class ActualCallbacks {
    var blocked = false
    var web: WKWebView? = WKWebView()
    let session = HeldSession()
    var tickets: [ObjectIdentifier: UInt64] = [:]
    var downloads: [ObjectIdentifier: WKDownload] = [:]
    var authorizationFails = false
    var authorizationChecks = 0
    var onAuthorize: (@MainActor () -> Void)?
    func authorizeProtection() throws {
        authorizationChecks += 1
        onAuthorize?()
        if authorizationFails { throw Refusal.lost }
    }
    func own(_ download: WKDownload) {
        tickets[ObjectIdentifier(download)] = 1; downloads[ObjectIdentifier(download)] = download
    }
__METHODS__
}

@main struct Probe {
    @MainActor static func main() throws {
        var results: [String: Bool] = [:]
        func challenge(_ method: String) -> URLAuthenticationChallenge {
            let space = URLProtectionSpace(host: "in-memory.invalid", port: 443, protocol: "https", realm: nil, authenticationMethod: method)
            let proposed = URLCredential(user: "local-fixture-only", password: "not-an-account", persistence: .none)
            return URLAuthenticationChallenge(protectionSpace: space, proposedCredential: proposed, previousFailureCount: 0,
                failureResponse: nil, error: nil, sender: Sender())
        }
        func checkDownload(_ name: String, method: String = NSURLAuthenticationMethodServerTrust,
                           expected: URLSession.AuthChallengeDisposition = .cancelAuthenticationChallenge,
                           configure: (ActualCallbacks, WKDownload) -> Void = { _, _ in }) {
            let page = ActualCallbacks(), download = WKDownload(); page.own(download); configure(page, download)
            var calls = 0, disposition: URLSession.AuthChallengeDisposition?, credential: URLCredential?
            page.download(download, didReceive: challenge(method)) { choice, value in
                calls += 1; disposition = choice; credential = value
            }
            results["download-" + name] = calls == 1 && disposition == expected && credential == nil
        }
        let methods = [NSURLAuthenticationMethodDefault, NSURLAuthenticationMethodHTTPBasic,
            NSURLAuthenticationMethodHTTPDigest, NSURLAuthenticationMethodClientCertificate,
            NSURLAuthenticationMethodNTLM, NSURLAuthenticationMethodNegotiate, NSURLAuthenticationMethodHTMLForm]
        for (index, value) in methods.enumerated() {
            checkDownload("non-server-trust-\(index)", method: value)
        }
        checkDownload("system-TLS-only", expected: .performDefaultHandling)
        checkDownload("blocked") { page, _ in page.blocked = true }
        checkDownload("missing-ticket") { page, download in page.tickets.removeValue(forKey: ObjectIdentifier(download)) }
        checkDownload("missing-owned-download") { page, download in page.downloads.removeValue(forKey: ObjectIdentifier(download)) }
        checkDownload("session-retired") { page, _ in page.session.endpoint = nil }
        checkDownload("protection-revoked") { page, _ in page.authorizationFails = true }
        checkDownload("ticket-rotates-during-validation") { page, download in
            page.onAuthorize = { page.tickets[ObjectIdentifier(download)] = 2 }
        }
        checkDownload("ticket-retires-during-validation") { page, download in
            page.onAuthorize = { page.tickets.removeValue(forKey: ObjectIdentifier(download)) }
        }
        checkDownload("session-retires-during-validation") { page, _ in page.onAuthorize = { page.session.endpoint = nil } }
        checkDownload("page-fenced-during-validation") { page, _ in page.onAuthorize = { page.blocked = true } }
__WEB_TESTS__
        let json = try JSONSerialization.data(withJSONObject: results, options: [.sortedKeys])
        print(String(decoding: json, as: UTF8.self))
        exit(results.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''

WEB_TESTS = r'''
        func checkWeb(_ name: String, method: String = NSURLAuthenticationMethodServerTrust,
                      expected: URLSession.AuthChallengeDisposition = .cancelAuthenticationChallenge,
                      configure: (ActualCallbacks, WKWebView) -> Void = { _, _ in }) {
            let page = ActualCallbacks(), view = page.web!; configure(page, view)
            var calls = 0, disposition: URLSession.AuthChallengeDisposition?, credential: URLCredential?
            page.webView(view, didReceive: challenge(method)) { choice, value in
                calls += 1; disposition = choice; credential = value
            }
            results["web-" + name] = calls == 1 && disposition == expected && credential == nil
        }
        for (index, value) in methods.enumerated() { checkWeb("non-server-trust-\(index)", method: value) }
        checkWeb("system-TLS-only", expected: .performDefaultHandling)
        checkWeb("blocked") { page, _ in page.blocked = true }
        checkWeb("different-view") { page, _ in page.web = WKWebView() }
        checkWeb("view-released") { page, _ in page.web = nil }
        checkWeb("session-retired") { page, _ in page.session.endpoint = nil }
        checkWeb("protection-revoked") { page, _ in page.authorizationFails = true }
        checkWeb("view-released-during-validation") { page, _ in page.onAuthorize = { page.web = nil } }
        checkWeb("session-retires-during-validation") { page, _ in page.onAuthorize = { page.session.endpoint = nil } }
        checkWeb("page-fenced-during-validation") { page, _ in page.onAuthorize = { page.blocked = true } }
'''


def run(argv, output, label, timeout):
    start = time.monotonic()
    with (output / (label + ".stdout")).open("xb") as stdout, (output / (label + ".stderr")).open("xb") as stderr:
        child = subprocess.Popen(argv, stdout=stdout, stderr=stderr)
        timed_out = False
        try: child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True; child.kill(); child.wait(timeout=3)
    return {"argv": argv, "pid": child.pid, "originalWait": child.returncode, "reaped": child.returncode is not None,
            "timedOut": timed_out, "seconds": time.monotonic() - start}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--baseline-page", type=Path, help="Read exact preserved old callbacks; do not claim absent webpage callback was executed")
    parser.add_argument("--reuse-module-cache", type=Path, help="Optional dedicated cache from the immediately preceding old-method negative")
    args = parser.parse_args()
    output = args.output.resolve(); output.mkdir(mode=0o700, parents=True, exist_ok=False)
    source = args.baseline_page or PAGE
    raw = source.read_bytes(); text = raw.decode(); web = method(text, WEB); download = method(text, DOWNLOAD)
    if download is None: raise ValueError("Actual download callback missing")
    selected = {"web": web, "download": download}
    generated = FIXTURE.replace("__METHODS__", "\n".join(v for v in selected.values() if v is not None)).replace("__WEB_TESTS__", WEB_TESTS if web is not None else "")
    swift = output / "ActualRoutedAuthentication.swift"; swift.write_text(generated)
    cache = args.reuse_module_cache or (output / "module-cache")
    binary = output / "authentication-probe"
    steps = {"compile": run(["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1", "-parse-as-library",
        "-target", platform.machine() + "-apple-macosx14.0", "-module-cache-path", str(cache), str(swift), "-o", str(binary)], output, "compile", 35)}
    if steps["compile"]["originalWait"] == 0:
        steps["probe"] = run([str(binary)], output, "probe", 5)
    current = source.read_text()
    drift = [name for name, prefix in (("web", WEB), ("download", DOWNLOAD)) if method(current, prefix) != selected[name]]
    passed = not drift and "probe" in steps and all(s["originalWait"] == 0 and s["reaped"] for s in steps.values())
    report = {"schema": "P05_ROUTED_AUTH_CHALLENGE_CALLBACKS_V1", "passed": passed, "steps": steps,
        "source": str(source), "fullSourceSHA256AtRead": hashlib.sha256(raw).hexdigest(), "selectedMethodDrift": drift,
        "methodSHA256": {k: hashlib.sha256(v.encode()).hexdigest() if v is not None else None for k, v in selected.items()},
        "testSourceSHA256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "webCallback": "EXECUTED" if web else "ABSENT_IN_BASELINE_NOT_EXECUTED",
        "boundaries": "Actual callback methods, in-memory Foundation challenges, local WebKit/protection/session doubles. No request/certificate evaluation/credential lookup/GUI/NE/normal qualification.",
        "network": "NOT_RUN", "TLSHandshake": "NOT_RUN", "GUI": "NOT_RUN", "wholeNativeBuild": "NOT_RUN"}
    (output / "RESULT.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"passed": passed, "receipt": str(output / "RESULT.json")}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
