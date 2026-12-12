import AppKit
import WebKit
import YNXBrowserCore

@MainActor final class TextFeedback { var stringValue = "" }
@MainActor final class SelectionFixture { func invalidate(tabID: UUID) {} }
@MainActor final class PanelObserverFixture { func end(_ ticket: BrowserDownloadDecision) {} }

// Presentation is omitted. Destination choice is explicit fixture input, not an NSSavePanel.
// All navigation, registration, cancellation, failure and completion methods are extracted bytes.
@MainActor final class Controller: NSObject, WKDownloadDelegate {
  var tabs = [BrowserSessionTab(id: UUID(), url: "", title: "", isPrivate: false)]
  var webViews: [UUID: WKWebView] = [:]
  var activeID: UUID?
  var coordinator: Controller?
  var sessionPersistence = BrowserSessionPersistenceSelection()
  var pendingTargets: [UUID: URL] = [:], retryableGETTargets: [UUID: URL] = [:]
  var failedTargets: [UUID: String] = [:]
  var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
  var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
  var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
  var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
  var activeNavigationIDs: [UUID: ObjectIdentifier] = [:],
    downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
  var documentGenerations: [UUID: UInt64] = [:]
  var pageResponses: [UUID: (url: URL, status: Int)] = [:]
  var homeTabIDs = Set<UUID>(), phishingOrigins = Set<String>()
  var homeOverlayTabIDs = Set<UUID>()
  var closedWindow = false, terminatingApp = false, showingLibrary = false
  let security = TextFeedback(), pageSelections = SelectionFixture(),
    pageFinder = BrowserPageFinder()
  let savePanelStateObservation = PanelObserverFixture(),
    pendingSaveQuitShortcut = PanelObserverFixture()
  let defaults: UserDefaults, directory: URL
  var activeDownloads:
    [ObjectIdentifier: (download: WKDownload, activity: BrowserDownloadActivity)] = [:]
  var downloadActivities: [BrowserDownloadActivity] = []
  var downloadProgressObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
  var downloadPanels: [ObjectIdentifier: (ticket: BrowserDownloadDecision, panel: NSSavePanel)] =
    [:]
  var downloadFiles: [ObjectIdentifier: (staging: URL, destination: URL)] = [:]
  let downloadDecisions = BrowserDownloadDecisionLedger()
  var destinationStatuses: [Int] = []
  var destinations = 0, cancelDispatched = false
  var stagingURLs: [URL] = []
  var errorObservations: [[String: Any]] = []
  init(defaults: UserDefaults, directory: URL) {
    self.defaults = defaults
    self.directory = directory
  }
  func index(for view: WKWebView) -> Int? { tabs.firstIndex { webViews[$0.id] === view } }
  func persistTabs() { BrowserLocalProfile.persistTabs(tabs, defaults: defaults) }
  func renderActivePage() {}
  func refreshChrome() {}
  func refreshLibrary() {}
  func updateHomeData() {}
  func updateLoadingControl() {}
  func beginOrdinarySessionActivity() { sessionPersistence.beginOrdinarySession() }
  func keepsDisplayedDocument(_ tab: BrowserSessionTab, for target: URL) -> Bool { false }
  func confirmFormResubmission(to url: URL, in view: WKWebView) -> Bool {
    preconditionFailure("No replay expected")
  }
  func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) {
    preconditionFailure("No Wallet")
  }
  func showBoundary(title: String, message: String) { preconditionFailure("No blocklist") }
  func refreshDownloadActivityList() {}
  @objc func cancelFixture() {
    guard let key = activeDownloads.first?.key else { return }
    cancelExactFixture(key, activityID: activeDownloads[key]!.activity.id)
  }
  func chooseFixtureDestination(
    _ download: WKDownload, activity: BrowserDownloadActivity, ticket: BrowserDownloadDecision
  ) {
    destinations += 1
    let key = ObjectIdentifier(download)
    let destination = directory.appendingPathComponent(
      destinations == 1 ? "cancel.bin" : "finished.bin")
    precondition(activity.destinationChosen(filename: destination.lastPathComponent))
    do {
      let staging = try BrowserDownloadFile.makeOrdinaryStagingURL()
      stagingURLs.append(staging)
      downloadFiles[key] = (staging, destination)
      ticket.resolve(staging)
    } catch { ticket.cancel() }
  }
}

@main @MainActor enum Probe {
  static func wait(_ label: String, _ condition: () -> Bool) async throws {
    for _ in 0..<320 {
      if condition() { return }
      try await Task.sleep(for: .milliseconds(25))
    }
    throw NSError(domain: "HTTPDownload." + label, code: 1)
  }
  static func run() async throws {
    let base = URL(string: CommandLine.arguments[1])!
    guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else {
      throw CocoaError(.fileReadInvalidFileName)
    }
    let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    var rows: [[String: Any]] = []
    for kind in ["error-attachment", "error-link", "redirect-error", "redirect-ok", "error-inline"]
    {
      let suite = "com.ynx.qa.http-download." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      let folder = directory.appendingPathComponent(kind, isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
      let c = Controller(defaults: defaults, directory: folder)
      let d = Driver(controller: c)
      let view = d.view
      view.load(URLRequest(url: base.appendingPathComponent("origin")))
      try await wait("origin") { d.finishes == 1 }
      let origin =
        try await view.evaluateJavaScript(
          "document.querySelector('textarea').value='HTTP draft';performance.timeOrigin") as! Double
      _ = try await view.evaluateJavaScript("document.querySelector('#" + kind + "').click();true")
      try await wait(kind) {
        d.finishes > 1 || c.downloadActivities.first?.isTerminal == true || !c.failedTargets.isEmpty
      }
      try await Task.sleep(for: .milliseconds(100))
      let records = BrowserDownloadPersistence.decodeRecords(
        from: defaults.data(forKey: "downloads"))
      let dom =
        (try? await view.evaluateJavaScript(
          "({origin:performance.timeOrigin,draft:document.querySelector('textarea')?.value??'',title:document.title})"
        ) as? [String: Any]) ?? [:]
      let files = try FileManager.default.contentsOfDirectory(atPath: folder.path)
      var fragmentFeedback = ""
      if kind == "error-inline" {
        _ = try await view.evaluateJavaScript("location.hash = 'details'; true")
        try await wait("inline-error-fragment") { view.url?.fragment == "details" }
        guard let current = view.url else { throw CocoaError(.fileReadUnknown) }
        fragmentFeedback = c.feedbackForDisplayedURL(current)
      }
      rows.append([
        "kind": kind, "destinations": c.destinations,
        "destinationHTTPStatuses": c.destinationStatuses,
        "activityPhases": c.downloadActivities.map { String(describing: $0.phase) },
        "activityStatuses": c.downloadActivities.map { $0.status },
        "completionRecords": records.count,
        "files": files,
        "sourcePreserved": dom["origin"] as? Double == origin
          && dom["draft"] as? String == "HTTP draft",
        "title": dom["title"] as? String ?? "unknown", "pending": !c.pendingTargets.isEmpty,
        "failedPage": !c.failedTargets.isEmpty, "navigationErrors": c.errorObservations,
        "fragmentFeedback": fragmentFeedback,
        "downloadSource": records.first?.source ?? "none", "security": c.security.stringValue,
      ])
      if kind == "error-attachment" || kind == "error-link" || kind == "redirect-error" {
        _ = try await view.evaluateJavaScript("document.querySelector('#redirect-ok').click();true")
        try await wait(kind + "-retry") {
          c.downloadActivities.count == 2 && c.downloadActivities.first?.phase == .completed
        }
        let retryRecords = BrowserDownloadPersistence.decodeRecords(
          from: defaults.data(forKey: "downloads"))
        rows.append([
          "kind": kind + "-retry", "completionRecords": retryRecords.count,
          "activityPhases": c.downloadActivities.map { String(describing: $0.phase) },
          "bytes": try Data(contentsOf: folder.appendingPathComponent("cancel.bin")).count,
        ])
      }
      defaults.removePersistentDomain(forName: suite)
      view.navigationDelegate = nil
      view.stopLoading()
    }
    print(
      "RESULT "
        + String(
          decoding: try JSONSerialization.data(
            withJSONObject: ["observations": rows], options: [.sortedKeys]), as: UTF8.self))
  }
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        try await run()
        exit(0)
      } catch {
        FileHandle.standardError.write(Data((String(describing: error) + "\n").utf8))
        exit(1)
      }
    }
    app.run()
  }
}

@MainActor final class Driver: NSObject, WKNavigationDelegate {
  let controller: Controller, view: WKWebView
  var finishes = 0
  init(controller: Controller) {
    self.controller = controller
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    view = WKWebView(frame: .zero, configuration: config)
    super.init()
    controller.activeID = controller.tabs[0].id
    controller.webViews[controller.tabs[0].id] = view
    view.navigationDelegate = self
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    controller.webView(view, decidePolicyFor: action, decisionHandler: decisionHandler)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
    controller.webView(view, decidePolicyFor: response, decisionHandler: decisionHandler)
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    controller.webView(view, didStartProvisionalNavigation: navigation)
  }
  func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
    controller.webView(view, didCommit: navigation)
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    controller.webView(view, didFinish: navigation)
    finishes += 1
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
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    controller.errorObservations.append([
      "domain": (error as NSError).domain, "code": (error as NSError).code,
    ])
    controller.webView(view, didFailProvisionalNavigation: navigation, withError: error)
  }
  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    controller.errorObservations.append([
      "domain": (error as NSError).domain, "code": (error as NSError).code,
    ])
    controller.webView(view, didFail: navigation, withError: error)
  }
}
