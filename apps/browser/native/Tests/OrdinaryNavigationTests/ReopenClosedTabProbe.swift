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
@MainActor final class ActualReopenController: NSObject, NSMenuItemValidation {
    var launchFrameGuard: Timer?, privateStore: WKWebsiteDataStore?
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
  var coordinator: ActualReopenController?
  var ownedWindows: [ActualReopenController] = []
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var driver: ReopenDriver!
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
    driver = ReopenDriver(controller: self)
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
  func connectionDescription(for id: UUID, url: URL) -> String { "Fixture HTTP" }
  func retire() {
    for view in webViews.values {
      view.navigationDelegate = nil
      view.stopLoading()
    }
    webViews.removeAll()
  }
}

@MainActor final class ReopenDriver: NSObject, WKNavigationDelegate {
  unowned let controller: ActualReopenController
  var starts: [WKNavigation] = []
  var commits = 0
  var finishes = 0, failures: [[String: Any]] = [], policies: [[String: Any]] = []
  init(controller: ActualReopenController) { self.controller = controller }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    policies.append([
      "method": action.request.httpMethod ?? "unknown",
      "path": action.request.url?.path ?? "unknown",
    ])
    controller.webView(view, decidePolicyFor: action, decisionHandler: decisionHandler)
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    if let navigation { starts.append(navigation) }
    controller.webView(view, didStartProvisionalNavigation: navigation)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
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



@main @MainActor enum ReopenClosedTabProbe {
    static func check(_ value: Bool, _ label: String) throws {
        guard value else { throw NSError(domain: "ReopenClosedTab." + label, code: 1) }
    }
    static func wait(_ label: String, _ condition: () -> Bool) async throws {
        for _ in 0..<300 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "ReopenClosedTabWait." + label, code: 1)
    }
    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                exit(0)
            } catch {
                FileHandle.standardError.write(Data(("FAIL " + String(describing: error) + "\n").utf8))
                exit(1)
            }
        }
        NSApplication.shared.run()
    }
    static func open(_ path: String, in c: ActualReopenController, base: URL) async throws -> UUID {
        c.openHomeFixture()
        let id = c.activeID!
        c.navigateFixture(base.appendingPathComponent(path))
        try await wait("open-" + path) {
            c.tabs.first(where: { $0.id == id })?.url == base.appendingPathComponent(path).absoluteString
                && c.webViews[id]?.isLoading == false && c.pendingTargets[id] == nil
        }
        return id
    }
    static func run() async throws {
        let base = URL(string: CommandLine.arguments[1])!
        guard base.host == "127.0.0.1", base.scheme == "http" else { throw CocoaError(.fileReadInvalidFileName) }
        let suite = "com.ynx.browser.owned-reopen." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let c = ActualReopenController(defaults: defaults)
        let a = try await open("form", in: c, base: base)
        let b = try await open("b", in: c, base: base)
        let oldB = c.webViews[b]!
        let oldNavigation = c.driver.starts.last!
        let third = try await open("c", in: c, base: base)
        c.window.makeFirstResponder(c.address)
        c.address.selectText(nil)
        let editor = c.address.currentEditor() as! NSTextView
        editor.insertText("owned-address-draft", replacementRange: editor.selectedRange())
        c.closeFixture(b)
        try check(c.activeID == third && c.address.currentEditor()?.string == "owned-address-draft", "background-close-preserves-active-draft")
        c.window.keyGate = false
        _ = c.commandReopenFixture()
        try check(c.activeID == third && !c.closedTabs.isEmpty, "inactive-window-keeps-closed-record")
        c.window.keyGate = true
        try check(c.commandReopenFixture(), "command-shift-t-dispatch")
        let newB = c.activeID!
        try await wait("reopened-b") { c.webViews[newB]?.isLoading == false && c.pendingTargets[newB] == nil }
        try check(newB != b && c.tabs[1].id == newB && c.tabs[1].url.hasSuffix("/b"), "fresh-identity-original-index")
        c.webView(oldB, didFinish: oldNavigation)
        c.webView(oldB, didFail: oldNavigation, withError: NSError(domain: NSURLErrorDomain, code: -1005))
        try check(c.activeID == newB && c.failedTargets[newB] == nil, "old-view-callback-revoked")

        c.activateFixture(a)
        let form = c.webViews[a]!
        _ = try await form.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("post-result") { c.tabs.first(where: { $0.id == a })?.url.hasSuffix("/post-result") == true && !form.isLoading }
        c.closeFixture(a)
        try check(c.commandReopenFixture(), "post-reopen-dispatch")
        let post = c.activeID!
        try check(c.tabs[0].id == post && c.tabs[0].allowsAutomaticRestore == false
                  && c.webViews[post] == nil && c.homeView.feedbackTitle == "Saved page not restored", "post-static-only")
        c.reloadFixture()
        try await Task.sleep(for: .milliseconds(80))
        try check(c.webViews[post] == nil, "post-reload-not-get")
        c.navigateFixture(base.appendingPathComponent("post-result"))
        try await wait("explicit-address-get") { c.webViews[post]?.isLoading == false && c.pendingTargets[post] == nil }

        let legacySuite = suite + ".legacy"
        let legacyDefaults = UserDefaults(suiteName: legacySuite)!
        defer { legacyDefaults.removePersistentDomain(forName: legacySuite) }
        let legacy = TabRecord(id: UUID(), url: base.appendingPathComponent("legacy").absoluteString,
                               title: "Owned legacy saved address", isPrivate: false)
        BrowserLocalProfile.persistTabs([legacy], defaults: legacyDefaults)
        let legacyWindow = ActualReopenController(defaults: legacyDefaults)
        legacyWindow.restoreFixture()
        legacyWindow.activateFixture(legacy.id)
        legacyWindow.closeFixture(legacy.id)
        _ = legacyWindow.commandReopenFixture()
        let restoredLegacy = legacyWindow.activeID!
        try check(legacyWindow.webViews[restoredLegacy] == nil
                  && legacyWindow.tabs.first(where: { $0.id == restoredLegacy })?.allowsAutomaticRestore == nil,
                  "legacy-static-not-get")
        try check(legacyWindow.tabs.count == 2 && legacyWindow.tabs[1].url == BrowserLocalProfile.homeURL,
                  "last-close-keeps-existing-home-behavior")

        c.clearClosedHistoryFixture()
        c.openHomeFixture()
        let pendingID = c.activeID!
        c.navigateFixture(base.appendingPathComponent("never-committed"))
        try await wait("fresh-provisional") { c.navigationStates[pendingID] != nil }
        c.closeFixture(pendingID)
        try check(c.closedTabs.isEmpty, "uncommitted-target-not-recorded")
        let original = try await open("original", in: c, base: base)
        c.navigateFixture(base.appendingPathComponent("never-committed"))
        try await wait("successor-provisional") { c.navigationStates[original] != nil }
        c.closeFixture(original)
        _ = c.commandReopenFixture()
        let reopenedOriginal = c.activeID!
        try await wait("reopened-original") { c.pendingTargets[reopenedOriginal] == nil && c.webViews[reopenedOriginal]?.isLoading == false }
        try check(c.tabs.first(where: { $0.id == reopenedOriginal })?.url.hasSuffix("/original") == true,
                  "pending-target-not-substituted-for-visited-page")

        let privateWindow = ActualReopenController(defaults: defaults, privateMode: true)
        let privateID = try await open("private", in: privateWindow, base: base)
        privateWindow.closeFixture(privateID)
        try check(privateWindow.closedTabs.isEmpty && !privateWindow.reopenAvailableFixture(), "private-never-records")
        let child = ActualReopenController(defaults: defaults)
        child.coordinator = c
        c.ownedWindows = [child, privateWindow]
        let childID = try await open("child", in: child, base: base)
        child.closeFixture(childID)
        c.closeFixture(reopenedOriginal)
        try check(!c.closedTabs.isEmpty && !child.closedTabs.isEmpty, "independent-window-stacks")
        child.clearClosedHistoryFixture()
        _ = c.sessionPersistence.clear()
        c.closeFixture(newB)
        try check(c.closedTabs.isEmpty, "clear-not-revived-by-passive-close")
        try check(c.closedTabs.isEmpty && child.closedTabs.isEmpty && !c.reopenAvailableFixture(), "clear-all-ordinary-window-stacks")
        // A confirmed recovery clear is shared across ordinary windows. Closing
        // the last tab must create Home without re-enabling passive persistence.
        let clearSuite = suite + ".clear-close"
        let clearDefaults = UserDefaults(suiteName: clearSuite)!
        defer { clearDefaults.removePersistentDomain(forName: clearSuite) }
        let clearRoot = ActualReopenController(defaults: clearDefaults)
        let rootPage = try await open("before-clear-root", in: clearRoot, base: base)
        let clearChild = ActualReopenController(defaults: clearDefaults)
        clearChild.coordinator = clearRoot
        clearRoot.ownedWindows = [clearChild]
        let childPage = try await open("before-clear-child", in: clearChild, base: base)
        clearChild.clearRecoveryFixture()
        try check(!clearRoot.sessionPersistence.allowsRecording
                  && clearDefaults.data(forKey: "tabs") == nil, "recovery-cleared-before-close")
        let startsBeforeReplacement = clearChild.driver.starts.count
        clearChild.closeFixture(childPage)
        let saved = BrowserLocalProfile.restoreBrowserSession(defaults: clearDefaults)
        let readback: [String: Any] = [
            "allowsRecordingAfterLastTabClose": clearRoot.sessionPersistence.allowsRecording,
            "oldRootPageReturnedToSavedTabs": saved.contains { $0.id == rootPage },
            "replacementIsNativeHome": clearChild.tabs.count == 1
                && clearChild.tabs[0].url == BrowserLocalProfile.homeURL,
            "newNavigationsFromReplacement": clearChild.driver.starts.count - startsBeforeReplacement,
            "closedStacksEmpty": clearRoot.closedTabs.isEmpty && clearChild.closedTabs.isEmpty,
        ]
        let readbackJSON = try JSONSerialization.data(withJSONObject: readback, options: [.sortedKeys])
        print("CLEAR_CLOSE " + String(decoding: readbackJSON, as: UTF8.self))
        try check(!clearRoot.sessionPersistence.allowsRecording && saved.isEmpty,
                  "last-close-must-not-resurrect-cleared-recovery")
        let retainedRootView = clearRoot.webViews[rootPage]!
        let retainedRootNavigation = clearRoot.driver.starts.last!
        clearRoot.webView(retainedRootView, didFinish: retainedRootNavigation)
        try check(BrowserLocalProfile.restoreBrowserSession(defaults: clearDefaults).isEmpty
                  && clearChild.driver.starts.count == startsBeforeReplacement,
                  "passive-finish-and-replacement-cannot-restore-old-page")
        clearRoot.closeFixture(rootPage)
        try check(!clearRoot.sessionPersistence.allowsRecording
                  && clearRoot.closedTabs.isEmpty && clearChild.closedTabs.isEmpty,
                  "both-windows-passive-close-keeps-clear")
        clearChild.passivePersistenceFixture()
        try check(BrowserLocalProfile.restoreBrowserSession(defaults: clearDefaults).isEmpty,
                  "late-passive-persistence-keeps-clear")
        clearChild.dispatchFixture("newtab")
        try check(clearRoot.sessionPersistence.allowsRecording,
                  "explicit-new-tab-resumes-recording")
        clearChild.navigateFixture(base.appendingPathComponent("after-clear"))
        let afterClear = clearChild.activeID!
        try await wait("after-clear-explicit-browse") {
            clearChild.pendingTargets[afterClear] == nil && clearChild.webViews[afterClear]?.isLoading == false
        }
        clearChild.closeFixture(afterClear)
        try check(clearChild.reopenAvailableFixture(), "new-explicit-page-can-reopen")
        clearChild.retire()
        clearRoot.retire()
        legacyWindow.closeFixture(restoredLegacy)
        try check(!legacyWindow.closedTabs.isEmpty, "window-has-closed-record")
        legacyWindow.retireContentsFixture()
        try check(legacyWindow.closedTabs.isEmpty, "window-retirement-erases-closed-records")
        legacyWindow.retire()
        privateWindow.retire()
        child.retire()
        c.retire()
        print("RESULT {\"status\":\"PASS\",\"originalIndexAndNewIdentity\":true,\"GETReopened\":true,\"POSTAndLegacyStatic\":true,\"uncommittedExcluded\":true,\"oldCallbacksRevoked\":true,\"privateExcluded\":true,\"clearAllWindows\":true}")
    }
}
