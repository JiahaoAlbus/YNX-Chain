import AppKit
import WebKit

@MainActor final class NSAlert {
    static var nextResponse: NSApplication.ModalResponse = .alertSecondButtonReturn
    static var prompts: [[String]] = []
    var messageText = ""
    var informativeText = ""
    var buttons: [String] = []
    func addButton(withTitle title: String) { buttons.append(title) }
    func runModal() -> NSApplication.ModalResponse {
        Self.prompts.append([messageText, informativeText] + buttons)
        return Self.nextResponse
    }
}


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
@MainActor final class ActualBookmarkController: NSObject, NSMenuItemValidation {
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
  let homeView = FixtureHome()
  var libraryPanel: NSView! = NSView()
  var displayedView: NSView?
  let providerDisplayName = "DuckDuckGo"
  var searchProvider = BrowserSearchProvider.duckDuckGo
  var localSearchPort: UInt16?
  func offerTorForOnion(_ input: String) { preconditionFailure("A bookmark fixture unexpectedly requested a Tor window") }
  // Search never reads an existing profile and no result link is opened.
  let environment = ["YNX_BROWSER_PROFILE_SUITE": "bookmark-probe"]
  let searchEngineButton = NSButton()
  func showSearchEngineMenu(_ sender: NSButton) { preconditionFailure("Unexpected search menu") }
  func openTab(url: URL, isPrivate: Bool) { preconditionFailure("Unexpected external search result") }
  let libraryList = NSStackView()
  let libraryTitle = NSTextField(labelWithString: "")
  let libraryBoundary = NSTextField(labelWithString: "")
  var selectedLibrary = "bookmarks"
  var libraryPageIndex = 0
  var boundaryNotices: [String] = []
  var boundaryMessages: [String] = []
  func refreshDownloadsList() { preconditionFailure("Downloads are outside this fixture") }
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
  var coordinator: ActualBookmarkController?
  var ownedWindows: [ActualBookmarkController] = []
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var driver: BookmarkDriver!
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
    driver = BookmarkDriver(controller: self)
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
  func updateHomeData() {}
  var nextAddressSearch: SearchEngineChoice?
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
  func showBoundary(title: String, message: String) {
    boundaryNotices.append(title)
    boundaryMessages.append(message)
  }
  func connectionDescription(for id: UUID, url: URL) -> String { "Fixture HTTP" }
  func retire() {
    for view in webViews.values {
      view.navigationDelegate = nil
      view.stopLoading()
    }
    webViews.removeAll()
  }
}

@MainActor final class BookmarkDriver: NSObject, WKNavigationDelegate {
  unowned let controller: ActualBookmarkController
  var starts: [WKNavigation] = []
  var blockedExternalNavigations: [String] = []
  var responses: [[String: Any]] = []
  var commits = 0
  var finishes = 0, failures: [[String: Any]] = [], policies: [[String: Any]] = []
  init(controller: ActualBookmarkController) { self.controller = controller }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    policies.append([
      "method": action.request.httpMethod ?? "unknown",
      "path": action.request.url?.path ?? "unknown",
    ])
    // QA network fence: the old saved-text bug may request an external search URL.
    // Cancel before WebKit can send it; record only the attempted destination host.
    if let url = action.request.url, (url.host != "127.0.0.1" || url.scheme != "http") && url.absoluteString != "about:blank" {
      blockedExternalNavigations.append(url.host ?? url.scheme ?? "unknown")
      decisionHandler(.cancel)
      return
    }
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
    responses.append(["path": response.response.url?.path ?? "unknown",
                      "status": (response.response as? HTTPURLResponse)?.statusCode ?? 0])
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




@main @MainActor enum BookmarkLifecycleProbe {
    static func check(_ value: Bool, _ label: String) throws {
        guard value else { throw NSError(domain: "BookmarkLifecycle." + label, code: 1) }
    }
    static func wait(_ label: String, _ condition: () -> Bool) async throws {
        for _ in 0..<250 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "BookmarkLifecycleWait." + label, code: 1)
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
    static func rows(_ c: ActualBookmarkController) -> [LibraryPageButton] {
        c.libraryList.arrangedSubviews.flatMap { $0.subviews }.compactMap { $0 as? LibraryPageButton }
    }
    static func load(_ path: String, base: URL, controller c: ActualBookmarkController) async throws -> WKWebView {
        let id = UUID()
        c.tabs.append(.init(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: c.isPrivateWindow))
        c.activeID = id
        c.homeTabIDs.insert(id)
        c.navigateFixture(base.appendingPathComponent(path))
        let view = c.webViews[id]!
        try await wait(path) { !view.isLoading && c.pendingTargets[id] == nil && c.tabs.last?.url.hasSuffix("/" + path) == true }
        return view
    }
    static func pageControl(_ title: String, in root: NSView) -> NSButton? {
        if let button = root as? NSButton, !(button is LibraryPageButton), button.title == title { return button }
        for child in root.subviews {
            if let button = pageControl(title, in: child) { return button }
        }
        return nil
    }
    static func libraryPages(base: URL, defaults: UserDefaults) async throws -> [String: Any] {
        let saved = (0..<61).map { ["title": "Saved record \($0)", "url": base.appendingPathComponent("saved/\($0)").absoluteString] }
        let visits = (0..<61).map {
            BrowserVisitRecord(url: saved[$0]["url"]!, title: saved[$0]["title"]!, visitedAt: Date(timeIntervalSince1970: Double($0)))
        }
        let history = try JSONEncoder().encode(visits)
        var checks: [String: Bool] = [:]
        var rendered: [[String: Any]] = []
        for kind in ["bookmarks", "history"] {
            defaults.set(saved, forKey: "bookmarks")
            defaults.set(history, forKey: "history")
            let c = ActualBookmarkController(defaults: defaults)
            defer { c.retire() }
            c.openHomeFixture()
            if kind == "bookmarks" { c.showBookmarksFixture() } else { c.showHistoryFixture() }
            let first = rows(c).map(\.pageURL)
            let previous = pageControl("Previous", in: c.libraryList)
            let next = pageControl("Next", in: c.libraryList)
            checks[kind + "FirstPage"] = first == saved.prefix(30).map { $0["url"]! }
                && previous?.isEnabled == false && next?.isEnabled == true
            c.window.keyGate = false
            next?.performClick(nil)
            checks[kind + "InactivePageControlDoesNotChangeRows"] = rows(c).map(\.pageURL) == first
            c.window.keyGate = true
            next?.performClick(nil)
            let second = rows(c).map(\.pageURL)
            checks[kind + "SecondPage"] = second == saved[30..<60].map { $0["url"]! }
            pageControl("Next", in: c.libraryList)?.performClick(nil)
            let third = rows(c).map(\.pageURL)
            checks[kind + "ThirdPage"] = third == [saved[60]["url"]!]
                && pageControl("Next", in: c.libraryList)?.isEnabled == false
            pageControl("Previous", in: c.libraryList)?.performClick(nil)
            checks[kind + "PreviousPage"] = rows(c).map(\.pageURL) == saved[30..<60].map { $0["url"]! }
            // Reopening either native menu selects its first page, including the same menu.
            if kind == "bookmarks" { c.showBookmarksFixture() } else { c.showHistoryFixture() }
            checks[kind + "MenuResetsFirstPage"] = rows(c).map(\.pageURL) == first && c.libraryPageIndex == 0
            pageControl("Next", in: c.libraryList)?.performClick(nil)
            if kind == "bookmarks" {
                c.showHistoryFixture()
                c.showBookmarksFixture()
            } else {
                c.showBookmarksFixture()
                c.showHistoryFixture()
            }
            checks[kind + "SwitchingMenusResetsFirstPage"] = rows(c).map(\.pageURL) == first && c.libraryPageIndex == 0
            checks[kind + "PaginationDoesNotRewriteProfile"] = defaults.data(forKey: "history") == history
                && defaults.array(forKey: "bookmarks") as? [[String: String]] == saved
            pageControl("Next", in: c.libraryList)?.performClick(nil)
            pageControl("Next", in: c.libraryList)?.performClick(nil)
            let oldest = rows(c).first { $0.pageURL == saved[60]["url"] }
            checks[kind + "OldestRecordReachable"] = oldest != nil
            // Baseline still opens a valid visible row as a control, without inventing a button.
            let selected = oldest ?? rows(c).first!
            let expected = selected.pageURL
            selected.performClick(nil)
            try await wait("saved-record-open") {
                c.driver.finishes == 1 && c.activeWebView()?.isLoading == false
                    && c.activeID.flatMap { c.pendingTargets[$0] } == nil
            }
            var titleWaitTicks = 0
            while c.activeWebView()?.title != "Owned bookmark page" && titleWaitTicks < 250 {
                titleWaitTicks += 1
                try await Task.sleep(for: .milliseconds(20))
            }
            let documentTitle: String
            do {
                documentTitle = try await c.activeWebView()?.evaluateJavaScript("document.title") as? String ?? "unavailable"
            } catch {
                documentTitle = "JavaScript error: " + (error as NSError).domain
            }
            checks[kind + "ValidSavedURLLoadsUnchanged"] = c.activeWebView()?.url?.absoluteString == expected
                && c.activeWebView()?.title == "Owned bookmark page"
                && c.pageHost.subviews.first === c.activeWebView() && c.driver.blockedExternalNavigations.isEmpty
            rendered.append(["kind": kind, "pages": [first, second, third], "openedURL": expected,
                             "actualURL": c.activeWebView()?.url?.absoluteString ?? "none",
                             "actualTitle": c.activeWebView()?.title ?? "none",
                             "documentTitle": documentTitle, "titleWaitTicks": titleWaitTicks,
                             "pageHosted": c.pageHost.subviews.first === c.activeWebView(),
                             "didFinishCount": c.driver.finishes, "responses": c.driver.responses])
        }
        let boundaryWindow = ActualBookmarkController(defaults: defaults)
        defer { boundaryWindow.retire() }
        boundaryWindow.openHomeFixture()
        for total in [0, 30, 31, 60, 61] {
            defaults.set(Array(saved.prefix(total)), forKey: "bookmarks")
            boundaryWindow.showBookmarksFixture()
            for _ in 0..<2 {
                if let next = pageControl("Next", in: boundaryWindow.libraryList), next.isEnabled { next.performClick(nil) }
            }
            let expectedLast = total == 0 ? 0 : (total - 1) % 30 + 1
            checks["TotalBoundary\(total)"] = rows(boundaryWindow).count == expectedLast
                && boundaryWindow.libraryPageIndex == max(0, (total - 1) / 30)
                && (pageControl("Next", in: boundaryWindow.libraryList)?.isEnabled ?? false) == false
        }
        defaults.set(saved, forKey: "bookmarks")
        defaults.set(history, forKey: "history")
        let privateWindow = ActualBookmarkController(defaults: defaults, privateMode: true)
        defer { privateWindow.retire() }
        privateWindow.openHomeFixture()
        privateWindow.showHistoryFixture()
        checks["PrivateDoesNotShowOrdinaryHistory"] = rows(privateWindow).isEmpty
        privateWindow.showBookmarksFixture()
        checks["PrivateMayExplicitlyViewOrdinaryBookmarks"] = rows(privateWindow).count == 30
        var invalidObservations: [[String: Any]] = []
        for kind in ["bookmarks", "history"] {
            let invalid = ActualBookmarkController(defaults: defaults)
            defer { invalid.retire() }
            let damaged = "broken saved address"
            let invalidHistory = try JSONEncoder().encode([
                BrowserVisitRecord(url: damaged, title: "Damaged saved address", visitedAt: .distantPast)])
            defaults.set([["title": "Damaged saved address", "url": damaged]], forKey: "bookmarks")
            defaults.set(invalidHistory, forKey: "history")
            invalid.searchProvider = try BrowserSearchProvider(
                name: "Owned offline QA", template: "https://127.0.0.1:1/qa-search?q={query}")
            invalid.openHomeFixture()
            if kind == "bookmarks" { invalid.showBookmarksFixture() }
            else { invalid.showHistoryFixture() }
            rows(invalid).first!.performClick(nil)
            try await Task.sleep(for: .milliseconds(150))
            checks[kind + "InvalidSavedAddressDoesNotSearchOrNavigate"] = invalid.activeWebView() == nil
                && invalid.pendingTargets.isEmpty && invalid.driver.blockedExternalNavigations.isEmpty
            checks[kind + "InvalidRecordIsPreserved"] = kind == "history"
                ? defaults.data(forKey: "history") == invalidHistory
                : (defaults.array(forKey: "bookmarks") as? [[String: String]])?.first?["url"] == damaged
            invalidObservations.append(["kind": kind, "blockedExternalIntents": invalid.driver.blockedExternalNavigations,
                                        "pendingTargetExists": !invalid.pendingTargets.isEmpty])
        }
        return ["checks": checks, "rendered": rendered, "invalidRows": invalidObservations]
    }

    static func siteInformation(base: URL, defaults: UserDefaults) async throws -> [String: Any] {
        var checks: [String: Bool] = [:]
        var notices: [[String: String]] = []
        func inspect(_ label: String, _ c: ActualBookmarkController) -> (String, String) {
            c.showSecurityFixture()
            let title = c.boundaryNotices.last ?? ""
            let message = c.boundaryMessages.last ?? ""
            notices.append(["case": label, "title": title, "message": message])
            return (title, message)
        }
        let empty = ActualBookmarkController(defaults: defaults)
        defer { empty.retire() }
        let (_, emptyMessage) = inspect("empty", empty)
        checks["emptyDoesNotClaimTransport"] = emptyMessage.contains("No loaded website")
            && !emptyMessage.contains("transport is not encrypted")
        empty.openHomeFixture()
        checks["homeIsLocal"] = inspect("home", empty).0 == "Native Home"
        let homeID = empty.activeID!
        let searched = empty.searchFixture("SQLite 数据库")
        let panel = empty.localResultPanels[homeID]
        let (localTitle, localMessage) = inspect("local-search", empty)
        checks["localSearchUsesHomeWithoutWebRequest"] = searched && panel != nil
            && panel?.superview === empty.pageHost && empty.webViews.isEmpty && empty.driver.policies.isEmpty
            && empty.backButton?.isEnabled == true && empty.address.stringValue.isEmpty
        checks["localSearchDoesNotClaimWebsiteIdentity"] = localTitle == "YNX Search"
            && localMessage.contains("local index") && !localMessage.contains("SQLite")
        empty.reloadFixture()
        checks["reloadingSearchKeepsLocalPanel"] = empty.localResultPanels[homeID] === panel
            && empty.webViews.isEmpty && empty.driver.policies.isEmpty
        empty.dispatchFixture("back")
        checks["backDismissesSearchWithoutLeavingHome"] = empty.activeID == homeID
            && empty.localResultPanels.isEmpty && panel?.superview == nil && empty.webViews.isEmpty
            && inspect("home-after-local-search", empty).0 == "Native Home"

        let restored = ActualBookmarkController(defaults: defaults)
        defer { restored.retire() }
        let saved = TabRecord(id: UUID(), url: "https://saved.invalid/form", title: "Saved form", isPrivate: false)
        restored.tabs = [saved]
        restored.activeID = saved.id
        let (savedTitle, savedMessage) = inspect("saved-not-loaded", restored)
        checks["savedAddressIsNotVerifiedConnection"] = savedTitle == "Page not loaded"
            && savedMessage.contains("https://saved.invalid") && savedMessage.contains("No connection has been verified")
            && restored.webViews.isEmpty

        let c = ActualBookmarkController(defaults: defaults)
        defer { c.retire() }
        let view = try await load("site-information", base: base, controller: c)
        let id = c.activeID!
        try await wait("committed-http-document") { view.backForwardList.currentItem != nil }
        let origin = BrowserPageSelectionStore.canonicalOrigin(base.absoluteString)!
        let (httpTitle, httpMessage) = inspect("loaded-http", c)
        checks["loadedHTTPShowsActualOriginAndUnencryptedTransport"] =
            httpTitle == origin && httpMessage.contains("HTTP transport is not encrypted")
        c.address.stringValue = "https://draft.invalid/not-submitted"
        let (draftTitle, draftMessage) = inspect("unsubmitted-address-draft", c)
        checks["addressDraftCannotChangeDocumentIdentity"] = draftTitle == origin
            && draftMessage == httpMessage && !draftMessage.contains("draft.invalid")

        let firstDocument = try await view.evaluateJavaScript("window.siteInfoMarker = 'owned-document'; document.title") as? String
        let starts = c.driver.starts.count
        c.navigateFixture(base.appendingPathComponent("site-slow"))
        try await wait("provisional-start") { c.driver.starts.count > starts && c.pendingTargets[id] != nil }
        let (_, pendingMessage) = inspect("provisional", c)
        checks["uncommittedTargetDoesNotClaimVerifiedTransport"] =
            pendingMessage.contains("has not completed") && pendingMessage.contains("No verified page identity")
        c.stopFixture()
        try await wait("stop-settled") { !view.isLoading }
        let (stoppedTitle, stoppedMessage) = inspect("stopped-with-retained-document", c)
        let retainedMarker = try await view.evaluateJavaScript("window.siteInfoMarker") as? String
        checks["stoppedTargetReturnsInformationForRetainedHTTPDocument"] =
            stoppedTitle == origin && stoppedMessage == httpMessage && retainedMarker == "owned-document" && firstDocument != nil

        c.navigateFixture(base.appendingPathComponent("site-failure"))
        try await wait("actual-provisional-failure") { c.failedTargets[id] != nil }
        let (_, failureMessage) = inspect("failed", c)
        checks["failedRequestDoesNotClaimVerifiedTransport"] =
            failureMessage.contains("did not complete") && failureMessage.contains("No verified page identity")
        c.dispatchFixture("back")
        let (returnedTitle, returnedMessage) = inspect("back-after-failure", c)
        checks["backShowsRetainedDocumentInformation"] = returnedTitle == origin && returnedMessage == httpMessage
        c.tabs[c.tabs.firstIndex(where: { $0.id == id })!].crashed = true
        let (_, crashedMessage) = inspect("crashed", c)
        checks["crashedPageDoesNotClaimVerifiedTransport"] =
            crashedMessage.contains("No loaded website") && !crashedMessage.contains("HTTP transport")
        c.tabs[c.tabs.firstIndex(where: { $0.id == id })!].crashed = false
        c.showBookmarksFixture()
        checks["localLibraryDoesNotShowHiddenWebsiteIdentity"] = inspect("library", c).0 == "Bookmarks"
        checks["noExternalNavigationOrTrustOverride"] = c.driver.blockedExternalNavigations.isEmpty
            && restored.driver.policies.isEmpty && restored.webViews.isEmpty
        return ["checks": checks, "notices": notices, "responses": c.driver.responses,
                "failures": c.driver.failures, "HTTPSConnection": "NOT_RUN"]
    }

    static func run() async throws {
        let base = URL(string: CommandLine.arguments[1])!
        let suite = CommandLine.arguments[2]
        let phase = CommandLine.arguments[3]
        let prefix = "com.ynx.browser.qa.bookmarks."
        guard base.scheme == "http", base.host == "127.0.0.1",
              suite.hasPrefix(prefix), UUID(uuidString: String(suite.dropFirst(prefix.count))) != nil else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        let defaults = UserDefaults(suiteName: suite)!
        if phase == "cleanup" {
            defaults.removePersistentDomain(forName: suite)
            defaults.synchronize()
            print("RESULT {\"status\":\"PASS\",\"phase\":\"cleanup\"}")
            return
        }
        let c = ActualBookmarkController(defaults: defaults)
        var outcome: [String: Any] = ["status": "PASS", "phase": phase, "pid": ProcessInfo.processInfo.processIdentifier]
        switch phase {
        case "site-information":
            let information = try await siteInformation(base: base, defaults: defaults)
            outcome["siteInformation"] = information
            let checks = information["checks"] as! [String: Bool]
            outcome["status"] = checks.values.allSatisfy { $0 } ? "PASS" : "FAIL"
        case "add":
            try check(defaults.object(forKey: "bookmarks") == nil, "fresh-suite")
            let view = try await load("bookmark", base: base, controller: c)
            let timeOrigin = try await view.evaluateJavaScript("performance.timeOrigin") as! Double
            c.clickBookmarkFixture()
            let saved = defaults.array(forKey: "bookmarks") as? [[String: String]] ?? []
            try check(saved == [["url": base.appendingPathComponent("bookmark").absoluteString, "title": "Owned bookmark page"]], "added-real-current-page")
            try check(rows(c).count == 1 && rows(c)[0].pageURL == saved[0]["url"], "actual-native-bookmark-list")
            let after = try await view.evaluateJavaScript("performance.timeOrigin") as! Double
            try check(after == timeOrigin && NSAlert.prompts.isEmpty, "ordinary-add-no-reload-or-dialog")
            try check(c.backButton?.isEnabled == true && !view.canGoBack, "library-back-enabled-on-first-document")
            try check(c.address.stringValue.isEmpty && c.security.stringValue == "Bookmarks", "local-panel-identity")
            c.clickBookmarkFixture()
            try check(c.boundaryNotices.last == "Page unavailable" && rows(c).count == 1,
                      "local-panel-cannot-remove-the-hidden-bookmark")
            c.showSecurityFixture()
            try check(c.boundaryNotices.last == "Bookmarks", "local-page-information")
            _ = try await view.evaluateJavaScript("window.ownedDraft = 'unsent'; true")
            c.clickReloadStopFixture()
            c.dispatchFixture("back")
            try check(!c.showingLibrary && c.pageHost.subviews.contains(view), "back-dismisses-library")
            try check(c.address.stringValue == view.url?.absoluteString, "back-restores-web-address")
            let retainedDraft = try await view.evaluateJavaScript("window.ownedDraft") as? String
            try check(retainedDraft == "unsent", "return-keeps-document")

            // WebKit has a Forward entry. The open native library owns the toolbar.
            _ = try await view.evaluateJavaScript("history.pushState(null, '', '#next'); true")
            c.dispatchFixture("back")
            try await wait("same-document-back") { view.canGoForward && view.url?.fragment == nil }
            c.showBookmarksFixture()
            try check(c.forwardButton?.isEnabled == false, "library-hides-web-forward")
            c.dispatchFixture("forward")
            c.dispatchFixture("back")
            try check(!c.showingLibrary && c.forwardButton?.isEnabled == true, "return-restores-web-forward")
            c.dispatchFixture("forward")
            try await wait("restored-forward") { view.url?.fragment == "next" }

            c.dispatchFixture("home")
            c.showBookmarksFixture()
            c.dispatchFixture("back")
            try check(!c.showingLibrary && c.pageHost.subviews.contains(c.homeView), "nested-back-returns-to-home")
            c.dispatchFixture("back")
            try check(c.pageHost.subviews.contains(view), "second-back-returns-to-document")
            let returnedOrigin = try await view.evaluateJavaScript("performance.timeOrigin") as? Double
            try check(returnedOrigin == timeOrigin, "library-controls-never-reloaded-the-document")
            outcome["libraryBackAndForward"] = true
            defaults.synchronize()
            outcome["saved"] = saved
            outcome["ordinaryPrompts"] = NSAlert.prompts.count
        case "read-delete":
            c.showBookmarksFixture()
            let links = rows(c)
            try check(links.count == 1 && links[0].title == "Owned bookmark page", "cold-process-readback-visible-row")
            c.openHomeFixture()
            links[0].performClick(nil)
            try await wait("open-saved-bookmark") {
                c.activeID.flatMap { c.webViews[$0] }?.isLoading == false
                    && c.tabs.last?.url.hasSuffix("/bookmark") == true && c.activeID.flatMap { c.pendingTargets[$0] } == nil
            }
            let actualView = c.activeID.flatMap { c.webViews[$0] }!
            let title = try await actualView.evaluateJavaScript("document.title") as? String
            try check(title == "Owned bookmark page", "native-library-link-opened-real-page")
            c.clickBookmarkFixture()
            try check((defaults.array(forKey: "bookmarks") as? [[String: String]]) == [], "star-removed-saved-page")
            try check(rows(c).isEmpty, "native-list-removal")
            defaults.synchronize()
            outcome["coldReadback"] = true
            outcome["openedRealPage"] = true
            outcome["removed"] = true
        case "library-pages":
            let result = try await libraryPages(base: base, defaults: defaults)
            outcome["libraryPages"] = result
            outcome["status"] = (result["checks"] as! [String: Bool]).values.allSatisfy { $0 } ? "PASS" : "FAIL"
        case "private-empty":
            try check((defaults.array(forKey: "bookmarks") as? [[String: String]]) == [], "second-cold-process-delete-persisted")
            let privateWindow = ActualBookmarkController(defaults: defaults, privateMode: true)
            _ = try await load("private", base: base, controller: privateWindow)
            try check((defaults.array(forKey: "bookmarks") as? [[String: String]]) == [] && NSAlert.prompts.isEmpty,
                      "private-navigation-no-automatic-bookmark")
            privateWindow.clickBookmarkFixture()
            try check(NSAlert.prompts.count == 1 && NSAlert.prompts[0][0] == "Save this private page as a bookmark?",
                      "private-explicit-save-requires-prompt")
            try check((defaults.array(forKey: "bookmarks") as? [[String: String]]) == [], "private-cancel-does-not-save")
            privateWindow.retire()
            outcome["deletionSurvivedColdProcess"] = true
            outcome["privateAutomaticBookmark"] = false
            outcome["privatePromptCancelModeled"] = true
        default:
            throw CocoaError(.fileReadInvalidFileName)
        }
        c.retire()
        let data = try JSONSerialization.data(withJSONObject: outcome, options: [.sortedKeys])
        print("RESULT " + String(decoding: data, as: UTF8.self))
    }
}
