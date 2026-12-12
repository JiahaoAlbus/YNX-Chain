import AppKit
import WebKit

struct BrowserDownloadContext {
  let source: String
  let isPrivate: Bool
  var destinationFilename: String? = nil
}
@MainActor final class Security { var stringValue = "" }
@MainActor final class Selections { func invalidate(tabID: UUID) {} }
@MainActor final class ActualController: NSObject, WKDownloadDelegate {
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func updateLoadingControl() {}

    let pageFinder = BrowserPageFinder()
  struct Tab {
    var allowsAutomaticRestore: Bool?
    let id = UUID()
    var url = ""
    var title = ""
    let isPrivate = false
  }
  var tabs = [Tab()], webViews: [UUID: WKWebView] = [:], activeID: UUID?
  var pendingTargets: [UUID: URL] = [:], failedTargets: [UUID: String] = [:],
    retryableGETTargets: [UUID: URL] = [:]
  var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
  var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
  var activeNavigationIDs: [UUID: ObjectIdentifier] = [:],
    downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
  var documentGenerations: [UUID: UInt64] = [:],
    pageResponses: [UUID: (url: URL, status: Int)] = [:]
  var homeTabIDs = Set<UUID>(), phishingOrigins = Set<String>()
  let security = Security(), pageSelections = Selections()
  var showingLibrary = false, registered = 0, finished = 0, cancelled = false
  var destination: URL!, retained: [WKDownload] = [], downloadFailures: [[String: Any]] = []
  func index(for view: WKWebView) -> Int? { tabs.firstIndex { webViews[$0.id] === view } }
  func persistTabs() {}
  func renderActivePage() {}
  func refreshChrome() {}
  func beginOrdinarySessionActivity() {}
  func keepsDisplayedDocument(_ tab: Tab, for url: URL) -> Bool { false }
  func confirmFormResubmission(to url: URL, in view: WKWebView) -> Bool {
    preconditionFailure("No form replay")
  }
  func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) {
    preconditionFailure("No Wallet")
  }
  func showBoundary(title: String, message: String) { preconditionFailure("No blocklist") }
  func registerDownload(_ download: WKDownload, context: BrowserDownloadContext) {
    registered += 1
    retained.append(download)
    download.delegate = self
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping @MainActor @Sendable (URL?) -> Void
  ) { completionHandler(cancelled ? nil : destination) }
  func downloadDidFinish(_ download: WKDownload) { finished += 1 }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloadFailures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
  }
}
@MainActor final class Driver: NSObject, WKNavigationDelegate {
  let c = ActualController(), view: WKWebView
  var finishes = 0, responseObservations: [[String: Any]] = [], errors: [[String: Any]] = []
  override init() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    view = WKWebView(frame: .zero, configuration: config)
    super.init()
    view.navigationDelegate = self
    c.webViews[c.tabs[0].id] = view
    c.activeID = c.tabs[0].id
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    c.webView(view, decidePolicyFor: action, decisionHandler: decisionHandler)
  }
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
    responseObservations.append([
      "path": response.response.url!.path, "canShowMIMEType": response.canShowMIMEType,
      "mainFrame": response.isForMainFrame,
      "contentDisposition": (response.response as? HTTPURLResponse)?.value(
        forHTTPHeaderField: "Content-Disposition") ?? "absent",
    ])
    c.webView(view, decidePolicyFor: response, decisionHandler: decisionHandler)
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    c.webView(view, didStartProvisionalNavigation: navigation)
  }
  func webView(
    _ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) { c.webView(view, navigationResponse: navigationResponse, didBecome: download) }
  func webView(
    _ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { c.webView(view, navigationAction: navigationAction, didBecome: download) }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    finishes += 1
    c.tabs[0].url = view.url!.absoluteString
    c.pendingTargets.removeValue(forKey: c.tabs[0].id)
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    errors.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    c.reportFailureFixture(error, from: view, navigation: navigation)
  }
  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    errors.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
    c.reportFailureFixture(error, from: view, navigation: navigation)
  }
}
@main @MainActor enum Probe {
  static func wait(_ label: String, _ test: () -> Bool) async throws {
    for _ in 0..<250 {
      if test() { return }
      try await Task.sleep(for: .milliseconds(20))
    }
    throw NSError(domain: "ResponseProbe." + label, code: 1)
  }
  static func main() async throws {
    let base = URL(string: CommandLine.arguments[1])!
    let dir = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else {
      throw CocoaError(.fileReadInvalidFileName)
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    var observations: [[String: Any]] = []
    for kind in ["binary", "redirect", "attachment", "attachmentRedirect", "inline"] {
      for cancel in [false, true] {
        if kind == "inline" && cancel { continue }
        let d = Driver()
        d.c.cancelled = cancel
        d.c.destination = dir.appendingPathComponent(kind + (cancel ? "-cancel" : "-save"))
        d.view.load(URLRequest(url: base.appendingPathComponent("origin")))
        try await wait("origin") { d.finishes == 1 }
        _ = try await d.view.evaluateJavaScript(
          "document.querySelector('#" + kind + "').click();true")
        try await wait("download") {
          d.finishes > 1 || !d.errors.isEmpty
            || d.c.registered == 1 && (d.c.finished == 1 || !d.c.downloadFailures.isEmpty)
        }
        try await Task.sleep(for: .milliseconds(150))
        let title =
          (try? await d.view.evaluateJavaScript("document.title") as? String)
          ?? "JAVASCRIPT_UNAVAILABLE"
        let id = d.c.tabs[0].id
        let row: [String: Any] = [
          "kind": kind, "cancel": cancel, "responses": d.responseObservations,
          "navigationErrors": d.errors,
          "pending": d.c.pendingTargets[id] != nil, "failed": d.c.failedTargets[id] != nil,
          "home": d.c.homeTabIDs.contains(id),
          "tabURL": d.c.tabs[0].url, "webViewURL": d.view.url?.absoluteString ?? "nil",
          "documentTitle": title, "registered": d.c.registered, "finished": d.c.finished,
          "downloadErrors": d.c.downloadFailures,
          "fileExists": FileManager.default.fileExists(atPath: d.c.destination.path),
        ]
        observations.append(row)
        FileHandle.standardOutput.write(
          Data(
            ("OBSERVATION "
              + String(
                decoding: try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]),
                as: UTF8.self) + "\n").utf8))
        d.view.navigationDelegate = nil
        d.view.stopLoading()
      }
    }
    print(
      "RESULT "
        + String(
          decoding: try JSONSerialization.data(
            withJSONObject: ["status": "OBSERVED", "observations": observations],
            options: [.sortedKeys]), as: UTF8.self))
  }
}
