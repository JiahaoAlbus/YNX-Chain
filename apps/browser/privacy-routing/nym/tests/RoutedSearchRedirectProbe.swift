import AppKit
import Foundation
import WebKit

enum PrivacyRouteMode: String { case tor, nym }
enum PrivacyRouteError: Error { case unsafeTarget, blocked }
@MainActor final class PrivacyRouteSession {}
enum BrowserOmnibox {
  static func isSameOriginBlobDownload(_ url: URL, documentURL: URL?, allowTorOnion: Bool) -> Bool {
    false
  }
}
@MainActor final class Text {
  var writes = 0
  var stringValue = "" { didSet { writes += 1 } }
  func currentEditor() -> NSText? { nil }
}
@MainActor final class WindowShell { var title = "" }
@MainActor final class RetryShell {
  func clear() {}
  func mainAction(_ action: WKNavigationAction) {}
  func started(_ navigation: WKNavigation?) {}
  func discard(_ navigation: WKNavigation?) {}
  func begin(_ request: URLRequest, navigation: WKNavigation?, mode: PrivacyRouteMode) {}
}
@MainActor final class ButtonShell { var isHidden = true }
@MainActor final class Page: NSObject {
  let pageLoading = RoutedPageLoadingState()
  var loadingObservation: NSKeyValueObservation?
  func updateLoadingControl() {}
  let mode: PrivacyRouteMode, port: Int
  let session: AnyObject = PrivacyRouteSession()
  struct Check {
    enum State { case checking }
    let state: State
    let reason: String
  }
  func recordSearchAvailability(_ check: Check) {}
  func explicitFixture(_ request: URLRequest) { try? navigate(request, in: web!) }
  let addressGETRetry = RetryShell(), address = Text(), status = Text(),
    checkResultsButton = ButtonShell()
  var window: WindowShell? = WindowShell(), web: WKWebView?
  var blocked = false, activeNavigation: ObjectIdentifier?, downloadNavigation: ObjectIdentifier?
  var requestedURL: URL?, siteResponseStatus: Int?
  var displayedDocument: (item: WKBackForwardListItem, navigation: WKNavigation, status: Int?, searchContext: Bool)?
  var searchRequestContext = false, searchNavigationPending = false,
    searchObservationFinished = false
  var provisionalSearchNavigation: WKNavigation?
  var searchGeneration = UUID(), searchObservation: Task<Void, Never>?
  var sourceObservationCalls = 0
  init(mode: PrivacyRouteMode, port: Int) {
    self.mode = mode
    self.port = port
    super.init()
  }
  func authorize(_ url: URL) throws {
    guard url.scheme == "http", url.host == "127.0.0.1", url.port == port,
      url.user == nil, url.password == nil
    else { throw PrivacyRouteError.unsafeTarget }
  }
  func authorize(_ request: URLRequest) throws {
    guard let u = request.url else { throw PrivacyRouteError.unsafeTarget }
    try authorize(u)
  }
  func confirmFormResubmission(_ request: URLRequest, in web: WKWebView) -> Bool { false }
  func observeSearchWebsite(_ url: URL) { sourceObservationCalls += 1 }
  // Selected methods below are copied verbatim from the product source.
  // PRODUCT_METHODS
}
@MainActor final class Driver: NSObject, WKNavigationDelegate {
  let page: Page
  var trace: [[String: Any]] = [], navIDs: [ObjectIdentifier: Int] = [:]
  var finished: WKNavigation?, finishApplied = false, lastError = false
  var lateNavigation: WKNavigation?, lateInjected = false, latePendingRetained = false,
    lateStatusRetained = false
  var raceOnRedirect = false, raceStarted = false, racePendingRetained = false,
    raceStatusRetained = false
  var raceOld: WKNavigation?, raceWasProvisional = false
  init(_ page: Page) { self.page = page }
  func ident(_ n: WKNavigation?) -> Int {
    guard let n else { return 0 }
    let key = ObjectIdentifier(n)
    if let value = navIDs[key] { return value }
    let value = navIDs.count + 1
    navIDs[key] = value
    return value
  }
  func path(_ u: URL?) -> String {
    guard let u else { return "<nil>" }
    guard u.scheme == "http", u.host == "127.0.0.1", u.port == page.port else {
      return "<non-loopback>"
    }
    return u.path
  }
  func event(
    _ kind: String, _ view: WKWebView, _ navigation: WKNavigation? = nil, extra: [String: Any] = [:]
  ) {
    trace.append(
      [
        "event": kind, "navigationID": ident(navigation), "webPath": path(view.url),
        "pending": page.searchNavigationPending,
      ].merging(extra) { _, r in r })
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    event(
      "action-before", view,
      extra: [
        "requestPath": path(action.request.url),
        "navigationType": action.navigationType.rawValue,
        "targetMain": action.targetFrame?.isMainFrame == true,
        "hasTargetFrame": action.targetFrame != nil, "sourceMain": action.sourceFrame.isMainFrame,
        "method": action.request.httpMethod ?? "GET",
      ])
    page.webView(view, decidePolicyFor: action) { policy in
      self.event(
        "action-after", view,
        extra: ["requestPath": self.path(action.request.url), "policy": policy.rawValue])
      if action.request.url?.path.hasPrefix("/second/") == true, let old = self.lateNavigation,
        !self.lateInjected
      {
        self.lateInjected = true
        let pending = self.page.searchNavigationPending
        let status = self.page.status.stringValue
        self.page.webView(view, didReceiveServerRedirectForProvisionalNavigation: old)
        self.event("injected-old-redirect-after-new-action", view, old)
        self.latePendingRetained = pending && self.page.searchNavigationPending
        self.page.webView(view, didFinish: old)
        self.lateStatusRetained = self.page.status.stringValue == status
      }
      decisionHandler(policy)
    }
  }
  func webView(_ view: WKWebView, didStartProvisionalNavigation n: WKNavigation!) {
    event("didStart-before", view, n)
    page.webView(view, didStartProvisionalNavigation: n)
    event("didStart-after", view, n)
  }
  func webView(_ view: WKWebView, didReceiveServerRedirectForProvisionalNavigation n: WKNavigation!)
  {
    event("redirect-before", view, n)
    page.webView(view, didReceiveServerRedirectForProvisionalNavigation: n)
    event("redirect-after", view, n)
    if raceOnRedirect, !raceStarted, let n, let url = view.url {
      raceStarted = true
      raceOld = n
      raceWasProvisional = page.activeNavigation == ObjectIdentifier(n)
      page.explicitFixture(URLRequest(url: url))
      let pending = page.searchNavigationPending
      let status = page.status.stringValue
      page.webView(view, didReceiveServerRedirectForProvisionalNavigation: n)
      racePendingRetained = pending && page.searchNavigationPending
      event("injected-provisional-old-redirect-after-same-URL-explicit", view, n)
      page.webView(view, didFinish: n)
      raceStatusRetained = status == page.status.stringValue
    }
  }
  func webView(_ view: WKWebView, didCommit n: WKNavigation!) {
    event("didCommit", view, n)
    page.webView(view, didCommit: n)
  }
  func webView(_ view: WKWebView, didFinish n: WKNavigation!) {
    let before = page.address.writes
    event("didFinish-before", view, n)
    page.webView(view, didFinish: n)
    finishApplied = page.address.writes > before
    event("didFinish-after", view, n, extra: ["addressAssigned": finishApplied])
    if !raceStarted || n !== raceOld { finished = n }
  }
  func webView(_ view: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error)
  {
    event("transport-failure", view, n, extra: ["code": (e as NSError).code])
    if (e as NSError).code != NSURLErrorCancelled { lastError = true }
  }
  func webView(_ view: WKWebView, didFail n: WKNavigation!, withError e: Error) {
    event("transport-failure", view, n, extra: ["code": (e as NSError).code])
    if (e as NSError).code != NSURLErrorCancelled { lastError = true }
  }
}
@main struct Main {
  @MainActor static func spin(_ predicate: () -> Bool, seconds: Double = 4) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while !predicate() && Date() < end {
      _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01))
    }
    return predicate()
  }
  @MainActor static func main() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let port = Int(CommandLine.arguments[1])!
    let base = "http://127.0.0.1:\(port)"
    var results: [[String: Any]] = []
    for (index, mode, code, click) in [
      (0, PrivacyRouteMode.tor, 302, false), (1, .tor, 307, true), (2, .nym, 302, true),
      (3, .nym, 307, false),
    ] {
      let page = Page(mode: mode, port: port)
      let driver = Driver(page)
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      let view = WKWebView(frame: .zero, configuration: config)
      page.web = view
      view.navigationDelegate = driver
      let target = "/final/\(index)"
      let redir = "/redirect/\(code)/\(index)"
      var setup = true
      if click {
        view.load(URLRequest(url: URL(string: base + "/landing/\(code)/\(index)")!))
        setup = spin({ driver.finished != nil || driver.lastError }) && !driver.lastError
        driver.finished = nil
        driver.finishApplied = false
        view.evaluateJavaScript("document.getElementById('go').click()") { _, error in
          if error != nil { driver.lastError = true }
        }
      } else {
        view.load(URLRequest(url: URL(string: base + redir)!))
      }
      let complete = spin({ driver.finished != nil || driver.lastError }) && !driver.lastError
      let first = driver.finished
      let finalAddress = page.address.stringValue == base + target
      let loaded = page.status.stringValue.contains("已载入网页")
      let applied = driver.finishApplied
      driver.lateNavigation = first
      driver.finished = nil
      view.load(URLRequest(url: URL(string: base + "/second/\(index)")!))
      let second = spin({ driver.finished != nil || driver.lastError }) && !driver.lastError
      let checks = [
        "localRedirectCompleted": setup && complete, "finalAddressCorrect": finalAddress,
        "finalLoadedState": loaded && applied,
        "oldRedirectKeepsNewPending": driver.latePendingRetained,
        "oldFinishKeepsStatus": driver.lateStatusRetained, "secondNavigationCompleted": second,
      ]
      results.append([
        "mode": mode.rawValue, "redirectStatus": code,
        "initiator": click ? "native-DOM-anchor-click" : "web.load",
        "checks": checks, "trace": driver.trace,
      ])
      view.stopLoading()
      view.navigationDelegate = nil
      page.web = nil
    }
    let page = Page(mode: .nym, port: port)
    let driver = Driver(page)
    driver.raceOnRedirect = true
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let view = WKWebView(frame: .zero, configuration: config)
    page.web = view
    view.navigationDelegate = driver
    view.load(URLRequest(url: URL(string: base + "/redirect/302/race")!))
    let raceComplete = spin({ driver.finished != nil || driver.lastError }) && !driver.lastError
    let raceChecks = [
      "oldWasActualProvisional": driver.raceWasProvisional,
      "pendingRetained": driver.racePendingRetained,
      "statusRetained": driver.raceStatusRetained,
      "replacementFinished": raceComplete && driver.finishApplied,
      "replacementHasNewNavigation": driver.finished != nil && driver.finished !== driver.raceOld,
    ]
    view.stopLoading()
    view.navigationDelegate = nil
    page.web = nil
    let pass =
      results.allSatisfy { ($0["checks"] as! [String: Bool]).values.allSatisfy { $0 } }
      && raceChecks.values.allSatisfy { $0 }
    let result: [String: Any] = [
      "passed": pass, "cases": results,
      "sameURLProvisionalRace": ["checks": raceChecks, "trace": driver.trace],
      "nonpersistent": true,
      "visibleWindows": NSApplication.shared.windows.filter { $0.isVisible }.count,
      "applicationWindows": NSApplication.shared.windows.map {
        ["class": String(describing: type(of: $0)), "visible": $0.isVisible] as [String: Any]
      },
      "actualWK": true, "privacyQualification": false, "normalRouteOrPublicNetwork": false,
    ]
    print(
      String(
        data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
        encoding: .utf8)!)
  }
}
