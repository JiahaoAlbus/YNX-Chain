import AppKit
import WebKit

typealias TabRecord = BrowserSessionTab
@MainActor final class FixtureWindow { var isKeyWindow = true }
@MainActor final class FixtureSecurity { var stringValue = "" }
@MainActor final class FixtureAddress { func displayLocation(_ value: String, for id: UUID, replacingDraft: Bool) {} }
@MainActor final class FixtureSelections { func invalidate(tabID: UUID) {} }
@MainActor final class FixtureHome: NSView {
    var feedbackTitle = "", detail = "", loading = false
    func updateNavigationFeedback(title: String, detail: String, isLoading: Bool) {
        feedbackTitle = title; self.detail = detail; loading = isLoading
    }
    func clearNavigationFeedback() { feedbackTitle = ""; detail = ""; loading = false }
}

// UI/window shells only. The profile model, action policy, commit/finish,
// persistence, restoration and explicit address navigation are production code.
@MainActor final class ActualSessionController: NSObject {
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    var pageResponses: [UUID: (url: URL, status: Int)] = [:]
    var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func updateLoadingControl() {}

    let defaults: UserDefaults
    let isPrivateWindow: Bool
    let window = FixtureWindow(), security = FixtureSecurity(), address = FixtureAddress(), pageSelections = FixtureSelections()
    let homeView = FixtureHome(), libraryPanel = NSView()
    var displayedView: NSView?
    let providerDisplayName = "DuckDuckGo"
    var tabs: [TabRecord] = []
    var activeID: UUID?
    var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
    var webViews: [UUID: WKWebView] = [:]
    var pendingTargets: [UUID: URL] = [:], retryableGETTargets: [UUID: URL] = [:]
    var failedTargets: [UUID: String] = [:]
    var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
    var homeTabIDs = Set<UUID>()
    var homeOverlayTabIDs = Set<UUID>()
    var activeNavigationIDs: [UUID: ObjectIdentifier] = [:]
    var documentGenerations: [UUID: UInt64] = [:]
    var phishingOrigins = Set<String>()
    var closedWindow = false, showingLibrary = false
    var coordinator: ActualSessionController?
    var ownedWindows: [ActualSessionController] = []
    var sessionPersistence = BrowserSessionPersistenceSelection()
    var driver: SessionDriver!
    init(defaults: UserDefaults, privateMode: Bool = false) {
        self.defaults = defaults; isPrivateWindow = privateMode
        super.init(); driver = SessionDriver(controller: self)
    }
    func makeWebView(isPrivate: Bool) -> WKWebView {
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = driver
        return view
    }
    func index(for view: WKWebView) -> Int? {
        guard let id = webViews.first(where: { $0.value === view })?.key else { return nil }
        return tabs.firstIndex(where: { $0.id == id })
    }
    func beginOrdinarySessionActivity() { sessionPersistence.beginOrdinarySession() }
    func attachToPageHost(_ view: NSView) { displayedView = view }
    func selectSidebar(_ value: String) {}
    func refreshChrome() {}
    func revealActiveTab() {}
    func clearNextAddressSearch() {}
    func refreshLibrary() {}
    func updateHomeData() {}
    func markDownloadNavigation(_ view: WKWebView) { preconditionFailure("Unexpected download") }
    func keepsDisplayedDocument(_ tab: TabRecord, for url: URL) -> Bool { false }
    func confirmFormResubmission(to url: URL, in view: WKWebView) -> Bool { preconditionFailure("Unexpected replay") }
    func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) { preconditionFailure("Unexpected Wallet") }
    func showBoundary(title: String, message: String) { preconditionFailure("Unexpected blocklist") }
    func connectionDescription(for id: UUID, url: URL) -> String { "Fixture HTTP" }
    func retire() { for view in webViews.values { view.navigationDelegate = nil; view.stopLoading() }; webViews.removeAll() }
}

@MainActor final class SessionDriver: NSObject, WKNavigationDelegate {
    unowned let controller: ActualSessionController
    var finishes = 0, failures: [[String: Any]] = [], policies: [[String: Any]] = []
    init(controller: ActualSessionController) { self.controller = controller }
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        policies.append(["method": action.request.httpMethod ?? "unknown", "path": action.request.url?.path ?? "unknown"])
        controller.webView(view, decidePolicyFor: action, decisionHandler: decisionHandler)
    }
    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if let i = controller.index(for: view), let navigation {
            controller.activeNavigationIDs[controller.tabs[i].id] = ObjectIdentifier(navigation)
        }
    }
    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) { controller.webView(view, didCommit: navigation) }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        controller.webView(view, didFinish: navigation); finishes += 1
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    }
}

@main @MainActor enum SessionRestoreProbe {
    static func check(_ condition: Bool, _ label: String) throws {
        guard condition else { throw NSError(domain: "SessionRestore." + label, code: 1) }
    }
    static func wait(_ label: String, _ condition: () -> Bool) async throws {
        for _ in 0..<250 { if condition() { return }; try await Task.sleep(for: .milliseconds(20)) }
        throw NSError(domain: "SessionRestoreWait." + label, code: 1)
    }
    static func count(_ base: URL) async throws -> Int {
        let session = URLSession(configuration: .ephemeral); defer { session.invalidateAndCancel() }
        let (data, _) = try await session.data(from: base.appendingPathComponent("_stats"))
        return (try JSONSerialization.jsonObject(with: data) as! [String: Int])["count"]!
    }
    static func open(_ path: String, base: URL, controller: ActualSessionController) async throws {
        let url = base.appendingPathComponent(path), id = UUID()
        controller.tabs = [TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: controller.isPrivateWindow)]
        controller.homeTabIDs = [id]; controller.activeID = id
        let before = controller.driver.finishes; controller.navigateFixture(url)
        try await wait(path) { controller.driver.finishes > before }
    }
    static func submit(_ controller: ActualSessionController, failure: Bool = false) async throws {
        let finish = controller.driver.finishes, errors = controller.driver.failures.count
        _ = try await controller.webViews[controller.tabs[0].id]!.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("submit") { failure ? controller.driver.failures.count > errors : controller.driver.finishes > finish }
    }
    static func restoresWithGET(_ defaults: UserDefaults) throws -> Bool? {
        let rows = try JSONSerialization.jsonObject(with: defaults.data(forKey: "tabs")!) as! [[String: Any]]
        return rows.first?["allowsAutomaticRestore"] as? Bool
    }
    static func documentTitle(_ controller: ActualSessionController) async throws -> String {
        try await controller.webViews[controller.tabs[0].id]!.evaluateJavaScript("document.title") as! String
    }
    static func reopened(_ defaults: UserDefaults) -> ActualSessionController {
        let result = ActualSessionController(defaults: defaults)
        result.restoreFixture()
        return result
    }
    static func main() async throws {
        let base = URL(string: CommandLine.arguments[1])!
        try check(base.scheme == "http" && base.host == "127.0.0.1" && base.port != nil, "numeric-loopback-only")
        NSApplication.shared.setActivationPolicy(.prohibited)
        let baseline = CommandLine.arguments.contains("--counterexample")
        let suite = "com.ynx.browser.PUBLIC-session-replay." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!; defer { defaults.removePersistentDomain(forName: suite) }
        var result: [String: Any] = ["actualWebKit": true, "nonPersistentStore": true, "visibleGUI": false]
        let original = ActualSessionController(defaults: defaults)
        try await open("form", base: base, controller: original); try await submit(original)
        let posted = original.tabs[0], postData = defaults.data(forKey: "tabs")!
        let postTitle = try await documentTitle(original)
        try check(posted.url == base.appendingPathComponent("search").absoluteString && postTitle == "Owned POST result", "actual-post-result")
        let before = try await count(base); original.retire()
        let restored = reopened(defaults)
        if baseline {
            try await wait("baseline-get") { restored.driver.finishes == 1 }
            let after = try await count(base)
            let restoredTitle = try await documentTitle(restored)
            try check(after == before + 1 && restoredTitle == "Owned GET result", "post-restored-as-get")
            result["status"] = "BUG_REPRODUCED"; result["unexpectedGETCount"] = after - before
            result["originalDocumentTitle"] = postTitle; result["restoredDocumentTitle"] = restoredTitle
        } else {
            try await Task.sleep(for: .milliseconds(350))
            try check(restored.webViews.isEmpty && restored.tabs == [posted], "post-record-preserved-no-load")
            try check(restored.displayedView === restored.homeView && restored.homeView.feedbackTitle == "Saved page not restored" && !restored.homeView.loading, "native-restoration-explanation-visible")
            try check(restored.homeView.detail.contains("press Return in the address bar"), "explicit-address-instruction")
            let after = try await count(base); try check(after == before, "no-get-or-post-replay")
            try check(try restoresWithGET(defaults) == false, "post-explicitly-not-restorable")
            result["postRestoreRequests"] = after - before
            // Existing explicit address submission remains available; it is a deliberate GET.
            restored.navigateFixture(URL(string: posted.url)!)
            try await wait("explicit-address") { restored.driver.finishes == 1 }
            let explicitTitle = try await documentTitle(restored)
            try check(explicitTitle == "Owned GET result" && restoresWithGET(defaults) == true, "explicit-address-get")
            restored.retire()
            let getRestored = reopened(defaults)
            try await wait("get-session") { getRestored.driver.finishes == 1 }
            result["knownGETRestored"] = try await documentTitle(getRestored) == "Owned GET result"; getRestored.retire()

            // Legacy records retain all fields, but have no trustworthy method metadata.
            var legacy = try JSONSerialization.jsonObject(with: postData) as! [[String: Any]]
            legacy[0].removeValue(forKey: "allowsAutomaticRestore")
            defaults.set(try JSONSerialization.data(withJSONObject: legacy), forKey: "tabs")
            let legacyBefore = try await count(base), legacyRestored = reopened(defaults)
            try await Task.sleep(for: .milliseconds(250))
            try check(legacyRestored.webViews.isEmpty && legacyRestored.tabs[0].url == posted.url && legacyRestored.tabs[0].title == posted.title, "legacy-content-preserved")
            let legacyAfter = try await count(base); try check(legacyAfter == legacyBefore, "unknown-legacy-no-request")
            legacyRestored.navigateFixture(URL(string: posted.url)!)
            try await wait("legacy-explicit-address") { legacyRestored.driver.finishes == 1 }; legacyRestored.retire()
            result["legacyUnknownAutomaticRequests"] = legacyAfter - legacyBefore

            let redirect = ActualSessionController(defaults: defaults)
            try await open("form-redirect", base: base, controller: redirect); try await submit(redirect)
            try check(redirect.tabs[0].url == base.appendingPathComponent("get-final").absoluteString && restoresWithGET(defaults) == true, "post-303-final-get")
            result["redirectPolicies"] = redirect.driver.policies; redirect.retire()
            let redirectRestored = reopened(defaults)
            try await wait("redirect-get-restore") { redirectRestored.driver.finishes == 1 }; redirectRestored.retire()

            let failed = ActualSessionController(defaults: defaults)
            try await open("form-fail", base: base, controller: failed); try await submit(failed, failure: true)
            failed.persistFixture()
            try check(failed.tabs[0].url == base.appendingPathComponent("form-fail").absoluteString && restoresWithGET(defaults) == true, "failed-post-preserves-previous-get")
            result["failedPOSTErrors"] = failed.driver.failures; failed.retire()
            let previous = reopened(defaults)
            try await wait("previous-get-restore") { previous.driver.finishes == 1 }; previous.retire()

            defaults.removeObject(forKey: "tabs")
            let privatePage = ActualSessionController(defaults: defaults, privateMode: true)
            try await open("form", base: base, controller: privatePage); try await submit(privatePage)
            try check(defaults.data(forKey: "tabs") == nil, "private-no-session"); privatePage.retire()
            // The profile contains document metadata and a boolean, never request payloads.
            let profile = String(decoding: postData, as: UTF8.self)
            try check(!profile.contains("q=owned") && !profile.contains("httpBody") && !profile.contains("httpMethod"), "no-payload-persisted")
            result["status"] = "PASS"; result["privateSessionSaved"] = false
            result["payloadPersisted"] = false; result["explicitAddressAvailable"] = true
        }
        restored.retire()
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
        print("RESULT " + String(decoding: data, as: UTF8.self))
    }
}
