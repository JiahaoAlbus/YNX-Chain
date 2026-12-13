import AppKit
import WebKit

typealias TabRecord = BrowserSessionTab
typealias BrowserController = ExternalWindowController

// The production call to NSApp.activate is observed, never sent to the desktop.
@MainActor final class ActivationSpy {
    var calls = 0
    func activate(ignoringOtherApps: Bool) { calls += 1 }
}
@MainActor let NSApp = ActivationSpy()

@MainActor final class ExternalWindow: NSWindow {
    weak var owner: ExternalWindowController?
    var keyGate = false, minimizedGate = false
    var frontCalls = 0, deminiaturizeCalls = 0
    override var isKeyWindow: Bool { keyGate }
    override var isMiniaturized: Bool { minimizedGate }
    override func makeKeyAndOrderFront(_ sender: Any?) {
        frontCalls += 1
        owner?.becomeKeyFixture()
    }
    override func deminiaturize(_ sender: Any?) {
        deminiaturizeCalls += 1
        minimizedGate = false
    }
}
@MainActor final class ExternalAuditSpy {
    var codes: [String] = []
    func error(_ message: String) { codes.append(message) }
}

@MainActor final class ExternalWindowController: NSObject, WKNavigationDelegate {
    let isPrivateWindow: Bool
    weak var coordinator: ExternalWindowController?
    var ownedWindows: [ExternalWindowController] = []
    var ordinaryWindowActivationSequence: UInt64 = 0
    var lastOrdinaryWindowActivation: UInt64 = 0
    var closedWindow = false, launchCompleted = false
    var queuedExternalNavigations: [URL] = []
    let auditLogger = ExternalAuditSpy()
    let window = ExternalWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
                                styleMask: [.titled], backing: .buffered, defer: false)
    let minimumWindowSize = NSSize(width: 100, height: 100)
    let pageHost = NSView()
    var tabs: [TabRecord] = []
    var activeID: UUID?
    var documentGenerations: [UUID: UInt64] = [:]
    var pendingTargets: [UUID: URL] = [:]
    var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
    var nextAddressSearch: SearchEngineChoice?
    var searchPresentationUpdates = 0
    func refreshSearchPresentation() { searchPresentationUpdates += 1 }
    var webViews: [UUID: WKWebView] = [:]
    var showingLibrary = false
    var walletCallbacks: [URL] = []
    var finished = 0

    init(privateWindow: Bool = false, coordinator: ExternalWindowController? = nil) {
        isPrivateWindow = privateWindow
        self.coordinator = coordinator
        super.init()
        window.owner = self
        let home = TabRecord(id: UUID(), url: BrowserLocalProfile.homeURL,
                             title: privateWindow ? "Private Home" : "Home", isPrivate: privateWindow)
        tabs = [home]
        activeID = home.id
    }
    func becomeKeyFixture() {
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows { controller.window.keyGate = false }
        window.keyGate = true
        windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification))
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        becomeKeyFixture()
        completeLaunchFixture()
    }
    func makeWebView(isPrivate: Bool) -> WKWebView {
        precondition(!isPrivate && !isPrivateWindow, "External links must use Standard")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        view.navigationDelegate = self
        return view
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { finished += 1 }
    func buildMenu() {}
    func persistTabs() {}
    func enforceUsableWindowFrame() {}
    func beginOrdinarySessionActivity() {}
    func refreshChrome() {}
    func revealActiveTab() {}
    func renderActivePage() {
        for view in pageHost.subviews { view.removeFromSuperview() }
        if let id = activeID, let view = webViews[id] { pageHost.addSubview(view) }
    }
    func handleWalletCallback(_ url: URL) { walletCallbacks.append(url) }
    func retireFixture() {
        for view in webViews.values {
            view.navigationDelegate = nil
            view.stopLoading()
            view.removeFromSuperview()
        }
        webViews.removeAll()
    }
}

@main @MainActor enum ExternalWindowSelectionProbe {
    static var checks = 0
    static func check(_ value: Bool, _ label: String) throws {
        guard value else { throw NSError(domain: "ExternalWindowSelection." + label, code: 1) }
        checks += 1
    }
    static func deliver(_ path: String, base: URL, from root: ExternalWindowController,
                        expected target: ExternalWindowController) async throws {
        let counts = ([root] + root.ownedWindows).map { ($0, $0.tabs.count, $0.window.frontCalls, $0.activeID) }
        let finish = target.finished
        let updates = target.searchPresentationUpdates
        target.nextAddressSearch = .init(tab: target.activeID!, provider: nil)
        root.application(NSApplication.shared, open: [base.appendingPathComponent(path)])
        try check(target.nextAddressSearch == nil && target.searchPresentationUpdates == updates + 1,
                  "new-tab-cleared-old-one-shot-choice-" + path)
        try check(target.tabs.last?.url == base.appendingPathComponent(path).absoluteString,
                  "external-link-target-" + path)
        try check(target.tabs.count == counts.first(where: { $0.0 === target })!.1 + 1 &&
                  target.activeID != counts.first(where: { $0.0 === target })!.3,
                  "new-tab-in-target-" + path)
        try check(target.window.frontCalls == counts.first(where: { $0.0 === target })!.2 + 1,
                  "only-target-brought-forward-" + path)
        for (controller, count, fronts, active) in counts where controller !== target {
            try check(controller.tabs.count == count && controller.window.frontCalls == fronts && controller.activeID == active,
                      "other-window-untouched-" + path)
        }
        for _ in 0..<250 {
            if target.finished > finish { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        try check(target.finished == finish + 1, "real-wk-finished-" + path)
        let view = target.webViews[target.activeID!]!
        let text = try await view.evaluateJavaScript("document.getElementById('page').textContent") as? String
        try check(text == "/" + path && target.pageHost.subviews.first === view &&
                  !view.configuration.websiteDataStore.isPersistent, "visible-wk-target-" + path)
        target.retireFixture()
    }
    static func run(base: URL) async throws {
        let root = ExternalWindowController()
        let first = ExternalWindowController(coordinator: root)
        let second = ExternalWindowController(coordinator: root)
        let secret = ExternalWindowController(privateWindow: true, coordinator: root)
        root.ownedWindows = [first, second, secret]
        for controller in [root, first, second, secret] { controller.launchCompleted = true }
        root.becomeKeyFixture()
        first.becomeKeyFixture()
        second.becomeKeyFixture()
        try await deliver("warm-key", base: base, from: root, expected: second)

        first.becomeKeyFixture()
        root.becomeKeyFixture()
        secret.becomeKeyFixture()
        try await deliver("recent-root", base: base, from: root, expected: root)
        second.becomeKeyFixture()
        first.becomeKeyFixture()
        secret.becomeKeyFixture()
        try await deliver("recent-child", base: base, from: root, expected: first)

        first.window.minimizedGate = true
        secret.becomeKeyFixture()
        try await deliver("minimized", base: base, from: root, expected: first)
        try check(first.window.deminiaturizeCalls == 1, "recent-minimized-deminiaturized")

        // Creation order is second, but root is the most recent surviving ordinary
        // window. Closing the MRU must not fall back to the newest-created child.
        root.becomeKeyFixture()
        first.becomeKeyFixture()
        first.closedWindow = true
        root.ownedWindows.removeAll { $0 === first }
        secret.becomeKeyFixture()
        try await deliver("closed-mru", base: base, from: root, expected: root)
        let normalFronts = root.window.frontCalls
        secret.becomeKeyFixture()
        secret.showOrdinaryFixture()
        try check(root.window.frontCalls == normalFronts + 1 && secret.tabs.count == 1,
                  "standard-window-action-retains-private-boundary")
        secret.becomeKeyFixture()
        root.window.minimizedGate = true
        let beforeReopen = root.window.frontCalls
        let handled = root.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false)
        try check(handled && root.window.frontCalls == beforeReopen + 1 && !root.window.isMiniaturized,
                  "dock-reopen-uses-recent-standard")
        _ = root.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: true)
        try check(root.window.frontCalls == beforeReopen + 1, "visible-dock-reopen-does-not-steal")

        // A private-only coordinator must create a normal window, never turn the
        // external URL into a private tab or mutate the private Home.
        let privateRoot = ExternalWindowController(privateWindow: true)
        privateRoot.launchCompleted = true
        privateRoot.becomeKeyFixture()
        privateRoot.application(NSApplication.shared, open: [base.appendingPathComponent("new-standard")])
        guard let standard = privateRoot.ownedWindows.last else {
            throw NSError(domain: "ExternalWindowSelection.no-standard-created", code: 1)
        }
        for _ in 0..<250 {
            if standard.finished == 1 { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        try check(!standard.isPrivateWindow && standard.finished == 1 && privateRoot.tabs.count == 1,
                  "private-only-creates-standard")
        standard.retireFixture()

        let bounded = ExternalWindowController()
        bounded.application(NSApplication.shared, open: (0..<20).map { base.appendingPathComponent("queued-\($0)") })
        try check(bounded.queuedExternalNavigations.count == 16 && bounded.webViews.isEmpty,
                  "cold-queue-bounded-with-no-request")
        let cold = ExternalWindowController()
        cold.application(NSApplication.shared, open: [base.appendingPathComponent("cold-one"), base.appendingPathComponent("cold-two")])
        try check(cold.tabs.count == 1 && cold.queuedExternalNavigations.count == 2,
                  "cold-event-kept-before-launch")
        cold.becomeKeyFixture()
        cold.completeLaunchFixture()
        for _ in 0..<250 {
            if cold.finished == 2 { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        try check(cold.finished == 2 && cold.tabs.count == 3 && cold.queuedExternalNavigations.isEmpty &&
                  cold.tabs.dropFirst().map(\.url) == ["cold-one", "cold-two"].map { base.appendingPathComponent($0).absoluteString },
                  "exact-production-cold-queue-drain")
        cold.retireFixture()

        let callback = URL(string: BrowserWalletCallbackBindings.macOS.callback + "?code=owned-test")!
        let beforeCount = root.tabs.count
        root.application(NSApplication.shared, open: [callback, base.appendingPathComponent("must-not-request")])
        try check(root.tabs.count == beforeCount && root.walletCallbacks.isEmpty,
                  "mixed-wallet-batch-rejected")
        root.application(NSApplication.shared, open: [callback])
        try check(root.walletCallbacks == [callback] && root.tabs.count == beforeCount,
                  "single-wallet-keeps-existing-callback-boundary")
        root.application(NSApplication.shared, open: [URL(string: "file:///not-read")!, URL(string: "https://user:secret@example.invalid/")!])
        try check(root.tabs.count == beforeCount, "unsafe-external-inputs-rejected")
        root.becomeKeyFixture()
        try await deliver("after-invalid", base: base, from: root, expected: root)
        try check(secret.tabs.count == 1 && secret.webViews.isEmpty, "private-never-received-external-url")
        let result: [String: Any] = ["status": "PASS", "checks": checks,
                                   "activationSpyCalls": NSApp.calls, "walletDispatches": root.walletCallbacks.count,
                                   "privateExternalRequests": 0, "coldQueueDrained": true]
        print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
    }
    static func main() {
        _ = NSApplication.shared
        Task { @MainActor in
            do {
                try await run(base: URL(string: CommandLine.arguments[1])!)
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("FAIL \(error)\n".utf8))
                exit(1)
            }
        }
        NSApplication.shared.run()
    }
}
