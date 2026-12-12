import AppKit
import WebKit

// Route authorization is an explicit numeric-loopback QA boundary, not Tor/Nym admission.
enum PrivacyRouteMode: String { case tor, nym }
enum PrivacyRouteError: Error { case blocked, unsafeTarget }
enum PrivacyRouteWebTarget {
    static func allows(_ url: URL, mode: PrivacyRouteMode) -> Bool { url.scheme == "http" && url.host == "127.0.0.1" }
}
@MainActor final class PrivacyRouteSession {}
enum PrivacyRouteReadiness {
    struct Check {
        enum State { case checking, failed }
        let state: State
        let reason: String
    }
}
@MainActor final class WindowShell { var title = "" }
@MainActor final class Page: NSObject {
    let pageLoading = RoutedPageLoadingState()
    var loadingObservation: NSKeyValueObservation?
    func updateLoadingControl() {}
    let mode: PrivacyRouteMode
    let port: Int
    let session: AnyObject = PrivacyRouteSession()
    let addressGETRetry = RoutedAddressGETRetry()
    let address = NSTextField()
    let status = NSTextField(labelWithString: "")
    let checkResultsButton = NSButton()
    var window: WindowShell? = WindowShell()
    var web: WKWebView?
    var blocked = false
    var activeNavigation: ObjectIdentifier?, downloadNavigation: ObjectIdentifier?
    var requestedURL: URL?, siteResponseStatus: Int?
    var displayedDocument: (item: WKBackForwardListItem, navigation: WKNavigation, status: Int?, searchContext: Bool)?
    var searchRequestContext = false, searchNavigationPending = false, searchObservationFinished = false
    var provisionalSearchNavigation: WKNavigation?
    var searchGeneration = UUID(), searchObservation: Task<Void, Never>?
    init(mode: PrivacyRouteMode, port: Int) {
        self.mode = mode
        self.port = port
        super.init()
    }
    func authorize(_ url: URL) throws {
        guard url.scheme == "http", url.host == "127.0.0.1", url.port == port,
              url.user == nil, url.password == nil else { throw PrivacyRouteError.unsafeTarget }
    }
    func authorize(_ request: URLRequest) throws {
        guard let url = request.url else { throw PrivacyRouteError.unsafeTarget }
        try authorize(url)
    }
    func confirmFormResubmission(_ request: URLRequest, in view: WKWebView) -> Bool { false }
    func observeSearchWebsite(_ url: URL) { preconditionFailure("Public search was not authorized") }
    func recordSearchAvailability(_ check: PrivacyRouteReadiness.Check) {}
}
@MainActor final class Driver: NSObject, WKNavigationDelegate, WKDownloadDelegate {
    let page: Page
    let destination: URL
    var actions: [[String: Any]] = []
    var emptyResponses = 0
    var finishes = 0, downloadFinishes = 0
    var failures: [[String: Any]] = []
    var retained: [WKDownload] = []
    init(page: Page, destination: URL) {
        self.page = page
        self.destination = destination
    }
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let beforePending = page.searchNavigationPending
        page.webView(view, decidePolicyFor: action) { policy in
            self.actions.append([
                "path": action.request.url?.path ?? "none", "hasTargetFrame": action.targetFrame != nil,
                "targetMain": action.targetFrame?.isMainFrame == true, "sourceMain": action.sourceFrame.isMainFrame,
                "shouldPerformDownload": action.shouldPerformDownload, "policy": policy.rawValue,
                "pendingBefore": beforePending, "pendingAfter": self.page.searchNavigationPending,
            ])
            if let row = self.actions.last, let data = try? JSONSerialization.data(withJSONObject: row, options: .sortedKeys) {
                print("ACTION " + String(decoding: data, as: UTF8.self))
            }
            decisionHandler(policy)
        }
    }
    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, (response.response as? HTTPURLResponse)?.statusCode == 204 {
            emptyResponses += 1
        }
        page.webView(view, decidePolicyFor: response, decisionHandler: decisionHandler)
    }
    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        page.webView(view, didStartProvisionalNavigation: navigation)
    }
    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        page.webView(view, didCommit: navigation)
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        page.webView(view, didFinish: navigation)
        finishes += 1
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
        page.webView(view, didFailProvisionalNavigation: navigation, withError: error)
    }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failures.append(["domain": (error as NSError).domain, "code": (error as NSError).code])
        page.webView(view, didFail: navigation, withError: error)
    }
    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        retained.append(download)
        download.delegate = self
    }
    func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        retained.append(download)
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        completionHandler(destination)
    }
    func downloadDidFinish(_ download: WKDownload) { downloadFinishes += 1 }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        failures.append(["downloadDomain": (error as NSError).domain, "code": (error as NSError).code])
    }
}

@main @MainActor enum Probe {
    static func wait(_ label: String, _ test: () -> Bool) async throws {
        for _ in 0..<250 {
            if test() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: label, code: 1)
    }
    static func run() async throws {
        let base = URL(string: CommandLine.arguments[1])!
        let files = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        guard base.scheme == "http", base.host == "127.0.0.1", let port = base.port else { throw PrivacyRouteError.unsafeTarget }
        var rows: [[String: Any]] = []
        let responseAttachment = CommandLine.arguments[3] == "response"
        var cases: [(PrivacyRouteMode, Bool)] = [(.tor, false), (.nym, false)]
        if responseAttachment { cases += [(.tor, true), (.nym, true)] }
        for (mode, typed) in cases {
            let page = Page(mode: mode, port: port)
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
            page.web = web
            let destination = files.appendingPathComponent(mode.rawValue + (typed ? "-typed.txt" : "-link.txt"))
            let driver = Driver(page: page, destination: destination)
            web.navigationDelegate = driver
            defer {
                web.navigationDelegate = nil
                web.stopLoading()
            }
            var firstEmptyFinished = true
            if responseAttachment && typed {
                try page.navigateFixture(URLRequest(url: base.appendingPathComponent("no-content")), typed: true)
                try await wait("initial-empty-response") { driver.emptyResponses == 1 && !web.isLoading }
                firstEmptyFinished = page.displayedDocument == nil && page.activeNavigation == nil &&
                    page.requestedURL == nil && page.address.stringValue.isEmpty && !page.addressGETRetry.isPending &&
                    !page.searchNavigationPending && !page.blocked && driver.finishes == 0 && driver.retained.isEmpty
            }
            try page.navigateFixture(URLRequest(url: base.appendingPathComponent("origin")))
            try await wait("source-finished") { driver.finishes == 1 && !web.isLoading }
            let marker = UUID().uuidString
            _ = try await web.callAsyncJavaScript(
                "globalThis.documentMarker = marker; document.getElementById('draft').value = 'unsent';",
                arguments: ["marker": marker], in: nil, contentWorld: .page)
            let generation = page.searchGeneration
            let requestedURL = page.requestedURL
            let status = page.status.stringValue
            let originalNavigation = page.activeNavigation
            let newDraft = typed && mode == .nym ? "unsent address draft" : nil
            if typed {
                try page.navigateFixture(URLRequest(url: base.appendingPathComponent("owned.txt")))
                if let newDraft { page.address.stringValue = newDraft }
            } else {
                _ = try await web.evaluateJavaScript("document.getElementById('save').click(); true")
            }
            try await wait("actual-download") { driver.downloadFinishes == 1 || driver.failures.contains { $0["downloadDomain"] != nil } }
            let callbackObserved = driver.actions.contains {
                $0["path"] as? String == "/owned.txt" && $0["targetMain"] as? Bool == true
                    && $0["shouldPerformDownload"] as? Bool == !responseAttachment
            }
            let keptMarker = try await web.evaluateJavaScript("globalThis.documentMarker") as? String
            let keptInput = try await web.evaluateJavaScript("document.getElementById('draft')?.value") as? String
            var checks = [
                "expectedMainDownloadCallback": callbackObserved,
                "sourceDocumentKept": keptMarker == marker && keptInput == "unsent" && web.url?.path == "/origin",
                "noPendingDocumentNavigation": !page.searchNavigationPending,
                "requestedDocumentURLKept": page.requestedURL == requestedURL,
                "sourceAddressOrNewDraftKept": page.address.stringValue == (newDraft ?? requestedURL?.absoluteString),
                "documentHTTPStatusKept": page.siteResponseStatus == 203,
                "documentNavigationKept": page.activeNavigation == originalNavigation,
                "downloadSaved": driver.downloadFinishes == 1 && (try? Data(contentsOf: destination)) == Data("owned-download-bytes".utf8),
            ]
            if responseAttachment {
                checks["conversionObserved"] = driver.failures.contains { $0["domain"] as? String == "WebKitErrorDomain" && $0["code"] as? Int == 102 }
                checks["loadingFinished"] = !page.status.stringValue.contains("正在载入")
            } else {
                checks["sourceStatusKept"] = page.status.stringValue == status
                checks["documentGenerationKept"] = page.searchGeneration == generation
            }
            let afterDownload: [String: Any] = ["pending": page.searchNavigationPending,
                                               "requestedPath": page.requestedURL?.path ?? "none"]
            if responseAttachment {
                let emptyURL = base.appendingPathComponent("no-content")
                if typed {
                    try page.navigateFixture(URLRequest(url: emptyURL), typed: true)
                    if let newDraft { page.address.stringValue = newDraft }
                } else {
                    _ = try await web.evaluateJavaScript("const link = document.createElement('a'); link.href = '/no-content'; document.body.append(link); link.click(); true")
                }
                try await wait("empty-response") { driver.emptyResponses == (typed ? 2 : 1) && !web.isLoading }
                checks["firstEmptyFinishesWithoutRetry"] = firstEmptyFinished
                let value = try await web.evaluateJavaScript("document.getElementById('draft')?.value") as? String
                checks["noContentKeepsDocument"] = web.url == requestedURL && value == "unsent" && driver.finishes == 1
                checks["noContentKeepsNavigation"] = page.activeNavigation == originalNavigation && page.siteResponseStatus == 203
                checks["noContentKeepsAddress"] = page.requestedURL == requestedURL && page.address.stringValue == (newDraft ?? requestedURL?.absoluteString)
                checks["noContentFinishesWithoutRetry"] = !page.addressGETRetry.isPending && !page.searchNavigationPending && !page.status.stringValue.contains("未能载入") && !page.status.stringValue.contains("正在载入")
                checks["noContentDoesNotDownload"] = driver.retained.count == 1
            }
            _ = try await web.evaluateJavaScript("document.getElementById('next').click(); true")
            try await wait("next-document") { driver.finishes == 2 && !web.isLoading }
            let nextTitle = try await web.evaluateJavaScript("document.title") as? String
            rows.append(["mode": mode.rawValue, "typed": typed, "checks": checks,
                         "afterDownload": afterDownload, "actions": driver.actions, "failures": driver.failures,
                         "subsequentNavigationWorks": web.url?.path == "/next" && nextTitle == "Next document"
                            && page.address.stringValue == web.url?.absoluteString && !page.searchNavigationPending])
        }
        let exercised = rows.allSatisfy { ($0["checks"] as! [String: Bool])["expectedMainDownloadCallback"] == true }
        let passed = rows.allSatisfy { ($0["checks"] as! [String: Bool]).values.allSatisfy { $0 }
            && $0["subsequentNavigationWorks"] as? Bool == true }
        let result: [String: Any] = ["status": !exercised ? "NOT_TESTED" : passed ? "PASS" : "FAIL", "rows": rows]
        print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: result, options: .sortedKeys), as: UTF8.self))
    }
    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                exit(0)
            }
            catch {
                FileHandle.standardError.write(Data((String(describing: error) + "\n").utf8))
                exit(1)
            }
        }
        NSApplication.shared.run()
    }
}
