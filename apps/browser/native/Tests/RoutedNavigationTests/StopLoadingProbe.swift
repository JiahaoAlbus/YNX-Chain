import AppKit
import WebKit
import Darwin

enum PrivacyRouteMode: String { case tor, nym }
enum PrivacyRouteError: Error { case blocked }
@MainActor final class PrivacyRouteSession {}
enum PrivacyRouteWebTarget {
    // Local test admission only; the production route authorizer is not created.
    static func allows(_ url: URL, mode: PrivacyRouteMode) -> Bool { url.scheme == "http" && url.host == "127.0.0.1" }
}
struct PrivacyRouteReadiness {
    enum State { case checking, ready, failed, notRun, blocked }
    struct Check { let state: State; let reason: String }
}
@MainActor final class WindowShell { var title = "" }
@MainActor final class RecordingWeb: WKWebView {
    var returned: [WKNavigation] = []
    var stops = 0, reloads = 0
    override func load(_ request: URLRequest) -> WKNavigation? {
        let navigation = super.load(request)
        if let navigation { returned.append(navigation) }
        return navigation
    }
    override func stopLoading() { stops += 1; super.stopLoading() }
    override func reload() -> WKNavigation? {
        reloads += 1
        let navigation = super.reload()
        if let navigation { returned.append(navigation) }
        return navigation
    }
}
@MainActor final class DownloadSink: NSObject, WKDownloadDelegate {
    let destination: URL
    var original: WKDownload?, finished = false, failed = false, destinationIssued = false
    init(_ destination: URL) { self.destination = destination }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        completionHandler(destination); destinationIssued = true
    }
    func downloadDidFinish(_ download: WKDownload) { finished = true }
    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) { failed = true }
}

// PRODUCT_HELPERS

@MainActor final class Page: NSObject, WKNavigationDelegate {
    let mode: PrivacyRouteMode
    let session: AnyObject = PrivacyRouteSession()
    var web: WKWebView?
    let address = NSTextField(), status = NSTextField(labelWithString: "")
    let checkResultsButton = NSButton()
    let addressGETRetry = RoutedAddressGETRetry()
    let pageLoading = RoutedPageLoadingState()
    var loadingObservation: NSKeyValueObservation?, reloadButton: NSButton?
    var window: WindowShell? = WindowShell()
    var blocked = false, permitted = true, authorizations = 0
    var activeNavigation: ObjectIdentifier?, downloadNavigation: ObjectIdentifier?
    var provisionalSearchNavigation: WKNavigation?
    var requestedURL: URL?, siteResponseStatus: Int?
    var searchGeneration = UUID(), searchObservation: Task<Void, Never>?
    var searchObservationFinished = false, searchNavigationPending = false, searchRequestContext = false
    var displayedDocument: (item: WKBackForwardListItem, navigation: WKNavigation, status: Int?, searchContext: Bool)?
    var checks: [PrivacyRouteReadiness.Check] = []
    let sink: DownloadSink
    init(_ mode: PrivacyRouteMode, file: URL) {
        self.mode = mode; sink = DownloadSink(file)
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        web = RecordingWeb(frame: NSRect(x: 0, y: 0, width: 800, height: 500), configuration: config)
        super.init(); web!.navigationDelegate = self
        reloadButton = button("arrow.clockwise", "重新载入", NSSelectorFromString(CommandLine.arguments[3]))
        observePageLoading(web!)
    }
    func authorize(_ url: URL) throws {
        authorizations += 1
        guard permitted, !blocked, PrivacyRouteWebTarget.allows(url, mode: mode) else { throw PrivacyRouteError.blocked }
    }
    func authorize(_ request: URLRequest) throws {
        guard let url = request.url else { throw PrivacyRouteError.blocked }; try authorize(url)
    }
    func authorizeProtection() throws { guard permitted, !blocked else { throw PrivacyRouteError.blocked } }
    func block(_ reason: String) { blocked = true; invalidateSearchObservation() }
    func recordSearchAvailability(_ check: PrivacyRouteReadiness.Check) { checks.append(check) }
    func observeSearchWebsite(_ url: URL) {}
    func isSearchResultEndpoint(_ url: URL) -> Bool { false }
    func hasSearchQuery(_ url: URL) -> Bool { false }
    func restoreDisplayedDocument(_ navigation: WKNavigation) {}
    func request(_ url: URL) throws { try navigate(URLRequest(url: url), in: web!, retryableAddressGET: true) }
    func click() { reloadButton!.performClick(nil) }
    func lateFailure(_ navigation: WKNavigation?) {
        navigationFailed(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut), navigation: navigation)
    }
    func stopFixture() { web?.stopLoading(); web?.navigationDelegate = nil; loadingObservation?.invalidate() }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        addressGETRetry.mainAction(action)
        decisionHandler(.allow) // Only fixed owned-loopback URLs enter this fixture.
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        siteResponseStatus = (response.response as? HTTPURLResponse)?.statusCode
        decisionHandler(response.response.url?.path == "/attachment" ? .download : .allow)
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        sink.original = download; download.delegate = sink
    }
    // PRODUCT_METHODS
}

@main @MainActor enum RoutedStopProbe {
    static func wait(_ label: String = "condition", _ condition: () -> Bool) async throws {
        for _ in 0..<250 {
            if condition() { return }; try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "wait-" + label, code: 1)
    }
    static func main() async {
        do { exit(try await run()) }
        catch { FileHandle.standardError.write(Data("Routed Stop fixture failed: \(error)\n".utf8)); exit(2) }
    }
    static func run() async throws -> Int32 {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let base = URL(string: CommandLine.arguments[1])!
        guard base.scheme == "http", base.host == "127.0.0.1", base.port != nil else { return 4 }
        let baseline = CommandLine.arguments.contains("--baseline")
        let files = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        var rows: [[String: Any]] = []
        func check(_ passed: Bool, _ label: String) throws {
            rows.append(["name": label, "passed": passed])
            if !passed { throw NSError(domain: label, code: 1) }
            FileHandle.standardError.write(Data(("PASS " + label + "\n").utf8))
        }
        for mode in (baseline ? [PrivacyRouteMode.tor] : [.tor, .nym]) {
            let page = Page(mode, file: files.appendingPathComponent("download-" + mode.rawValue))
            let view = page.web as! RecordingWeb
            defer { page.stopFixture() }
            try page.request(base.appendingPathComponent("stall/" + mode.rawValue))
            try await wait("initial-stall") { view.isLoading && page.activeNavigation != nil }
            let original = view.returned.last!
            if baseline {
                page.click(); try await Task.sleep(for: .milliseconds(150))
                let reproduced = view.isLoading && view.stops == 0
                print("BASELINE_NO_STOP loading=\(view.isLoading) stops=\(view.stops)")
                return reproduced ? 1 : 3
            }
            try await wait("stop-control") { page.reloadButton?.toolTip == "停止载入" }
            let generation = page.searchGeneration
            let worker = Task<Void, Never> { try? await Task.sleep(for: .seconds(5)) }
            page.searchObservation = worker
            page.click()
            try await wait("stopped-loading") { !view.isLoading }
            try check(view.stops == 1 && view.reloads == 0 && page.reloadButton?.toolTip == "重新载入", mode.rawValue + "-toolbar-stops-real-WK")
            try check(page.searchGeneration != generation && worker.isCancelled && page.searchObservation == nil &&
                      !page.searchNavigationPending && !page.searchRequestContext && !page.addressGETRetry.isPending &&
                      !page.addressGETRetry.canRetry, mode.rawValue + "-stopped-search-and-retry-retired")
            let stoppedStatus = page.status.stringValue
            page.webView(view, didStartProvisionalNavigation: original)
            page.lateFailure(original); page.lateFailure(nil)
            try check(page.status.stringValue == stoppedStatus && page.activeNavigation == nil, mode.rawValue + "-late-stopped-callbacks-ignored")
            let retryAuthorizations = page.authorizations
            page.click()
            try await wait("explicit-reload") {
                view.reloads == 1 && view.isLoading && page.activeNavigation == view.returned.last.map(ObjectIdentifier.init)
            }
            try check(page.authorizations > retryAuthorizations && !page.pageLoading.stoppedByUser,
                      mode.rawValue + "-explicit-reload-after-stop-reauthorized")
            page.click(); try await wait("reloaded-page-stopped") { !view.isLoading }
            let before = page.authorizations
            try page.request(base.appendingPathComponent("ready/" + mode.rawValue))
            try await wait("ready-page") { !view.isLoading && view.url?.path == "/ready/" + mode.rawValue }
            try check(page.authorizations > before && !page.blocked, mode.rawValue + "-explicit-new-load-reauthorized")
            page.lateFailure(original)
            try check(!page.addressGETRetry.canRetry, mode.rawValue + "-old-failure-cannot-arm-new-retry")
            _ = try await URLSession.shared.data(from: base.appendingPathComponent("deny-retry"))
            try page.request(base.appendingPathComponent("retry/" + mode.rawValue))
            try await wait("known-GET-failure") { page.addressGETRetry.canRetry && !view.isLoading }
            // The existing known GET can fail before didStart clears this bit.
            // Exercise that callback ordering with the actual toolbar predicate.
            page.searchNavigationPending = true
            page.lateFailure(view.returned.last)
            try check(page.reloadButton?.toolTip == "重新载入", mode.rawValue + "-known-failure-remains-retry-not-stop")
            _ = try await URLSession.shared.data(from: base.appendingPathComponent("allow-retry"))
            let failedTarget = view.url, retryLoadCount = view.returned.count
            page.click()
            try await wait("explicit-failure-retry") {
                view.returned.count > retryLoadCount && !view.isLoading && view.url?.path == "/retry/" + mode.rawValue
            }
            try check(!page.blocked && !page.addressGETRetry.canRetry,
                      mode.rawValue + "-user-retry-after-transport-failure-loads")
            // A download has become an independent WKDownload before another page starts.
            try page.request(base.appendingPathComponent("attachment"))
            try await wait("download-conversion") { page.sink.original != nil }
            try await wait("download-destination") { page.sink.destinationIssued }
            try page.request(base.appendingPathComponent("stall/download-" + mode.rawValue))
            try await wait("download-second-page") {
                view.isLoading && page.activeNavigation == view.returned.last.map(ObjectIdentifier.init) &&
                view.url?.path == "/stall/download-" + mode.rawValue && page.reloadButton?.toolTip == "停止载入"
            }
            let stopCount = view.stops
            page.click()
            try check(view.stops == stopCount + 1 && page.pageLoading.stoppedByUser && !page.searchNavigationPending,
                      mode.rawValue + "-second-page-stop-keeps-download-custody")
            _ = try await URLSession.shared.data(from: base.appendingPathComponent("release-download"))
            try await wait("download-completion") { page.sink.finished || page.sink.failed }
            try await wait("download-page-stopped") { !view.isLoading }
            try check(page.sink.finished && !page.sink.failed &&
                      (try Data(contentsOf: page.sink.destination)) == Data(repeating: 0x5a, count: 8192),
                      mode.rawValue + "-independent-WKDownload-completes-after-page-stop")
            let retiredCalls = view.reloads + view.stops
            page.block("fixture route retired"); page.click()
            try check(page.reloadButton?.isEnabled == false && page.loadingObservation == nil &&
                      view.reloads + view.stops == retiredCalls, mode.rawValue + "-retired-route-control-disabled")
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["status": "PASS", "checks": rows,
              "actualWK": true, "nonPersistent": true, "visibleWindow": false, "installedApp": false,
              "routeAndQualification": "DOUBLES_ONLY", "network": "OWNED_LOOPBACK_ONLY"], options: .sortedKeys), as: UTF8.self))
        return 0
    }
}
