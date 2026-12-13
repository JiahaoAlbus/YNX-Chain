import AppKit
import WebKit

// Only key/visibility gates are provided by the fixture. The window stays unordered,
// and no application activation or user pasteboard access occurs.
@MainActor final class TabProbeWindow: NSWindow {
    var keyGate = true
    var visibilityGate = true
    override var isKeyWindow: Bool { keyGate }
    override var isVisible: Bool { visibilityGate }
    var sheetGate: NSWindow?
    override var attachedSheet: NSWindow? { sheetGate }
}

@MainActor final class TabProbeSelections {
    func invalidate(tabID: UUID) {}
}
@MainActor final class TabProbeSecurity { var stringValue = "" }

@MainActor final class ActualTabController: NSObject, NSMenuItemValidation, NSTextFieldDelegate {
    let searchProvider = try! BrowserSearchProvider(name: "Test Search", template: "https://search.example/?q={query}")
    var lastTabStrip: [PresentedTab] = []
    var nextAddressSearch: SearchEngineChoice?
    struct ProbePreferences {
        var embedded = false
        func bool(forKey key: String) -> Bool {
            precondition(key == "ordinaryEmbeddedSearch")
            return embedded
        }
    }
    var defaults = ProbePreferences()
    let effectiveLocalPort: UInt16? = nil
    func refreshSearchPresentation() {}
    // Record only the destination selected by the actual address submission.
    // No search request or Tor window can leave this fixture.
    func validTorOnion(_ input: String) -> Bool { preconditionFailure("Unexpected Tor address") }
    func offerTorForOnion(_ input: String) { preconditionFailure("Unexpected Tor window") }
    var dispatches: [(text: String, embedded: Bool, provider: BrowserSearchProvider?)] = []
    var allowDispatch = true
    func navigate(_ input: String, provider: BrowserSearchProvider?, embedded: Bool) -> Bool {
        dispatches.append((input, embedded, provider))
        return allowDispatch
    }
    var addressFeedback: (previous: String, hint: String)?
    var submissions: [String] = []
    @objc func addressSubmitted(_ sender: NSTextField) { submissions.append(sender.stringValue) }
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
        var title = "Owned"
        var url = "http://127.0.0.1/owned"
        var isPrivate = false
    }
    let window = TabProbeWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 500),
                                 styleMask: .borderless, backing: .buffered, defer: false)
    let pageHost = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
    let pageFinder = BrowserPageFinder()
    let address = BrowserAddressField()
    let tabStrip = NSStackView()
    let scroll = NSScrollView(frame: NSRect(x: 0, y: 450, width: 430, height: 45))
    let pageSelections = TabProbeSelections(), security = TabProbeSecurity()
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
    let popupOpeners = NSMapTable<WKWebView, NSUUID>.weakToStrongObjects()
    override init() {
        super.init()
        window.isReleasedWhenClosed = false
        window.contentView!.addSubview(pageHost)
        tabStrip.orientation = .horizontal
        tabStrip.alignment = .centerY
        tabStrip.spacing = 2
        tabStrip.translatesAutoresizingMaskIntoConstraints = true
        scroll.documentView = tabStrip
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        window.contentView!.addSubview(scroll)
        address.frame = NSRect(x: 0, y: 410, width: 430, height: 30)
        address.delegate = self
        address.target = self
        address.action = #selector(addressSubmitted(_:))
        window.contentView!.addSubview(address)
    }
    func index(for view: WKWebView) -> Int? { tabs.firstIndex { webViews[$0.id] === view } }
    func persistTabs() {}
    func refreshChrome() {
        guard let id = activeID, let tab = tabs.first(where: { $0.id == id }) else { return }
        address.displayLocation(tab.url, for: id)
        refreshTabStripFixture()
    }
    func renderActivePage() {
        guard let id = activeID, let view = webViews[id] else { return }
        attachFixture(view)
    }
    func openHomeTab(isPrivate: Bool, beginsSession: Bool = true) { activeID = nil }
    @objc func findInPage() {}
    @objc func findNext() {}
    @objc func findPrevious() {}
    func findablePage() -> WKWebView? { nil }
    // A controller that responds to these must still not capture standard responder actions.
    @objc func copy(_ sender: Any?) { wronglyIntercepted += 1 }
    @objc func undo(_ sender: Any?) { wronglyIntercepted += 1 }
    @objc func terminate(_ sender: Any?) { wronglyIntercepted += 1 }
}


@MainActor final class TabPageDriver: NSObject, WKNavigationDelegate {
    var finishes = 0
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { finishes += 1 }
}

@main @MainActor enum TabNavigationProbe {
    static func check(_ condition: Bool, _ label: String) throws {
        guard condition else { throw NSError(domain: "TabNavigation." + label, code: 1) }
    }
    static func key(_ characters: String, modifiers: NSEvent.ModifierFlags,
                    menu: NSMenu, window: NSWindow, keyCode: UInt16 = 0) -> Bool {
        let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
                                    timestamp: 0, windowNumber: window.windowNumber, context: nil,
                                    characters: characters, charactersIgnoringModifiers: characters,
                                    isARepeat: false, keyCode: keyCode)!
        return menu.performKeyEquivalent(with: event)
    }
    static func visibleActive(_ c: ActualTabController) -> Bool {
        guard let id = c.activeID,
              let pill = c.tabStrip.arrangedSubviews.first(where: {
                  $0.subviews.contains { ($0 as? TabButton)?.tabID == id }
              }) else { return false }
        return c.scroll.contentView.bounds.contains(pill.frame)
    }
    static func closeThroughButton(_ id: UUID, controller: ActualTabController) throws {
        let buttons = controller.tabStrip.arrangedSubviews.flatMap { $0.subviews }
            .compactMap { $0 as? TabCloseButton }
        guard let button = buttons.first(where: { $0.tabID == id }) else {
            throw NSError(domain: "TabNavigation.missing-close-button", code: 1)
        }
        button.performClick(nil)
        try check(!controller.tabs.contains(where: { $0.id == id }), "close-button-action")
    }
    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        try checkAddressChoice()
        let c = ActualTabController()
        let menu = c.tabMenuFixture()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let driver = TabPageDriver()
        var ids: [UUID] = []
        for index in 0..<10 {
            let id = UUID()
            ids.append(id)
            let view = WKWebView(frame: c.pageHost.bounds, configuration: config)
            view.navigationDelegate = driver
            c.tabs.append(.init(id: id, title: "Owned \(index)", url: "http://127.0.0.1/owned/\(index)"))
            c.webViews[id] = view
            view.loadHTMLString("<title>Owned \(index)</title><input id='draft' value='retained-\(index)'>",
                                baseURL: URL(string: "http://127.0.0.1/owned/\(index)"))
        }
        for _ in 0..<250 {
            if driver.finishes == 10 { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        try check(driver.finishes == 10, "ten-real-wk-documents")
        c.activateFixture(ids[0])
        try check(key("\t", modifiers: .control, menu: menu, window: c.window, keyCode: 48), "control-tab")
        try check(c.activeID == ids[1], "next-selected-second")
        try check(key("\u{19}", modifiers: [.control, .shift], menu: menu, window: c.window, keyCode: 48), "control-shift-tab")
        try check(c.activeID == ids[0], "previous-selected-first")
        try check(key("\u{19}", modifiers: [.control, .shift], menu: menu, window: c.window, keyCode: 48), "previous-wrap-key")
        try check(c.activeID == ids[9] && visibleActive(c), "previous-wrap-revealed-last")
        for number in 1...8 {
            try check(key(String(number), modifiers: .command, menu: menu, window: c.window), "number-key")
            try check(c.activeID == ids[number - 1] && visibleActive(c), "number-selected-visible")
        }
        _ = key("9", modifiers: .command, menu: menu, window: c.window)
        try check(c.activeID == ids[9] && visibleActive(c), "nine-selected-last")
        let countsBefore = driver.finishes
        for (index, id) in ids.enumerated() {
            let draft = try await c.webViews[id]!.evaluateJavaScript("document.getElementById('draft').value") as? String
            try check(draft == "retained-\(index)", "same-live-wk-draft")
        }
        try check(driver.finishes == countsBefore, "no-reload-for-tab-switch")
        c.scroll.contentView.scroll(to: .zero)
        c.scroll.reflectScrolledClipView(c.scroll.contentView)
        let unchangedPills = c.tabStrip.arrangedSubviews.map(ObjectIdentifier.init)
        c.refreshChrome()
        try check(c.tabStrip.arrangedSubviews.map(ObjectIdentifier.init) == unchangedPills, "unchanged-tab-buttons-retained")
        try check(c.scroll.contentView.bounds.minX == 0, "background-refresh-kept-user-scroll")
        c.activateFixture(ids[9])
        try check(visibleActive(c), "explicit-activation-reveals")

        c.window.makeFirstResponder(c.address)
        c.address.selectText(nil)
        let draftEditor = c.address.currentEditor() as! NSTextView
        func typeDraft(_ text: String) {
            draftEditor.selectAll(nil)
            draftEditor.insertText(text, replacementRange: draftEditor.selectedRange())
        }
        c.security.stringValue = "Page loaded"
        typeDraft("browser 查询")
        try check(c.security.stringValue.contains("search.example"), "search-preview-uses-selected-provider")
        typeDraft("example.org/help")
        try check(c.security.stringValue.contains("example.org") && !c.security.stringValue.contains("search.example"), "bare-host-opens-website")
        typeDraft("https://")
        draftEditor.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try check(c.submissions.isEmpty && c.address.currentEditor() === draftEditor && draftEditor.string == "https://", "invalid-return-keeps-editing")
        let insertion = draftEditor.selectedRange()
        c.refreshChrome()
        try check(draftEditor.string == "https://" && draftEditor.selectedRange() == insertion, "page-update-keeps-rejected-draft-and-caret")
        typeDraft("https://example.org/fixed")
        draftEditor.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try check(c.submissions == ["https://example.org/fixed"], "corrected-address-submitted-once")
        try check(c.dispatches.isEmpty, "ordinary-return-not-redirected")
        try check(c.security.stringValue == "Page loaded", "ending-edit-restores-page-status")
        c.window.makeFirstResponder(c.address)
        c.address.selectText(nil)
        guard let editor = c.address.currentEditor() as? NSTextView else { throw NSError(domain: "MissingAddressEditor", code: 1) }
        editor.insertText("owned-address-draft", replacementRange: editor.selectedRange())
        let activeView = c.webViews[ids[9]]!
        try closeThroughButton(ids[0], controller: c)
        try check(c.activeID == ids[9] && activeView.superview === c.pageHost
                  && c.address.currentEditor()?.string == "owned-address-draft", "background-close-kept-page-and-address-draft")
        try closeThroughButton(ids[9], controller: c)
        try check(c.activeID == ids[8] && c.webViews[ids[8]]?.superview === c.pageHost
                  && visibleActive(c), "close-last-selected-left-neighbor")
        c.activateFixture(ids[3])
        try closeThroughButton(ids[3], controller: c)
        try check(c.activeID == ids[4], "close-middle-selected-right-neighbor")
        let active = c.activeID
        for gate in ["inactive", "invisible", "closed", "terminating", "sheet"] {
            switch gate {
            case "inactive": c.window.keyGate = false
            case "invisible": c.window.visibilityGate = false
            case "closed": c.closedWindow = true
            case "terminating": c.terminatingApp = true
            default: c.window.sheetGate = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
            }
            c.nextFixture()
            let first = menu.items.first { $0.tag == 1 }!
            c.numberFixture(first)
            try check(c.activeID == active && !c.validateMenuItem(first), "denied-" + gate)
            c.window.keyGate = true
            c.window.visibilityGate = true
            c.closedWindow = false
            c.terminatingApp = false
            c.window.sheetGate = nil
        }
        let other = ActualTabController()
        other.isPrivateWindow = true
        let privateID = UUID()
        other.tabs = [.init(id: privateID, isPrivate: true)]
        other.activeID = privateID
        let otherMenu = other.tabMenuFixture()
        let otherNext = otherMenu.items.first { $0.title == "Select Next Tab" }!
        let otherSecond = otherMenu.items.first { $0.tag == 2 }!
        let otherLast = otherMenu.items.first { $0.tag == 9 }!
        try check(!other.validateMenuItem(otherNext) && !other.validateMenuItem(otherSecond)
                  && other.validateMenuItem(otherLast), "single-tab-menu-validation")
        c.nextFixture()
        try check(other.activeID == privateID && other.tabs.count == 1, "separate-controller-private-window")
        let opener = c.tabs[0].id
        let unrelated = c.tabs[1].id
        let backgroundChild = c.tabs.last!.id
        c.popupOpeners.setObject(opener as NSUUID, forKey: c.webViews[backgroundChild]!)
        c.activateFixture(unrelated)
        try closeThroughButton(backgroundChild, controller: c)
        try check(c.activeID == unrelated && c.webViews[backgroundChild] == nil, "background-child-preserves-selection")
        let foregroundChild = c.tabs.last!.id
        c.popupOpeners.setObject(opener as NSUUID, forKey: c.webViews[foregroundChild]!)
        c.activateFixture(foregroundChild)
        try closeThroughButton(foregroundChild, controller: c)
        try check(c.activeID == opener && c.webViews[foregroundChild] == nil, "child-returns-to-nonadjacent-opener")
        let commandChild = c.tabs.last!.id
        c.popupOpeners.setObject(opener as NSUUID, forKey: c.webViews[commandChild]!)
        c.activateFixture(commandChild)
        try check(key("w", modifiers: .command, menu: c.closeTabMenuFixture(), window: c.window, keyCode: 13),
                  "native-close-tab-command")
        try check(c.activeID == opener && c.webViews[commandChild] == nil
                  && c.pageHost.subviews.first === c.webViews[opener], "command-w-returns-to-nonadjacent-opener")
        let orphan = c.tabs.last!.id
        let neighbor = c.tabs[c.tabs.count - 2].id
        c.popupOpeners.setObject(backgroundChild as NSUUID, forKey: c.webViews[orphan]!)
        c.activateFixture(orphan)
        try closeThroughButton(orphan, controller: c)
        try check(c.activeID == neighbor, "missing-opener-keeps-normal-close-selection")
        try check(c.dispatches.isEmpty && other.dispatches.isEmpty, "tab-controls-never-dispatched-search")
        c.retireFixture()
        print("RESULT {\"status\":\"PASS\",\"actualAppKitMenus\":true,\"actualWKDocuments\":10,\"sourceDraftsRetained\":true,\"backgroundCloseDraftRetained\":true,\"horizontalRevealAndRefresh\":true,\"popupControlsReturnToOpener\":true,\"isolatedAddressDispatch\":true,\"localPanelCleanup\":true,\"visibleGUI\":false}")
    }
    static func checkAddressChoice() throws {
        let c = ActualTabController(), id = UUID()
        c.tabs = [.init(id: id)]
        c.activeID = id
        let editor = NSTextView()
        editor.string = "SQLite 查询"
        c.address.stringValue = editor.string
        func submit() -> Bool {
            c.control(c.address, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:)))
        }
        c.nextAddressSearch = .init(tab: UUID(), provider: nil)
        try check(!submit() && c.dispatches.isEmpty, "unrelated-tab-choice-ignored")
        c.nextAddressSearch = .init(tab: id, provider: nil)
        _ = c.control(c.address, textView: editor, doCommandBy: #selector(NSResponder.cancelOperation(_:)))
        try check(c.nextAddressSearch == nil && c.dispatches.isEmpty, "escape-cancels-choice-without-submit")
        c.nextAddressSearch = .init(tab: id, provider: nil)
        c.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: c.address))
        try check(c.security.stringValue.contains("local Python") && !c.security.stringValue.contains("search.example"),
                  "local-preview-keeps-query-offline")
        c.allowDispatch = false
        try check(submit() && c.nextAddressSearch != nil && c.dispatches.count == 1, "rejected-local-choice-retained")
        c.allowDispatch = true
        try check(submit() && c.nextAddressSearch == nil && c.dispatches.count == 2
                  && c.dispatches.allSatisfy({ $0.text == editor.string && $0.embedded && $0.provider == nil }),
                  "local-choice-consumed-only-on-success")
        c.defaults.embedded = true
        c.nextAddressSearch = .init(tab: id, provider: c.searchProvider)
        try check(submit() && c.dispatches.last?.provider?.template == c.searchProvider.template
                  && c.dispatches.last?.embedded == false, "explicit-provider-precedes-local-default")
        try check(submit() && c.dispatches.last?.embedded == true, "next-submit-uses-local-default")
        c.isPrivateWindow = true
        try check(!submit() && c.dispatches.count == 4, "local-default-excluded-in-private-window")
        c.isPrivateWindow = false
        let sibling = UUID()
        c.tabs.append(.init(id: sibling))
        for tabID in [id, sibling] {
            c.homeTabIDs.insert(tabID)
            c.localResultPanels[tabID] = BrowserLocalSearchPanel(query: editor.string, isolated: true,
                openHit: { _ in preconditionFailure("Unexpected result navigation") },
                edit: { preconditionFailure("Unexpected edit") }, choose: { preconditionFailure("Unexpected menu") })
        }
        c.refreshTabStripFixture()
        try check(c.lastTabStrip.map(\.title) == ["YNX Search", "YNX Search"], "tab-strip-omits-queries")
        c.closeFixture(sibling)
        try check(c.localResultPanels.count == 1 && c.localResultPanels[id] != nil, "close-only-retires-own-search")
        c.retireFixture()
        try check(c.localResultPanels.isEmpty, "window-retirement-clears-search-panels")
    }
}
