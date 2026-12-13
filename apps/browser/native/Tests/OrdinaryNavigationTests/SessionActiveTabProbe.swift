import AppKit
import WebKit

typealias TabRecord = BrowserSessionTab

@MainActor final class ActiveSessionWindow: NSWindow {
    var keyGate = true
    override var isKeyWindow: Bool { keyGate }
}

@MainActor final class SessionPage: WKWebView {
    private(set) var loadCount = 0
    override func load(_ request: URLRequest) -> WKNavigation? {
        loadCount += 1
        return super.load(request)
    }
}

@MainActor final class SessionSelections {
    func removeAll() {}
    func invalidate(tabID: UUID) {}
}

@MainActor final class SessionProducer { func close() {} }
@MainActor final class SessionFinder { func dismissIfSearching(in view: WKWebView) {} }
@MainActor final class SessionSecurity { var stringValue = "" }
@MainActor final class SessionHome: NSView {
    func updateNavigationFeedback(title: String, detail: String, isLoading: Bool) {}
    func clearNavigationFeedback() {}
}

// Only unrelated UI/teardown services are shells. Session and lifecycle methods
// below are extracted unchanged from the normal controller by the Python runner.
@MainActor final class ActiveSessionController: NSObject, WKNavigationDelegate {
    let defaults: UserDefaults
    let isPrivateWindow: Bool
    let window = ActiveSessionWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
                                     styleMask: [.titled], backing: .buffered, defer: false)
    let pageHost = NSView()
    let homeView = SessionHome(), libraryPanel = NSView(), security = SessionSecurity()
    let pageSelections = SessionSelections(), pageFinder = SessionFinder()
    var originalPagesProducer: SessionProducer?
    let providerDisplayName = "DuckDuckGo"
    var coordinator: ActiveSessionController?
    var ownedWindows: [ActiveSessionController] = []
    var ordinaryWindowActivationSequence: UInt64 = 0
    var lastOrdinaryWindowActivation: UInt64 = 0
    var sessionPersistence = BrowserSessionPersistenceSelection()
    var tabs: [TabRecord] = []
    var activeID: UUID?
    var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
    var webViews: [UUID: WKWebView] = [:]
    var homeViews: [UUID: NSView] = [:]
    var homeTabIDs = Set<UUID>(), homeOverlayTabIDs = Set<UUID>()
    var pendingTargets: [UUID: URL] = [:], retryableGETTargets: [UUID: URL] = [:]
    var failedTargets: [UUID: String] = [:]
    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var navigationStates: [UUID: Int] = [:], stoppedNavigations: [UUID: Int] = [:]
    var failedProvisionalDocuments: [UUID: Int] = [:]
    var activeNavigationIDs: [UUID: ObjectIdentifier] = [:], downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
    var pageResponses: [UUID: Int] = [:], selectedSources: [UUID: Int] = [:]
    var documentGenerations: [UUID: UInt64] = [:]
    var observedDocumentURLs: [UUID: URL] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    var documentURLObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    var documentTitleObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    var selectionReviewGeneration: UInt64 = 0
    var closedWindow = false, terminatingApp = false, showingLibrary = false
    var launchCompleted = false
    let minimumWindowSize = NSSize(width: 100, height: 100)
    var finished = Set<UUID>()

    init(defaults: UserDefaults, privateMode: Bool = false) {
        self.defaults = defaults
        isPrivateWindow = privateMode
        super.init()
    }
    func makeWebView(isPrivate: Bool) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = SessionPage(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        view.navigationDelegate = self
        return view
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard let id = webViews.first(where: { $0.value === view })?.key else { return }
        pendingTargets.removeValue(forKey: id)
        finished.insert(id)
        if activeID == id { renderFixture() }
    }
    func attachToPageHost(_ view: NSView) {
        for current in pageHost.subviews { current.removeFromSuperview() }
        pageHost.addSubview(view)
    }
    func connectionDescription(for id: UUID, url: URL) -> String { "Owned HTTP" }
    func selectSidebar(_ value: String) {}
    func updateHomeData() {}
    func buildMenu() {}
    func enforceUsableWindowFrame() {}
    func refreshChrome() {}
    func revealActiveTab() {}
    var nextAddressSearch: BrowserSearchProvider?
    func clearNextAddressSearch() { nextAddressSearch = nil }
    func recordClosedTab(_ id: UUID, at index: Int) {}
    func closeOwnedDownloads() {}
    func beginOrdinarySessionActivity() {
        (coordinator ?? self).sessionPersistence.beginOrdinarySession()
    }
    func retireWindowWebContent() {
        for view in webViews.values {
            view.navigationDelegate = nil
            view.stopLoading()
            view.removeFromSuperview()
        }
        webViews.removeAll()
    }
}

@main @MainActor enum SessionActiveTabProbe {
    static var checks = 0
    static func check(_ value: Bool, _ label: String) throws {
        guard value else { throw NSError(domain: "SessionActiveTab." + label, code: 1) }
        checks += 1
    }
    static func wait(_ controller: ActiveSessionController, for id: UUID) async throws {
        for _ in 0..<300 {
            if controller.finished.contains(id) { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "SessionActiveTab.WKRestoreTimeout", code: 1)
    }
    static func records(base: URL) -> [TabRecord] {
        ["A", "B", "C", "POST"].map {
            TabRecord(id: UUID(), url: base.appendingPathComponent($0).absoluteString,
                      title: $0, isPrivate: false, allowsAutomaticRestore: $0 != "POST")
        }
    }
    static func home(_ name: String, privateMode: Bool = false) -> TabRecord {
        TabRecord(id: UUID(), url: BrowserLocalProfile.homeURL, title: name, isPrivate: privateMode)
    }
    static func storedSelection(_ defaults: UserDefaults) -> UUID? {
        let records = BrowserLocalProfile.restoreBrowserSession(defaults: defaults)
        // Test the cold production restore, not an alternate decoder of metadata.
        let controller = ActiveSessionController(defaults: defaults)
        controller.startupFixture()
        let id = controller.activeID
        controller.retireWindowWebContent()
        return records.contains(where: { $0.id == id }) ? id : nil
    }
    static func run(phase: String, suite: String, base: URL) async throws {
        let defaults = UserDefaults(suiteName: suite)!
        if phase == "cleanup" {
            defaults.removePersistentDomain(forName: suite)
            defaults.synchronize()
            return
        }
        if phase.hasPrefix("write-") {
            defaults.removePersistentDomain(forName: suite)
            let saved = records(base: base)
            BrowserLocalProfile.persistTabs(saved, activeTabID: saved[2].id, defaults: defaults)
        }
        var selection: [String: Any] = [:]
        if phase != "boundaries" {
            let controller = ActiveSessionController(defaults: defaults)
            controller.startupFixture()
            try check(controller.tabs.map(\.title) == ["A", "B", "C", "POST"], "order-unchanged")
            try check(controller.webViews[controller.tabs[3].id] == nil, "post-not-replayed")
            let index = phase.hasSuffix("quit") ? 1 : 0
            let coldID = controller.tabs[phase.hasPrefix("write-") ? 2 : index].id
            try check(controller.activeID == coldID && Set(controller.webViews.keys) == [coldID],
                      "cold-start-created-only-selected-page")
            try await wait(controller, for: coldID)
            try check(controller.finished == [coldID] && (controller.webViews[coldID] as? SessionPage)?.loadCount == 1,
                      "cold-start-loaded-only-selected-document")
            if phase.hasPrefix("write-") {
                let target = controller.tabs[index].id
                controller.activateFixture(target)
                guard let firstView = controller.webViews[target] as? SessionPage else {
                    throw NSError(domain: "SessionActiveTab.MissingActivatedPage", code: 1)
                }
                controller.activateFixture(target)
                try await wait(controller, for: target)
                let text = try await firstView.evaluateJavaScript("document.getElementById('page').textContent") as? String
                try check(text == "/" + controller.tabs[index].title && controller.finished == [coldID, target],
                          "first-selection-loaded-background-document")
                controller.activateFixture(coldID)
                controller.activateFixture(target)
                try check(firstView === controller.webViews[target] && firstView.loadCount == 1 &&
                          (controller.webViews[coldID] as? SessionPage)?.loadCount == 1 &&
                          Set(controller.webViews.keys) == [coldID, target],
                          "repeat-selection-reuses-each-document")
                try check(controller.activeID == controller.tabs[index].id, "explicit-selection")
                if phase == "write-close" {
                    controller.windowWillClose(Notification(name: NSWindow.willCloseNotification))
                }
                controller.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
            } else {
                try check(controller.activeID == controller.tabs[index].id, "cold-selected-tab")
                try check(controller.pageHost.subviews.first === controller.webViews[controller.tabs[index].id], "selected-wk-displayed")
                let text = try await controller.webViews[controller.tabs[index].id]!.evaluateJavaScript("document.getElementById('page').textContent") as? String
                try check(text == (index == 1 ? "/B" : "/A"), "selected-document")
                controller.retireWindowWebContent()
            }
            selection = ["selectedID": controller.activeID!.uuidString,
                         "selectedTitle": controller.tabs[index].title,
                         "persistedSelectedID": defaults.string(forKey: "activeTabID") ?? "ABSENT"]
        } else {
            try boundaries(defaults, base: base)
        }
        defaults.synchronize()
        let result: [String: Any] = ["status": "PASS", "phase": phase, "checks": checks,
                                   "selection": selection]
        print("RESULT " + String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
    }
    static func boundaries(_ defaults: UserDefaults, base: URL) throws {
        let a = home("one"), b = home("two"), c = home("three")
        BrowserLocalProfile.persistTabs([a, b, c], defaults: defaults)
        try check(storedSelection(defaults) == c.id, "legacy-array-fallback")
        defaults.set(UUID().uuidString, forKey: "activeTabID")
        try check(storedSelection(defaults) == c.id, "stale-id-fallback")
        defaults.set(4, forKey: "activeTabID")
        try check(storedSelection(defaults) == c.id, "wrong-type-fallback")
        let filteredPrivate = home("not-restored", privateMode: true)
        defaults.set(try JSONEncoder().encode([a, filteredPrivate, c]), forKey: "tabs")
        defaults.set(filteredPrivate.id.uuidString, forKey: "activeTabID")
        try check(storedSelection(defaults) == c.id &&
                  !BrowserLocalProfile.restoreBrowserSession(defaults: defaults).contains(where: { $0.id == filteredPrivate.id }),
                  "private-metadata-not-restored")

        let launching = ActiveSessionController(defaults: defaults)
        let beforeLaunch = defaults.data(forKey: "tabs")
        let beforeLaunchSelection = defaults.string(forKey: "activeTabID")
        launching.windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification))
        try check(defaults.data(forKey: "tabs") == beforeLaunch &&
                  defaults.string(forKey: "activeTabID") == beforeLaunchSelection,
                  "startup-key-event-before-restore-does-not-erase")

        let root = ActiveSessionController(defaults: defaults)
        root.tabs = [a, b]
        root.homeTabIDs = [a.id, b.id]
        let other = ActiveSessionController(defaults: defaults)
        other.coordinator = root
        other.tabs = [c]
        other.homeTabIDs = [c.id]
        other.window.keyGate = false
        root.ownedWindows = [other]
        root.activateFixture(a.id)
        other.activateFixture(c.id)
        other.persistFixture()
        try check(storedSelection(defaults) == a.id, "background-window-does-not-steal")
        root.window.keyGate = false
        other.window.keyGate = true
        other.launchCompleted = true
        other.windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification))
        try check(storedSelection(defaults) == c.id, "key-ordinary-window-wins")

        let secret = home("private", privateMode: true)
        let privateWindow = ActiveSessionController(defaults: defaults, privateMode: true)
        privateWindow.coordinator = root
        privateWindow.tabs = [secret]
        privateWindow.homeTabIDs = [secret.id]
        root.ownedWindows.append(privateWindow)
        other.window.keyGate = false
        let beforeActive = defaults.string(forKey: "activeTabID")
        root.activateFixture(b.id)
        root.activateFixture(a.id)
        try check(defaults.string(forKey: "activeTabID") == beforeActive,
                  "background-activation-while-private-key-retains-ordinary-selection")
        let before = defaults.data(forKey: "tabs")
        privateWindow.activateFixture(secret.id)
        privateWindow.persistFixture()
        privateWindow.windowWillClose(Notification(name: NSWindow.willCloseNotification))
        try check(defaults.data(forKey: "tabs") == before && defaults.string(forKey: "activeTabID") == beforeActive,
                  "private-selection-close-no-profile-write")

        other.windowWillClose(Notification(name: NSWindow.willCloseNotification))
        try check(storedSelection(defaults) == a.id, "surviving-window-selection")
        root.window.keyGate = true
        root.activateFixture(a.id)
        root.closeFixture(a.id)
        try check(root.activeID == b.id && storedSelection(defaults) == b.id, "close-active-persists-neighbor")
        root.clearFixture()
        root.activateFixture(b.id)
        root.persistFixture()
        root.windowWillClose(Notification(name: NSWindow.willCloseNotification))
        root.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
        try check(BrowserLocalProfile.restoreBrowserSession(defaults: defaults).isEmpty &&
                  defaults.string(forKey: "activeTabID") == nil, "clear-selection-close-quit-no-resurrection")
        root.closedWindow = false
        root.terminatingApp = false
        root.beginOrdinarySessionActivity()
        root.activateFixture(b.id)
        try check(storedSelection(defaults) == b.id, "explicit-new-ordinary-activity-resumes")

        // A stored loopback search is a fresh consent boundary even when an older
        // profile marked its previous GET safe to restore.
        let local = TabRecord(id: UUID(), url: base.absoluteString + "/?q=owned", title: "Local search",
                              isPrivate: false, allowsAutomaticRestore: true)
        BrowserLocalProfile.persistTabs([a, local], activeTabID: a.id, defaults: defaults)
        let localWindow = ActiveSessionController(defaults: defaults)
        localWindow.startupFixture()
        localWindow.activateFixture(local.id)
        try check(localWindow.webViews.isEmpty && localWindow.tabs.last?.allowsAutomaticRestore == false &&
                  localWindow.pageHost.subviews.first === localWindow.homeView,
                  "selecting-saved-local-query-still-requires-consent")

        // A selected form/legacy tab is a native saved-page placeholder. Persisting
        // selection must neither reinterpret it as a safe GET nor issue any request.
        for replayPermission: Bool? in [false, nil] {
            let form = TabRecord(id: UUID(), url: "http://127.0.0.1:1/not-requested",
                                 title: "Saved form", isPrivate: false,
                                 allowsAutomaticRestore: replayPermission)
            let saved = ActiveSessionController(defaults: defaults)
            saved.tabs = [a, form, c]
            saved.homeTabIDs = [a.id, c.id]
            saved.activateFixture(form.id)
            saved.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
            let restored = ActiveSessionController(defaults: defaults)
            restored.startupFixture()
            try check(restored.activeID == form.id && restored.webViews.isEmpty &&
                      restored.pageHost.subviews.first === restored.homeView,
                      "unsafe-or-unknown-selected-placeholder-no-replay")
            try check(restored.tabs[1].allowsAutomaticRestore == replayPermission,
                      "request-permission-tristate-retained")
        }
    }
    static func main() {
        _ = NSApplication.shared
        let arguments = CommandLine.arguments
        Task { @MainActor in
            do {
                try await run(phase: arguments[1], suite: arguments[2], base: URL(string: arguments[3])!)
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("FAIL \(error)\n".utf8))
                exit(1)
            }
        }
        NSApplication.shared.run()
    }
}
