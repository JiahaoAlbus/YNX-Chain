#!/usr/bin/python3
"""Actual page GET/reload/lifecycle methods with inert WK and authorization doubles.

No actual window, route capability, URL request, vendor or user profile is used.
Production URL and preference parsing is exercised without granting a route.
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
    start = source.index(signature); end = source.index('{', start) + 1; depth = 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}'); end += 1
    return source[start:end]


SWIFT = r'''
import Foundation
final class WKNavigation {}
enum WKNavigationType { case other, linkActivated, formSubmitted, formResubmitted, reload, backForward }
struct WKFrameInfo { let isMainFrame: Bool }
struct WKNavigationAction {
    var request: URLRequest
    var navigationType: WKNavigationType = .other
    var sourceFrame = WKFrameInfo(isMainFrame: true)
    var targetFrame: WKFrameInfo? = .init(isMainFrame: true)
    var shouldPerformDownload = false
}
enum WKNavigationActionPolicy { case allow, cancel, download }
@MainActor final class Text { var stringValue = "" }
@MainActor final class Window { var title = "" }
@MainActor final class PrivacyRouteSession {}
@MainActor final class Item { let url = URL(string: "https://old.invalid/")! }
@MainActor final class History { var backItem: Item?, forwardItem: Item? }
@MainActor final class WKWebView {
    var url: URL?, title: String? = "Retained document"
    let backForwardList = History()
    var loads: [URLRequest] = [], reloads = 0
    var nextNavigation: WKNavigation? = WKNavigation()
    func load(_ request: URLRequest) -> WKNavigation? { loads.append(request); return nextNavigation }
    func reload() -> WKNavigation? { reloads += 1; return nextNavigation }
    func goBack() -> WKNavigation? { nil }; func goForward() -> WKNavigation? { nil }
}
HELPER
@MainActor final class Page {
    let addressGETRetry = RoutedAddressGETRetry()
    let pageLoading = RoutedPageLoadingState()
    func updateLoadingControl() {}
    let mode: PrivacyRouteMode
    let preferences: RoutedSearchPreferences
    var oneShot: BrowserSearchProvider?
    var torWindowOffers = 0
    func offerTorWindow() { torWindowOffers += 1 }
    func updateEngineMenu() {}
    let session: AnyObject = PrivacyRouteSession()
    var blocked = false, permitted = true, authorizations = 0
    var web: WKWebView? = WKWebView(), window: Window? = Window()
    let address = Text(), status = Text()
    var activeNavigation: ObjectIdentifier?
    var provisionalSearchNavigation: WKNavigation?, downloadNavigation: ObjectIdentifier?
    var requestedURL: URL?, siteResponseStatus: Int?
    var searchRequestContext = false, searchNavigationPending = false
    init(_ mode: PrivacyRouteMode) {
        self.mode = mode
        preferences = .init(mode: mode, defaults: UserDefaults(suiteName: "YNX.probe." + UUID().uuidString)!)
    }
    func authorize(_ url: URL) throws {
        authorizations += 1
        guard permitted, !blocked, PrivacyRouteWebTarget.allows(url, mode: mode) else { throw PrivacyRouteError.blocked }
    }
    func authorize(_ request: URLRequest) throws { guard let url = request.url else { throw PrivacyRouteError.unsafeTarget }; try authorize(url) }
    func block(_ reason: String) { blocked = true; addressGETRetry.clear() }
    var revokeOnSearchObservation = false
    func isSearchWebsite(_ url: URL) -> Bool { url.host == "search.invalid" }
    func isSearchResultEndpoint(_ url: URL) -> Bool { false }
    func hasSearchQuery(_ url: URL) -> Bool { false }
    struct Check { enum State { case checking, failed }; let state: State; let reason: String }
    func recordSearchAvailability(_ check: Check) {
        if revokeOnSearchObservation { block("qualification retired"); web = nil }
    }
    func observeSearchWebsite(_ url: URL) {}
    func restoreDisplayedDocument(_ navigation: WKNavigation) {} // Exercised by the real WKDownload fixture.
    func invalidateSearchObservation() {}
    func updateSearchNavigationContext(_ action: WKNavigationAction) { searchNavigationPending = true }
    func confirmFormResubmission(_ request: URLRequest, in web: WKWebView) -> Bool { false }
    METHODS
    func input(_ url: URL) { address.stringValue = url.absoluteString; go() }
    func retry() { reload() }
    func failWith(_ navigation: WKNavigation, _ code: Int, domain: String = NSURLErrorDomain) {
        navigationFailed(NSError(domain: domain, code: code, userInfo: [
            NSLocalizedDescriptionKey: "private-query-marker", NSURLErrorFailingURLErrorKey: URL(string: "https://search.invalid/?q=private-query-marker")!
        ]), navigation: navigation)
    }
    func fail(_ navigation: WKNavigation?, cancelled: Bool = false) {
        navigationFailed(NSError(domain: NSURLErrorDomain, code: cancelled ? NSURLErrorCancelled : NSURLErrorCannotFindHost), navigation: navigation)
    }
    func action(_ request: URLRequest, type: WKNavigationType = .other) -> WKNavigationActionPolicy {
        var decision: WKNavigationActionPolicy?
        webView(web!, decidePolicyFor: .init(request: request, navigationType: type)) { decision = $0 }
        return decision!
    }
}
@main struct Main {
    @MainActor static func main() throws {
        var checks: [String] = []
        func check(_ value: Bool, _ name: String) { precondition(value, name); checks.append(name) }
        let target = URL(string: "https://new.invalid/first")!, old = URL(string: "https://old.invalid/retained")!
        func ready(_ mode: PrivacyRouteMode, oldDocument: Bool = false, start: Bool = true) -> (Page, WKNavigation) {
            let page = Page(mode); page.web!.url = oldDocument ? old : nil
            let navigation = page.web!.nextNavigation!
            page.input(target)
            precondition(page.action(URLRequest(url: target)) == .allow)
            if start { page.webView(page.web!, didStartProvisionalNavigation: navigation) }
            return (page, navigation)
        }
        if CommandLine.arguments.contains("--initial-home-only") {
            func expectedHome(_ mode: PrivacyRouteMode) -> URL {
                let host = mode == .tor ? BrowserSearchProvider.duckOnionHost : "duckduckgo.com"
                return URL(string: "https://" + host + "/")!
            }
            var rows: [[String: Any]] = []
            func record(_ value: Bool, _ name: String) { rows.append(["name": name, "passed": value]) }
            func opened(_ mode: PrivacyRouteMode) -> (Page, WKNavigation) {
                let page = Page(mode)
                let home = expectedHome(mode)
                let navigation = page.web!.nextNavigation!
                page.openHome()
                precondition(page.web!.loads.count == 1 && page.web!.loads.first?.url == home)
                precondition(page.action(URLRequest(url: home)) == .allow)
                page.webView(page.web!, didStartProvisionalNavigation: navigation)
                return (page, navigation)
            }
            for mode in [PrivacyRouteMode.tor, .nym] {
                let home = expectedHome(mode)
                let (page, navigation) = opened(mode)
                page.fail(navigation)
                record(page.web!.loads.count == 1 && page.web!.reloads == 0 && page.web!.url == nil,
                       "\(mode)-home-failure-no-automatic-request")
                let authorizations = page.authorizations
                page.web!.nextNavigation = WKNavigation()
                page.retry()
                let request = page.web!.loads.last!
                record(page.web!.loads.count == 2 && request.url == home && page.web!.reloads == 0 &&
                       page.authorizations > authorizations, "\(mode)-one-user-click-reauthorizes-same-home")
                record(request.httpMethod == "GET" && request.httpBody == nil && request.httpBodyStream == nil,
                       "\(mode)-retry-has-no-body")
                page.retry()
                record(page.web!.loads.count == 2, "\(mode)-pending-retry-click-does-not-repeat")
                for phase in ["pending", "redirect", "commit", "cancel", "unknown-navigation"] {
                    let (guarded, original) = opened(mode)
                    if phase == "redirect" { guarded.webView(guarded.web!, didReceiveServerRedirectForProvisionalNavigation: original) }
                    if phase == "commit" { guarded.webView(guarded.web!, didCommit: original) }
                    if phase != "pending" { guarded.fail(phase == "unknown-navigation" ? nil : original, cancelled: phase == "cancel") }
                    guarded.retry()
                    record(guarded.web!.loads.count == 1 && guarded.web!.reloads == 0 && !guarded.addressGETRetry.canRetry,
                           "\(mode)-\(phase)-no-home-replay")
                }
                let (revoked, original) = opened(mode)
                revoked.fail(original); revoked.permitted = false; revoked.retry()
                record(revoked.blocked && revoked.web!.loads.count == 1, "\(mode)-current-authorization-loss-denies-retry")
                let (post, postNavigation) = opened(mode)
                post.fail(postNavigation)
                var submission = URLRequest(url: home)
                submission.httpMethod = "POST"; submission.httpBody = Data("owned fixture".utf8)
                _ = post.action(submission, type: .formSubmitted)
                post.fail(postNavigation); post.retry()
                record(post.web!.loads.count == 1 && !post.addressGETRetry.canRetry, "\(mode)-post-cannot-inherit-home-get")
                let (replacement, oldNavigation) = opened(mode)
                replacement.fail(oldNavigation)
                replacement.web!.nextNavigation = WKNavigation()
                replacement.input(target)
                replacement.fail(oldNavigation); replacement.retry()
                record(replacement.web!.loads.count == 2 && replacement.web!.loads.last?.url == target,
                       "\(mode)-new-input-retires-old-home-retry")
            }
            print(String(decoding: try JSONSerialization.data(withJSONObject: [
                "passed": rows.allSatisfy { $0["passed"] as? Bool == true }, "checks": rows,
                "actualPageMethods": true, "actualWebKit": false, "network": false,
                "authorization": "inert current-authorizer control, not a capability",
            ], options: .sortedKeys), as: UTF8.self))
            return
        }
        for mode in [PrivacyRouteMode.tor, .nym] {
            let retired = Page(mode), retiredView = retired.web!
            let retiring = retiredView.nextNavigation!
            retired.input(URL(string: "https://search.invalid/")!)
            retired.webView(retiredView, didStartProvisionalNavigation: retiring)
            retired.revokeOnSearchObservation = true
            retired.status.stringValue = "protection revoked"
            retired.failWith(retiring, NSURLErrorSecureConnectionFailed)
            check(retired.blocked && retired.web == nil && retired.status.stringValue == "protection revoked" &&
                  !retired.addressGETRetry.canRetry && retiredView.loads.count == 1, "\(mode)-search-failure-keeps-revocation")
            for (domain, code, expected) in [
                (NSURLErrorDomain, NSURLErrorTimedOut, "超时"),
                (NSURLErrorDomain, NSURLErrorSecureConnectionFailed, "安全连接"),
                (NSURLErrorDomain, NSURLErrorServerCertificateUntrusted, "证书"),
                (NSURLErrorDomain, NSURLErrorNetworkConnectionLost, "中断"),
                ("UnknownDomain", NSURLErrorTimedOut, "未能载入")
            ] {
                let (victim, nav) = ready(mode)
                victim.failWith(nav, code, domain: domain)
                check(victim.status.stringValue.contains(expected) && !victim.status.stringValue.contains("private-query-marker")
                      && victim.web!.loads.count == 1 && victim.addressGETRetry.canRetry,
                      "\(mode)-bounded-error-\(domain)-\(code)")
            }
            let observing = Page(mode)
            let originalView = observing.web!
            observing.revokeOnSearchObservation = true
            observing.input(URL(string: "https://search.invalid/")!)
            check(observing.blocked && originalView.loads.isEmpty && !observing.addressGETRetry.isPending,
                  "\(mode)-retired-search-view-receives-no-load")
            for oldDocument in [false, true] {
                let (p, nav) = ready(mode, oldDocument: oldDocument)
                p.fail(nav)
                check(p.web!.loads.count == 1 && p.web!.reloads == 0, "\(mode)-failure-does-not-auto-request-\(oldDocument)")
                check(p.web!.url == (oldDocument ? old : nil), "\(mode)-retains-displayed-document-\(oldDocument)")
                p.web!.nextNavigation = WKNavigation(); let count = p.authorizations
                p.retry()
                check(p.web!.loads.count == 2 && p.web!.loads.last!.url == target && p.web!.reloads == 0 && p.authorizations > count,
                      "\(mode)-user-retry-reauthorizes-exact-target-\(oldDocument)")
                check(p.web!.loads.last!.httpMethod == "GET" && p.web!.loads.last!.httpBody == nil && p.web!.loads.last!.httpBodyStream == nil,
                      "\(mode)-retry-bodyless-\(oldDocument)")
            }
            let (early, earlyNav) = ready(mode, oldDocument: true, start: false)
            early.activeNavigation = ObjectIdentifier(WKNavigation())
            early.fail(earlyNav); early.retry()
            check(early.web!.loads.count == 2 && early.web!.reloads == 0, "\(mode)-known-load-failure-before-provisional-start")
            let (pending, _) = ready(mode, oldDocument: true)
            pending.retry()
            check(pending.web!.loads.count == 1 && pending.web!.reloads == 0, "\(mode)-pending-does-not-reload-old-document")
            for phase in ["redirect", "commit", "cancel"] {
                let (p, nav) = ready(mode)
                if phase == "redirect" { p.webView(p.web!, didReceiveServerRedirectForProvisionalNavigation: nav) }
                if phase == "commit" { p.webView(p.web!, didCommit: nav) }
                p.fail(nav, cancelled: phase == "cancel"); p.retry()
                check(p.web!.loads.count == 1 && !p.addressGETRetry.canRetry, "\(mode)-\(phase)-never-armed")
            }
            let (revoked, revokedNav) = ready(mode)
            revoked.fail(revokedNav); revoked.permitted = false; revoked.retry()
            check(revoked.blocked && revoked.web!.loads.count == 1, "\(mode)-revoked-route-never-reloads")
            let (newInput, oldNav) = ready(mode)
            newInput.fail(oldNav)
            newInput.web!.nextNavigation = WKNavigation(); newInput.input(target)
            let loading = newInput.status.stringValue
            newInput.fail(oldNav)
            check(newInput.status.stringValue == loading && !newInput.addressGETRetry.canRetry, "\(mode)-late-same-url-old-navigation-ignored")
            var post = URLRequest(url: target); post.httpMethod = "POST"; post.httpBody = Data("fixture".utf8)
            _ = newInput.action(post, type: .formSubmitted)
            newInput.fail(newInput.web!.nextNavigation)
            check(!newInput.addressGETRetry.canRetry && newInput.web!.loads.count == 2, "\(mode)-same-url-post-cancels-old-retry")
            let (resubmitted, resubmittedNav) = ready(mode)
            resubmitted.fail(resubmittedNav)
            let resubmitDecision = resubmitted.action(post, type: .formResubmitted)
            resubmitted.retry()
            check(resubmitDecision == .cancel && resubmitted.web!.loads.count == 1 && !resubmitted.addressGETRetry.canRetry,
                  "\(mode)-cancelled-form-resubmit-does-not-revive-address-retry")
            let (unknown, _) = ready(mode)
            unknown.fail(nil); unknown.retry()
            check(unknown.web!.loads.count == 1 && !unknown.addressGETRetry.canRetry, "\(mode)-nil-failure-cannot-arm-URL-replay")
            let (invalid, invalidNav) = ready(mode)
            invalid.fail(invalidNav); invalid.address.stringValue = "http://not-admitted.invalid/"; invalid.goFixture()
            invalid.retry()
            check(invalid.web!.loads.count == 1 && !invalid.addressGETRetry.canRetry, "\(mode)-invalid-new-input-cannot-inherit-retry")
        }
        let policy = RoutedAddressGETRetry(), nav = WKNavigation()
        var withBody = URLRequest(url: target); withBody.httpBody = Data("fixture".utf8)
        policy.begin(withBody, navigation: nav, mode: .nym)
        check(!policy.isPending, "body-on-GET-is-not-recorded")
        let onion = URL(string: "http://" + BrowserSearchProvider.duckOnionHost + "/")!
        policy.begin(URLRequest(url: onion), navigation: nav, mode: .nym)
        check(!policy.isPending, "Nym-onion-is-not-admitted")
        policy.begin(URLRequest(url: onion), navigation: nav, mode: .tor)
        check(policy.isPending, "Tor-v3-onion-bodyless-path")
        let nym = Page(.nym)
        nym.oneShot = .google
        nym.input(onion)
        check(nym.torWindowOffers == 1 && nym.web!.loads.isEmpty && nym.oneShot == nil,
              "Nym-valid-onion-offers-Tor-without-forwarding-address")
        for mode in [PrivacyRouteMode.tor, .nym] {
            let page = Page(mode)
            page.oneShot = .bing
            page.address.stringValue = "bad.onion"
            page.goFixture()
            check(page.torWindowOffers == 0 && page.web!.loads.isEmpty && page.oneShot == nil,
                  "\(mode)-invalid-onion-never-offered-or-searched")
            page.oneShot = .bing
            page.address.stringValue = "public fixture"
            page.goFixture()
            let expected = try BrowserSearchProvider.bing.searchURL("public fixture")
            check(page.web!.loads.map(\.url) == [expected] && page.oneShot == nil,
                  "\(mode)-one-shot-submission-consumed")
            page.address.stringValue = "second fixture"
            page.goFixture()
            let preferred = mode == .tor ? BrowserSearchProvider.duckOnion : .duckDuckGo
            let second = try preferred.searchURL("second fixture")
            check(page.web!.loads.map(\.url) == [expected, second] && page.preferences.preferred == preferred,
                  "\(mode)-later-search-uses-route-default")
        }
        policy.begin(URLRequest(url: target), navigation: nil, mode: .nym)
        check(!policy.isPending, "nil-navigation-cannot-arm")
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["checks": checks, "passed": true], options: .sortedKeys), as: UTF8.self))
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--baseline-page', type=Path, help='Archived actual old page, only for the two old reload counterexamples')
    parser.add_argument('--page-source', type=Path, help='Independent successor or preserved full page source')
    parser.add_argument('--initial-home-only', action='store_true', help='Only the initial fixed home GET retry group')
    args = parser.parse_args(); out = args.output.absolute(); out.mkdir(mode=0o700, exist_ok=False)
    page = Path(__file__).resolve().parents[3] / 'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    if args.page_source: page = args.page_source
    if args.baseline_page: page = args.baseline_page
    raw = page.read_bytes(); source = raw.decode()
    core = Path(__file__).resolve().parents[3] / 'native/Sources/YNXBrowserCore'
    core_inputs = {}
    compile_sources = []
    names = ['func openHome(', 'private func navigate(', 'private func load(', '@objc private func go(', '@objc private func reload(',
             'func webView(_ webView: WKWebView, decidePolicyFor action:', 'func webView(_ webView: WKWebView, didStartProvisionalNavigation',
             'func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation', 'func webView(_ webView: WKWebView, didCommit',
             'private func navigationFailed(']
    if args.baseline_page:
        old = block(source, '@objc private func reload(').replace('@objc ', '')
        fixture = '''import Foundation
enum PrivacyRouteError: Error { case blocked }
@MainActor final class WKWebView {
    var url: URL?, reloads = 0
    func reload() { reloads += 1 }
}
@MainActor final class Before {
    var blocked = false, web: WKWebView? = WKWebView()
    func authorize(_ url: URL) throws {}
    func block(_ reason: String) { blocked = true }
    METHOD
    func run() { reload() }
}
@main struct Main {
    @MainActor static func main() throws {
        let first = Before(); first.run(); precondition(first.web!.reloads == 0)
        let previous = Before(); previous.web!.url = URL(string: "https://old.invalid/retained")!
        previous.run(); precondition(previous.web!.reloads == 1)
        print("OLD_RELOAD_COUNTEREXAMPLE first-nil=no-request; retained-document=wrong-page-reloaded")
    }
}
'''.replace('METHOD', old)
    else:
        names.append('@objc private func resetChoice(')
        declarations = '\n'.join(block(source, n).replace('@objc ', '') for n in names)
        for filename in ['Omnibox.swift', 'PageSelection.swift', 'PrivacyRouteProvider.swift']:
            core_inputs[filename] = (core / filename).read_bytes()
        (out / 'Omnibox.swift').write_bytes(core_inputs['Omnibox.swift'])
        provider = core_inputs['PrivacyRouteProvider.swift'].decode()
        policy = [block(provider, name) for name in ['public enum PrivacyRouteMode:', 'public enum PrivacyRouteError:',
                  'public enum PrivacyRouteWebTarget {', 'public extension BrowserSearchProvider.Scope {', 'public struct RoutedSearchPreferences {']]
        policy.append(block(core_inputs['PageSelection.swift'].decode(), 'enum BrowserSHA3 {'))
        (out / 'RouteInputs.swift').write_text('import Foundation\n' + '\n'.join(policy))
        compile_sources = [str(out / 'Omnibox.swift'), str(out / 'RouteInputs.swift')]
        helpers = block(source, '@MainActor final class RoutedAddressGETRetry')
        helpers += '\n' + block(source, '@MainActor final class RoutedPageLoadingState')
        fixture = SWIFT.replace('HELPER', helpers).replace('METHODS', declarations + '\nfunc goFixture() { go() }')
    (out / 'Probe.swift').write_text(fixture); (out / page.name).write_bytes(raw)
    steps = []; failure = None; result = None; home_result = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-address-retry-', dir='/tmp') as alias:
            os.symlink(out / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/')
            commands = [('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-parse-as-library', '-module-cache-path', str(out / 'cache'), str(out / 'Probe.swift'), *compile_sources, '-o', str(out / 'probe')], 20),
                        ('probe', [str(out / 'probe')] + (['--initial-home-only'] if args.initial_home_only else []), 4)]
            if not args.initial_home_only and not args.baseline_page:
                commands.append(('initial-home', [str(out / 'probe'), '--initial-home-only'], 4))
            for name, argv, limit in commands:
                with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
                    step = dict(name=name, PID=child.pid, PGID=child.pid, argv=argv); steps.append(step)
                    try: child.wait(timeout=limit)
                    finally:
                        if child.poll() is None and os.getpgid(child.pid) == child.pid: os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=3); step.update(originalWait=child.returncode, reaped=True)
                    if child.returncode: raise RuntimeError(name + '-failed')
        assert page.read_bytes() == raw
        assert all((core / name).read_bytes() == data for name, data in core_inputs.items())
        if not args.baseline_page:
            result = json.loads((out / 'probe.stdout').read_bytes())
        if args.initial_home_only:
            home_result = result
        elif not args.baseline_page:
            home_result = json.loads((out / 'initial-home.stdout').read_bytes())
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error); raise
    finally:
        (out / 'RESULT.json').write_text(json.dumps(dict(firstFailure=failure, pageSHA256=hashlib.sha256(raw).hexdigest(),
            coreSHA256={name: hashlib.sha256(data).hexdigest() for name, data in core_inputs.items()},
            testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), steps=steps, probe=result,
            initialHomeProbe=home_result, defaultIncludesHomeGroup=not args.baseline_page,
            authorization='INERT_DENY/ALLOW_MODEL_NOT_A_CAPABILITY', actualWK=False, network=False,
            remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN'), indent=2)+'\n')
    print((out / 'probe.stdout').read_text())
    if not args.initial_home_only and not args.baseline_page: print((out / 'initial-home.stdout').read_text())
    if result is not None and not result['passed']: raise SystemExit(1)
    if home_result is not None and not home_result['passed']: raise SystemExit(1)


if __name__ == '__main__': main()
