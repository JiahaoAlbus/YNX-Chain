import Foundation
import CoreFoundation
import Darwin

// PUBLIC local callback/route doubles. No WK instance, page request or qualification.
struct PrivacyRouteReadiness {
    enum State { case notRun, checking, ready, blocked, failed }
    struct Check { let state: State; let reason: String }
}
enum FixtureFailure: Error { case revoked }
@MainActor final class FixtureStatus { var stringValue = "" }
@MainActor final class FixtureButton { var isHidden = true }
final class WKNavigation {}
enum WKNavigationType { case formSubmitted, formResubmitted, other, linkActivated, backForward, reload }
struct WKFrameInfo { var isMainFrame: Bool; var request: URLRequest }
struct WKNavigationAction {
    var request: URLRequest
    var sourceFrame: WKFrameInfo
    var targetFrame: WKFrameInfo?
    var navigationType: WKNavigationType
    var shouldPerformDownload = false
}
enum WKNavigationActionPolicy { case allow, cancel, download }
enum WKContentWorld { case defaultClient }
enum FixtureMode { case tor, nym }
@MainActor final class WKWebView {
    var url: URL?
    var callbacks: [(Any?, Error?) -> Void] = []
    var automatic: [String: Any]?
    init(url: URL) { self.url = url }
    func evaluateJavaScript(_ source: String, completionHandler: @escaping (Any?, Error?) -> Void) {
        if let automatic { completionHandler(automatic, nil) }
        else { callbacks.append(completionHandler) }
    }
    func evaluateJavaScript(_ source: String, in frame: WKFrameInfo?, in world: WKContentWorld,
                            completionHandler: @escaping (Result<Any?, Error>) -> Void) {
        precondition(frame == nil && world == .defaultClient)
        evaluateJavaScript(source) { value, error in
            if let error { completionHandler(.failure(error)) }
            else { completionHandler(.success(value)) }
        }
    }
}

@main struct SearchObservationDeltaProbe {
    @MainActor static func main() async {
        do {
            var checks = 0
            func check(_ value: Bool, _ label: String) throws {
                guard value else { throw NSError(domain: "SearchObservationDelta." + label, code: checks) }
                checks += 1
            }
            let url = URL(string: "https://duckduckgo.com/?q=PUBLIC-offline-fixture")!
            let navigation = WKNavigation()
            let legacy = CommandLine.arguments.contains("--legacy-counterexample")
            if CommandLine.arguments.contains("--onion-http-delta") {
                let host = BrowserSearchProvider.duckOnionHost
                let bare = try BrowserOmnibox.resolveOmnibox(host, allowTorOnion: true)
                try check(bare.scheme == "http" && bare.host == host, "actual-bare-onion-resolver-produces-http")
                for origin in ["http://\(host)", "http://\(host.uppercased()):80",
                               "https://\(host)", "https://\(host):443",
                               "https://duckduckgo.com", "https://html.duckduckgo.com"] {
                    let target = URL(string: origin + "/?q=PUBLIC-offline-fixture")!
                    let page = ActualSearchObservation(url: target)
                    page.observeFixture(target)
                    try check(page.checks.last?.state == .checking && !page.checks.contains { $0.state == .ready },
                              "recognized-origin-enters-observation-not-success")
                    try await Task.sleep(for: .milliseconds(25))
                    try check(!page.web!.callbacks.isEmpty, "actual-observer-inspects-recognized-document")
                    page.web!.callbacks.removeFirst()(["challenge": false, "results": 0], nil)
                    try check(!page.checks.contains { $0.state == .ready }, "http200-without-visible-results-not-success")
                    page.block("fixture cleanup")
                }
                let rejected: [(FixtureMode, String)] = [
                    (.nym, "http://\(host)"), (.nym, "https://\(host)"),
                    (.tor, "http://duckduckgo.com"), (.tor, "http://html.duckduckgo.com"),
                    (.tor, "http://example.invalid"), (.tor, "http://sub.\(host)"),
                    (.tor, "http://\(host).example.invalid"), (.tor, "http://\(host)."),
                    (.tor, "http://%64" + host.dropFirst()),
                    (.tor, "http://user@\(host)"), (.tor, "http://user:pass@\(host)"),
                    (.tor, "http://\(host):443"), (.tor, "http://\(host):8080"),
                    (.tor, "http://\(host):0"), (.tor, "https://\(host):80"),
                    (.tor, "ws://\(host)"), (.tor, "ftp://\(host)")]
                for (mode, origin) in rejected {
                    let target = URL(string: origin + "/?q=PUBLIC-offline-fixture")!
                    let page = ActualSearchObservation(url: target); page.mode = mode
                    page.observeFixture(target)
                    try check(page.checks.isEmpty && page.web!.callbacks.isEmpty && page.authorizations == 0,
                              "untrusted-mode-authority-port-or-scheme-not-observed")
                }
                let http = URL(string: "http://\(host)/?q=PUBLIC-offline-fixture")!
                for code: Int? in [nil, 204, 403, 429] {
                    let page = ActualSearchObservation(url: http)
                    page.siteResponseStatus = code
                    page.web!.automatic = ["challenge": false, "results": 2]
                    page.observeFixture(http)
                    try await Task.sleep(for: .milliseconds(25))
                    try check(page.checks.last?.state == (code == nil ? .notRun : .failed) && !page.blocked,
                              "http-response-gate-still-prevents-ready")
                    page.block("fixture cleanup")
                }
                let home = ActualSearchObservation(url: bare)
                home.web!.automatic = ["challenge": false, "results": 2]
                home.observeFixture(bare)
                try await Task.sleep(for: .milliseconds(25))
                try check(home.checks.last?.state == .notRun, "bare-home-with-links-is-not-a-search-result")
                home.block("fixture cleanup")

                let challenge = ActualSearchObservation(url: http)
                challenge.web!.automatic = ["challenge": true, "results": 2]
                challenge.observeFixture(http)
                try await Task.sleep(for: .milliseconds(25))
                try check(challenge.checks.last?.state == .blocked && !challenge.blocked,
                          "http-manual-challenge-is-not-search-or-route-success")
                challenge.block("fixture cleanup")

                let stale = ActualSearchObservation(url: http)
                stale.inspectFixture(http)
                let oldCallback = stale.web!.callbacks.removeFirst()
                stale.web!.url = URL(string: "http://\(host)/?q=PUBLIC-new-document")!
                oldCallback(["challenge": false, "results": 2], nil)
                try check(stale.checks.isEmpty, "http-old-document-cannot-publish-results")

                let lost = ActualSearchObservation(url: http)
                lost.inspectFixture(http)
                lost.allowed = false
                lost.web!.callbacks.removeFirst()(["challenge": false, "results": 2], nil)
                try check(lost.blocked && lost.checks.isEmpty, "http-dom-callback-still-requires-live-route")

                let postURL = URL(string: "http://\(host)/html/")!
                let post = ActualSearchObservation(url: bare)
                var request = URLRequest(url: postURL); request.httpMethod = "POST"
                let action = WKNavigationAction(request: request,
                    sourceFrame: .init(isMainFrame: true, request: URLRequest(url: bare)),
                    targetFrame: .init(isMainFrame: true, request: request), navigationType: .formSubmitted)
                var decision: WKNavigationActionPolicy?
                post.webView(post.web!, decidePolicyFor: action) { decision = $0 }
                try check(decision == .allow && post.searchRequestContext, "http-official-form-establishes-existing-search-context")
                post.web!.url = postURL; post.webView(post.web!, didStartProvisionalNavigation: WKNavigation())
                post.siteResponseStatus = 200
                post.inspectFixture(postURL)
                post.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
                try check(post.checks.last?.state == .ready,
                          "http-post-results-require-actual-existing-dom-callback-gates")
                print("SEARCH_ONION_HTTP_DELTA \(checks) checks PASS; production observation callbacks, PUBLIC input doubles; no real WK, service, route or network claim")
                return
            }
            if CommandLine.arguments.contains("--post-context-counterexample") {
                let post = ActualSearchObservation(url: URL(string: "https://html.duckduckgo.com/html/")!)
                post.searchRequestContext = true
                post.web!.automatic = ["challenge": false, "results": 1]
                post.observeFixture(post.web!.url!)
                try await Task.sleep(for: .milliseconds(50))
                try check(post.checks.last?.state == .notRun, "post-result-without-url-q-lost")
                let challenge = ActualSearchObservation(url: URL(string: "https://duckduckgo.com/anomaly/")!)
                challenge.web!.automatic = ["challenge": true, "results": 0]
                challenge.observeFixture(challenge.web!.url!)
                try await Task.sleep(for: .milliseconds(50))
                try check(challenge.checks.last?.state == .notRun, "challenge-without-url-q-lost")
                print("SEARCH_POST_CONTEXT_BUG_REPRODUCED \(checks) checks; actual old observation methods; no WK/network")
                return
            }
            if CommandLine.arguments.contains("--post-context-delta") {
                let home = URL(string: "https://duckduckgo.com/")!
                let html = URL(string: "https://html.duckduckgo.com/html/")!
                let anomaly = URL(string: "https://duckduckgo.com/anomaly/")!
                func action(_ target: URL, source: URL = URL(string: "https://duckduckgo.com/")!,
                            method: String = "POST", mainSource: Bool = true, mainTarget: Bool = true,
                            type: WKNavigationType = .formSubmitted) -> WKNavigationAction {
                    var request = URLRequest(url: target); request.httpMethod = method
                    return WKNavigationAction(request: request, sourceFrame: .init(isMainFrame: mainSource, request: URLRequest(url: source)),
                                              targetFrame: .init(isMainFrame: mainTarget, request: request), navigationType: type)
                }
                func allowed(_ page: ActualSearchObservation, _ action: WKNavigationAction) -> Bool {
                    var policy: WKNavigationActionPolicy?
                    page.webView(page.web!, decidePolicyFor: action) { policy = $0 }
                    return policy == .allow
                }
                let post = ActualSearchObservation(url: home)
                try check(allowed(post, action(html)) && post.searchRequestContext && post.searchNavigationPending, "normal-main-ddg-post-establishes-context")
                let firstNavigation = WKNavigation()
                post.web!.url = html; post.webView(post.web!, didStartProvisionalNavigation: firstNavigation)
                post.siteResponseStatus = 200
                post.inspectFixture(html)
                post.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
                try check(post.checks.last?.state == .ready, "no-q-post-visible-results-ready")
                let challenge = ActualSearchObservation(url: anomaly)
                challenge.siteResponseStatus = 403
                challenge.web!.automatic = ["challenge": true, "results": 0]
                challenge.observeFixture(anomaly)
                try await Task.sleep(for: .milliseconds(30))
                try check(challenge.checks.last?.state == .blocked && !challenge.blocked, "no-q-http403-manual-challenge-is-website-only")
                let withoutContext = ActualSearchObservation(url: html)
                withoutContext.inspectFixture(html)
                withoutContext.web!.callbacks.removeFirst()(["challenge": false, "results": 3], nil)
                try check(withoutContext.checks.isEmpty, "direct-html-no-query-no-context-not-ready")
                let homepage = ActualSearchObservation(url: home)
                homepage.web!.automatic = ["challenge": false, "results": 2]
                homepage.observeFixture(home)
                try await Task.sleep(for: .milliseconds(30))
                try check(homepage.checks.last?.state == .notRun, "home-lookalike-result-links-not-search")
                let unrelated = ActualSearchObservation(url: URL(string: "https://duckduckgo.com/about?q=fixture")!)
                unrelated.searchRequestContext = true
                unrelated.inspectFixture(unrelated.web!.url!)
                unrelated.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
                try check(unrelated.checks.isEmpty, "unrelated-ddg-document-not-results")
                for target in ["https://duckduckgo.com.evil.invalid/html/", "http://duckduckgo.com/html/", "https://user@duckduckgo.com/html/", "https://duckduckgo.com:8443/html/"] {
                    let rejected = ActualSearchObservation(url: URL(string: target)!)
                    rejected.observeFixture(rejected.web!.url!)
                    try check(rejected.checks.isEmpty && rejected.web!.callbacks.isEmpty, "untrusted-main-document-not-observed")
                }
                for request in [action(html, mainSource: false), action(html, mainTarget: false),
                                action(html, source: URL(string: "https://other.invalid/")!), action(anomaly)] {
                    let untrusted = ActualSearchObservation(url: home)
                    try check(allowed(untrusted, request) && !untrusted.searchRequestContext, "non-search-post-does-not-create-context")
                }
                let continuation = ActualSearchObservation(url: html)
                continuation.searchRequestContext = true
                try check(allowed(continuation, action(anomaly, source: html, method: "GET", type: .other)) && continuation.searchRequestContext, "challenge-navigation-retains-boolean-context")
                continuation.web!.url = anomaly
                try check(allowed(continuation, action(html, source: anomaly, method: "GET", type: .other)) && continuation.searchRequestContext, "manual-challenge-return-retains-context-without-post-replay")
                try check(allowed(continuation, action(home, source: html, method: "GET", type: .linkActivated)) && !continuation.searchRequestContext, "return-home-clears-result-context")
                let stale = ActualSearchObservation(url: html)
                stale.searchRequestContext = true; stale.inspectFixture(html)
                let oldCallback = stale.web!.callbacks.removeFirst()
                try check(allowed(stale, action(html, source: html)), "new-same-url-navigation-allowed")
                oldCallback(["challenge": false, "results": 1], nil)
                try check(stale.checks.isEmpty, "old-callback-rejected-before-new-provisional-start")
                stale.webView(stale.web!, didStartProvisionalNavigation: WKNavigation())
                stale.inspectFixture(html); let pending = stale.web!.callbacks.removeFirst()
                stale.webView(stale.web!, didStartProvisionalNavigation: WKNavigation())
                pending(["challenge": true, "results": 0], nil)
                try check(stale.checks.isEmpty, "old-no-q-challenge-callback-cannot-pollute-new-navigation")
                let errorPage = ActualSearchObservation(url: html)
                errorPage.searchRequestContext = true; errorPage.siteResponseStatus = 500
                errorPage.inspectFixture(html); errorPage.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
                try check(errorPage.checks.isEmpty, "http-error-visible-links-never-ready")
                print("SEARCH_POST_CONTEXT_DELTA \(checks) checks PASS; actual action/start/observation methods with PUBLIC doubles; WK/DDG/LeakSafe NOT_RUN")
                return
            }
            let old = ActualSearchObservation(url: url)
            old.inspectFixture(url)
            let callback = old.web!.callbacks.removeFirst()
            old.webView(old.web!, didStartProvisionalNavigation: navigation)
            callback(["challenge": false, "results": 1], nil)
            if legacy {
                try check(old.checks.last?.state == .ready, "same-url-old-document-callback-accepted")
                let revoked = ActualSearchObservation(url: url)
                revoked.inspectFixture(url); revoked.allowed = false
                revoked.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
                try check(revoked.checks.last?.state == .ready && revoked.authorizations == 0, "revoked-route-callback-accepted")
                let exhausted = ActualSearchObservation(url: url)
                exhausted.web!.automatic = ["challenge": false, "results": 0]
                exhausted.observeFixture(url)
                try await Task.sleep(for: .milliseconds(5400))
                try check(exhausted.checks.last?.state == .checking, "five-attempts-never-finalize")
                print("SEARCH_OBSERVATION_BUG_REPRODUCED \(checks) checks; actual old callbacks/loop; no WK/route/network")
                return
            }
            try check(old.checks.isEmpty, "same-url-old-document-callback-discarded")
            let onion = try BrowserSearchProvider.duckOnion.searchURL("PUBLIC-offline-fixture")
            let torOnion = ActualSearchObservation(url: onion)
            torOnion.inspectFixture(onion)
            try check(torOnion.web!.callbacks.count == 1, "tor-onion-result-document-inspected")
            torOnion.web!.callbacks.removeFirst()(["challenge": false, "results": 2], nil)
            try check(torOnion.checks.last?.state == .ready, "tor-onion-visible-results-observed")
            for (mode, target) in [(FixtureMode.nym, onion),
                    (.tor, URL(string: "https://\(BrowserSearchProvider.duckOnionHost).example.invalid/?q=fixture")!)] {
                let untrusted = ActualSearchObservation(url: target)
                untrusted.mode = mode
                untrusted.inspectFixture(target)
                try check(untrusted.web!.callbacks.isEmpty && untrusted.checks.isEmpty,
                          "nym-or-lookalike-onion-document-never-inspected")
            }
            let failedInspection = ActualSearchObservation(url: url)
            failedInspection.inspectFixture(url)
            failedInspection.web!.callbacks.removeFirst()(nil, FixtureFailure.revoked)
            try check(failedInspection.checks.isEmpty, "failed-JavaScript-evaluation-cannot-confirm-search")
            for code: Int? in [nil, 204, 205, 300, 302, 304, 403] {
                let page = ActualSearchObservation(url: url)
                page.siteResponseStatus = code
                page.web!.automatic = ["challenge": false, "results": 2]
                page.observeFixture(url)
                await Task.yield()
                let expected: PrivacyRouteReadiness.State = code == nil ? .notRun : .failed
                try check(page.checks.last?.state == expected && !page.blocked,
                          "unverified-http-\(code.map(String.init) ?? "absent")-cannot-publish-visible-links")
                if let code {
                    try check(page.checks.last?.reason.contains("HTTP \(code)") == true, "keep-site-response-\(code)")
                }
            }
            let acceptedChallenge = ActualSearchObservation(url: url)
            let refusalURL = URL(string: "https://duckduckgo.com/static-pages/home-error/418.html?is_tor=1")!
            var refusalPages: [ActualSearchObservation] = []
            for code in [200, 403, 418] {
                let page = ActualSearchObservation(url: refusalURL)
                page.searchRequestContext = true
                page.siteResponseStatus = code
                page.web!.automatic = ["challenge": false, "results": 2]
                page.observeFixture(refusalURL)
                try check(page.checks.last?.state == .failed && !page.blocked &&
                          page.status.stringValue.contains("DuckDuckGo") &&
                          page.status.stringValue.contains("HTTP \(code)"), "provider-refusal-preserves-http-\(code)")
                refusalPages.append(page)
            }
            let challengeOnRefusal = ActualSearchObservation(url: refusalURL)
            challengeOnRefusal.web!.automatic = ["challenge": true, "results": 0]
            challengeOnRefusal.observeFixture(refusalURL)
            await Task.yield()
            try check(challengeOnRefusal.checks.last?.state == .blocked && !challengeOnRefusal.blocked &&
                      !challengeOnRefusal.checkResultsButton.isHidden, "refusal-can-still-offer-manual-verification")
            for other in ["https://example.org/static-pages/home-error/418.html",
                          "https://community.duckduckgo.com/static-pages/home-error/418.html",
                          "https://duckduckgo.com/?q=/static-pages/home-error/418.html",
                          "https://duckduckgo.com/static-pages/home-error/418.html/other"] {
                let otherURL = URL(string: other)!
                let page = ActualSearchObservation(url: otherURL)
                page.observeFixture(otherURL)
                try check(page.checks.last?.state != .failed && !page.blocked, "ordinary-url-does-not-inherit-refusal")
            }
            acceptedChallenge.siteResponseStatus = 202
            acceptedChallenge.web!.automatic = ["challenge": true, "results": 2]
            acceptedChallenge.observeFixture(url)
            await Task.yield()
            try check(acceptedChallenge.checks.last?.state == .blocked && !acceptedChallenge.blocked,
                      "202-challenge-with-links-remains-manual")
            let revoked = ActualSearchObservation(url: url)
            revoked.inspectFixture(url); revoked.allowed = false
            revoked.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
            try check(revoked.checks.isEmpty && revoked.blocked && revoked.authorizations >= 2, "post-evaluate-live-route-required")
            let before = ActualSearchObservation(url: url); before.allowed = false
            before.inspectFixture(url)
            try check(before.web!.callbacks.isEmpty && before.blocked && before.checks.isEmpty, "pre-evaluate-live-route-required")
            let lastCheck = ActualSearchObservation(url: url); lastCheck.failAtAuthorization = 3
            lastCheck.inspectFixture(url)
            lastCheck.web!.callbacks.removeFirst()(["challenge": false, "results": 1], nil)
            try check(lastCheck.checks.isEmpty && lastCheck.blocked && lastCheck.authorizations == 3, "immediate-pre-publish-live-route-required")
            let changed = ActualSearchObservation(url: url)
            changed.inspectFixture(url); let oldURL = changed.web!.callbacks.removeFirst()
            changed.web!.url = URL(string: "https://duckduckgo.com/?q=PUBLIC-new")!
            oldURL(["challenge": false, "results": 2], nil)
            try check(changed.checks.isEmpty, "different-current-url-discarded")
            let closed = ActualSearchObservation(url: url)
            closed.inspectFixture(url); let closedCallback = closed.web!.callbacks.removeFirst()
            closed.blocked = true; closedCallback(["challenge": false, "results": 1], nil)
            try check(closed.checks.isEmpty, "closed-window-no-late-search-ready")
            let ready = ActualSearchObservation(url: url)
            ready.inspectFixture(url); ready.inspectFixture(url)
            let first = ready.web!.callbacks.removeFirst(), late = ready.web!.callbacks.removeFirst()
            first(["challenge": false, "results": 2], nil)
            late(["challenge": true, "results": 0], nil)
            try check(ready.checks.count == 1 && ready.checks[0].state == .ready, "one-terminal-observation-per-generation")
            let challenge = ActualSearchObservation(url: url)
            challenge.inspectFixture(url); challenge.web!.callbacks.removeFirst()(["challenge": true, "results": 0], nil)
            try check(challenge.checks.last?.state == .blocked && !challenge.blocked, "website-challenge-independent-of-route")
            try check(!challenge.checkResultsButton.isHidden, "manual-check-offered")
            challenge.web!.automatic = ["challenge": false, "results": 1]
            challenge.recheckFixture()
            await Task.yield()
            try check(challenge.checks.last?.state == .ready && challenge.checkResultsButton.isHidden &&
                      challenge.status.stringValue == "当前隐私窗口已显示搜索结果。", "manual-same-document-results")
            let navigating = ActualSearchObservation(url: url)
            navigating.inspectFixture(url)
            navigating.web!.callbacks.removeFirst()(["challenge": true, "results": 0], nil)
            navigating.webView(navigating.web!, didStartProvisionalNavigation: navigation)
            navigating.recheckFixture()
            try check(navigating.checkResultsButton.isHidden && navigating.web!.callbacks.isEmpty &&
                      navigating.checks.count == 1, "old-manual-check-withdrawn-on-navigation")
            let lost = ActualSearchObservation(url: url)
            lost.inspectFixture(url)
            lost.web!.callbacks.removeFirst()(["challenge": true, "results": 0], nil)
            lost.allowed = false
            lost.recheckFixture()
            try check(lost.blocked && lost.checks.last?.state == .blocked && lost.web!.callbacks.isEmpty,
                      "manual-check-requires-current-route")
            let home = ActualSearchObservation(url: URL(string: "https://duckduckgo.com/")!)
            home.observeFixture(home.web!.url!)
            try check(home.checks.last?.state == .notRun, "home-without-query-not-permanent-checking")
            let exhausted = ActualSearchObservation(url: url)
            exhausted.web!.automatic = ["challenge": false, "results": 0]
            exhausted.observeFixture(url)
            let pending = ActualSearchObservation(url: url)
            pending.observeFixture(url)
            try await Task.sleep(for: .milliseconds(5400))
            try check(refusalPages.allSatisfy { $0.checks.last?.state == .failed &&
                !$0.blocked && $0.status.stringValue.contains("DuckDuckGo") && $0.checkResultsButton.isHidden
            }, "refusal-survives-observation-timeout-without-results-or-retry")
            try check(exhausted.checks.last?.state == .failed && !exhausted.blocked, "bounded-no-visible-results-website-only")
            try check(pending.checks.last?.state == .failed && !pending.blocked, "unanswered-js-also-bounded")
            let latePending = pending.web!.callbacks
            for callback in latePending { callback(["challenge": false, "results": 4], nil) }
            try check(pending.checks.last?.state == .failed, "deadline-withdraws-late-completions")
            print("SEARCH_OBSERVATION_DELTA \(checks) checks PASS; actual callbacks/loop with PUBLIC doubles; installedDDG/LeakSafe/route/network NOT_RUN")
        } catch {
            FileHandle.standardError.write(Data("SEARCH_OBSERVATION_DELTA FAIL \(error)\n".utf8)); exit(1)
        }
    }
}
