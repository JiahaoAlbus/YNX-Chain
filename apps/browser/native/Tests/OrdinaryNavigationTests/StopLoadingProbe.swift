import AppKit
import WebKit

struct BrowserDownloadContext {
  let source: String
  let isPrivate: Bool
  var destinationFilename: String? = nil
}

@MainActor final class DownloadSink: NSObject, WKDownloadDelegate {
  var destination: URL?
  var downloads: [WKDownload] = []
  var finishes = 0
  var failures: [String] = []
  func accept(_ download: WKDownload) {
    downloads.append(download)
    download.delegate = self
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void
  ) {
    completionHandler(destination)
  }
  func downloadDidFinish(_ download: WKDownload) { finishes += 1 }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    failures.append((error as NSError).domain)
  }
}

typealias TabRecord = BrowserSessionTab
@MainActor final class FixtureWindow: NSWindow {
    var keyGate = true
    override var isKeyWindow: Bool { keyGate }
    override var isVisible: Bool { true }
}
@MainActor final class FixtureSecurity { var stringValue = "" }
@MainActor final class FixtureAddress {
  func displayLocation(_ value: String, for id: UUID, replacingDraft: Bool) {}
}
@MainActor final class FixtureSelections { func invalidate(tabID: UUID) {} }
@MainActor final class FixtureHome: NSView {
  var feedbackTitle = "", detail = "", loading = false
  let search = BrowserChromeSearchField(onSubmit: { _ in })
  var searchFocusRequests = 0
  func focusSearch() {
    searchFocusRequests += 1
    search.focusInput()
  }
  func updateNavigationFeedback(title: String, detail: String, isLoading: Bool) {
    feedbackTitle = title
    self.detail = detail
    loading = isLoading
  }
  func clearNavigationFeedback() {
    feedbackTitle = ""
    detail = ""
    loading = false
  }
}

// UI/window and destination-choice shells only. The Back, render, failure,
// navigation, profile persistence and download-conversion methods are production code.
@MainActor final class ActualStopController: NSObject, NSMenuItemValidation {
    var closedTabs = BrowserClosedTabs()
    var homeViews: [UUID: FixtureHome] = [:]
    @objc func findInPage() {}
    @objc func findNext() {}
    @objc func findPrevious() {}
    @objc func selectNextTab() {}
    @objc func selectPreviousTab() {}
    @objc func selectNumberedTab(_ sender: NSMenuItem) {}
    func findablePage() -> WKWebView? { nil }
    func revealActiveTab() {}
    let pageFinder = BrowserPageFinder()
  let defaults: UserDefaults
  let isPrivateWindow: Bool
  let window = FixtureWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 500), styleMask: .borderless, backing: .buffered, defer: false), security = FixtureSecurity(), address = BrowserAddressField(),
    pageSelections = FixtureSelections()
  let homeView = FixtureHome(), libraryPanel = NSView()
  var displayedView: NSView?
  let providerDisplayName = "DuckDuckGo"
  var tabs: [TabRecord] = []
  var activeID: UUID?
  var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
  var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
  var webViews: [UUID: WKWebView] = [:]
  var pendingTargets: [UUID: URL] = [:], retryableGETTargets: [UUID: URL] = [:]
  var failedTargets: [UUID: String] = [:]
  var homeTabIDs = Set<UUID>()
  var activeNavigationIDs: [UUID: ObjectIdentifier] = [:]
  var documentGenerations: [UUID: UInt64] = [:]
  var documentURLObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
  var documentTitleObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
  var observedDocumentURLs: [UUID: String] = [:]
  var phishingOrigins = Set<String>()
  var terminatingApp = false
  var closedWindow = false, showingLibrary = false
  let pageHost = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 450))
  var reloadButton: NSButton? = NSButton()
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
  var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
  var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
  var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
  var coordinator: ActualStopController?
  var ownedWindows: [ActualStopController] = []
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var driver: StopDriver!
  var backButton: NSButton? = NSButton()
  var forwardButton: NSButton? = NSButton()
  var homeOverlayTabIDs = Set<UUID>()
  var downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
  var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
  var pageResponses: [UUID: (url: URL, status: Int)] = [:]
  let downloadSink = DownloadSink()
  func activeWebView() -> WKWebView? { activeID.flatMap { webViews[$0] } }
  init(defaults: UserDefaults, privateMode: Bool = false) {
    self.defaults = defaults
    isPrivateWindow = privateMode
    super.init()
    driver = StopDriver(controller: self)
    window.isReleasedWhenClosed = false
    window.contentView!.addSubview(pageHost)
    address.frame = NSRect(x: 0, y: 455, width: 700, height: 30)
    window.contentView!.addSubview(address)
    configureStopButtonFixture()
  }
  func makeWebView(isPrivate: Bool) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.navigationDelegate = driver
    observeFixtureDocument(view)
    return view
  }
  func index(for view: WKWebView) -> Int? {
    guard let id = webViews.first(where: { $0.value === view })?.key else { return nil }
    return tabs.firstIndex(where: { $0.id == id })
  }
  func beginOrdinarySessionActivity() { sessionPersistence.beginOrdinarySession() }

  func selectSidebar(_ value: String) {}
  func refreshLibrary() {}
  func updateHomeData() {}
  var nextAddressSearch: BrowserSearchProvider?
  func refreshSearchPresentation() {} // These navigation fixtures have no engine menu.
  func registerDownload(_ download: WKDownload, context: BrowserDownloadContext) {
    downloadSink.accept(download)
  }
  func confirmFormResubmission(to url: URL, in view: WKWebView) -> Bool {
    preconditionFailure("Unexpected replay")
  }
  func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) {
    preconditionFailure("Unexpected Wallet")
  }
  func showBoundary(title: String, message: String) { preconditionFailure("Unexpected blocklist") }
  func retire() {
    for view in webViews.values {
      view.navigationDelegate = nil
      view.stopLoading()
    }
    webViews.removeAll()
  }
}

@MainActor final class StopDriver: NSObject, WKNavigationDelegate {
  unowned let controller: ActualStopController
  var starts: [WKNavigation] = []
  var responses: [[String: Any]] = []
  var events: [[String: Any]] = []
  var redirects: [WKNavigation] = []
  func observe(_ kind: String, view: WKWebView, navigation: WKNavigation? = nil) {
    let id = controller.tabs[controller.index(for: view)!].id
    events.append(["event": kind,
                   "navigation": navigation.map { String(describing: ObjectIdentifier($0)) } ?? "none",
                   "activeNavigation": controller.activeNavigationIDs[id].map(String.init(describing:)) ?? "none",
                   "stateNavigation": controller.navigationStates[id].map { String(describing: ObjectIdentifier($0.navigation)) } ?? "none"])
  }
  var commits = 0
  var finishes = 0, failures: [[String: Any]] = [], policies: [[String: Any]] = []
  init(controller: ActualStopController) { self.controller = controller }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    policies.append([
      "method": action.request.httpMethod ?? "unknown",
      "path": action.request.url?.path ?? "unknown",
    ])
    observe("action-before", view: view)
    let id = controller.tabs[controller.index(for: view)!].id
    let before = controller.navigationStates[id] != nil
    controller.webView(view, decidePolicyFor: action, decisionHandler: decisionHandler)
    policies[policies.count - 1]["stateBefore"] = before
    policies[policies.count - 1]["stateAfter"] = controller.navigationStates[id] != nil
    observe("action-after", view: view)
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    observe("start", view: view, navigation: navigation)
    if let navigation { starts.append(navigation) }
    controller.webView(view, didStartProvisionalNavigation: navigation)
  }
  func webView(_ view: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
    if let navigation { redirects.append(navigation) }
    observe("server-redirect-before", view: view, navigation: navigation)
    controller.redirectFixture(view, navigation: navigation)
    observe("server-redirect-after", view: view, navigation: navigation)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
    responses.append(["path": response.response.url?.path ?? "unknown",
                      "status": (response.response as? HTTPURLResponse)?.statusCode ?? 0,
                      "hasNavigationState": controller.index(for: view).map { controller.navigationStates[controller.tabs[$0].id] != nil } ?? false])
    controller.webView(view, decidePolicyFor: response, decisionHandler: decisionHandler)
  }
  func webView(
    _ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    controller.webView(view, navigationResponse: navigationResponse, didBecome: download)
  }
  func webView(
    _ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    controller.webView(view, navigationAction: navigationAction, didBecome: download)
  }
  func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
    commits += 1
    controller.webView(view, didCommit: navigation)
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    controller.webView(view, didFinish: navigation)
    finishes += 1
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    controller.webView(view, didFailProvisionalNavigation: navigation, withError: error)
  }
  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    controller.webView(view, didFail: navigation, withError: error)
  }
}


@main @MainActor enum StopLoadingProbe {
    static func check(_ value: Bool, _ label: String) throws {
        FileHandle.standardError.write(Data(("CHECK " + label + "\n").utf8))
        guard value else { throw NSError(domain: "StopLoading." + label, code: 1) }
    }
    static func wait(_ label: String, _ condition: () -> Bool) async throws {
        FileHandle.standardError.write(Data(("WAIT " + label + "\n").utf8))
        for _ in 0..<300 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "StopLoadingWait." + label, code: 1)
    }
    static func script(_ source: String, in view: WKWebView) async throws -> Any? {
        var completed = false
        var value: Any?
        var failure: Error?
        view.evaluateJavaScript(source) { result, error in
            value = result
            failure = error
            completed = true
        }
        try await wait("javascript-callback") { completed }
        if let failure { throw failure }
        return value
    }
    static func main() {
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                exit(0)
            } catch {
                FileHandle.standardError.write(Data(("FAIL " + String(describing: error) + "\n").utf8))
                exit(1)
            }
        }
        application.run()
    }
    static func redirectContinuity(base: URL) async throws -> [[String: Any]] {
        var rows: [[String: Any]] = []
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        for status in [302, 307] {
            for action in ["stop", "back"] {
                let suite = "com.ynx.browser.redirect-stop." + UUID().uuidString
                let defaults = UserDefaults(suiteName: suite)!
                defer { defaults.removePersistentDomain(forName: suite) }
                let c = ActualStopController(defaults: defaults)
                defer { c.retire() }
                let id = UUID()
                c.tabs = [.init(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)]
                c.activeID = id
                c.homeTabIDs.insert(id)
                let suffix = "\(status)-\(action)"
                let previous = base.appendingPathComponent("redirect-previous-" + suffix)
                let original = base.appendingPathComponent("redirect-form-" + suffix)
                c.navigateFixture(previous)
                let view = c.webViews[id]!
                try await wait("redirect-previous") { c.driver.finishes == 1 && !view.isLoading }
                c.navigateFixture(original)
                try await wait("redirect-form") { c.driver.finishes == 2 && !view.isLoading }
                let marker = UUID().uuidString
                _ = try await view.callAsyncJavaScript(
                    "globalThis.documentMarker = marker; document.getElementById('draft').value = 'redirect-draft';",
                    arguments: ["marker": marker], in: nil, contentWorld: .page)
                c.navigateFixture(base.appendingPathComponent("redirect-start-" + suffix))
                var seen = URLComponents(url: base.appendingPathComponent("_redirect_seen"), resolvingAgainstBaseURL: false)!
                seen.queryItems = [.init(name: "path", value: "/redirect-wait-" + suffix)]
                var received = false
                for _ in 0..<100 {
                    let (data, _) = try await session.data(from: seen.url!)
                    if String(decoding: data, as: UTF8.self) == "1" { received = true; break }
                    try await Task.sleep(for: .milliseconds(20))
                }
                try check(received && view.isLoading, "redirect-target-get-received")
                try await wait("actual-redirect-callback") { !c.driver.redirects.isEmpty }
                let redirected = c.driver.redirects.last!
                c.window.makeFirstResponder(c.address)
                c.address.selectText(nil)
                let editor = c.address.currentEditor() as! NSTextView
                editor.insertText("unsent-redirect-address", replacementRange: editor.selectedRange())
                if action == "stop" { c.clickReloadStopFixture() }
                else { c.dispatchFixture("back") }
                try await Task.sleep(for: .milliseconds(150))
                let retainedMarker = try await script("globalThis.documentMarker", in: view) as? String
                let retainedInput = try await script("document.getElementById('draft')?.value", in: view) as? String
                let returned = !view.isLoading && view.backForwardList.currentItem?.url == original
                    && retainedMarker == marker && retainedInput == "redirect-draft"
                var checks = ["targetGETObserved": received,
                              "stoppedWithoutSkippingSource": returned,
                              "sourceHosted": c.pageHost.subviews.first === view,
                              "sourceAddressRetained": c.tabs[0].url == original.absoluteString,
                              "addressDraftRetained": c.address.currentEditor()?.string == "unsent-redirect-address"]
                checks["sourceDOMMarkerRetained"] = retainedMarker == marker
                checks["sourceInputRetained"] = retainedInput == "redirect-draft"
                if returned {
                    c.redirectFixture(view, navigation: redirected)
                    checks["lateRedirectAfterStopIgnored"] = c.navigationStates[id]?.stopped == true
                        && c.pendingTargets[id] == nil
                    c.dispatchFixture("back")
                    try await wait("redirect-real-history-back") {
                        !view.isLoading && view.backForwardList.currentItem?.url == previous
                    }
                    checks["subsequentBackUsesRealHistory"] = c.tabs[0].url == previous.absoluteString
                    let replacement = base.appendingPathComponent("redirect-replacement-" + suffix)
                    c.navigateFixture(replacement)
                    let currentIdentity = c.activeNavigationIDs[id]
                    let hadState = c.navigationStates[id] != nil
                    c.redirectFixture(view, navigation: redirected)
                    checks["lateRedirectAfterNewNavigationIgnored"] = c.activeNavigationIDs[id] == currentIdentity
                        && currentIdentity != ObjectIdentifier(redirected)
                        && (c.navigationStates[id] != nil) == hadState && c.pendingTargets[id] == replacement
                    try await wait("replacement-document") {
                        !view.isLoading && c.tabs[0].url == replacement.absoluteString
                    }
                    c.closeFixture(id)
                    let selected = c.activeID
                    c.redirectFixture(view, navigation: redirected)
                    checks["lateRedirectAfterCloseIgnored"] = c.activeID == selected
                        && c.webViews[id] == nil && c.navigationStates[id] == nil
                } else {
                    checks["subsequentBackUsesRealHistory"] = false
                    checks["lateRedirectAfterStopIgnored"] = false
                    checks["lateRedirectAfterNewNavigationIgnored"] = false
                    checks["lateRedirectAfterCloseIgnored"] = false
                }
                rows.append(["redirectStatus": status, "action": action, "checks": checks,
                             "events": c.driver.events, "actions": c.driver.policies])
            }
        }
        return rows
    }
    static func responseContinuity(base: URL, files: URL) async throws -> [[String: Any]] {
        var rows: [[String: Any]] = []
        for status in [403, 429] {
            for action in ["stop", "back"] {
                let suite = "com.ynx.browser.response-return." + UUID().uuidString
                let defaults = UserDefaults(suiteName: suite)!
                defer { defaults.removePersistentDomain(forName: suite) }
                let c = ActualStopController(defaults: defaults)
                defer { c.retire() }
                let id = UUID()
                c.tabs = [.init(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)]
                c.activeID = id
                c.homeTabIDs.insert(id)
                let path = "http-error-\(status)-\(action)"
                let original = base.appendingPathComponent(path)
                let initial = action == "back"
                    ? base.appendingPathComponent("http-redirect-\(status)-\(action)") : original
                c.navigateFixture(initial)
                let view = c.webViews[id]!
                try await wait("error-document") { c.driver.finishes == 1 && !view.isLoading }
                let marker = UUID().uuidString
                _ = try await view.callAsyncJavaScript(
                    "globalThis.documentMarker = marker; document.getElementById('draft').value = 'retained';",
                    arguments: ["marker": marker], in: nil, contentWorld: .page)
                let before = c.responseDescriptionFixture(for: id, url: original)
                c.navigateFixture(base.appendingPathComponent("http-slow-\(status)-\(action)"))
                try await wait("error-next-provisional") {
                    view.isLoading && c.navigationStates[id]?.committed == false
                }
                let during = c.responseDescriptionFixture(for: id, url: original)
                if action == "stop" { c.clickReloadStopFixture() }
                else { c.dispatchFixture("back") }
                try await wait("error-next-stopped") { !view.isLoading }
                let after = c.responseDescriptionFixture(for: id, url: original)
                let stopFeedback = c.security.stringValue
                let retainedMarker = try await script("globalThis.documentMarker", in: view) as? String
                let retainedInput = try await script("document.getElementById('draft').value", in: view) as? String
                c.downloadSink.destination = files.appendingPathComponent(path + ".txt")
                c.navigateFixture(base.appendingPathComponent("http-file"))
                try await wait("error-download-finished") { c.downloadSink.finishes == 1 }
                let afterDownload = c.responseDescriptionFixture(for: id, url: original)
                let afterDownloadMarker = try await script("globalThis.documentMarker", in: view) as? String
                let downloadKeptSource = c.tabs[0].url == original.absoluteString && afterDownloadMarker == marker
                c.navigateFixture(original)
                try await wait("new-success-document") { c.driver.finishes == 2 && !view.isLoading }
                let successful = c.responseDescriptionFixture(for: id, url: original)
                let freshMarker = try await script("typeof globalThis.documentMarker", in: view) as? String
                let checks = [
                    "originalHTTPStatus": before.contains("HTTP \(status)") && c.driver.responses.first?["status"] as? Int == status,
                    "stopFeedbackKeepsHTTPStatus": stopFeedback.contains("Loading stopped.") && stopFeedback.contains("HTTP \(status)"),
                    "provisionalKeepsHTTPStatus": during.contains("HTTP \(status)"),
                    "stopOrBackKeepsHTTPStatus": after.contains("HTTP \(status)"),
                    "sourceDOMAndInputKept": retainedMarker == marker && retainedInput == "retained",
                    "downloadKeepsSourceAndHTTPStatus": downloadKeptSource && afterDownload.contains("HTTP \(status)"),
                    "successAtSameURLClearsOldHTTPStatus": !successful.contains("HTTP \(status)") && freshMarker == "undefined",
                ]
                rows.append(["statusCode": status, "action": action, "checks": checks,
                             "before": before, "during": during, "after": after,
                             "stopFeedback": stopFeedback, "responses": c.driver.responses, "actions": c.driver.policies,
                             "afterDownload": afterDownload, "successful": successful])
            }
        }
        return rows
    }
    static func earlyCancellation(base: URL) async throws {
        let suite = "com.ynx.browser.early-stop." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let c = ActualStopController(defaults: defaults)
        defer { c.retire() }
        let id = UUID()
        c.tabs = [.init(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)]
        c.activeID = id
        c.homeTabIDs.insert(id)
        var source = base.appendingPathComponent("early-source")
        c.navigateFixture(source)
        let view = c.webViews[id]!
        try await wait("early-source") { c.driver.finishes == 1 && !view.isLoading }
        let release = URLSession(configuration: .ephemeral)
        defer { release.invalidateAndCancel() }
        for action in ["stop", "back"] {
            _ = try await script("document.getElementById('draft').value = 'retained-early'", in: view)
            c.navigateFixture(base.appendingPathComponent("early-pending-" + action))
            // Stay on the same main-actor turn, before WebKit can deliver didStart.
            guard let old = c.pendingStarts[id]?.navigation else { throw NSError(domain: "MissingEarlyTarget", code: 1) }
            try check(c.navigationStates[id] == nil && view.isLoading, "early-window-" + action)
            if action == "stop" { c.clickReloadStopFixture() } else { c.dispatchFixture("back") }
            try check(c.stoppedNavigations[id]?.contains(old) == true, "early-stop-bound-to-load-" + action)
            try check(c.pendingTargets[id] == nil && c.failedTargets[id] == nil, "early-cleared-target-" + action)
            try check(c.tabs[0].url == source.absoluteString, "early-source-url-" + action)
            try check(c.address.stringValue == source.absoluteString, "early-source-address-" + action)
            try check(c.pageHost.subviews.first === view, "early-return-kept-source-" + action)
            try check(c.reloadButton?.toolTip == "Reload", "early-release-toolbar-" + action)

            let successor = base.appendingPathComponent("early-next-" + action)
            c.navigateFixture(successor)
            guard let next = c.pendingStarts[id]?.navigation, next !== old else {
                throw NSError(domain: "MissingEarlySuccessor", code: 1)
            }
            // Deliver late callbacks with the real WKNavigation returned by the earlier load.
            c.webView(view, didStartProvisionalNavigation: old)
            c.webView(view, didFailProvisionalNavigation: old, withError: URLError(.cancelled))
            c.webView(view, didFinish: old)
            try check(c.pendingStarts[id]?.navigation === next && c.activeNavigationIDs[id] == ObjectIdentifier(next) &&
                      c.pendingTargets[id] == successor && c.failedTargets[id] == nil &&
                      c.navigationStates[id] == nil, "late-start-cannot-replace-new-load-" + action)
            try await wait("early-successor-start-" + action) {
                c.navigationStates[id]?.navigation === next && c.pendingStarts[id] == nil
            }
            try check(c.reloadButton?.toolTip == "Stop Loading", "early-successor-toolbar-" + action)
            let draft = try await script("document.getElementById('draft').value", in: view) as? String
            try check(draft == "retained-early" && c.pageHost.subviews.first === view &&
                      c.address.stringValue == source.absoluteString, "early-retained-document-" + action)
            let (_, response) = try await release.data(from: base.appendingPathComponent("early-release-" + action))
            try check((response as? HTTPURLResponse)?.statusCode == 204, "released-successor-" + action)
            try await wait("early-successor-finish-" + action) {
                !view.isLoading && c.tabs[0].url == successor.absoluteString && c.pendingTargets[id] == nil
            }
            let title = try await script("document.title", in: view) as? String
            try check(title == "Owned " + successor.path && c.failedTargets[id] == nil,
                      "early-successor-document-" + action)
            source = successor
        }
    }

    static func run() async throws {
        let base = URL(string: CommandLine.arguments[1])!
        guard base.host == "127.0.0.1", base.scheme == "http" else { throw CocoaError(.fileReadInvalidFileName) }
        try await earlyCancellation(base: base)
        if CommandLine.arguments.contains("--early-start-only") {
            print("RESULT {\"status\":\"PASS\",\"earlyStopAndBack\":true}")
            return
        }
        let redirectRows = try await redirectContinuity(base: base)
        let redirectPass = redirectRows.allSatisfy { row in
            (row["checks"] as! [String: Bool]).values.allSatisfy { $0 }
        }
        FileHandle.standardOutput.write(Data(("REDIRECT_STOP " + String(
            decoding: try JSONSerialization.data(withJSONObject: redirectRows, options: [.sortedKeys]),
            as: UTF8.self) + "\n").utf8))
        try check(redirectPass, "redirect-stop-continuity")
        let responseRows = try await responseContinuity(
            base: base, files: URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true))
        let responsePass = responseRows.allSatisfy { row in
            (row["checks"] as! [String: Bool]).values.allSatisfy { $0 }
        }
        FileHandle.standardOutput.write(Data(("HTTP_RESPONSE " + String(
            decoding: try JSONSerialization.data(withJSONObject: responseRows, options: [.sortedKeys]),
            as: UTF8.self) + "\n").utf8))
        try check(responsePass, "http-response-continuity")
        let suite = "com.ynx.browser.owned-stop." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let c = ActualStopController(defaults: defaults)
        let id = UUID()
        c.tabs = [.init(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)]
        c.activeID = id
        c.homeTabIDs.insert(id)
        c.navigateFixture(base.appendingPathComponent("form"))
        let view = c.webViews[id]!
        try await wait("form") { c.driver.finishes == 1 }
        _ = try await script("document.getElementById('draft').value = 'retained-form'", in: view)
        c.navigateFixture(base.appendingPathComponent("slow"))
        try await wait("provisional") { view.isLoading && c.navigationStates[id]?.committed == false }
        let stopped = c.navigationStates[id]!.navigation
        let visibleDraft = try await script("document.getElementById('draft').value", in: view) as? String
        try check(c.pageHost.subviews.first === view && visibleDraft == "retained-form" &&
                  c.pendingTargets[id]?.path == "/slow" &&
                  c.address.stringValue == base.appendingPathComponent("form").absoluteString,
                  "pending-load-keeps-original-document-and-address")
        c.dispatchFixture("search")
        try check(c.homeView.superview === c.pageHost && c.homeOverlayTabIDs.contains(id), "search-overlay-visible")
        let stopItem = NSMenuItem(title: "", action: NSSelectorFromString("stopLoading"), keyEquivalent: ".")
        try check(c.reloadButton?.toolTip == "Reload" && !c.validateMenuItem(stopItem), "overlay-toolbar-and-stop-menu")
        let focusRequests = c.homeView.searchFocusRequests
        c.clickReloadStopFixture()
        c.stopFixture()
        try check(c.homeView.searchFocusRequests == focusRequests + 1 && view.isLoading
                  && c.navigationStates[id]?.navigation === stopped && c.navigationStates[id]?.stopped == false,
                  "overlay-refresh-focuses-search-without-stopping-page")
        c.dispatchFixture("back")
        try check(!c.homeOverlayTabIDs.contains(id) && c.reloadButton?.toolTip == "Stop Loading"
                  && c.validateMenuItem(stopItem), "return-restores-stop-for-original-request")
        c.window.makeFirstResponder(c.address)
        c.address.selectText(nil)
        let editor = c.address.currentEditor() as! NSTextView
        editor.insertText("owned-address-draft", replacementRange: editor.selectedRange())
        c.clickReloadStopFixture()
        try await wait("stopped") { !view.isLoading }
        try check(c.pendingTargets[id] == nil && c.failedTargets[id] == nil && view.superview === c.pageHost, "provisional-revealed-original")
        let value = try await script("document.getElementById('draft').value", in: view) as? String
        try check(value == "retained-form" && c.address.currentEditor()?.string == "owned-address-draft", "document-and-address-drafts")
        c.webView(view, didStartProvisionalNavigation: stopped)
        c.webView(view, didFinish: stopped)
        c.webView(view, didFail: stopped, withError: NSError(domain: NSURLErrorDomain, code: -1005))
        try check(c.navigationStates[id]?.stopped == true && c.failedTargets[id] == nil, "late-stopped-events-ignored")
        c.navigateFixture(base.appendingPathComponent("same"))
        try await wait("same-first") { view.isLoading && c.navigationStates[id]?.stopped == false }
        let firstSame = c.navigationStates[id]!.navigation
        try check(c.commandStopFixture(), "command-period-dispatch")
        c.navigateFixture(base.appendingPathComponent("same"))
        try await wait("same-second") { c.tabs[0].url == base.appendingPathComponent("same").absoluteString && !view.isLoading }
        let successor = c.activeNavigationIDs[id]
        c.webView(view, didStartProvisionalNavigation: firstSame)
        c.webView(view, didFinish: firstSame)
        c.webView(view, didFail: firstSame, withError: NSError(domain: NSURLErrorDomain, code: -1005))
        try check(c.activeNavigationIDs[id] == successor && c.failedTargets[id] == nil, "same-url-old-generation-rejected")
        c.navigateFixture(base.appendingPathComponent("stream"))
        try await wait("partial-commit") { view.isLoading && c.navigationStates[id]?.committed == true }
        let beforePartial = try await script("document.getElementById('draft')?.value ?? ''", in: view) as? String
        try check(beforePartial == "partial", "partial-dom-existed-before-stop")
        c.stopFixture()
        try await wait("partial-stopped") { !view.isLoading }
        let partial = try await script("document.getElementById('draft').value", in: view) as? String
        try check(partial == "partial" && view.superview === c.pageHost && c.failedTargets[id] == nil, "committed-partial-kept")
        c.navigateFixture(base.appendingPathComponent("form"))
        try await wait("form-again") { !view.isLoading && c.tabs[0].url.hasSuffix("/form") }
        _ = try await script("document.forms[0].requestSubmit(); true", in: view)
        try await wait("post-pending") { view.isLoading && c.retryableGETTargets[id] == nil }
        c.stopFixture()
        try await wait("post-stopped") { !view.isLoading }
        try check(c.failedTargets[id] == nil && c.pendingTargets[id] == nil, "post-not-replayed")
        let fresh = UUID()
        c.tabs.append(.init(id: fresh, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false))
        c.activeID = fresh
        c.homeTabIDs.insert(fresh)
        c.navigateFixture(base.appendingPathComponent("fresh-slow"))
        let freshView = c.webViews[fresh]!
        try await wait("fresh-pending") { freshView.isLoading && c.navigationStates[fresh] != nil }
        c.window.keyGate = false
        c.stopFixture()
        try check(c.navigationStates[fresh]?.stopped == false, "inactive-not-stopped")
        c.window.keyGate = true
        c.stopFixture()
        try await wait("fresh-stopped") { !freshView.isLoading }
        try check(c.homeTabIDs.contains(fresh) && c.tabs[1].url == BrowserLocalProfile.homeURL, "fresh-returned-home")
        let requestsBeforeReload = c.driver.starts.count
        c.clickReloadStopFixture()
        try await Task.sleep(for: .milliseconds(100))
        try check(c.driver.starts.count == requestsBeforeReload, "fresh-idle-reload-not-replay")
        c.activeID = id
        c.navigateFixture(base.appendingPathComponent("narrow"))
        try check(view.isLoading && c.navigationStates[id] == nil, "real-loading-before-did-start")
        guard let narrow = c.pendingStarts[id]?.navigation else { throw NSError(domain: "MissingNarrowTarget", code: 1) }
        c.clickReloadStopFixture()
        try check(c.stoppedNavigations[id]?.contains(narrow) == true, "narrow-first-click-stops-exact-navigation")
        try await wait("narrow-stopped") { !view.isLoading && c.pendingTargets[id] == nil }
        c.navigateFixture(base.appendingPathComponent("close-slow"))
        try await wait("close-start") { view.isLoading && c.navigationStates[id] != nil }
        c.activeID = fresh
        c.stopFixture()
        try check(c.navigationStates[id]?.stopped == false, "background-not-stopped")
        c.closeFixture(id)
        try check(c.activeID == fresh && c.navigationStates[id] == nil && c.stoppedNavigations[id] == nil, "background-close-revoked-state")
        c.webView(view, didFinish: stopped)
        c.navigateFixture(base.appendingPathComponent("ok"))
        try await wait("resume") { !freshView.isLoading && c.tabs[0].url.hasSuffix("/ok") }
        c.retire()
        print("RESULT {\"status\":\"PASS\",\"provisionalDraftPreserved\":true,\"committedDOMPreserved\":true,\"sameURLGenerationGuard\":true,\"stoppedPOSTNotReplayed\":true,\"freshHome\":true,\"canContinue\":true}")
    }
}
