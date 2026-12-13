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
@MainActor final class FixtureWindow {
  @discardableResult func makeFirstResponder(_ responder: NSResponder?) -> Bool { false } // No native window in this fixture.
  var isKeyWindow = true, isVisible = true
  var attachedSheet: NSWindow?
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
@MainActor final class ActualSessionController: NSObject {
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func updateLoadingControl() {}

    func revealActiveTab() {}
    let pageFinder = BrowserPageFinder()
  let defaults: UserDefaults
  let isPrivateWindow: Bool
  let window = FixtureWindow(), security = FixtureSecurity(), address = BrowserAddressField(),
    pageSelections = FixtureSelections()
  let homeView = FixtureHome(), libraryPanel = NSView()
  var displayedView: NSView?
  let providerDisplayName = "DuckDuckGo"
  var tabs: [TabRecord] = []
  var activeID: UUID?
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
  var historyTimeline: [[String: Any]] = []
  var historyTimelineObservers: [NSKeyValueObservation] = []
  var phishingOrigins = Set<String>()
  var closedWindow = false, showingLibrary = false, terminatingApp = false
  var coordinator: ActualSessionController?
  var ownedWindows: [ActualSessionController] = []
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var driver: SessionDriver!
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
    driver = SessionDriver(controller: self)
  }
  func makeWebView(isPrivate: Bool) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.navigationDelegate = driver
    if CommandLine.arguments.contains("--pending-history-delta") {
      historyTimelineObservers.append(view.observe(\.url, options: [.new]) { [weak self] view, _ in
        Task { @MainActor [weak self, weak view] in
          guard let self, let view else { return }
          self.historyTimeline.append(["event": "URL", "url": view.url?.absoluteString ?? "NONE",
                                       "loading": view.isLoading,
                                       "current": view.backForwardList.currentItem?.url.absoluteString ?? "NONE"])
        }
      })
      historyTimelineObservers.append(view.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
        Task { @MainActor [weak self, weak view] in
          guard let self, let view else { return }
          self.historyTimeline.append(["event": "loading", "url": view.url?.absoluteString ?? "NONE",
                                       "loading": view.isLoading,
                                       "current": view.backForwardList.currentItem?.url.absoluteString ?? "NONE"])
        }
      })
    }
    observeFixtureDocument(view)
    return view
  }
  func index(for view: WKWebView) -> Int? {
    guard let id = webViews.first(where: { $0.value === view })?.key else { return nil }
    return tabs.firstIndex(where: { $0.id == id })
  }
  func beginOrdinarySessionActivity() { sessionPersistence.beginOrdinarySession() }
  func attachToPageHost(_ view: NSView) { displayedView = view }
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

@MainActor final class SessionDriver: NSObject, WKNavigationDelegate {
  unowned let controller: ActualSessionController
  var finishes = 0, failures: [[String: Any]] = [], policies: [[String: Any]] = []
  init(controller: ActualSessionController) { self.controller = controller }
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

@main @MainActor enum HomePageReturnProbe {
  static func wait(_ label: String, until test: () -> Bool) async throws {
    for _ in 0..<250 {
      if test() { return }
      try await Task.sleep(for: .milliseconds(20))
    }
    throw NSError(domain: "HomeReturn." + label, code: 1)
  }
  static func failedAnchorDelta(_ base: URL) async throws {
    var observations: [[String: Any]] = []
    for post in [false, true] {
      let suite = "com.ynx.browser.qa.failed-anchor." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      defer { defaults.removePersistentDomain(forName: suite) }
      let c = ActualSessionController(defaults: defaults)
      defer { c.retire() }
      c.openHomeFixture()
      let id = c.activeID!
      c.navigateFixture(base.appendingPathComponent(post ? "anchor-source-post" : "anchor-source-get"))
      try await wait("anchor source") { c.driver.finishes == 1 }
      let view = c.webViews[id]!
      if post {
        _ = try await view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("anchor POST") { c.driver.finishes == 2 }
      }
      let marker = UUID().uuidString
      _ = try await view.evaluateJavaScript("window.ownedDocumentMarker = '\(marker)'; document.querySelector('#draft').value = 'kept'; true")
      let sourceURL = view.url!
      c.navigateFixture(base.appendingPathComponent("anchor-failure"))
      try await wait("anchor failure") { c.failedTargets[id] != nil && !view.isLoading }
      let retainedBinding = c.failedProvisionalDocuments[id] != nil
      let finishes = c.driver.finishes
      var target = URLComponents(url: sourceURL, resolvingAgainstBaseURL: false)!
      target.fragment = "section"
      c.navigateFixture(target.url!)
      try await wait("anchor URL") { view.url?.fragment == "section" && !view.isLoading }
      try await Task.sleep(for: .milliseconds(100))
      let document = try await view.evaluateJavaScript("({marker:window.ownedDocumentMarker,draft:document.querySelector('#draft').value})") as! [String: String]
      let surfaced = c.displayedView === view && c.pendingTargets[id] == nil && c.failedTargets[id] == nil
      let tracked = c.tabs[0].url == target.url!.absoluteString && c.address.stringValue == target.url!.absoluteString
      var history = false
      if surfaced && tracked {
        c.dispatchFixture("back")
        try await wait("anchor Back") { view.url == sourceURL && c.address.stringValue == sourceURL.absoluteString }
        c.dispatchFixture("forward")
        try await wait("anchor Forward") { view.url == target.url! && c.address.stringValue == target.url!.absoluteString }
        history = true
      }
      var row: [String: Any] = [
        "POSTDocument": post, "retainedBinding": retainedBinding,
        "restoreBoundaryKept": c.tabs[0].allowsAutomaticRestore == !post,
        "displayedSource": surfaced, "addressAndTabTracked": tracked,
        "sameDocument": document["marker"] == marker, "draftKept": document["draft"] == "kept",
        "noDocumentReload": c.driver.finishes == finishes, "BackForwardCorrect": history,
        "pending": c.pendingTargets[id]?.absoluteString ?? "NONE", "feedback": c.homeView.feedbackTitle,
        "policies": c.driver.policies, "failures": c.driver.failures,
        "passed": retainedBinding && surfaced && tracked && document["marker"] == marker
          && document["draft"] == "kept" && c.driver.finishes == finishes && history
          && c.tabs[0].allowsAutomaticRestore == !post,
      ]
      c.navigateFixture(base.appendingPathComponent("anchor-after"))
      try await wait("anchor continue") {
        c.driver.finishes == finishes + 1 && view.url?.path == "/anchor-after"
          && c.pendingTargets[id] == nil && c.failedTargets[id] == nil && !view.isLoading
      }
      let continuedTitle = try await view.evaluateJavaScript("document.title") as! String
      let continued = c.pageResponses[id]?.status == 200 && continuedTitle == "Owned /anchor-after" && c.displayedView === view
      row["continuedHTTPStatus"] = c.pageResponses[id]?.status ?? 0
      row["continuedTitle"] = continuedTitle
      row["passed"] = row["passed"] as? Bool == true && continued
      observations.append(row)
    }
    let passed = observations.allSatisfy { $0["passed"] as? Bool == true }
    print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: ["status": passed ? "PASS" : "FAIL", "observations": observations]), as: UTF8.self))
    guard passed else { throw NSError(domain: "FailedAnchor.retained-page-hidden", code: 1) }
  }
  static func pendingHistoryDelta(_ base: URL) async throws {
    var observations: [[String: Any]] = []
    for (caseIndex, scenario) in ["GET-anchor", "POST-anchor", "GET-first"].enumerated() {
      let suite = "com.ynx.browser.qa.pending-history." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      defer { defaults.removePersistentDomain(forName: suite) }
      let controller = ActualSessionController(defaults: defaults)
      defer { controller.retire() }
      controller.openHomeFixture()
      let id = controller.activeID!
      controller.navigateFixture(base.appendingPathComponent("history-source"))
      try await wait("history source") { controller.driver.finishes == 1 }
      let view = controller.webViews[id]!
      let isPOST = scenario == "POST-anchor"
      if isPOST {
        _ = try await view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("history POST") { controller.driver.finishes == 2 }
      }
      _ = try await view.evaluateJavaScript("document.querySelector('#draft').value = 'kept'; true")
      if scenario != "GET-first" {
        _ = try await view.evaluateJavaScript("document.querySelector('#jump').click(); true")
        try await wait("history anchor") { view.url?.fragment == "section" && controller.tabs[0].url.hasSuffix("#section") }
      }
      let originalURL = view.url!.absoluteString
      let originalHistory = view.backForwardList.backList.map { $0.url.absoluteString }
      let origin = try await view.evaluateJavaScript("performance.timeOrigin") as! Double
      controller.dispatchFixture("newtab")
      let otherID = controller.activeID!
      let beforeOther = controller.driver.finishes
      controller.navigateFixture(base.appendingPathComponent("other"))
      try await wait("other tab") { controller.driver.finishes == beforeOther + 1 }
      let otherView = controller.webViews[otherID]!
      controller.activateFixture(id)
      controller.navigateFixture(base.appendingPathComponent("slow-history"))
      let session = URLSession(configuration: .ephemeral)
      defer { session.invalidateAndCancel() }
      var sawSlow = false
      for _ in 0..<100 {
        let (data, _) = try await session.data(from: base.appendingPathComponent("_stats"))
        let requests = try JSONSerialization.jsonObject(with: data) as! [[String: String]]
        if requests.filter({ $0["path"] == "/slow-history" }).count > caseIndex {
          sawSlow = true
          break
        }
        try await Task.sleep(for: .milliseconds(20))
      }
      guard sawSlow, view.isLoading, controller.pendingTargets[id]?.path == "/slow-history" else {
        throw NSError(domain: "PendingHistory.slow-not-provisional", code: 1)
      }
      let wasEnabled = controller.backButton?.isEnabled == true
      controller.dispatchFixture("back")
      controller.activateFixture(otherID)
      _ = try await session.data(from: base.appendingPathComponent("_release-slow"))
      try await Task.sleep(for: .milliseconds(200))
      let diagnostic: [String: Any] = [
        "scenario": scenario, "url": view.url?.absoluteString ?? "NONE",
        "currentItem": view.backForwardList.currentItem?.url.absoluteString ?? "NONE",
        "backList": view.backForwardList.backList.map { $0.url.absoluteString },
        "pending": controller.pendingTargets[id]?.absoluteString ?? "NONE", "isLoading": view.isLoading,
        "finishes": controller.driver.finishes, "policies": controller.driver.policies, "failures": controller.driver.failures,
      ]
      FileHandle.standardOutput.write(Data("DIAGNOSTIC \(String(decoding: try JSONSerialization.data(withJSONObject: diagnostic), as: UTF8.self))\n".utf8))
      try await wait("Back cancels provisional") { !view.isLoading && view.url?.absoluteString == originalURL }
      let backgroundStayed = controller.activeID == otherID && controller.displayedView === otherView &&
        controller.address.stringValue == base.appendingPathComponent("other").absoluteString
      controller.activateFixture(id)
      let draft = try await view.evaluateJavaScript("document.querySelector('#draft').value") as! String
      let newOrigin = try await view.evaluateJavaScript("performance.timeOrigin") as! Double
      let historyKept = view.backForwardList.backList.map { $0.url.absoluteString } == originalHistory
      let noLoadingSurface = controller.pendingTargets[id] == nil && controller.failedTargets[id] == nil &&
        controller.displayedView === view && controller.address.stringValue == originalURL
      let safeRestore = controller.tabs.first(where: { $0.id == id })!.allowsAutomaticRestore
      guard wasEnabled, backgroundStayed, noLoadingSurface, historyKept,
            controller.activeID == id, origin == newOrigin, draft == "kept",
            safeRestore == !isPOST else {
        throw NSError(domain: "PendingHistory.retained-document-or-selection-lost", code: 1)
      }
      var secondBackCorrect = true
      if scenario == "GET-anchor" {
        controller.dispatchFixture("back")
        try await Task.sleep(for: .milliseconds(200))
        let afterSecond: [String: Any] = [
          "url": view.url?.absoluteString ?? "NONE", "address": controller.address.stringValue,
          "tabURL": controller.tabs.first(where: { $0.id == id })!.url,
          "observedURL": controller.observedDocumentURLs[id] ?? "NONE",
          "currentItem": view.backForwardList.currentItem?.url.absoluteString ?? "NONE",
          "timeline": controller.historyTimeline,
          "isLoading": view.isLoading, "pending": controller.pendingTargets[id]?.absoluteString ?? "NONE",
          "policies": controller.driver.policies, "finishes": controller.driver.finishes,
        ]
        FileHandle.standardOutput.write(Data("SECOND \(String(decoding: try JSONSerialization.data(withJSONObject: afterSecond), as: UTF8.self))\n".utf8))
        try await wait("second Back traverses history") {
          view.url?.fragment == nil && controller.address.stringValue == view.url?.absoluteString && controller.pendingTargets[id] == nil
        }
        secondBackCorrect = view.canGoForward
        controller.dispatchFixture("forward")
        try await wait("Forward keeps same document") { view.url?.absoluteString == originalURL && controller.pendingTargets[id] == nil }
        let finalOrigin = try await view.evaluateJavaScript("performance.timeOrigin") as! Double
        secondBackCorrect = secondBackCorrect && finalOrigin == origin
      } else if scenario == "GET-first" {
        secondBackCorrect = controller.backButton?.isEnabled == false && view.backForwardList.backList.isEmpty
      }
      guard secondBackCorrect else {
        throw NSError(domain: "PendingHistory.committed-history-wrong", code: 1)
      }
      observations.append([
        "scenario": scenario, "backEnabled": wasEnabled, "sameWK": controller.webViews[id] === view,
        "sameDocument": origin == newOrigin, "draftKept": draft == "kept", "historyKept": historyKept,
        "backgroundSelectionKept": backgroundStayed, "noLoadingSurface": noLoadingSurface,
        "nextBackForwardCorrect": secondBackCorrect, "allowsAutomaticRestore": safeRestore!,
        "failures": controller.driver.failures,
      ])
    }
    print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: ["status": "PASS", "observations": observations]), as: UTF8.self))
  }
  static func main() async throws {
    let base = URL(string: CommandLine.arguments[1])!
    guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else {
      throw CocoaError(.fileReadInvalidFileName)
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    if CommandLine.arguments.contains("--failed-anchor-delta") {
      do { try await failedAnchorDelta(base) }
      catch { FileHandle.standardError.write(Data("FAIL \(error)\n".utf8)); exit(1) }
      return
    }
    if CommandLine.arguments.contains("--pending-history-delta") {
      do {
        try await pendingHistoryDelta(base)
      } catch {
        FileHandle.standardError.write(Data("FAIL \(error)\n".utf8))
        exit(1)
      }
      return
    }
    var observations: [[String: Any]] = []
    for action in ["home", "search"] {
      for post in [false, true] {
        let suite = "com.ynx.browser.PUBLIC-home-return." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let c = ActualSessionController(defaults: defaults)
        c.openHomeFixture()
        let id = c.activeID!
        c.navigateFixture(base.appendingPathComponent("form"))
        try await wait("GET") { c.driver.finishes == 1 }
        let view = c.webViews[id]!
        if post {
          _ = try await view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
          try await wait("POST") { c.driver.finishes == 2 }
        }
        _ = try await view.evaluateJavaScript(
          "document.querySelector('#draft').value = 'retained-draft'; true")
        _ = try await view.evaluateJavaScript("document.querySelector('#jump').click(); true")
        try await wait("in-page address") {
          view.url?.fragment == "section" && c.address.stringValue == view.url?.absoluteString
        }
        let originalURL = view.url!.absoluteString
        let history = view.backForwardList.backList.map { $0.url.absoluteString }
        c.homeView.search.setText("native-search-draft")
        c.dispatchFixture(action)
        let homeID = c.activeID!
        let canBack = c.backButton?.isEnabled == true
        let homeShown = c.displayedView === c.homeView
        let searchFocused = c.homeView.searchFocusRequests > 0
        c.dispatchFixture("reload")
        c.dispatchFixture("back")
        try await Task.sleep(for: .milliseconds(200))
        let draft =
          try await view.evaluateJavaScript("document.querySelector('#draft').value") as! String
        observations.append([
          "action": action, "POSTDocument": post, "tabs": c.tabs.count,
          "homeStayedOnSourceTab": homeID == id,
          "backEnabledOnHome": canBack,
          "homeShown": homeShown,
          "returnedToSourceTab": c.activeID == id,
          "sourceViewShownAfterBack": c.displayedView === view,
          "sameWKView": c.webViews[id] === view,
          "sameWKHistory": view.backForwardList.backList.map { $0.url.absoluteString } == history,
          "sameURL": view.url?.absoluteString == originalURL,
          "sourceDraft": draft,
          "searchDraft": c.homeView.search.textValue,
          "searchFocused": searchFocused,
          "addressAfterBack": c.address.stringValue,
          "anchorAddressTracked": originalURL.hasSuffix("#section"),
        ])
        c.retire()
      }
    }
    let suite = "com.ynx.browser.PUBLIC-native-history." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let c = ActualSessionController(defaults: defaults)
    c.openHomeFixture()
    let id = c.activeID!
    c.navigateFixture(base.appendingPathComponent("one"))
    try await wait("one") { c.driver.finishes == 1 }
    c.navigateFixture(base.appendingPathComponent("two"))
    try await wait("two") { c.driver.finishes == 2 }
    let view = c.webViews[id]!
    c.dispatchFixture("back")
    try await wait("back one") {
      c.driver.finishes >= 3 && view.url?.path == "/one" && c.pendingTargets[id] == nil
    }
    let backTitle = try await view.evaluateJavaScript("document.title") as! String
    guard c.address.stringValue == view.url?.absoluteString, backTitle == "Owned /one" else {
      throw NSError(domain: "WrongHistoryBackPage", code: 1)
    }
    c.dispatchFixture("home")
    guard c.forwardButton?.isEnabled == true else {
      throw NSError(domain: "LostForwardHistory", code: 1)
    }
    c.dispatchFixture("forward")
    try await wait("forward two") {
      c.driver.finishes >= 4 && view.url?.path == "/two" && c.pendingTargets[id] == nil
    }
    let forwardTitle = try await view.evaluateJavaScript("document.title") as! String
    guard c.activeID == id, c.displayedView === view,
      c.address.stringValue == view.url?.absoluteString,
      forwardTitle == "Owned /two", !c.homeOverlayTabIDs.contains(id)
    else {
      throw NSError(domain: "WrongHistoryForwardPage", code: 1)
    }
    c.dispatchFixture("newtab")
    let newID = c.activeID!
    guard newID != id, c.tabs.count == 2 else {
      throw NSError(domain: "ExplicitNewTabStoppedCreating", code: 1)
    }
    c.activateFixture(id)
    c.dispatchFixture("home")
    c.activateFixture(newID)
    guard c.backButton?.isEnabled == false else {
      throw NSError(domain: "CrossTabHomeBack", code: 1)
    }
    c.dispatchFixture("back")
    guard c.activeID == newID else { throw NSError(domain: "BackChangedOtherTab", code: 1) }
    c.activateFixture(id)
    guard c.displayedView === c.homeView else {
      throw NSError(domain: "LostPerTabHomeState", code: 1)
    }
    c.dispatchFixture("back")
    guard c.displayedView === view else { throw NSError(domain: "WrongRetainedTabView", code: 1) }
    c.dispatchFixture("home")
    c.navigateFixture(base.appendingPathComponent("three"))
    try await wait("home navigation") {
      c.driver.finishes >= 5 && view.url?.path == "/three" && c.pendingTargets[id] == nil
    }
    guard c.activeID == id, !c.homeOverlayTabIDs.contains(id), c.displayedView === view else {
      throw NSError(domain: "HomeSwallowedNewNavigation", code: 1)
    }
    observations.append([
      "GETHistoryBackForwardCorrect": true, "explicitNewTabPreserved": true,
      "nativeHomeIsTabLocal": true, "homeNavigationClearsSurface": true,
    ])
    c.retire()
    let data = try JSONSerialization.data(
      withJSONObject: ["observations": observations], options: [.sortedKeys])
    print("RESULT " + String(decoding: data, as: UTF8.self))
  }
}
