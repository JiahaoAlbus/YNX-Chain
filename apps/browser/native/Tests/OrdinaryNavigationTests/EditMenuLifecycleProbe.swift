import AppKit
import WebKit

// Only key/visibility gates are provided by the fixture. The window stays unordered,
// and no application activation or user pasteboard access occurs.
@MainActor final class MenuProbeWindow: NSWindow {
    var keyGate = true
    var visibilityGate = true
    override var isKeyWindow: Bool { keyGate }
    override var isVisible: Bool { visibilityGate }
}

@MainActor final class MenuProbeSelections {
    func invalidate(tabID: UUID) {}
}
@MainActor final class MenuProbeSecurity { var stringValue = "" }

@MainActor final class ActualMenuController: NSObject, NSMenuItemValidation {
    var closedTabs = BrowserClosedTabs()
    func recordClosedTab(_ id: UUID, at index: Int) {}
    func canReopenClosedTab() -> Bool { false }
    @objc func reopenClosedTab() {}

    var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func updateLoadingControl() {}
    @objc func stopLoading() {}
    func stoppableWebView() -> WKWebView? { nil }

    struct Tab {
        let id: UUID
        var crashed = false
    }
    let window = MenuProbeWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 500),
                                 styleMask: .borderless, backing: .buffered, defer: false)
    let pageHost = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
    let pageFinder = BrowserPageFinder()
    let pageSelections = MenuProbeSelections(), security = MenuProbeSecurity()
    var tabs: [Tab] = [], activeID: UUID?
    var localResultPanels: [UUID: BrowserLocalSearchPanel] = [:]
    var webViews: [UUID: WKWebView] = [:], homeViews: [UUID: NSView] = [:]
    var homeTabIDs = Set<UUID>(), homeOverlayTabIDs = Set<UUID>()
    var pendingTargets: [UUID: URL] = [:], retryableGETTargets: [UUID: URL] = [:]
    var failedTargets: [UUID: String] = [:]
    var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
    var activeNavigationIDs: [UUID: ObjectIdentifier] = [:], downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
    var documentGenerations: [UUID: UInt64] = [:], observedDocumentURLs: [UUID: String] = [:]
    var pageResponses: [UUID: (url: URL, status: Int)] = [:]
    var documentURLObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    var documentTitleObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    var isPrivateWindow = false
    var closedWindow = false, terminatingApp = false, showingLibrary = false
    var launchFrameGuard: Timer?, privateStore: WKWebsiteDataStore?
    var wronglyIntercepted = 0
    override init() {
        super.init()
        window.isReleasedWhenClosed = false
        window.contentView!.addSubview(pageHost)
    }
    func index(for view: WKWebView) -> Int? { tabs.firstIndex { webViews[$0.id] === view } }
    func persistTabs() {}
    func refreshChrome() {}
    func clearNextAddressSearch() {} // The Edit menu fixture has no search-engine controls.
    func renderActivePage() {}
    func openHomeTab(isPrivate: Bool, beginsSession: Bool = true) { activeID = nil }
    func activate(_ id: UUID) { activeID = id }
    @objc func selectNextTab() {}
    @objc func selectPreviousTab() {}
    @objc func selectNumberedTab(_ sender: NSMenuItem) {}
    // A controller that responds to these must still not capture standard responder actions.
    @objc func copy(_ sender: Any?) { wronglyIntercepted += 1 }
    @objc func undo(_ sender: Any?) { wronglyIntercepted += 1 }
    @objc func terminate(_ sender: Any?) { wronglyIntercepted += 1 }
}

@MainActor final class ClipboardFreeResponder: NSResponder {
    var operations: [String] = []
    @objc func undo(_ sender: Any?) { operations.append("undo:") }
    @objc func redo(_ sender: Any?) { operations.append("redo:") }
    @objc func cut(_ sender: Any?) { operations.append("cut:") }
    @objc func copy(_ sender: Any?) { operations.append("copy:") }
    @objc func paste(_ sender: Any?) { operations.append("paste:") }
    override func selectAll(_ sender: Any?) { operations.append("selectAll:") }
}

@MainActor final class MenuPageDriver: NSObject, WKNavigationDelegate {
    unowned let controller: ActualMenuController
    var finishes = 0
    init(_ controller: ActualMenuController) { self.controller = controller }
    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        controller.webView(view, didStartProvisionalNavigation: navigation)
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { finishes += 1 }
}

@main @MainActor enum EditMenuLifecycleProbe {
    static func check(_ value: Bool, _ message: String) throws {
        guard value else { throw NSError(domain: "EditMenu." + message, code: 1) }
    }
    static func wait(_ label: String, _ predicate: () async throws -> Bool) async throws {
        for _ in 0..<250 {
            if try await predicate() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "EditMenuWait." + label, code: 1)
    }
    static func descendants(_ view: NSView) -> [NSView] {
        view.subviews.flatMap { [$0] + descendants($0) }
    }
    static func findField(_ controller: ActualMenuController) -> NSTextField? {
        descendants(controller.window.contentView!).compactMap { $0 as? NSTextField }
            .first { $0.placeholderString == "Find on Page" }
    }
    static func selected(_ view: WKWebView) async throws -> String {
        try await view.evaluateJavaScript("document.getSelection()?.anchorNode?.parentElement?.id ?? ''") as? String ?? ""
    }
    static func key(_ text: String, shift: Bool = false, menu: NSMenu, window: NSWindow) -> Bool {
        let flags: NSEvent.ModifierFlags = shift ? [.command, .shift] : [.command]
        let characters = shift ? text.uppercased() : text
        let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
                                    windowNumber: window.windowNumber, context: nil, characters: characters,
                                    charactersIgnoringModifiers: text, isARepeat: false,
                                    keyCode: text == "f" ? 3 : 5)!
        return menu.performKeyEquivalent(with: event)
    }

    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let c = ActualMenuController()
        let menu = c.editMenuFixture()
        let quit = NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        BrowserPendingSaveQuitShortcut.configureQuitItem(quit, application: NSApp)
        let root = NSMenu()
        let editRoot = NSMenuItem()
        editRoot.submenu = menu
        root.addItem(editRoot)
        root.addItem(quit)
        c.bindFixture(root)
        let responder = ClipboardFreeResponder()
        let standard: [(String, String, NSEvent.ModifierFlags)] = [
            ("Undo", "undo:", .command), ("Redo", "redo:", [.command, .shift]),
            ("Cut", "cut:", .command), ("Copy", "copy:", .command),
            ("Paste", "paste:", .command), ("Select All", "selectAll:", .command)
        ]
        for (title, selector, flags) in standard {
            let item = menu.items.first { $0.title == title }!
            try check(item.target == nil && item.action == NSSelectorFromString(selector)
                      && item.keyEquivalentModifierMask == flags, "responder-target-" + title)
            try check(responder.tryToPerform(item.action!, with: item), "responder-action-" + title)
        }
        try check(responder.operations == standard.map { $0.1 } && c.wronglyIntercepted == 0,
                  "first-responder-actions")
        try check(quit.target as? NSApplication === NSApp && quit.keyEquivalent == "q"
                  && quit.keyEquivalentModifierMask == .command, "quit-target-preserved")

        let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 100, height: 25))
        c.window.contentView!.addSubview(text)
        text.allowsUndo = true
        text.string = "owned"
        text.setSelectedRange(NSRange(location: 5, length: 0))
        text.undoManager!.beginUndoGrouping()
        text.insertText(" edited", replacementRange: NSRange(location: NSNotFound, length: 0))
        text.undoManager!.endUndoGrouping()
        try check(text.string == "owned edited", "real-text-edit")
        try check(text.tryToPerform(NSSelectorFromString("undo:"), with: nil) && text.string == "owned",
                  "real-text-undo")
        try check(text.tryToPerform(NSSelectorFromString("redo:"), with: nil) && text.string == "owned edited",
                  "real-text-redo")
        text.removeFromSuperview()

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: c.pageHost.bounds, configuration: config)
        let id = UUID()
        c.tabs = [.init(id: id)]
        c.activeID = id
        c.webViews[id] = view
        c.attachFixture(view)
        let driver = MenuPageDriver(c)
        view.navigationDelegate = driver
        view.loadHTMLString("<p id='first'>Mercury</p><p id='second'>mercury</p>",
                            baseURL: URL(string: "http://127.0.0.1/owned-menu"))
        try await wait("owned-html") { driver.finishes == 1 }
        let find = menu.items.first { $0.title == "Find in Page…" }!
        try check(c.validateMenuItem(find), "ready-find-enabled")
        try check(key("f", menu: menu, window: c.window), "command-f-dispatch")
        let field = findField(c)!
        try check(c.window.makeFirstResponder(field), "find-field-responder")
        let editor = field.currentEditor() as! NSTextView
        editor.insertText("mercury", replacementRange: editor.selectedRange())
        try await wait("first-menu-match") { try await selected(view) == "first" }
        try check(key("g", menu: menu, window: c.window), "command-g-dispatch")
        try await wait("next-menu-match") { try await selected(view) == "second" }
        try check(key("g", shift: true, menu: menu, window: c.window), "shift-command-g-dispatch")
        try await wait("previous-menu-match") { try await selected(view) == "first" }

        for reason in ["home", "library", "pending", "failed", "crashed", "inactive", "invisible", "closed", "terminating", "hidden"] {
            switch reason {
            case "home": c.homeOverlayTabIDs.insert(id)
            case "library": c.showingLibrary = true
            case "pending": c.pendingTargets[id] = view.url
            case "failed": c.failedTargets[id] = "owned failure"
            case "crashed": c.tabs[0].crashed = true
            case "inactive": c.window.keyGate = false
            case "invisible": c.window.visibilityGate = false
            case "closed": c.closedWindow = true
            case "terminating": c.terminatingApp = true
            default: view.isHidden = true
            }
            try check(!c.validateMenuItem(find), "find-denied-" + reason)
            c.homeOverlayTabIDs.removeAll()
            c.showingLibrary = false
            c.pendingTargets.removeAll()
            c.failedTargets.removeAll()
            c.tabs[0].crashed = false
            c.window.keyGate = true
            c.window.visibilityGate = true
            c.closedWindow = false
            c.terminatingApp = false
            view.isHidden = false
        }

        let other = WKWebView(frame: .zero, configuration: config)
        let otherID = UUID()
        c.tabs.append(.init(id: otherID))
        c.webViews[otherID] = other
        let otherDriver = MenuPageDriver(c)
        other.navigationDelegate = otherDriver
        other.loadHTMLString("<p>other</p>", baseURL: URL(string: "http://127.0.0.1/other"))
        try await wait("background-load") { otherDriver.finishes == 1 }
        try check(findField(c) === field, "background-start-kept-foreground-find")
        c.closeFixture(otherID)
        try check(findField(c) === field, "background-close-kept-foreground-find")
        c.attachFixture(NSView())
        try check(findField(c) == nil, "native-surface-dismiss")
        c.attachFixture(view)
        _ = key("f", menu: menu, window: c.window)
        try check(findField(c)?.stringValue == "", "new-find-does-not-reuse-query")
        view.loadHTMLString("<p>new document</p>", baseURL: URL(string: "http://127.0.0.1/new"))
        try await wait("new-main-document") { driver.finishes == 2 }
        try check(findField(c) == nil, "main-navigation-dismiss")
        _ = key("f", menu: menu, window: c.window)
        c.windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification))
        try check(findField(c) == nil, "window-resign-dismiss")
        _ = key("f", menu: menu, window: c.window)
        c.failureFixture(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut), view: view)
        try check(findField(c) == nil, "failure-dismiss")
        c.failedTargets.removeAll()
        c.pendingTargets.removeAll()
        _ = key("f", menu: menu, window: c.window)
        c.webViewWebContentProcessDidTerminate(view)
        try check(findField(c) == nil, "process-termination-dismiss")
        c.failedTargets.removeAll()
        c.pendingTargets.removeAll()
        c.tabs[0].crashed = false
        _ = key("f", menu: menu, window: c.window)
        c.closeFixture(id)
        try check(findField(c) == nil, "active-tab-close-dismiss")
        c.retireFixture()
        print("RESULT {\"status\":\"PASS\",\"clipboardRead\":false,\"clipboardWritten\":false,\"actualAppKitUndoRedo\":true,\"actualWKMenuFindKeys\":true,\"backgroundIsolation\":true,\"visibleGUI\":false}")
    }
}
