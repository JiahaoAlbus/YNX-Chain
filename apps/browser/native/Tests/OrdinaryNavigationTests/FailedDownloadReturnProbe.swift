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

    let pageFinder = BrowserPageFinder()
  let defaults: UserDefaults
  let isPrivateWindow: Bool
  let window = FixtureWindow(), security = FixtureSecurity(), address = FixtureAddress(),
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
  var homeOverlayTabIDs = Set<UUID>()
  var activeNavigationIDs: [UUID: ObjectIdentifier] = [:]
  var documentGenerations: [UUID: UInt64] = [:]
  var phishingOrigins = Set<String>()
  var closedWindow = false, showingLibrary = false, terminatingApp = false
  var coordinator: ActualSessionController?
  var ownedWindows: [ActualSessionController] = []
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var driver: SessionDriver!
  var backButton: NSButton? = NSButton()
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
  func registerDownload(_ download: WKDownload, context: BrowserDownloadContext) {
    downloadSink.accept(download)
  }
  func keepsDisplayedDocument(_ tab: TabRecord, for url: URL) -> Bool { false }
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

@main @MainActor enum FailedDownloadReturnProbe {
  static func wait(_ label: String, until predicate: () -> Bool) async throws {
    for _ in 0..<250 {
      if predicate() { return }
      try await Task.sleep(for: .milliseconds(20))
    }
    throw NSError(domain: "FailedDownloadReturn." + label, code: 1)
  }

  static func main() async throws {
    let base = URL(string: CommandLine.arguments[1])!
    guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else {
      throw CocoaError(.fileReadInvalidFileName)
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    let fixed = CommandLine.arguments.contains("--expect-fixed")
    let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    var observations: [[String: Any]] = []
    for path in ["form", "same"] {
      let suite = "com.ynx.browser.PUBLIC-download-return." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      defer { defaults.removePersistentDomain(forName: suite) }
      let controller = ActualSessionController(defaults: defaults)
      controller.downloadSink.destination = directory.appendingPathComponent(path + ".bin")
      let id = UUID()
      controller.tabs = [
        TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)
      ]
      controller.activeID = id
      controller.homeTabIDs.insert(id)
      let view = controller.makeWebView(isPrivate: false)
      controller.webViews[id] = view
      view.load(URLRequest(url: base.appendingPathComponent(path)))
      try await wait("form") { controller.driver.finishes == 1 }
      _ = try await view.evaluateJavaScript(
        "document.querySelector('input').value = 'retained-input'; document.forms[0].requestSubmit(); true"
      )
      try await wait("failure") { controller.driver.failures.count == 1 }
      let input =
        try await view.evaluateJavaScript("document.querySelector('input').value") as! String
      let before = controller.displayedView === controller.homeView
      let buttonEnabled = controller.backButton?.isEnabled == true
      if fixed {
        guard controller.returnAvailableFixture(id) else {
          throw NSError(domain: "ReturnUnavailable", code: 1)
        }
        let originalNavigation = controller.activeNavigationIDs[id]
        let otherNavigation = NSObject()
        controller.activeNavigationIDs[id] = ObjectIdentifier(otherNavigation)
        guard !controller.returnAvailableFixture(id) else {
          throw NSError(domain: "StaleFailureRecovered", code: 1)
        }
        controller.activeNavigationIDs[id] = originalNavigation
        let otherTab = UUID()
        controller.tabs.append(
          TabRecord(
            id: otherTab, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false))
        controller.homeTabIDs.insert(otherTab)
        controller.activeID = otherTab
        controller.refreshChrome()
        guard controller.backButton?.isEnabled == false else {
          throw NSError(domain: "WrongTabCanReturn", code: 1)
        }
        controller.backFixture()
        guard controller.failedTargets[id] != nil else {
          throw NSError(domain: "WrongTabRestoredSource", code: 1)
        }
        controller.activeID = id
        controller.refreshChrome()
      }
      controller.backFixture()
      try await Task.sleep(for: .milliseconds(200))
      let after = controller.displayedView === controller.homeView
      if fixed {
        let retained =
          try await view.evaluateJavaScript("document.querySelector('input').value") as! String
        guard before, buttonEnabled, !after, controller.displayedView === view,
          retained == input, controller.driver.finishes == 1
        else {
          throw NSError(domain: "ReturnDidNotPreserveDocument", code: 1)
        }
        // A second Back has no history and must neither load nor resubmit.
        controller.backFixture()
        _ = try await view.evaluateJavaScript("document.forms[0].requestSubmit(); true")
        try await wait("download") { controller.downloadSink.finishes == 1 }
        guard controller.downloadSink.failures.isEmpty,
          try Data(contentsOf: controller.downloadSink.destination!)
            == Data("owned-retried-download".utf8),
          controller.failedTargets[id] == nil, controller.pendingTargets[id] == nil,
          controller.failedProvisionalDocuments[id] == nil,
          controller.displayedView === view
        else {
          throw NSError(domain: "ExplicitRetryDidNotDownload", code: 1)
        }
      }
      observations.append([
        "formPath": path,
        "retainedInput": input,
        "actualWebKitCanGoBack": view.canGoBack,
        "backButtonEnabled": buttonEnabled,
        "failureHomeBeforeBack": before,
        "failureHomeAfterBack": after,
        "errors": controller.driver.failures,
        "documentURL": view.url?.absoluteString ?? "nil",
        "recordURL": controller.tabs[0].url,
        "explicitResubmitDownloadFinishes": controller.downloadSink.finishes,
        "staleAndOtherTabRejected": fixed,
      ])
      controller.retire()
    }
    if fixed {
      let suite = "com.ynx.browser.PUBLIC-fresh-failure." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      defer { defaults.removePersistentDomain(forName: suite) }
      let controller = ActualSessionController(defaults: defaults)
      let id = UUID()
      controller.tabs = [
        TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: false)
      ]
      controller.activeID = id
      controller.homeTabIDs.insert(id)
      let view = controller.makeWebView(isPrivate: false)
      controller.webViews[id] = view
      view.load(URLRequest(url: base.appendingPathComponent("no-form")))
      try await wait("fresh-failure") { !controller.driver.failures.isEmpty }
      guard !controller.returnAvailableFixture(id), controller.backButton?.isEnabled == false,
        controller.driver.finishes == 0
      else {
        throw NSError(domain: "InventedPreviousDocument", code: 1)
      }
      controller.backFixture()
      observations.append(["freshFailureHasNoRecovery": true])
      controller.retire()
    }
    let data = try JSONSerialization.data(
      withJSONObject: ["observations": observations], options: [.sortedKeys])
    print("RESULT " + String(decoding: data, as: UTF8.self))
  }
}
