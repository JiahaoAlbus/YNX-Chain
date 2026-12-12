import AppKit
import WebKit

// Public DATA/registry shells around the exact ordinary didBecome declarations.
struct BrowserDownloadContext {
    let source: String
    let isPrivate: Bool
    var destinationFilename: String? = nil
}
@MainActor final class ActualConversionController: NSObject, WKDownloadDelegate {
    struct Tab { let id = UUID(); let isPrivate: Bool }
    var tabs = [Tab(isPrivate: false), Tab(isPrivate: true)]
    var views: [UUID: WKWebView] = [:]
    var activeID: UUID?
    var closedWindow = false
    var terminatingApp = false
    var registered: [BrowserDownloadContext] = []
    var restoreCount = 0
    var destinationRequests = 0
    var retainedDownloads: [WKDownload] = []
    func index(for view: WKWebView) -> Int? {
        guard let id = views.first(where: { $0.value === view })?.key else { return nil }
        return tabs.firstIndex(where: { $0.id == id })
    }
    func restorePageAfterDownloadConversion(_ view: WKWebView) { restoreCount += 1 }
    func registerDownload(_ download: WKDownload, context: BrowserDownloadContext) {
        registered.append(context); retainedDownloads.append(download); download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        destinationRequests += 1; completionHandler(nil)
    }
    // The exact two production declarations are compiled in a separate extension.
}

@MainActor final class ConversionDriver: NSObject, WKNavigationDelegate {
    let controller = ActualConversionController()
    let view: WKWebView
    let base: URL
    let actionConversion: Bool
    let orphan: Bool
    private var continuation: CheckedContinuation<Void, any Error>?
    private var finished = false
    var responseConversions = 0
    var actionConversions = 0
    init(base: URL, action: Bool, orphan: Bool, privateOrigin: Bool) {
        self.base = base; actionConversion = action; self.orphan = orphan
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        controller.tabs = [.init(isPrivate: privateOrigin), .init(isPrivate: !privateOrigin)]
        view.navigationDelegate = self
        controller.views[controller.tabs[0].id] = view
        controller.activeID = controller.tabs[1].id // Another tab is selected throughout.
    }
    func run() async throws {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            view.load(URLRequest(url: base.appendingPathComponent(actionConversion ? "link" : "file")))
        }
        try await Task.sleep(for: .milliseconds(100))
    }
    private func closeOriginIfRequested() {
        if orphan {
            let id = controller.tabs[0].id
            controller.views.removeValue(forKey: id); controller.tabs.removeFirst()
        }
    }
    private func complete(_ error: (any Error)? = nil) {
        guard !finished else { return }; finished = true
        let pending = continuation; continuation = nil
        if let error { pending?.resume(throwing: error) } else { pending?.resume() }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload {
            closeOriginIfRequested(); decisionHandler(.download)
        } else { decisionHandler(.allow) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        if response.response.url?.path == "/file" {
            closeOriginIfRequested(); decisionHandler(.download)
        } else { decisionHandler(.allow) }
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        responseConversions += 1
        controller.webView(webView, navigationResponse: navigationResponse, didBecome: download)
        complete()
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        actionConversions += 1
        controller.webView(webView, navigationAction: navigationAction, didBecome: download)
        complete()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if actionConversion { webView.evaluateJavaScript("document.querySelector('a').click()", completionHandler: nil) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { complete(error) }
}

@main @MainActor enum DownloadConversionOwnershipProbe {
    static func main() async throws {
        guard let base = URL(string: CommandLine.arguments[1]), base.scheme == "http", base.host == "127.0.0.1", base.port != nil else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let before = CommandLine.arguments.contains("--counterexample")
        var observations: [[String: Any]] = []
        for action in [false, true] {
            for orphan in [true, false] {
              for privateOrigin in [false, true] {
                let driver = ConversionDriver(base: base, action: action, orphan: orphan, privateOrigin: privateOrigin)
                try await driver.run()
                let registry = driver.controller
                let expected = orphan && !before ? 0 : 1
                guard registry.registered.count == expected, registry.restoreCount == expected, registry.destinationRequests == expected,
                      driver.actionConversions == (action ? 1 : 0), driver.responseConversions == (action ? 0 : 1) else {
                    throw NSError(domain: "WrongDownloadOwner", code: expected)
                }
                if let context = registry.registered.first {
                    guard context.isPrivate == (orphan || privateOrigin), context.source == base.appendingPathComponent("file").absoluteString else {
                        throw NSError(domain: "WrongTabPrivacyOrSource", code: 1)
                    }
                }
                guard !driver.view.configuration.websiteDataStore.isPersistent else { throw CocoaError(.fileReadCorruptFile) }
                observations.append(["kind": action ? "action" : "response", "originTabRemoved": orphan, "originPrivate": privateOrigin,
                                     "registeredDownloads": registry.registered.count, "restoreCount": registry.restoreCount,
                                     "destinationRequests": registry.destinationRequests])
                driver.view.stopLoading(); driver.view.navigationDelegate = nil
              }
            }
        }
        let result: [String: Any] = ["status": before ? "BUG_REPRODUCED" : "PASS", "observations": observations,
                                    "actualWKDownloadConversions": true, "productionConversionMethods": true,
                                    "registryAndPanelShells": true, "visibleGUI": false, "installedApp": "NOT_RUN"]
        print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
    }
}
