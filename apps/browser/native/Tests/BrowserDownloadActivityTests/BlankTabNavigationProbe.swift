import AppKit
import Darwin
import WebKit

@MainActor final class BlankTabNavigationFixture: NSObject, WKNavigationDelegate, WKUIDelegate {
    struct Tab { let id = UUID(); let isPrivate: Bool }

    let view: WKWebView
    var opened: WKWebView?
    var tabs = [Tab(isPrivate: true)]
    let popupOpeners = NSMapTable<WKWebView, NSUUID>.weakToStrongObjects()
    var closed: [(id: UUID, opener: UUID?)] = []
    var closedWindow = false
    let terminatingApp = false
    private var finished: CheckedContinuation<Void, any Error>?

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        view.navigationDelegate = self
        view.uiDelegate = self
    }

    func work(_ action: () -> Void) async throws {
        try await withCheckedThrowingContinuation { continuation in
            finished = continuation
            action()
        }
    }

    private func complete(_ error: (any Error)? = nil) {
        let active = finished
        finished = nil
        if let error { active?.resume(throwing: error) }
        else { active?.resume() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { complete() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        complete(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        complete(error)
    }
    func index(for view: WKWebView) -> Int? {
        if view === self.view { return 0 }
        return view === opened ? tabs.indices.last : nil
    }

    func makeWebView(configuration: WKWebViewConfiguration) -> WKWebView {
        let child = WKWebView(frame: .zero, configuration: configuration)
        child.navigationDelegate = self
        child.uiDelegate = self
        return child
    }

    func attachTab(_ child: WKWebView, pendingURL: URL, isPrivate: Bool) {
        precondition(isPrivate && !child.configuration.websiteDataStore.isPersistent)
        tabs.append(Tab(isPrivate: isPrivate))
        opened = child
    }

    func closeTab(_ id: UUID, returningTo opener: UUID? = nil) {
        closed.append((id, opener))
        if tabs.last?.id == id { tabs.removeLast(); opened = nil }
    }

    // A pre-fix source snapshot used for reproduction calls this URL-only path.
    func openTab(url: URL, isPrivate: Bool) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = view.configuration.websiteDataStore
        let child = makeWebView(configuration: configuration)
        attachTab(child, pendingURL: url, isPrivate: isPrivate)
        child.load(URLRequest(url: url))
    }
}

@main @MainActor struct BlankTabNavigationProbe {
    static func main() async throws {
        guard let base = URL(string: CommandLine.arguments[1]), base.host == "127.0.0.1", base.scheme == "http",
              base.port != nil else { throw CocoaError(.fileReadInvalidFileName) }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let fixture = BlankTabNavigationFixture()
        for (page, script, target) in [
            ("form", "document.forms[0].requestSubmit()", "/submit"),
            ("link", "document.querySelector('a').click()", "/follow"),
        ] {
            try await fixture.work { fixture.view.load(URLRequest(url: base.appendingPathComponent(page))) }
            try await fixture.work { fixture.view.evaluateJavaScript(script, completionHandler: nil) }
            guard fixture.opened?.url?.path == target,
                  fixture.view.url?.path == "/" + page else { throw CocoaError(.fileReadCorruptFile) }
            print("Opened child \(target); original tab remained on /\(page)")
        }
        guard !fixture.view.configuration.websiteDataStore.isPersistent else { throw CocoaError(.fileReadCorruptFile) }
        guard let child = fixture.opened, child.configuration.websiteDataStore === fixture.view.configuration.websiteDataStore else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let original = fixture.tabs[0].id
        let childID = fixture.tabs.last!.id
        let ui: any WKUIDelegate = fixture
        ui.webViewDidClose?(fixture.view)
        precondition(fixture.closed.isEmpty, "A user-created tab must survive a content close callback")
        child.evaluateJavaScript("window.close()", completionHandler: nil)
        for _ in 0..<60 where fixture.closed.isEmpty {
            try await Task.sleep(for: .milliseconds(50))
        }
        guard fixture.closed.count == 1, fixture.closed[0].id == childID,
              fixture.closed[0].opener == original, fixture.view.url?.path == "/link" else {
            print("WebKit child close did not dismiss the exact tab and retain its opener")
            Darwin.exit(4)
        }
        ui.webViewDidClose?(child)
        precondition(fixture.closed.count == 1, "A stale close callback must not dismiss a second tab")
        print("Script closed its child; the opener remained on /link")
    }
}
