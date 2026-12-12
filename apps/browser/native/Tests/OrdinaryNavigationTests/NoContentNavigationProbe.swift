// Reuses the existing FailedDownloadReturnProbe's actual-method controller and
// nonpersistent WK declarations; the driver inserts them before this entry point.
// FIXTURE_DECLARATIONS

@main @MainActor enum NoContentNavigationProbe {
  static func wait(_ label: String, until predicate: () -> Bool) async throws {
    for _ in 0..<250 {
      if predicate() { return }
      try await Task.sleep(for: .milliseconds(20))
    }
    throw NSError(domain: "NoContentNavigation." + label, code: 1)
  }
  static func main() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let base = URL(string: CommandLine.arguments[1])!
    guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else { throw CocoaError(.fileReadInvalidFileName) }
    var rows: [[String: Any]] = []
    for privateMode in [false, true] {
      let suite = "com.ynx.PUBLIC-no-content." + UUID().uuidString
      let defaults = UserDefaults(suiteName: suite)!
      defer { defaults.removePersistentDomain(forName: suite) }
      for method in ["GET", "POST"] {
        let c = ActualSessionController(defaults: defaults, privateMode: privateMode)
        defer { c.retire() }
        let id = UUID()
        c.tabs = [TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: privateMode)]
        c.activeID = id; c.homeTabIDs.insert(id)
        let web = c.makeWebView(isPrivate: privateMode); c.webViews[id] = web
        web.load(URLRequest(url: base.appendingPathComponent(method == "GET" ? "document" : "form")))
        try await wait("initial-document") { c.driver.finishes == 1 }
        if method == "POST" {
          _ = try await web.evaluateJavaScript("document.forms[0].requestSubmit(); true")
          try await wait("post-document") { c.driver.finishes == 2 }
        }
        let document = web.backForwardList.currentItem!
        let originalURL = document.url
        _ = try await web.evaluateJavaScript("document.querySelector('input').value='retained-edit'; document.querySelector('a').click(); true")
        try await wait("no-content-response") {
          !web.isLoading && c.driver.policies.last?["path"] as? String == "/no-content"
        }
        try await Task.sleep(for: .milliseconds(100))
        let input = try await web.evaluateJavaScript("document.querySelector('input').value") as! String
        let retired = c.driver.startedNavigations.last!
        var checks = [
          "actualDocumentRetained": web.backForwardList.currentItem === document && web.url == originalURL && input == "retained-edit",
          "displayedDocumentRetained": c.displayedView === web,
          "pendingTargetCleared": c.pendingTargets[id] == nil,
          "noFailurePage": c.failedTargets[id] == nil,
          "recordURLRetained": c.tabs[0].url == originalURL.absoluteString,
          "recoveryEligibilityRetained": c.tabs[0].allowsAutomaticRestore == (method == "GET"),
          "retryTargetRetained": method == "GET" ? c.retryableGETTargets[id] == originalURL : c.retryableGETTargets[id] == nil,
        ]
        if method == "GET" {
          let finished = c.driver.finishes
          web.reload()
          c.webView(web, didFinish: retired)
          c.webView(web, didFail: retired, withError: NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut))
          checks["retiredNoContentCallbacksIgnored"] = c.failedTargets[id] == nil
          try await wait("reload-retained-GET") { c.driver.finishes == finished + 1 }
          checks["retainedGETActuallyReloads"] = web.url == originalURL && c.displayedView === web && c.failedTargets[id] == nil
        }
        rows.append(["method": method, "privateMode": privateMode, "checks": checks,
                     "failures": c.driver.failures, "feedback": c.homeView.feedbackTitle])
      }
      let fresh = ActualSessionController(defaults: defaults, privateMode: privateMode)
      defer { fresh.retire() }
      let id = UUID()
      fresh.tabs = [TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: "New Tab", isPrivate: privateMode)]
      fresh.activeID = id; fresh.homeTabIDs.insert(id)
      let web = fresh.makeWebView(isPrivate: privateMode); fresh.webViews[id] = web
      web.load(URLRequest(url: base.appendingPathComponent("no-content")))
      try await wait("first-no-content") { !web.isLoading && !fresh.driver.policies.isEmpty }
      try await Task.sleep(for: .milliseconds(100))
      rows.append(["method": "FIRST_GET", "privateMode": privateMode, "checks": [
        "nativeHomeRetained": fresh.homeTabIDs.contains(id) && fresh.displayedView === fresh.homeView,
        "firstTargetCleared": fresh.pendingTargets[id] == nil && fresh.failedTargets[id] == nil,
        "noInventedGETRecovery": fresh.retryableGETTargets[id] == nil && web.backForwardList.currentItem == nil,
      ]])
    }
    let pass = rows.allSatisfy { ($0["checks"] as! [String: Bool]).values.allSatisfy { $0 } }
    print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject:
      ["status": pass ? "PASS" : "FAIL", "cases": rows, "actualWK": true,
       "nonPersistent": true, "visibleWindow": false], options: .sortedKeys), as: UTF8.self))
    if !pass { exit(1) }
  }
}
