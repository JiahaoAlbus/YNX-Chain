import AppKit
import WebKit

// Only the human dialog response and unrelated window/UI are fixtures. The
// extracted reload, action policy, confirmation fence and failure handler run.
@MainActor final class NSAlert {
    static var answer: NSApplication.ModalResponse = .alertFirstButtonReturn
    static var count = 0
    static var onRun: (() -> Void)?
    var messageText = ""
    var informativeText = ""
    func addButton(withTitle: String) {}
    func runModal() -> NSApplication.ModalResponse { Self.count += 1; Self.onRun?(); return Self.answer }
}
@MainActor final class FixtureWindow { var isKeyWindow = true; var attachedSheet: AnyObject? }
@MainActor final class FixtureSecurity { var stringValue = "" }
@MainActor final class FixtureHome { func focusSearch() {} }
@MainActor final class FixtureSelections { func invalidate(tabID: UUID) {} }

@MainActor final class ActualReloadController: NSObject {
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func updateLoadingControl() {}

    let pageFinder = BrowserPageFinder()
    struct Tab { let id = UUID(); var url = "" }
    let window = FixtureWindow(), security = FixtureSecurity(), homeView = FixtureHome(), pageSelections = FixtureSelections()
    var tabs = [Tab()]
    var activeID: UUID?
    var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
    var webViews: [UUID: WKWebView] = [:]
    var pendingTargets: [UUID: URL] = [:]
    var retryableGETTargets: [UUID: URL] = [:]
    var failedTargets: [UUID: String] = [:]
    var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
    var homeTabIDs = Set<UUID>()
    var homeOverlayTabIDs = Set<UUID>()
    var activeNavigationIDs: [UUID: ObjectIdentifier] = [:]
    var downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
    var documentGenerations: [UUID: UInt64] = [:]
    var phishingOrigins = Set<String>()
    var closedWindow = false, terminatingApp = false, showingLibrary = false
    func refreshLibrary() { preconditionFailure("The form replay probe is displaying a web page") }
    func index(for view: WKWebView) -> Int? {
        guard let id = webViews.first(where: { $0.value === view })?.key else { return nil }
        return tabs.firstIndex(where: { $0.id == id })
    }
    func activeWebView() -> WKWebView? { activeID.flatMap { webViews[$0] } }
    func navigateTab(_ url: URL) { activeWebView()?.load(URLRequest(url: url)) }
    func beginOrdinarySessionActivity() {}
    func renderActivePage() {}
    func refreshChrome() {}
    func markDownloadNavigation(_ view: WKWebView) {}
    func keepsDisplayedDocument(_ tab: Tab, for url: URL) -> Bool { false }
    func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) { preconditionFailure("Unexpected Wallet fixture") }
    func showBoundary(title: String, message: String) { preconditionFailure("Unexpected blocked origin") }
}

@MainActor final class ReloadDriver: NSObject, WKNavigationDelegate {
    let controller = ActualReloadController()
    let view: WKWebView
    let base: URL
    var finishes = 0
    var failures: [[String: Any]] = []
    var policies: [[String: Any]] = []
    init(base: URL) {
        self.base = base
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init(); view.navigationDelegate = self
        let id = controller.tabs[0].id
        controller.activeID = id; controller.webViews[id] = view; controller.documentGenerations[id] = 0
    }
    func wait(_ label: String, until condition: () -> Bool) async throws {
        for _ in 0..<250 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "ReloadWait." + label, code: finishes)
    }
    func open(_ path: String) async throws {
        let expected = finishes + 1
        view.load(URLRequest(url: base.appendingPathComponent(path)))
        try await wait(path, until: { self.finishes >= expected })
    }
    func submit() async throws {
        let expected = finishes + 1
        _ = try await view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("POST", until: { self.finishes >= expected })
    }
    func countRequests() async throws -> Int {
        // Fixture control-plane counter, separate from actual WK navigation.
        let session = URLSession(configuration: .ephemeral); defer { session.invalidateAndCancel() }
        let (data, _) = try await session.data(from: base.appendingPathComponent("_stats"))
        return (try JSONSerialization.jsonObject(with: data) as! [String: Int])["count"]!
    }
    func allowFixtureGETRecovery() async throws {
        let session = URLSession(configuration: .ephemeral); defer { session.invalidateAndCancel() }
        _ = try await session.data(from: base.appendingPathComponent("_allow-get-retry"))
    }
    func document() async throws -> [String: Any] {
        try await view.evaluateJavaScript("({title:document.title, result:document.querySelector('#result')?.textContent || '',url:location.href})") as! [String: Any]
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        controller.webView(webView, decidePolicyFor: action) { choice in
            self.policies.append(["method": action.request.httpMethod ?? "missing", "path": action.request.url?.path ?? "missing",
                                  "kind": action.navigationType.rawValue, "decision": choice == .allow ? "allow" : "cancel"])
            decisionHandler(choice)
        }
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        let id = controller.tabs[0].id
        if let navigation { controller.activeNavigationIDs[id] = ObjectIdentifier(navigation) }
        controller.documentGenerations[id, default: 0] += 1
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let id = controller.tabs[0].id
        controller.pendingTargets.removeValue(forKey: id); controller.failedTargets.removeValue(forKey: id)
        controller.tabs[0].url = webView.url?.absoluteString ?? ""
        finishes += 1
    }
    private func failed(_ error: Error, navigation: WKNavigation?, stage: String) {
        let value = error as NSError
        failures.append(["domain": value.domain, "code": value.code, "callback": stage])
        controller.reportFailureFixture(error, from: view, navigation: navigation)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error, navigation: navigation, stage: "didFailProvisional")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error, navigation: navigation, stage: "didFail")
    }
}

@main @MainActor enum ReloadPostProbe {
    static func main() async throws {
        guard let base = URL(string: CommandLine.arguments[1]), base.host == "127.0.0.1", base.scheme == "http", base.port != nil else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let driver = ReloadDriver(base: base), controller = driver.controller
        let baseline = CommandLine.arguments.contains("--counterexample")
        var result: [String: Any] = ["actualWebKit": true, "humanDecisionOnlySimulated": true, "installedApp": "NOT_RUN"]
        try await driver.open("form"); try await driver.submit()
        if baseline {
            let finished = driver.finishes + 1
            controller.performReloadFixture()
            try await driver.wait("baseline-reload", until: { driver.finishes >= finished })
            result["status"] = "BUG_REPRODUCED"
            result["lastPolicy"] = driver.policies.last
            result["policies"] = driver.policies
        } else {
            let previous = try await driver.document(), before = try await driver.countRequests()
            let policies = driver.policies.count, finishes = driver.finishes, errorStart = driver.failures.count
            NSAlert.answer = .alertFirstButtonReturn
            controller.performReloadFixture()
            try await driver.wait("cancel-policy", until: { driver.policies.count > policies })
            try await Task.sleep(for: .milliseconds(250))
            let after = try await driver.document(), count = try await driver.countRequests()
            let cancelErrors = Array(driver.failures.dropFirst(errorStart))
            result["cancelErrors"] = cancelErrors
            result["cancelPreviousDocument"] = previous
            result["cancelCurrentDocument"] = after
            result["cancelNativeFailureStateCount"] = controller.failedTargets.count
            // Emit the raw cancellation readback even when the native error-state assertion fails.
            print("CANCEL_READBACK " + String(decoding: try JSONSerialization.data(withJSONObject: ["errors":cancelErrors,"previous":previous,"current":after,"httpBefore":before,"httpAfter":count,"nativeFailureCount":controller.failedTargets.count]), as: UTF8.self))
            fflush(nil)
            guard count == before, driver.finishes == finishes, NSAlert.count == 1,
                  after["result"] as? String == previous["result"] as? String,
                  after["url"] as? String == previous["url"] as? String, controller.failedTargets.isEmpty else {
                throw NSError(domain: "CancelReloadChangedDocumentOrNativeState", code: controller.failedTargets.count)
            }
            NSAlert.answer = .alertSecondButtonReturn
            controller.performReloadFixture()
            try await driver.wait("confirmed-POST", until: { driver.finishes >= finishes + 1 })
            guard try await driver.countRequests() == before + 1, NSAlert.count == 2 else { throw CocoaError(.fileReadCorruptFile) }
            result["confirmedPOST"] = true
            let stable = try await driver.countRequests(), policyCount = driver.policies.count
            NSAlert.onRun = { controller.documentGenerations[controller.tabs[0].id, default: 0] += 1 }
            controller.performReloadFixture()
            try await driver.wait("stale-confirm", until: { driver.policies.count > policyCount })
            NSAlert.onRun = nil
            try await Task.sleep(for: .milliseconds(150))
            guard try await driver.countRequests() == stable else { throw NSError(domain: "StaleConfirmationReplayed", code: 1) }
            result["staleConfirmationRejected"] = true
            try await driver.open("get")
            let getFinish = driver.finishes + 1, alertCount = NSAlert.count
            controller.performReloadFixture()
            try await driver.wait("GET-reload", until: { driver.finishes >= getFinish })
            guard NSAlert.count == alertCount else { throw NSError(domain: "GETAskedForReplay", code: 1) }
            try await driver.open("form-fail")
            let failureCount = driver.failures.count
            _ = try await driver.view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
            try await driver.wait("failed-POST", until: { driver.failures.count > failureCount })
            let failedPostRequests = try await driver.countRequests()
            controller.performReloadFixture()
            try await Task.sleep(for: .milliseconds(200))
            guard try await driver.countRequests() == failedPostRequests,
                  controller.security.stringValue.contains("cannot be retried") else { throw NSError(domain: "FailedPOSTInventedGET", code: 1) }
            result["failedPOSTRetryNoRequest"] = true
            let getFailureCount = driver.failures.count
            driver.view.load(URLRequest(url: base.appendingPathComponent("get-fail")))
            try await driver.wait("failed-GET", until: { driver.failures.count > getFailureCount })
            try await driver.allowFixtureGETRecovery()
            let retryFinish = driver.finishes + 1
            controller.performReloadFixture()
            try await driver.wait("GET-retry", until: { driver.finishes >= retryFinish })
            result["failedGETRetryWorks"] = true
            result["status"] = "PASS"
            result["policies"] = driver.policies
            result["allActualNavigationErrors"] = driver.failures
            result["humanDialogCount"] = NSAlert.count
        }
        driver.view.stopLoading(); driver.view.navigationDelegate = nil
        print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
    }
}
