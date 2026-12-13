import AppKit
import WebKit
import CryptoKit
import Security
import OSLog
import YNXBrowserCore

typealias TabRecord = BrowserSessionTab
typealias VisitRecord = BrowserVisitRecord
struct PermissionRecord: Codable { let origin: String; let permission: String; let decision: String; let decidedAt: Date }

final class TabButton: NSButton { var tabID: UUID? }
final class TabCloseButton: NSButton { var tabID: UUID? }
final class LibraryPageButton: NSButton { var pageURL: String = "" }

/// Keep navigation content inset while the native button's background and hit area
/// span the sidebar. Drawing only the interior preserves normal NSButton actions.
final class SidebarNavigationButtonCell: NSButtonCell {
    override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
        super.drawInterior(withFrame: cellFrame.insetBy(dx: 14, dy: 0), in: controlView)
    }
}

/// A library's scroll origin is its first row, including when the content is shorter
/// than the viewport. The inner stack keeps its natural content height.
final class LibraryDocumentView: NSView {
    override var isFlipped: Bool { true }
}

@MainActor final class BrowserController: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSTextFieldDelegate, NSMenuItemValidation {
    private var window: NSWindow!
    private var ownedWindows: [BrowserController] = []
    private weak var coordinator: BrowserController?
    // Ordinary-window recency is local to this process. Private windows neither
    // update this ordering nor become external HTTP(S) navigation targets.
    private var ordinaryWindowActivationSequence: UInt64 = 0
    private var lastOrdinaryWindowActivation: UInt64 = 0
    private let isPrivateWindow: Bool
    private var privateStore: WKWebsiteDataStore?
    private var closedWindow = false
    private var terminatingApp = false
    private var launchCompleted = false
    // A single unbound, never-navigated surface for a fresh Standard launch.
    // It is not a tab or a page and must never satisfy a WebKit popup configuration.
    private var initialStandardView: WKWebView?
    private var queuedExternalNavigations: [URL] = []
    private var sessionPersistence = BrowserSessionPersistenceSelection()
    private(set) var originalPagesProducer: BrowserNativePageReadoutProducer?

    init(privateWindow: Bool = false, coordinator: BrowserController? = nil) {
        isPrivateWindow = privateWindow; self.coordinator = coordinator
        super.init()
    }
    private let address = BrowserAddressField()
    private let searchEngineButton = NSButton()
    private struct SearchEngineChoice {
        let tab: UUID
        // nil denotes the embedded index. No made-up URL can escape to WebKit.
        let provider: BrowserSearchProvider?
    }
    private var localResultPanels: [UUID:BrowserLocalSearchPanel] = [:]
    private var nextAddressSearch: SearchEngineChoice?
    private var menuAddressChoice: SearchEngineChoice?
    private var addressFeedback: (previous: String, hint: String)?
    private let security = NSTextField(labelWithString: "Search the web or enter an HTTP(S) address")
    private let tabStrip = NSStackView()
    private let libraryList = NSStackView()
    private let pageHost = NSView()
    private let pageFinder = BrowserPageFinder()
    private var libraryPanel: NSView!
    private var sidebarButtons: [String: NSButton] = [:]
    private weak var sidebarView: NSView?
    private weak var sidebarToggle: NSButton?
    private var sidebarLeading: NSLayoutConstraint?
    private var tabLeading: NSLayoutConstraint?
    private static let sidebarWidth: CGFloat = 220
    private var homeTabIDs = Set<UUID>()
    // Native Home/Search is a temporary surface over this tab, not a new web visit.
    private var homeOverlayTabIDs = Set<UUID>()
    #if YNX_STANDARD_TIMING
    private let navigationMetrics = StandardNavigationMetrics()
    private var submittedAt: DispatchTime?
    #endif
    private var pendingTargets: [UUID: URL] = [:]
    private var retryableGETTargets: [UUID: URL] = [:]
    private var failedTargets: [UUID: String] = [:]
    // A provisional failure has not replaced this committed document. Keep only
    // an in-memory binding so explicit Back can reveal it without replaying a form.
    private var failedProvisionalDocuments: [UUID: (navigation: ObjectIdentifier, url: URL)] = [:]
    private var pendingStarts: [UUID: (navigation: WKNavigation, url: URL)] = [:]
    private var activeNavigationIDs: [UUID: ObjectIdentifier] = [:]
    private var stoppedNavigations: [UUID: NSHashTable<WKNavigation>] = [:]
    private var navigationStates: [UUID: (navigation: WKNavigation, committed: Bool, stopped: Bool)] = [:]
    private var downloadNavigationIDs: [UUID: ObjectIdentifier] = [:]
    private var pageResponses: [UUID: (url: URL, status: Int)] = [:]
    private var pendingPageResponses: [UUID: (url: URL, status: Int)] = [:]
    private var showingLibrary = false
    private var homeViews: [UUID: BrowserHomeView] = [:]
    private var homeView: BrowserHomeView {
        guard let id = activeID else { return makeHomeView() }
        if let existing = homeViews[id] { return existing }
        let view = makeHomeView(); homeViews[id] = view; return view
    }
    private let libraryTitle = NSTextField(labelWithString: "History")
    private let libraryBoundary = NSTextField(wrappingLabelWithString: "History is stored on this Mac. Private tabs never appear here.")
    private var webViews: [UUID: WKWebView] = [:]
    private let popupOpeners = NSMapTable<WKWebView, NSUUID>.weakToStrongObjects()
    private var documentURLObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    private var documentLoadingObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    private var documentTitleObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    private var observedDocumentURLs: [UUID: String] = [:]
    private let downloadDecisions = BrowserDownloadDecisionLedger()
    private let pendingSaveQuitShortcut = BrowserPendingSaveQuitShortcut()
    private let windowEvidenceWriter = BrowserEvidenceFileWriter()
    private var savePanelEvidence: [[String: Any]] = []
    private lazy var savePanelStateObservation = BrowserSavePanelStateObservation(owner: window, application: NSApp) { [weak self] event, state in
        self?.recordSavePanelEvidence(event, state: state)
    }
    private lazy var savePanelValidationObservation = BrowserSavePanelValidationObservation { [weak self] event, panel in
        guard let self, self.downloadPanels.values.contains(where: { $0.panel === panel }) else { return }
        self.recordSavePanelEvidence(event, panel: panel)
    }
    private var activeDownloads: [ObjectIdentifier: (download: WKDownload, activity: BrowserDownloadActivity)] = [:]
    private var downloadActivities: [BrowserDownloadActivity] = []
    private var downloadProgressObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    private var downloadPanels: [ObjectIdentifier: (ticket: BrowserDownloadDecision, panel: NSSavePanel)] = [:]
    private var downloadRecoveryPanels: [UUID: NSSavePanel] = [:]
    private var downloadFiles: [ObjectIdentifier: (staging: URL, destination: URL)] = [:]
    private var backButton: NSButton?
    private var forwardButton: NSButton?
    private var reloadButton: NSButton?
    private var tabs: [TabRecord] = []
    private var activeID: UUID?
    private var closedTabs = BrowserClosedTabs()
    private var selectedLibrary = "history"
    private var libraryPageIndex = 0
    private lazy var defaults = environment["YNX_BROWSER_PROFILE_SUITE"].flatMap(UserDefaults.init(suiteName:)) ?? .standard
    private lazy var ordinaryWebsiteDataStore = BrowserProfileWebsiteDataStore.ordinary(profileSuite: environment["YNX_BROWSER_PROFILE_SUITE"])
    private var documentGenerations: [UUID: UInt64] = [:]
    private let pageSelections = BrowserPageSelectionStore()
    private let localPageSetID = "browser-local:\(UUID().uuidString)"
    private var selectedPageTaskID: String?
    private var pageSelectionTaskID: String { selectedPageTaskID ?? localPageSetID }
    private var selectedSources: [BrowserPageSource] = []
    private var selectionReviewGeneration: UInt64 = 0
    private func savedProvider(forKey key: String) -> BrowserSearchProvider? {
        guard let data = defaults.data(forKey: key),
              let saved = try? JSONDecoder().decode(BrowserSearchProvider.self, from: data),
              let checked = try? BrowserSearchProvider(name: saved.name, template: saved.template) else { return nil }
        return checked
    }
    private var searchProvider: BrowserSearchProvider { savedProvider(forKey: "ordinarySearchProvider") ?? .duckDuckGo }
    private var standardSearchProviders: [BrowserSearchProvider] { BrowserSearchProvider.builtins(for: .standard) }
    private func searchName(_ provider: BrowserSearchProvider) -> String {
        standardSearchProviders.first(where: { $0.template == provider.template })?.name ?? provider.destinationHost
    }
    private var activeAddressChoice: SearchEngineChoice? {
        guard let choice = nextAddressSearch, activeID == choice.tab else { return nil }
        return choice
    }
    private var addressSearchProvider: BrowserSearchProvider? { activeAddressChoice?.provider }
    private var embeddedByDefault: Bool {
        !isPrivateWindow && effectiveLocalPort == nil && defaults.bool(forKey:"ordinaryEmbeddedSearch")
    }
    private var addressUsesEmbeddedSearch: Bool {
        if let choice = activeAddressChoice { return choice.provider == nil }
        return embeddedByDefault
    }
    private var addressEngineName: String {
        addressUsesEmbeddedSearch ? "YNX Search" : addressSearchProvider.map(searchName) ?? providerDisplayName
    }
    private var addressEngineHost: String {
        addressUsesEmbeddedSearch ? "Python documentation · On this Mac" :
            addressSearchProvider?.destinationHost ?? searchDestination
    }
    // A remembered destination is not consent to send text to a replacement
    // process after a restart. Confirmation is deliberately window-local.
    private var localSearchPort: UInt16?
    private var pendingLocalPort: UInt16? {
        guard !isPrivateWindow, let port = UInt16(exactly: defaults.integer(forKey: "ordinaryLocalSearchPort")), port > 0 else { return nil }
        return port
    }
    private var effectiveLocalPort: UInt16? { localSearchPort ?? pendingLocalPort }
    private var searchDestination: String {
        if embeddedByDefault { return "Python documentation · On this Mac" }
        if let port = effectiveLocalPort { return "127.0.0.1:\(port)" }
        return searchProvider.destinationHost
    }
    private var providerDisplayName: String {
        if embeddedByDefault { return "YNX Search" }
        if effectiveLocalPort != nil { return "Local server" }
        return searchName(searchProvider)
    }
    private func resolveOrdinaryInput(_ input: String, provider: BrowserSearchProvider? = nil) throws -> (url: URL, isSearch: Bool) {
        guard !BrowserOmnibox.isOnionInput(input) else { throw BrowserOmniboxError.invalidURL }
        return try BrowserOmnibox.resolveAddressBarInput(input, provider: provider ?? searchProvider,
                                                         localSearchPort: provider == nil ? effectiveLocalPort : nil)
    }
    private var appearanceMode: String { environment["YNX_BROWSER_APPEARANCE"] ?? defaults.string(forKey: "appearanceMode") ?? "light" }
    private let defaultWindowSize = NSSize(width: 1440, height: 900)
    private let minimumWindowSize = NSSize(width: 1000, height: 700)
    private var enforcingWindowFrame = false
    private var launchFrameGuard: Timer?
    private let auditLogger = Logger(subsystem: "com.ynxweb4.browser.macos", category: "security-boundary")
    private let environment = ProcessInfo.processInfo.environment
    private lazy var phishingOrigins = Set(environment["YNX_BROWSER_BLOCKED_ORIGINS"]?.split(separator: ",").map(String.init) ?? [])

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        if coordinator == nil && !isPrivateWindow { clearLegacyWindowFrames() }
        window = NSWindow(contentRect: NSRect(origin: .zero, size: defaultWindowSize), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "YNX Browser"
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.setFrameAutosaveName("")
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = minimumWindowSize
        window.contentMinSize = NSSize(width: minimumWindowSize.width, height: minimumWindowSize.height - 28)
        window.delegate = self
        window.appearance = NSAppearance(named: appearanceMode == "dark" ? .darkAqua : .aqua)
        NSApp.appearance = window.appearance
        buildChrome()
        buildMenu()
        window.makeKeyAndOrderFront(nil)
        enforceUsableWindowFrame(useDefaultSize: true)
        NSApp.activate(ignoringOtherApps: true)
        if coordinator == nil && !isPrivateWindow { restoreTabs() }
        if tabs.isEmpty { openHomeTab(isPrivate: isPrivateWindow) } else { activate(activeID ?? tabs.last!.id) }
        if coordinator == nil { applyEvidenceState() }
        if !isPrivateWindow {
            originalPagesProducer = BrowserNativePageReadoutProducer(
                profileID: environment["YNX_BROWSER_PROFILE_SUITE"] ?? "ordinary", store: pageSelections,
                taskID: { [weak self] in self?.pageSelectionTaskID },
                windowCurrent: { [weak self] in
                    guard let self, !self.closedWindow, !self.isPrivateWindow else { throw BrowserPageSelectionError.unavailable }
                },
                currentDocument: { [weak self] id in self?.pageDocument(for: id) },
                extract: { [weak self] source in
                    guard let self, !self.closedWindow, !self.isPrivateWindow,
                          let view = self.webViews[source.document.tabID],
                          self.pageDocument(for: source.document.tabID) == source.document else { throw BrowserPageSelectionError.unavailable }
                    return try await self.extractPage(view, fields: source.fields)
                })
        }
        BrowserChromeTheme.refreshAll()
        beginLaunchFrameGuard()
        launchCompleted = true
        let externalTargets = queuedExternalNavigations
        queuedExternalNavigations.removeAll()
        for target in externalTargets { openExternalNavigation(target) }
        if coordinator == nil, !isPrivateWindow, externalTargets.isEmpty,
           tabs.count == 1, let home = activeID, homeTabIDs.contains(home) {
            DispatchQueue.main.async { [weak self] in self?.prepareInitialStandardView(for: home) }
        }
    }

    private func clearLegacyWindowFrames() {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("NSWindow Frame com.ynxweb4.browser") {
            defaults.removeObject(forKey: key)
        }
        defaults.synchronize()
    }

    private func beginLaunchFrameGuard() {
        let startedAt = Date()
        launchFrameGuard?.invalidate()
        launchFrameGuard = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.enforceUsableWindowFrame(useDefaultSize: true)
                if Date().timeIntervalSince(startedAt) >= 3 {
                    self.launchFrameGuard?.invalidate()
                    self.launchFrameGuard = nil
                    self.writeWindowEvidenceIfRequested()
                }
            }
        }
    }

    private func enforceUsableWindowFrame(useDefaultSize: Bool = false) {
        guard !enforcingWindowFrame, let screen = window.screen ?? NSScreen.main else { return }
        enforcingWindowFrame = true
        defer { enforcingWindowFrame = false }
        let visible = screen.visibleFrame
        let requested = useDefaultSize ? defaultWindowSize : window.frame.size
        let width = min(visible.width, max(minimumWindowSize.width, requested.width))
        let height = min(visible.height, max(minimumWindowSize.height, requested.height))
        let origin = NSPoint(
            x: visible.midX - width / 2,
            y: visible.midY - height / 2
        )
        window.setFrame(NSRect(origin: origin, size: NSSize(width: width, height: height)), display: true, animate: false)
    }

    private func writeWindowEvidenceIfRequested() {
        guard coordinator == nil, !isPrivateWindow, let path = environment["YNX_BROWSER_WINDOW_EVIDENCE_FILE"] else { return }
        let frame = window.frame
        let payload: [String: Any] = [
            "schemaVersion": "ynx-browser-window-evidence-v1",
            "width": Int(frame.width.rounded()),
            "height": Int(frame.height.rounded()),
            "minimumWidth": Int(minimumWindowSize.width),
            "minimumHeight": Int(minimumWindowSize.height),
            "usable": frame.width >= minimumWindowSize.width && frame.height >= minimumWindowSize.height,
            "appearance": appearanceMode,
            "appActive": NSApp.isActive,
            "ownerKey": window.isKeyWindow,
            "ownerMain": window.isMainWindow,
            "savePanelEvents": savePanelEvidence
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) else { return }
        windowEvidenceWriter.submit(data, to: URL(fileURLWithPath: path))
    }

    private func recordSavePanelEvidence(_ phase: BrowserSavePanelStateObservation.Event, state: BrowserSavePanelStateObservation.State? = nil, panel: NSSavePanel? = nil) {
        guard environment["YNX_BROWSER_WINDOW_EVIDENCE_FILE"] != nil else { return }
        let snapshot = state ?? .init(appActive: NSApp.isActive, ownerKey: window.isKeyWindow,
            ownerMain: window.isMainWindow, ownerVisible: window.isVisible,
            ownerMiniaturized: window.isMiniaturized, attachedSheet: window.attachedSheet != nil)
        var event: [String: Any] = snapshot.evidence
        event["phase"] = phase.rawValue
        event["pid"] = ProcessInfo.processInfo.processIdentifier
        if let panel {
            // Public host-proxy properties do not establish the remote process's key window.
            event["hostPanelVisible"] = panel.isVisible
            event["hostPanelKey"] = panel.isKeyWindow
            event["hostPanelAttachedToOwner"] = panel.sheetParent === window
            event["panelHasURL"] = panel.url != nil
            event["panelHasDirectory"] = panel.directoryURL != nil
            event["panelNameEmpty"] = panel.nameFieldStringValue.isEmpty
            event["panelAllowsAllContentTypes"] = panel.allowedContentTypes.isEmpty
        }
        savePanelEvidence.append(event)
        if savePanelEvidence.count > 48 { savePanelEvidence.removeFirst(savePanelEvidence.count - 48) }
        writeWindowEvidenceIfRequested()
    }

    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize {
        NSSize(width: max(minimumWindowSize.width, frameSize.width), height: max(minimumWindowSize.height, frameSize.height))
    }

    func windowDidBecomeKey(_ notification: Notification) {
        closedWindow = false
        if !isPrivateWindow {
            let root = coordinator ?? self
            root.ordinaryWindowActivationSequence &+= 1
            lastOrdinaryWindowActivation = root.ordinaryWindowActivationSequence
        }
        buildMenu()
        // Initial makeKeyAndOrderFront precedes restoration: do not overwrite the
        // saved session with the still-empty startup controller.
        if launchCompleted {
            persistTabs()
            if let id = activeID, !showingLibrary { localResultPanels[id]?.refresh() }
        }
        if window.frame.width < minimumWindowSize.width || window.frame.height < minimumWindowSize.height {
            enforceUsableWindowFrame()
        }
    }

    func windowDidResignKey(_ notification: Notification) {
        // Menu tracking can briefly take key focus. The tab-scoped choice
        // stays visible until submit, Escape, cancellation or a tab change.
        pageFinder.dismiss()
    }

    func windowDidResize(_ notification: Notification) {
        guard !enforcingWindowFrame else { return }
        if window.frame.width < minimumWindowSize.width || window.frame.height < minimumWindowSize.height {
            DispatchQueue.main.async { [weak self] in self?.enforceUsableWindowFrame() }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func startURL() -> URL {
        var parts = URLComponents(string: searchProvider.template)!
        parts.query = nil
        return parts.url!
    }

    private func buildMenu() {
        let menu = NSMenu()
        let app = NSMenuItem(); menu.addItem(app)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About YNX Browser", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(withTitle: "Search Provider…", action: #selector(setSearchProvider), keyEquivalent: "")
        let appearanceItem = NSMenuItem(title: "Appearance", action: nil, keyEquivalent: "")
        let appearanceMenu = NSMenu(title: "Appearance")
        let light = appearanceMenu.addItem(withTitle: "Light", action: #selector(useLightTheme), keyEquivalent: "")
        let dark = appearanceMenu.addItem(withTitle: "Dark", action: #selector(useDarkTheme), keyEquivalent: "")
        light.state = appearanceMode == "dark" ? .off : .on; dark.state = appearanceMode == "dark" ? .on : .off
        appearanceItem.submenu = appearanceMenu; appMenu.addItem(appearanceItem)
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Clear Browsing Data…", action: #selector(clearData), keyEquivalent: "")
        appMenu.addItem(withTitle: "Check for Signed Updates…", action: #selector(checkUpdates), keyEquivalent: "")
        appMenu.addItem(.separator())
        let quitItem = appMenu.addItem(withTitle: "Quit YNX Browser", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        BrowserPendingSaveQuitShortcut.configureQuitItem(quitItem, application: NSApp)
        app.submenu = appMenu
        let file = NSMenuItem(); menu.addItem(file)
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(withTitle: "Open Ordinary Window", action: #selector(showOrdinaryWindow), keyEquivalent: "")
        fileMenu.addItem(withTitle: "New Ordinary Window", action: #selector(newOrdinaryWindow), keyEquivalent: "n")
        let routeItem = NSMenuItem(title: "新建隐私路由窗口", action: nil, keyEquivalent: "")
        let routeMenu = NSMenu(title: "新建隐私路由窗口")
        routeMenu.addItem(withTitle: "Tor", action: #selector(newTorRouteWindow), keyEquivalent: "")
        routeMenu.addItem(withTitle: "Nym Mixnet", action: #selector(newNymRouteWindow), keyEquivalent: "")
        routeItem.submenu = routeMenu; fileMenu.addItem(routeItem)
        fileMenu.addItem(withTitle: "New Tab", action: #selector(newTabAction), keyEquivalent: "t")
        let privateItem = fileMenu.addItem(withTitle: "New Private Window", action: #selector(privateTabAction), keyEquivalent: "n"); privateItem.keyEquivalentModifierMask = [.command, .shift]
        let reopen = fileMenu.addItem(withTitle: "Reopen Closed Tab", action: #selector(reopenClosedTab), keyEquivalent: "t")
        reopen.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(withTitle: "Close Tab", action: #selector(closeTabAction), keyEquivalent: "w")
        let closeWindow = fileMenu.addItem(withTitle: "Close Window", action: #selector(closeWindowAction), keyEquivalent: "w"); closeWindow.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(withTitle: "Save Current URL…", action: #selector(saveDownload), keyEquivalent: "s")
        file.submenu = fileMenu
        let edit = NSMenuItem(); menu.addItem(edit)
        edit.submenu = makeEditMenu()
        let navigation = NSMenuItem(); menu.addItem(navigation)
        let navigationMenu = NSMenu(title: "Navigate")
        navigationMenu.addItem(withTitle: "Open Address", action: #selector(focusAddress), keyEquivalent: "l")
        navigationMenu.addItem(withTitle: "Back", action: #selector(goBack), keyEquivalent: "[")
        navigationMenu.addItem(withTitle: "Forward", action: #selector(goForward), keyEquivalent: "]")
        navigationMenu.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        navigationMenu.addItem(withTitle: "Stop Loading", action: #selector(stopLoading), keyEquivalent: ".")
        navigationMenu.addItem(withTitle: "Search Home", action: #selector(showSearchAction), keyEquivalent: "k")
        navigationMenu.addItem(withTitle: "Bookmark Page", action: #selector(bookmarkAction), keyEquivalent: "d")
        navigationMenu.addItem(withTitle: "Review Selected Pages…", action: #selector(reviewSelectedPages), keyEquivalent: "")
        navigationMenu.addItem(withTitle: "Clear Selected Pages", action: #selector(clearSelectedPages), keyEquivalent: "")
        navigation.submenu = navigationMenu
        let tabMenu = NSMenuItem()
        tabMenu.submenu = makeTabMenu()
        menu.addItem(tabMenu)
        bindWindowMenuActions(menu)
        NSApp.mainMenu = menu
    }

    private func canOperateTabs() -> Bool {
        window.isKeyWindow && window.isVisible && !closedWindow && !terminatingApp
            && window.attachedSheet == nil && NSApp.modalWindow == nil
    }

    private func makeTabMenu() -> NSMenu {
        let menu = NSMenu(title: "Tabs")
        let next = menu.addItem(withTitle: "Select Next Tab", action: #selector(selectNextTab), keyEquivalent: "\t")
        next.keyEquivalentModifierMask = .control
        let previous = menu.addItem(withTitle: "Select Previous Tab", action: #selector(selectPreviousTab), keyEquivalent: "\u{19}")
        previous.keyEquivalentModifierMask = [.control, .shift]
        menu.addItem(.separator())
        for number in 1...9 {
            let title = number == 9 ? "Select Last Tab" : "Select Tab \(number)"
            let item = menu.addItem(withTitle: title, action: #selector(selectNumberedTab(_:)), keyEquivalent: String(number))
            item.tag = number
        }
        for item in menu.items where item.action != nil { item.target = self }
        return menu
    }

    @objc private func selectNextTab() { selectAdjacentTab(offset: 1) }
    @objc private func selectPreviousTab() { selectAdjacentTab(offset: -1) }

    private func selectAdjacentTab(offset: Int) {
        guard canOperateTabs(), tabs.count > 1,
              let index = tabs.firstIndex(where: { $0.id == activeID }) else { return }
        activate(tabs[(index + offset + tabs.count) % tabs.count].id)
    }

    @objc private func selectNumberedTab(_ sender: NSMenuItem) {
        guard canOperateTabs(), (1...9).contains(sender.tag), !tabs.isEmpty else { return }
        let index = sender.tag == 9 ? tabs.count - 1 : sender.tag - 1
        guard tabs.indices.contains(index) else { return }
        activate(tabs[index].id)
    }

    private func makeEditMenu() -> NSMenu {
        let menu = RoutedBrowserMenu.makeTextEditMenu()
        menu.addItem(.separator())
        let find = menu.addItem(withTitle: "Find in Page…", action: #selector(findInPage), keyEquivalent: "f")
        let next = menu.addItem(withTitle: "Find Next", action: #selector(findNext), keyEquivalent: "g")
        let previous = menu.addItem(withTitle: "Find Previous", action: #selector(findPrevious), keyEquivalent: "g")
        previous.keyEquivalentModifierMask = [.command, .shift]
        for item in [find, next, previous] { item.target = self }
        return menu
    }

    private func bindWindowMenuActions(_ menu: NSMenu) {
        let responderActions: Set<Selector> = [
            NSSelectorFromString("undo:"), NSSelectorFromString("redo:"),
            #selector(NSText.cut(_:)), #selector(NSText.copy(_:)),
            #selector(NSText.paste(_:)), #selector(NSText.selectAll(_:))
        ]
        for item in menu.items {
            if let submenu = item.submenu { bindWindowMenuActions(submenu) }
            guard let action = item.action else { continue }
            if responderActions.contains(action) { item.target = nil }
            else if item.target == nil, responds(to: action) { item.target = self }
        }
    }

    private func findablePage() -> WKWebView? {
        guard window.isKeyWindow, window.isVisible, !closedWindow, !terminatingApp,
              window.attachedSheet == nil, NSApp.modalWindow == nil,
              let id = activeID, !showingLibrary,
              !homeTabIDs.contains(id), !homeOverlayTabIDs.contains(id),
              pendingTargets[id] == nil, failedTargets[id] == nil,
              let tab = tabs.first(where: { $0.id == id }), !tab.crashed,
              let view = webViews[id], view.superview === pageHost, view.window === window,
              !view.isHiddenOrHasHiddenAncestor, !view.isLoading,
              let url = view.url, BrowserOmnibox.isNavigable(url) else { return nil }
        return view
    }

    @objc private func findInPage() {
        guard let view = findablePage() else { pageFinder.dismiss(); return }
        pageFinder.show(in: view, anchoredTo: pageHost)
    }
    @objc private func findNext() {
        guard let view = findablePage() else { pageFinder.dismiss(); return }
        pageFinder.move(in: view, anchoredTo: pageHost, backwards: false)
    }
    @objc private func findPrevious() {
        guard let view = findablePage() else { pageFinder.dismiss(); return }
        pageFinder.move(in: view, anchoredTo: pageHost, backwards: true)
    }
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard let action = menuItem.action else { return true }
        if action == #selector(reopenClosedTab) { return canReopenClosedTab() }
        if action == #selector(stopLoading) { return stoppableWebView() != nil }
        if [#selector(findInPage), #selector(findNext), #selector(findPrevious)].contains(action) {
            return findablePage() != nil
        }
        if [#selector(selectNextTab), #selector(selectPreviousTab)].contains(action) {
            return canOperateTabs() && tabs.count > 1
        }
        if action == #selector(selectNumberedTab(_:)) {
            return canOperateTabs() && !tabs.isEmpty
                && (menuItem.tag == 9 || (1...min(8, tabs.count)).contains(menuItem.tag))
        }
        return true
    }

    private func buildChrome() {
        guard let root = window.contentView else { return }
        BrowserChromeTheme.paint(root, background: BrowserChromeTheme.background)
        let sidebar = buildSidebar(); sidebar.translatesAutoresizingMaskIntoConstraints = false
        sidebarView = sidebar
        let toggle = symbolButton("sidebar.left", #selector(toggleSidebar), "Show sidebar")
        sidebarToggle = toggle
        let tabBackground = BrowserChromeSurface(cornerRadius: 0)
        BrowserChromeTheme.paint(tabBackground, background: BrowserChromeTheme.surface)
        tabBackground.translatesAutoresizingMaskIntoConstraints = false
        tabStrip.orientation = .horizontal; tabStrip.alignment = .centerY; tabStrip.spacing = 2; tabStrip.translatesAutoresizingMaskIntoConstraints = true
        let tabsScroll = NSScrollView(); tabsScroll.drawsBackground = false; tabsScroll.hasHorizontalScroller = true; tabsScroll.autohidesScrollers = true; tabsScroll.documentView = tabStrip; tabsScroll.translatesAutoresizingMaskIntoConstraints = false
        let addTab = symbolButton("plus", #selector(newTabAction), "New tab"); addTab.translatesAutoresizingMaskIntoConstraints = false
        tabBackground.addSubview(tabsScroll); tabBackground.addSubview(addTab)
        let back = symbolButton("arrow.left", #selector(goBack), "Go back")
        let forward = symbolButton("arrow.right", #selector(goForward), "Go forward")
        backButton = back; forwardButton = forward
        let reload = symbolButton("arrow.clockwise", #selector(reloadOrStop), "Reload")
        reloadButton = reload
        let siteInfo = symbolButton("info.circle", #selector(showSecurity), "Site information")
        let bookmark = symbolButton("star", #selector(bookmarkAction), "Bookmark page")
        let account = symbolButton("person.crop.circle", #selector(startWalletSignIn), "Wallet connection")
        let more = symbolButton("ellipsis", #selector(showBrowserActions(_:)), "Browser actions")
        address.placeholderAttributedString = NSAttributedString(string: "Search DuckDuckGo or enter URL", attributes: [.foregroundColor: BrowserChromeTheme.muted])
        address.delegate = self; address.target = self; address.action = #selector(submitAddress)
        address.isBordered = false; address.isBezeled = false; address.drawsBackground = false
        address.textColor = BrowserChromeTheme.text; address.font = .systemFont(ofSize: 14); address.focusRingType = .none
        address.setAccessibilityLabel("Address or DuckDuckGo search query")
        searchEngineButton.target = self
        searchEngineButton.action = #selector(showSearchEngineMenu(_:))
        searchEngineButton.isBordered = false
        searchEngineButton.refusesFirstResponder = true
        searchEngineButton.font = .systemFont(ofSize: 11, weight: .medium)
        searchEngineButton.contentTintColor = BrowserChromeTheme.secondary
        searchEngineButton.image = BrowserChromeTheme.symbol("chevron.down", size: 9)
        searchEngineButton.imagePosition = .imageTrailing
        searchEngineButton.lineBreakMode = .byTruncatingTail
        searchEngineButton.setContentHuggingPriority(.required, for: .horizontal)
        let addressBox = BrowserChromeSurface(cornerRadius: 21); BrowserChromeTheme.paint(addressBox, background: BrowserChromeTheme.elevated)
        for child in [searchEngineButton, address, siteInfo] { child.translatesAutoresizingMaskIntoConstraints = false; addressBox.addSubview(child) }
        NSLayoutConstraint.activate([addressBox.heightAnchor.constraint(equalToConstant: 42), searchEngineButton.leadingAnchor.constraint(equalTo: addressBox.leadingAnchor, constant: 12), searchEngineButton.centerYAnchor.constraint(equalTo: addressBox.centerYAnchor), searchEngineButton.widthAnchor.constraint(lessThanOrEqualToConstant: 108), address.leadingAnchor.constraint(equalTo: searchEngineButton.trailingAnchor, constant: 8), address.centerYAnchor.constraint(equalTo: addressBox.centerYAnchor), address.trailingAnchor.constraint(equalTo: siteInfo.leadingAnchor, constant: -8), siteInfo.trailingAnchor.constraint(equalTo: addressBox.trailingAnchor, constant: -9), siteInfo.centerYAnchor.constraint(equalTo: addressBox.centerYAnchor)])
        let route = NSPopUpButton(frame: .zero, pullsDown: true); route.addItem(withTitle: "Standard"); route.isBordered = false; route.font = .systemFont(ofSize: 13, weight: .medium)
        for (title, action) in [("Standard · Direct", #selector(showOrdinaryWindow)), ("Open Tor Window…", #selector(newTorRouteWindow)), ("Open Nym Window…", #selector(newNymRouteWindow))] {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            route.menu?.addItem(item)
        }
        route.widthAnchor.constraint(equalToConstant: 122).isActive = true
        let bar = NSStackView(views: [toggle, back, forward, reload, addressBox, route, bookmark, account, more]); bar.orientation = .horizontal; bar.spacing = 11; bar.translatesAutoresizingMaskIntoConstraints = false
        addressBox.setContentHuggingPriority(.defaultLow, for: .horizontal)
        security.font = .systemFont(ofSize: 10); security.textColor = BrowserChromeTheme.muted; security.lineBreakMode = .byTruncatingTail; security.translatesAutoresizingMaskIntoConstraints = false
        pageHost.translatesAutoresizingMaskIntoConstraints = false; BrowserChromeTheme.paint(pageHost, background: BrowserChromeTheme.background)
        libraryPanel = buildLibraryPanel()
        for child in [sidebar, tabBackground, bar, security, pageHost] { root.addSubview(child) }
        let leading = sidebar.leadingAnchor.constraint(equalTo: root.leadingAnchor)
        let tabsLeading = tabsScroll.leadingAnchor.constraint(equalTo: tabBackground.leadingAnchor)
        sidebarLeading = leading
        tabLeading = tabsLeading
        NSLayoutConstraint.activate([
            leading, sidebar.topAnchor.constraint(equalTo: root.topAnchor), sidebar.bottomAnchor.constraint(equalTo: root.bottomAnchor), sidebar.widthAnchor.constraint(equalToConstant: Self.sidebarWidth),
            tabBackground.leadingAnchor.constraint(equalTo: sidebar.trailingAnchor), tabBackground.trailingAnchor.constraint(equalTo: root.trailingAnchor), tabBackground.topAnchor.constraint(equalTo: root.topAnchor), tabBackground.heightAnchor.constraint(equalToConstant: 52),
            tabsLeading, tabsScroll.trailingAnchor.constraint(equalTo: addTab.leadingAnchor, constant: -10), tabsScroll.topAnchor.constraint(equalTo: tabBackground.topAnchor, constant: 8), tabsScroll.bottomAnchor.constraint(equalTo: tabBackground.bottomAnchor, constant: -4), addTab.trailingAnchor.constraint(equalTo: tabBackground.trailingAnchor, constant: -18), addTab.centerYAnchor.constraint(equalTo: tabsScroll.centerYAnchor),
            bar.leadingAnchor.constraint(equalTo: sidebar.trailingAnchor, constant: 22), bar.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18), bar.topAnchor.constraint(equalTo: tabBackground.bottomAnchor, constant: 9), addressBox.widthAnchor.constraint(greaterThanOrEqualToConstant: 230),
            security.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 4), security.trailingAnchor.constraint(equalTo: bar.trailingAnchor), security.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 4),
            pageHost.leadingAnchor.constraint(equalTo: sidebar.trailingAnchor), pageHost.trailingAnchor.constraint(equalTo: root.trailingAnchor), pageHost.topAnchor.constraint(equalTo: security.bottomAnchor, constant: 7), pageHost.bottomAnchor.constraint(equalTo: root.bottomAnchor)
        ])
        setSidebarVisible(defaults.bool(forKey: "ordinarySidebarVisible"))
    }

    private func setSidebarVisible(_ visible: Bool) {
        sidebarLeading?.constant = visible ? 0 : -Self.sidebarWidth
        // The native titlebar controls share the tab row in full-size content windows.
        tabLeading?.constant = visible ? 20 : 84
        sidebarView?.isHidden = !visible
        let label = visible ? "Hide sidebar" : "Show sidebar"
        sidebarToggle?.setAccessibilityLabel(label)
        sidebarToggle?.toolTip = label
    }

    @objc private func toggleSidebar() {
        guard window.isKeyWindow, let sidebarView else { return }
        let visible = sidebarView.isHidden
        if isPrivateWindow { setSidebarVisible(visible); return }
        defaults.set(visible, forKey: "ordinarySidebarVisible")
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows where !controller.isPrivateWindow {
            controller.setSidebarVisible(visible)
        }
    }

    private func buildSidebar() -> NSView {
        let sidebar = BrowserChromeSurface(cornerRadius: 0); BrowserChromeTheme.paint(sidebar, background: BrowserChromeTheme.surface)
        let heading = BrowserChromeTheme.label("YNX Browser", size: 19, weight: .semibold)
        heading.translatesAutoresizingMaskIntoConstraints = false
        let nav = NSStackView(); nav.orientation = .vertical; nav.alignment = .width; nav.spacing = 8; nav.translatesAutoresizingMaskIntoConstraints = false
        let entries: [(String, String, String, Selector)] = [("home", "Home", "house.fill", #selector(showHomeAction)), ("search", "Search", "magnifyingglass", #selector(showSearchAction)), ("spaces", "Spaces", "square.grid.2x2", #selector(showSpaces)), ("downloads", "Downloads", "arrow.down.to.line", #selector(showDownloads)), ("history", "History", "clock", #selector(showHistory)), ("bookmarks", "Bookmarks", "star", #selector(showBookmarks)), ("settings", "Settings", "gearshape", #selector(showSettings))]
        for (id, title, symbol, action) in entries {
            let item = libraryButton(title, symbol, action); item.heightAnchor.constraint(equalToConstant: 44).isActive = true; item.wantsLayer = true; item.layer?.cornerRadius = 0
            sidebarButtons[id] = item; nav.addArrangedSubview(item)
        }
        nav.fillColumnWidth()
        sidebar.addSubview(heading); sidebar.addSubview(nav)
        NSLayoutConstraint.activate([heading.leadingAnchor.constraint(equalTo: sidebar.leadingAnchor, constant: 27), heading.topAnchor.constraint(equalTo: sidebar.topAnchor, constant: 62), nav.leadingAnchor.constraint(equalTo: sidebar.leadingAnchor), nav.trailingAnchor.constraint(equalTo: sidebar.trailingAnchor), nav.topAnchor.constraint(equalTo: heading.bottomAnchor, constant: 30)])
        return sidebar
    }
    private func buildLibraryPanel() -> NSView {
        let panel = NSView(); BrowserChromeTheme.paint(panel, background: BrowserChromeTheme.background)
        libraryTitle.font = .systemFont(ofSize: 26, weight: .semibold); libraryTitle.textColor = BrowserChromeTheme.text
        libraryBoundary.font = .systemFont(ofSize: 12); libraryBoundary.textColor = BrowserChromeTheme.secondary
        libraryList.orientation = .vertical; libraryList.alignment = .leading; libraryList.spacing = 16; libraryList.translatesAutoresizingMaskIntoConstraints = false
        let scroll = NSScrollView(); scroll.drawsBackground = false; scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true
        let document = LibraryDocumentView(); document.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(libraryList); scroll.documentView = document
        let viewportHeight = document.heightAnchor.constraint(equalTo: scroll.contentView.heightAnchor)
        viewportHeight.priority = .defaultLow
        for child in [libraryTitle, libraryBoundary, scroll] { child.translatesAutoresizingMaskIntoConstraints = false; panel.addSubview(child) }
        NSLayoutConstraint.activate([
            libraryTitle.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 36), libraryTitle.topAnchor.constraint(equalTo: panel.topAnchor, constant: 32),
            libraryBoundary.leadingAnchor.constraint(equalTo: libraryTitle.leadingAnchor), libraryBoundary.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -36), libraryBoundary.topAnchor.constraint(equalTo: libraryTitle.bottomAnchor, constant: 14),
            scroll.leadingAnchor.constraint(equalTo: libraryTitle.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -36), scroll.topAnchor.constraint(equalTo: libraryBoundary.bottomAnchor, constant: 24), scroll.bottomAnchor.constraint(equalTo: panel.bottomAnchor, constant: -24),
            document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor), document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor), document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            document.heightAnchor.constraint(greaterThanOrEqualTo: scroll.contentView.heightAnchor), viewportHeight,
            libraryList.leadingAnchor.constraint(equalTo: document.leadingAnchor), libraryList.topAnchor.constraint(equalTo: document.topAnchor), libraryList.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -12), libraryList.bottomAnchor.constraint(lessThanOrEqualTo: document.bottomAnchor)
        ])
        return panel
    }
    private func selectSidebar(_ section: String) {
        for (id, button) in sidebarButtons {
            BrowserChromeTheme.paint(button, background: id == section ? BrowserChromeTheme.blue : .clear)
            button.contentTintColor = id == section ? .white : BrowserChromeTheme.text
        }
    }
    private func makeHomeView() -> BrowserHomeView {
        BrowserHomeView(
            navigate: { [weak self] input in self?.submitAddressText(input) },
            retry: { [weak self] in
                guard let self, let id = self.activeID, self.failedTargets[id] != nil,
                      let target = self.pendingTargets[id], self.retryableGETTargets[id] == target else { return }
                self.reload()
            },
            back: { [weak self] in self?.goBack() }
        )
    }
    private func updateHomeData() {
        guard let id = activeID else { return }
        homeView.updatePrivateMode(tabs.first(where: { $0.id == id })?.isPrivate ?? isPrivateWindow)
        homeView.updateSearchProvider(name:addressEngineName,host:addressEngineHost)
        let failed = failedTargets[id] != nil && !homeOverlayTabIDs.contains(id)
        let canRetry = pendingTargets[id].map { retryableGETTargets[id] == $0 } ?? false
        let canGoBack = recoverableFailureView(for: id) != nil || webViews[id]?.canGoBack == true
        homeView.updateRecoveryActions(canRetry: failed && canRetry, canGoBack: failed && canGoBack)
    }
    @objc private func showHomeAction() {
        guard window.isKeyWindow else { return }
        guard let id = activeID else { openHomeTab(isPrivate: isPrivateWindow); return }
        localResultPanels.removeValue(forKey:id)?.invalidate()
        showingLibrary = false
        if !homeTabIDs.contains(id) {
            homeOverlayTabIDs.insert(id)
            pageSelections.invalidate(tabID: id)
        }
        renderActivePage()
        refreshChrome()
    }
    @objc private func showSearchAction() { showHomeAction(); homeView.focusSearch() }
    @objc private func showSpaces() { showBoundary(title: "Spaces unavailable", message: "No shared spaces service is connected. Your browsing history and selected pages have not been sent anywhere.") }
    @objc private func showSettings() {
        let alert = NSAlert()
        alert.messageText = "Browser Settings"
        alert.informativeText = "Search: \(providerDisplayName)\nCurrent connection: Standard direct\nPrivate browsing changes local records; it does not hide your IP address."
        alert.addButton(withTitle: "Search Settings")
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Clear Browsing Data")
        let supplied = BrowserRouteFilterSetup.isSupplied(in: .main)
        if supplied {
            alert.addButton(withTitle: "Route Filter Setup…")
        } else {
            alert.informativeText += "\n\nThis Browser build does not include Route Filter Setup."
        }
        switch alert.runModal() {
        case .alertFirstButtonReturn: setSearchProvider()
        case .alertThirdButtonReturn: clearData()
        case NSApplication.ModalResponse(rawValue: NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + 3):
            if supplied { openRouteFilterSetup() }
        default: break
        }
    }
    @objc private func openRouteFilterSetup() {
        guard window.isKeyWindow, !closedWindow, !terminatingApp else { return }
        guard BrowserRouteFilterSetup.isSupplied(in: .main) else {
            showBoundary(title: "Route Filter Setup unavailable", message: "This Browser build does not include Route Filter Setup.")
            return
        }
        Task { @MainActor [weak self] in
            guard let self, !self.closedWindow, !self.terminatingApp else { return }
            do {
                try await BrowserRouteFilterSetup.open()
            } catch {
                guard !self.closedWindow, !self.terminatingApp else { return }
                self.showBoundary(title: "Route Filter Setup unavailable", message: error.localizedDescription)
            }
        }
    }
    @objc private func clearRecentRecords() {
        guard window.isKeyWindow, !isPrivateWindow else { return }
        let alert = NSAlert(); alert.messageText = "Clear local recent history?"; alert.informativeText = "This removes local visited-page records. Bookmarks and downloaded files remain."
        alert.addButton(withTitle: "Clear"); alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        defaults.removeObject(forKey: "history"); refreshLibrary(); updateHomeData()
    }
    @objc private func showBrowserActions(_ sender: NSButton) {
        let menu = NSMenu()
        for (title, action) in [("Select Current Page", #selector(aiPageAction)), ("Review Selected Pages", #selector(reviewSelectedPages)), ("Clear Selected Pages", #selector(clearSelectedPages)), ("New Private Window", #selector(privateTabAction)), ("New Ordinary Window", #selector(newOrdinaryWindow)), ("Site Permissions", #selector(showPermissions)), ("Settings", #selector(showSettings))] {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: ""); item.target = self; menu.addItem(item)
        }
        if !isPrivateWindow {
            menu.addItem(withTitle: "Clear Browsing History…", action: #selector(clearRecentRecords), keyEquivalent: "").target = self
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.minY), in: sender)
    }

    private func button(_ title: String, _ action: Selector, _ label: String) -> NSButton { let value = NSButton(title: title, target: self, action: action); value.isBordered = false; value.font = .systemFont(ofSize: 13, weight: .medium); value.contentTintColor = BrowserChromeTheme.text; value.setAccessibilityLabel(label); return value }
    private func symbolButton(_ symbol: String, _ action: Selector, _ label: String) -> NSButton {
        let value = NSButton(image: BrowserChromeTheme.symbol(symbol, size: 18), target: self, action: action)
        value.isBordered = false; value.contentTintColor = BrowserChromeTheme.text; value.setAccessibilityLabel(label)
        value.widthAnchor.constraint(equalToConstant: 30).isActive = true; value.heightAnchor.constraint(equalToConstant: 32).isActive = true
        return value
    }
    private func accent() -> NSColor { BrowserChromeTheme.blue }
    private func libraryButton(_ title: String, _ symbol: String, _ action: Selector) -> NSButton {
        let value = NSButton(frame: .zero)
        value.cell = SidebarNavigationButtonCell(textCell: "  " + title)
        value.image = BrowserChromeTheme.symbol(symbol, size: 18); value.target = self; value.action = action
        value.isBordered = false; value.imagePosition = .imageLeading; value.alignment = .left; value.font = .systemFont(ofSize: 14, weight: .medium); value.contentTintColor = BrowserChromeTheme.text
        return value
    }


    private func prepareInitialStandardView(for home: UUID) {
        guard coordinator == nil, !isPrivateWindow, !closedWindow, !terminatingApp,
              window.isVisible, !ProcessInfo.processInfo.isLowPowerModeEnabled,
              activeID == home, homeTabIDs.contains(home), tabs.count == 1,
              tabs.first?.isPrivate == false, webViews.isEmpty, initialStandardView == nil else { return }
        // WKWebView construction may take a full run-loop turn on a cold start.
        // Do that work once after the native window is up, without a URL, DNS
        // hint, speculative search, script, navigation delegate or network load.
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = ordinaryWebsiteDataStore
        configuration.preferences.isElementFullscreenEnabled = true
        let blank = WKWebView(frame: .zero, configuration: configuration)
        initialStandardView = blank
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self, weak blank] in
            guard let self, let blank, self.initialStandardView === blank else { return }
            self.initialStandardView = nil
        }
    }

    private func makeWebView(isPrivate: Bool) -> WKWebView {
        if !isPrivate, !isPrivateWindow, let blank = initialStandardView {
            initialStandardView = nil
            let configuration = blank.configuration
            if configuration.websiteDataStore === ordinaryWebsiteDataStore, blank.url == nil,
               !blank.isLoading, blank.backForwardList.currentItem == nil, blank.superview == nil {
                return makeWebView(configuration: configuration, prepared: blank)
            }
        }
        let configuration = WKWebViewConfiguration()
        if isPrivate { if privateStore == nil { privateStore = .nonPersistent() }; configuration.websiteDataStore = privateStore! }
        else { configuration.websiteDataStore = ordinaryWebsiteDataStore }
        configuration.preferences.isElementFullscreenEnabled = true
        return makeWebView(configuration: configuration)
    }
    private func makeWebView(configuration: WKWebViewConfiguration, prepared: WKWebView? = nil) -> WKWebView {
        let view = prepared ?? WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self; view.uiDelegate = self; view.allowsBackForwardNavigationGestures = true; view.translatesAutoresizingMaskIntoConstraints = false
        documentURLObservers[ObjectIdentifier(view)] = view.observe(\.url, options: [.new]) { [weak self] view, _ in
            Task { @MainActor [weak self, weak view] in
                guard let self, let view, let i = self.index(for: view) else { return }
                let id = self.tabs[i].id, value = view.url?.absoluteString ?? ""
                guard self.observedDocumentURLs[id] != value else { return }
                self.observedDocumentURLs[id] = value
                self.documentGenerations[id] = (self.documentGenerations[id] ?? 0) + 1
                // Same-document pushState/fragment changes do not necessarily start a navigation.
                // They still revoke the selected document, even when URL was not a selected field.
                self.pageSelections.invalidate(tabID: id)
                if self.pendingTargets[id] == nil, !view.isLoading, !self.homeTabIDs.contains(id),
                   let url = view.url, view.backForwardList.currentItem?.url == url, BrowserOmnibox.isNavigable(url) {
                    self.tabs[i].url = value; self.persistTabs(); self.refreshChrome()
                }
            }
        }
        documentTitleObservers[ObjectIdentifier(view)] = view.observe(\.title, options: [.new]) { [weak self] view, _ in
            Task { @MainActor [weak self, weak view] in
                guard let self, let view, let i = self.index(for: view),
                      let url = view.url, let rawTitle = view.title else { return }
                let id = self.tabs[i].id, title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !title.isEmpty, self.tabs[i].url == url.absoluteString,
                      self.pendingTargets[id] == nil, self.failedTargets[id] == nil,
                      !self.homeTabIDs.contains(id), self.tabs[i].title != title else { return }
                self.tabs[i].title = title
                if (self.coordinator ?? self).sessionPersistence.allowsRecording {
                    BrowserLocalProfile.refreshLatestVisitTitle(self.tabs[i], defaults: self.defaults)
                }
                self.persistTabs(); self.refreshChrome()
                if self.showingLibrary { self.refreshLibrary() }
                if self.homeOverlayTabIDs.contains(id), self.activeID == id { self.updateHomeData() }
            }
        }
        documentLoadingObservers[ObjectIdentifier(view)] = view.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
            Task { @MainActor [weak self, weak view] in
                guard let self, let view, let i = self.index(for: view) else { return }
                let id = self.tabs[i].id
                // Same-document Back can publish URL while still loading and before
                // currentItem changes, then finish without a navigation delegate call.
                // Reconcile only the now-idle committed item, without repeating the
                // URL observer's document/selection invalidation or replaying a request.
                if !view.isLoading, self.pendingTargets[id] == nil, self.failedTargets[id] == nil,
                   !self.homeTabIDs.contains(id), !self.tabs[i].crashed,
                   let url = view.url, view.backForwardList.currentItem?.url == url,
                   BrowserOmnibox.isNavigable(url), self.tabs[i].url != url.absoluteString {
                    self.tabs[i].url = url.absoluteString
                    self.persistTabs()
                    if self.activeID == id { self.refreshChrome() }
                }
                if self.activeID == id { self.updateLoadingControl() }
            }
        }
        return view
    }
    private func openTab(url: URL, isPrivate: Bool) {
        guard BrowserOmnibox.isNavigable(url) else { return }
        let view = makeWebView(isPrivate: isPrivate)
        attachTab(view, pendingURL: url, isPrivate: isPrivate)
        view.load(URLRequest(url: url))
    }
    private func attachTab(_ view: WKWebView, pendingURL url: URL, isPrivate: Bool) {
        if !isPrivate { beginOrdinarySessionActivity() }
        let id = UUID()
        documentGenerations[id] = 0; pendingTargets[id] = url; webViews[id] = view
        tabs.append(TabRecord(id: id, url: url.absoluteString, title: url.host ?? "New Tab", isPrivate: isPrivate, crashed: false))
        persistTabs(); activate(id)
    }
    private func openHomeTab(isPrivate: Bool, beginsSession: Bool = true) {
        // Closing the final tab keeps a usable native Home, but is not new
        // browsing activity and must not revive recovery after an explicit clear.
        if !isPrivate && beginsSession { beginOrdinarySessionActivity() }
        let id = UUID(); homeTabIDs.insert(id); documentGenerations[id] = 0
        tabs.append(TabRecord(id: id, url: BrowserLocalProfile.homeURL, title: isPrivate ? "Private Window" : "New Tab", isPrivate: isPrivate, crashed: false))
        activate(id); persistTabs()
    }
    private func attachToPageHost(_ view: NSView) {
        pageFinder.dismissUnlessSearching(in: view as? WKWebView)
        // Both didCommit and didFinish render the active page. Keep the live WebKit
        // surface attached across the second callback, including its first paint.
        if pageHost.subviews.count == 1, view.superview === pageHost { return }
        for current in pageHost.subviews { current.removeFromSuperview() }
        view.translatesAutoresizingMaskIntoConstraints = false; pageHost.addSubview(view)
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: pageHost.leadingAnchor), view.trailingAnchor.constraint(equalTo: pageHost.trailingAnchor), view.topAnchor.constraint(equalTo: pageHost.topAnchor), view.bottomAnchor.constraint(equalTo: pageHost.bottomAnchor)])
    }
    private func activate(_ id: UUID) {
        guard tabs.contains(where: { $0.id == id }) else { return }
        if activeID != id { clearNextAddressSearch() }
        activeID = id; showingLibrary = false; renderActivePage(); refreshChrome()
        revealActiveTab()
        persistTabs()
    }
    private func renderActivePage() {
        guard let id = activeID, let tab = tabs.first(where: { $0.id == id }) else { return }
        if showingLibrary { attachToPageHost(libraryPanel); return }
        if let results = localResultPanels[id], homeTabIDs.contains(id) {
            attachToPageHost(results)
            selectSidebar("search")
            security.stringValue = "YNX Search · Local Python documentation · No query sent online"
            return
        }
        if homeOverlayTabIDs.contains(id) {
            updateHomeData()
            attachToPageHost(homeView)
            selectSidebar("home")
            homeView.clearNavigationFeedback()
            security.stringValue = tab.isPrivate ? "Private · local records are not saved · direct IP is not hidden" : "\(providerDisplayName) search · Standard direct connection"
            return
        }
        // Session restoration keeps background GETs as metadata until their first selection.
        // Publish the view before load, so re-entrant presentation cannot send a second request.
        if webViews[id] == nil, !homeTabIDs.contains(id), tab.allowsAutomaticRestore == true,
           !tab.isPrivate, let url = URL(string: tab.url), BrowserOmnibox.isNavigable(url),
           !BrowserOmnibox.requiresLocalSearchConfirmation(url) {
            let view = makeWebView(isPrivate: false)
            webViews[id] = view
            pendingTargets[id] = url
            let restored = view.load(URLRequest(url: url))
            pendingStarts[id] = restored.map { ($0, url) }
            activeNavigationIDs[id] = restored.map(ObjectIdentifier.init)
        }
        let unavailableRestoration = !homeTabIDs.contains(id) && webViews[id] == nil && tab.allowsAutomaticRestore != true
        // Provisional navigation owns the tab's loading indicator, never the page host.
        // WebKit keeps the existing document visible until its replacement is committed.
        if homeTabIDs.contains(id) || failedTargets[id] != nil || unavailableRestoration {
            updateHomeData(); attachToPageHost(homeView); selectSidebar("home")
            if unavailableRestoration {
                if let url = URL(string: tab.url), BrowserOmnibox.requiresLocalSearchConfirmation(url) {
                    homeView.updateNavigationFeedback(title: "Local search paused", detail: "Check that YNX Search is running at the saved address. Press Return in the address bar to send this query again.", isLoading: false)
                } else {
                    homeView.updateNavigationFeedback(title: "Saved page not restored", detail: "The original request is unavailable. Your saved address and title remain. Return to the original page to submit its form again, or press Return in the address bar to open this address without resubmitting.", isLoading: false)
                }
            } else if let failure = failedTargets[id] {
                homeView.updateNavigationFeedback(title: "Unable to connect", detail: failure, isLoading: false)
            } else { homeView.clearNavigationFeedback() }
        } else if let view = webViews[id] { attachToPageHost(view); selectSidebar("") }
        if unavailableRestoration { security.stringValue = "Saved page · automatic restoration unavailable · no request sent" }
        else if let failure = failedTargets[id] { security.stringValue = failure }
        else if tab.isPrivate { security.stringValue = "Private · local records are not saved · direct IP is not hidden" }
        else if let pending = pendingTargets[id] { security.stringValue = "Loading \(pending.host ?? "page")…" }
        else if !homeTabIDs.contains(id), let view = webViews[id], let url = view.url {
            security.stringValue = view.isLoading ? "Loading \(url.host ?? "page")…" : connectionDescription(for: id, url: url)
        } else { security.stringValue = "\(providerDisplayName) search · Standard direct connection" }
    }
    private func refreshChrome() {
        refreshSearchPresentation()
        guard let id = activeID, let tab = tabs.first(where: { $0.id == id }) else { return }
        // Never display the incoming site's URL as the identity of the outgoing document.
        let loaded = failedTargets[id] == nil && pendingTargets[id] != nil
            ? webViews[id]?.backForwardList.currentItem?.url.absoluteString : nil
        let location = loaded ?? pendingTargets[id]?.absoluteString ?? (homeTabIDs.contains(id) ? "" : tab.url)
        address.displayLocation(showingLibrary || homeOverlayTabIDs.contains(id) ? "" : location, for: id)
        backButton?.isEnabled = showingLibrary || localResultPanels[id] != nil || homeOverlayTabIDs.contains(id) || recoverableFailureView(for: id) != nil || provisionalReturnView(for: id) != nil || webViews[id]?.canGoBack == true
        forwardButton?.isEnabled = !showingLibrary && webViews[id]?.canGoForward == true
        updateLoadingControl()
        refreshTabStrip()
    }

    private struct PresentedTab: Equatable {
        let id: UUID
        let title: String
        let selected: Bool
        let isPrivate: Bool
    }
    private var lastTabStrip: [PresentedTab] = []
    private func refreshTabStrip() {
        guard let id = activeID else { return }
        let presentation = tabs.map { item in
            let title = pendingTargets[item.id].map {
                (failedTargets[item.id] == nil ? "Loading · " : "Connection failed · ") + ($0.host ?? "page")
            } ?? (localResultPanels[item.id] == nil ? item.title : "YNX Search")
            return PresentedTab(id: item.id, title: title, selected: item.id == id, isPrivate: item.isPrivate)
        }
        guard presentation != lastTabStrip else { return }
        lastTabStrip = presentation
        let clip = tabStrip.enclosingScrollView?.contentView
        let origin = clip?.bounds.origin ?? .zero
        for view in tabStrip.arrangedSubviews { tabStrip.removeArrangedSubview(view); view.removeFromSuperview() }
        for item in presentation {
            let title = item.title
            let value = TabButton(title: (item.isPrivate ? "Private · " : "") + String(title.prefix(28)), target: self, action: #selector(selectTab(_:)))
            value.tabID = item.id; value.isBordered = false; value.alignment = .left; value.font = .systemFont(ofSize: 12, weight: .medium); value.contentTintColor = BrowserChromeTheme.text
            value.setAccessibilityLabel("\(item.isPrivate ? "Private " : "")tab \(title)")
            let close = TabCloseButton(image: BrowserChromeTheme.symbol("xmark", size: 11), target: self, action: #selector(closeSpecifiedTab(_:))); close.tabID = item.id; close.isBordered = false; close.contentTintColor = BrowserChromeTheme.secondary; close.setAccessibilityLabel("Close tab \(title)")
            let pill = NSStackView(views: [value, close]); pill.orientation = .horizontal; pill.spacing = 8; pill.edgeInsets = NSEdgeInsets(top: 7, left: 12, bottom: 7, right: 10); pill.wantsLayer = true
            BrowserChromeTheme.paint(pill, background: item.id == id ? BrowserChromeTheme.elevated : BrowserChromeTheme.surface); pill.layer?.cornerRadius = 10
            pill.widthAnchor.constraint(equalToConstant: 205).isActive = true; close.widthAnchor.constraint(equalToConstant: 18).isActive = true; tabStrip.addArrangedSubview(pill)
        }
        tabStrip.layoutSubtreeIfNeeded()
        let size = tabStrip.fittingSize
        tabStrip.setFrameSize(NSSize(width: size.width, height: max(size.height, clip?.bounds.height ?? 0)))
        tabStrip.layoutSubtreeIfNeeded()
        if let clip {
            let maximum = max(0, tabStrip.bounds.width - clip.bounds.width)
            clip.scroll(to: NSPoint(x: min(max(origin.x, 0), maximum), y: 0))
            tabStrip.enclosingScrollView?.reflectScrolledClipView(clip)
        }
    }

    private func revealActiveTab() {
        guard let id = activeID else { return }
        tabStrip.layoutSubtreeIfNeeded()
        for pill in tabStrip.arrangedSubviews {
            if pill.subviews.contains(where: { ($0 as? TabButton)?.tabID == id }) {
                pill.scrollToVisible(pill.bounds)
                break
            }
        }
    }
    private func openOrdinarySessionWindows() -> [[TabRecord]] {
        let root = coordinator ?? self
        return ([root] + root.ownedWindows).filter { !$0.isPrivateWindow && !$0.closedWindow }.map { $0.tabs }
    }
    private func beginOrdinarySessionActivity() {
        guard !isPrivateWindow else { return }
        let root = coordinator ?? self
        root.sessionPersistence.beginOrdinarySession()
    }
    private func persistTabs() {
        guard !isPrivateWindow else { return }
        let root = coordinator ?? self
        if let records = root.sessionPersistence.update(openOrdinaryWindows: openOrdinarySessionWindows()) {
            let controllers = ([root] + root.ownedWindows).filter { !$0.isPrivateWindow && !$0.closedWindow }
            let previous = root.sessionPersistence.activeTabID(in: records)
            // Passive callbacks from background windows cannot replace the user's
            // selected ordinary page. A private/keyless window retains that choice.
            let selected = controllers.first(where: { $0.window.isKeyWindow })
                ?? (previous == nil ? controllers.first : nil)
            if let selected { root.sessionPersistence.selectActiveTab(selected.activeID, in: records) }
            BrowserLocalProfile.persistTabs(records, activeTabID: root.sessionPersistence.activeTabID(in: records), defaults: root.defaults)
        }
    }
    private func restoreTabs() {
        for var tab in BrowserLocalProfile.restoreBrowserSession(defaults: defaults) {
            if tab.url == BrowserLocalProfile.homeURL {
                homeTabIDs.insert(tab.id); documentGenerations[tab.id] = 0; tabs.append(tab); continue
            }
            guard let url = URL(string: tab.url), BrowserOmnibox.isNavigable(url) else { continue }
            if BrowserOmnibox.requiresLocalSearchConfirmation(url) { tab.allowsAutomaticRestore = false }
            // The URL alone cannot replay a POST (or an unknown legacy request).
            // Retain the tab and allow deliberate address submission, without a load.
            documentGenerations[tab.id] = 0
            tabs.append(tab)
        }
        activeID = BrowserLocalProfile.restoredActiveTabID(in: tabs, defaults: defaults)
        sessionPersistence.selectActiveTab(activeID, in: tabs)
    }
    private func activeWebView() -> WKWebView? { guard let id = activeID else { return nil }; return webViews[id] }
    private func index(for view: WKWebView) -> Int? { guard let id = webViews.first(where: { $0.value === view })?.key else { return nil }; return tabs.firstIndex(where: { $0.id == id }) }
    private func markDownloadNavigation(_ view: WKWebView) {
        guard let i = index(for: view), let navigation = activeNavigationIDs[tabs[i].id] else { return }
        downloadNavigationIDs[tabs[i].id] = navigation
    }
    private func restorePageAfterDownloadConversion(_ view: WKWebView) {
        guard let i = index(for: view) else { return }
        let id = tabs[i].id
        guard let expected = downloadNavigationIDs[id], activeNavigationIDs[id] == expected else { return }
        pendingTargets.removeValue(forKey: id); failedTargets.removeValue(forKey: id)
        if let current = view.backForwardList.currentItem?.url, BrowserOmnibox.isNavigable(current) {
            tabs[i].url = current.absoluteString; homeTabIDs.remove(id)
        } else {
            tabs[i].url = BrowserLocalProfile.homeURL; tabs[i].title = "New Tab"; homeTabIDs.insert(id)
        }
        persistTabs()
        if activeID == id { renderActivePage(); refreshChrome() }
    }
    // Results live only on a clean native tab. Never replace an existing
    // document or send an address draft to a different window.
    private func searchDocuments(_ input:String) -> Bool {
        guard !isPrivateWindow, window.isKeyWindow, let initial = activeID,
              !BrowserOmnibox.isOnionInput(input) else { return false }
        let query = input.trimmingCharacters(in:.whitespacesAndNewlines)
        if !homeTabIDs.contains(initial) || webViews[initial] != nil || pendingTargets[initial] != nil {
            openHomeTab(isPrivate:false)
        }
        guard let id = activeID, homeTabIDs.contains(id), webViews[id] == nil else { return false }
        localResultPanels.removeValue(forKey:id)?.invalidate()
        // Forget the text entered on Home so Back never offers to send it
        // again with another (possibly internet) provider.
        homeViews.removeValue(forKey:id)
        homeOverlayTabIDs.remove(id)
        showingLibrary = false
        let editor: () -> Void = { [weak self] in
            guard let self, self.activeID == id, self.window.isKeyWindow else { return }
            self.nextAddressSearch = SearchEngineChoice(tab:id,provider:nil)
            self.refreshSearchPresentation()
            _ = self.address.restoreDraft(query,selection:NSRange(location:0,length:query.utf16.count))
        }
        let panel = BrowserLocalSearchPanel(query:query,isolated:environment["YNX_BROWSER_PROFILE_SUITE"] != nil,
            openHit:{ [weak self] url in
                guard let self, !self.isPrivateWindow, self.activeID == id, self.window.isKeyWindow,
                      !self.showingLibrary, self.localResultPanels[id]?.superview === self.pageHost,
                      !BrowserOmnibox.isOnionInput(url.absoluteString), BrowserOmnibox.isNavigable(url) else { return }
                self.openTab(url:url,isPrivate:false)
            },edit:editor,choose:{ [weak self] in
                guard let self, self.activeID == id, self.window.isKeyWindow else { return }
                editor()
                self.showSearchEngineMenu(self.searchEngineButton)
            })
        localResultPanels[id] = panel
        address.displayLocation("",for:id,replacingDraft:true)
        renderActivePage()
        refreshChrome()
        return true
    }

    @discardableResult private func navigate(_ input: String, provider: BrowserSearchProvider? = nil,
                                             embedded: Bool = false) -> Bool {
        #if YNX_STANDARD_TIMING
        submittedAt = .now()
        defer { submittedAt = nil }
        #endif
        guard window.isKeyWindow, activeID != nil else { return false }
        if BrowserOmnibox.isOnionInput(input) {
            offerTorForOnion(input)
            return false
        }
        do {
            let target = try resolveOrdinaryInput(input, provider: provider)
            if target.isSearch, embedded { return searchDocuments(input) }
            if target.isSearch, provider == nil, localSearchPort == nil, let port = pendingLocalPort {
                let original = activeID
                let confirmation = NSAlert()
                confirmation.messageText = "Use YNX Search on this Mac?"
                confirmation.informativeText = "Confirm your local service is running at 127.0.0.1:\(port). The process may have changed since your last session. Cancel keeps this query local and unsent."
                confirmation.addButton(withTitle: "Use YNX Search")
                confirmation.addButton(withTitle: "Cancel")
                guard confirmation.runModal() == .alertFirstButtonReturn, window.isKeyWindow,
                      original == activeID, port == pendingLocalPort, target.url.port == Int(port),
                      BrowserOmnibox.requiresLocalSearchConfirmation(target.url) else { return false }
                localSearchPort = port
            }
            // Coalesce only a repeated, still-provisional explicit GET. Do not intercept
            // WebKit's form navigation, reload, back/forward or the error page's Retry.
            if let id = activeID, pendingTargets[id] == target.url, retryableGETTargets[id] == target.url,
               failedTargets[id] == nil, !showingLibrary, !homeOverlayTabIDs.contains(id),
               let view = webViews[id], view.isLoading,
               let expected = activeNavigationIDs[id],
               navigationStates[id].map({ !$0.committed && !$0.stopped && expected == ObjectIdentifier($0.navigation) }) ?? true {
                address.displayLocation(view.backForwardList.currentItem?.url.absoluteString ?? target.url.absoluteString,
                                        for: id, replacingDraft: true)
                return true
            }
            beginOrdinarySessionActivity(); navigateTab(target.url)
            return true
        } catch {
            security.stringValue = "Address rejected. Enter an HTTP(S) address or search terms."
            return false
        }
    }
    private func keepsDisplayedDocument(_ tab: TabRecord, for target: URL) -> Bool {
        guard !tab.crashed, !homeTabIDs.contains(tab.id), pendingTargets[tab.id] == nil, failedTargets[tab.id] == nil,
              var displayed = URLComponents(string: tab.url),
              var destination = URLComponents(url: target, resolvingAgainstBaseURL: false),
              displayed.fragment != nil || destination.fragment != nil else { return false }
        displayed.fragment = nil
        destination.fragment = nil
        return displayed == destination
    }
    private func navigateTab(_ target: URL) {
        guard window.isKeyWindow else { return }
        guard BrowserOmnibox.isNavigable(target) else { return }
        security.stringValue = "Loading \(target.host ?? "page")…"
        guard let id = activeID, let i = tabs.firstIndex(where: { $0.id == id }) else { return }
        localResultPanels.removeValue(forKey:id)?.invalidate()
        homeOverlayTabIDs.remove(id)
        // A failed provisional request did not replace its retained document.
        // Clear that ended request before testing a fragment-only return: WebKit
        // may update only the URL, without a commit/finish to remove a pending UI.
        if recoverableFailureView(for: id) != nil {
            pendingTargets.removeValue(forKey: id)
            failedTargets.removeValue(forKey: id)
            failedProvisionalDocuments.removeValue(forKey: id)
        }
        // A replacement GET may be dispatched before WebKit starts its predecessor.
        // Late starts or cancellations for that predecessor no longer own this tab.
        if let old = pendingStarts.removeValue(forKey: id) {
            let retired = stoppedNavigations[id] ?? NSHashTable<WKNavigation>.weakObjects()
            retired.add(old.navigation)
            stoppedNavigations[id] = retired
        }
        navigationStates.removeValue(forKey: id)
        let view = webViews[id] ?? makeWebView(isPrivate: tabs[i].isPrivate)
        #if YNX_STANDARD_TIMING
        if let submittedAt {
            navigationMetrics.submitted(in: view, url: target, isPrivate: isPrivateWindow || tabs[i].isPrivate, at: submittedAt)
        } else {
            navigationMetrics.invalidate(in: view)
        }
        #endif
        if !keepsDisplayedDocument(tabs[i], for: target) { pendingTargets[id] = target }
        retryableGETTargets[id] = target
        webViews[id] = view; homeTabIDs.remove(id); failedTargets.removeValue(forKey: id); showingLibrary = false
        // Dispatch before laying out the tab strip or refreshing the sidebar.
        // A redirect from the previous request can arrive before the new didStart.
        #if YNX_STANDARD_TIMING
        navigationMetrics.willLoad(in: view, url: target)
        #endif
        let requestedNavigation = view.load(URLRequest(url: target))
        #if YNX_STANDARD_TIMING
        navigationMetrics.didLoad(in: view, navigation: requestedNavigation)
        #endif
        activeNavigationIDs[id] = requestedNavigation.map(ObjectIdentifier.init)
        if pendingTargets[id] != nil { pendingStarts[id] = requestedNavigation.map { ($0, target) } }
        address.displayLocation(view.backForwardList.currentItem?.url.absoluteString ?? target.absoluteString,
                                for: id, replacingDraft: true)
        renderActivePage(); refreshChrome()
    }
    @objc private func submitAddress() {
        submitAddressText(address.stringValue)
    }
    private func submitAddressText(_ input: String) {
        let provider = addressSearchProvider
        let embedded = addressUsesEmbeddedSearch
        guard navigate(input, provider: provider, embedded:embedded) else { return }
        clearNextAddressSearch()
        if let view = activeWebView(), view.window === window { window.makeFirstResponder(view) }
        else { window.makeFirstResponder(nil) }
    }
    @objc private func focusAddress() { guard window.isKeyWindow else { return }; window.makeFirstResponder(address); address.selectText(nil) }
    @objc private func showOrdinaryWindow() {
        guard let target = ordinaryNavigationController() else { return }
        if target.window.isMiniaturized { target.window.deminiaturize(nil) }
        target.window.makeKeyAndOrderFront(nil)
    }
    @objc private func newOrdinaryWindow() { createWindow(privateMode: false) }
    private func createWindow(privateMode: Bool) {
        let root = coordinator ?? self
        let child = BrowserController(privateWindow: privateMode, coordinator: root)
        root.ownedWindows.append(child)
        child.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
    }
    private func retireWindowWebContent() {
        pageFinder.dismiss()
        closedTabs.removeAll()
        #if YNX_STANDARD_TIMING
        for view in webViews.values { navigationMetrics.invalidate(in: view) }
        #endif
        pendingStarts.removeAll(); navigationStates.removeAll(); stoppedNavigations.removeAll(); documentLoadingObservers.removeAll()
        launchFrameGuard?.invalidate(); launchFrameGuard = nil
        documentURLObservers.removeAll(); documentTitleObservers.removeAll(); observedDocumentURLs.removeAll()
        for view in webViews.values {
            view.navigationDelegate = nil; view.uiDelegate = nil
            view.stopLoading(); view.removeFromSuperview()
        }
        // The controller retains its closed NSWindow; leaving a WKWebView in pageHost would
        // retain its document/network tasks even after the tab dictionary was cleared.
        for child in pageHost.subviews { child.removeFromSuperview() }
        webViews.removeAll(); homeViews.removeAll(); privateStore = nil; pageResponses.removeAll()
        pendingPageResponses.removeAll()
        retryableGETTargets.removeAll()
        failedProvisionalDocuments.removeAll()
        homeOverlayTabIDs.removeAll()
        for panel in localResultPanels.values { panel.invalidate() }
        localResultPanels.removeAll()
    }
    func windowWillClose(_ notification: Notification) {
        nextAddressSearch = nil
        let root = coordinator ?? self
        guard !root.terminatingApp else { return }
        closedWindow = true; closeOwnedDownloads(); selectionReviewGeneration &+= 1; pageSelections.removeAll(); selectedSources.removeAll()
        originalPagesProducer?.close(); originalPagesProducer = nil
        retireWindowWebContent()
        if !isPrivateWindow {
            _ = root.sessionPersistence.windowClosed(
                tabs: tabs, isPrivate: false, survivingOrdinaryWindows: openOrdinarySessionWindows(), activeTabID: activeID)
            persistTabs()
        }
        if coordinator != nil { root.ownedWindows.removeAll { $0 === self } }
    }
    @objc private func newTorRouteWindow() { openRoutedWindow(mode: .tor) }
    @objc private func newNymRouteWindow() { openRoutedWindow(mode: .nym) }
    private func openRoutedWindow(mode: PrivacyRouteMode) {
        Task { @MainActor [weak self] in
            do throws(BrowserRoutedLaunchError) { try await BrowserRoutedApplicationLauncher.launch(mode) }
            catch {
                self?.auditLogger.error("routed_launch_rejected mode=\(mode.launchValue, privacy: .public) error=\(error.diagnosis, privacy: .public)")
                self?.showBoundary(title: "\(mode.rawValue) · 已阻断", message: error.diagnosis)
            }
        }
    }
    private func validTorOnion(_ input: String) -> Bool {
        guard let url = try? PrivacyRouteWebTarget.resolveAddressInput(input, mode: .tor) else { return false }
        return url.host?.lowercased().hasSuffix(".onion") == true
    }
    private func offerTorForOnion(_ input: String) {
        guard let tab = activeID, validTorOnion(input) else {
            showAddressFeedback("Invalid onion address. Enter a complete Tor v3 address.")
            return
        }
        let alert = NSAlert()
        alert.messageText = "Open a Tor window?"
        alert.informativeText = "Enter this address again in the Tor window. The window must establish its protected route before browsing."
        alert.addButton(withTitle: "Open Tor Window")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn, activeID == tab, !closedWindow else { return }
        openRoutedWindow(mode: .tor)
    }

    private func clearNextAddressSearch() {
        guard nextAddressSearch != nil else { return }
        nextAddressSearch = nil
        refreshSearchPresentation()
    }
    @objc private func cancelNextAddressSearch() { clearNextAddressSearch() }

    @objc private func showSearchEngineMenu(_ sender: NSButton) {
        guard window.isKeyWindow, let tab = activeID else { return }
        let draft: (text: String, selection: NSRange)?
        if let editor = address.currentEditor() as? NSTextView {
            guard !editor.hasMarkedText() else { return }
            draft = (editor.string, editor.selectedRange())
        } else if let home = homeViews[tab], home.superview === pageHost, let text = home.editingSearchDraft {
            draft = (text, NSRange(location: text.utf16.count, length: 0))
        } else {
            draft = nil
        }
        menuAddressChoice = nil
        let menu = NSMenu()
        var choices = standardSearchProviders
        for provider in [searchProvider, savedProvider(forKey: "ordinaryCustomSearchProvider")].compactMap({ $0 }) {
            if !choices.contains(where: { $0.template == provider.template }) { choices.append(provider) }
        }
        for (title, action) in [("For This Search", #selector(useEngineOnce(_:))), ("Set Default", #selector(useDefaultEngine(_:)))] {
            let submenu = NSMenu(title: title)
            let parent = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
            parent.submenu = submenu
            for provider in choices {
                let item = submenu.addItem(withTitle: searchName(provider), action: action, keyEquivalent: "")
                item.target = self
                item.representedObject = SearchEngineChoice(tab: tab, provider: provider)
                let selected = action == #selector(useEngineOnce(_:)) ? addressSearchProvider : searchProvider
                item.state = selected?.template == provider.template && (action == #selector(useEngineOnce(_:)) || (effectiveLocalPort == nil && !embeddedByDefault)) ? .on : .off
            }
            if !isPrivateWindow {
                submenu.addItem(.separator())
                let row = submenu.addItem(withTitle:"YNX Search · Python docs",action:action,keyEquivalent:"")
                row.target = self
                row.representedObject = SearchEngineChoice(tab:tab,provider:nil)
                let chosen = action == #selector(useEngineOnce(_:)) ? activeAddressChoice != nil && addressUsesEmbeddedSearch : embeddedByDefault
                row.state = chosen ? .on : .off
            }
        }
        if activeAddressChoice != nil {
            menu.addItem(withTitle: "Cancel One-Time Choice", action: #selector(cancelNextAddressSearch), keyEquivalent: "").target = self
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Custom Search Template…", action: #selector(setSearchProvider), keyEquivalent: "").target = self
        if !isPrivateWindow {
            let local = menu.addItem(withTitle: "Advanced · Connect a local server…", action: #selector(chooseLocalSearch), keyEquivalent: "")
            local.target = self
            local.state = effectiveLocalPort == nil ? .off : .on
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.minY), in: sender)
        // AppKit owns the field editor while tracking a menu. Restore the user's
        // draft after tracking finishes and only in the tab that opened the menu.
        guard let choice = menuAddressChoice else { return }
        menuAddressChoice = nil
        guard activeID == choice.tab, window.isKeyWindow, !closedWindow else { return }
        if let draft {
            guard address.restoreDraft(draft.text, selection: draft.selection) else { return }
        } else {
            focusAddress()
            guard address.currentEditor() != nil else { return }
        }
        nextAddressSearch = choice
        refreshSearchPresentation()
        showAddressFeedback("Next search uses \(addressEngineName).")
    }
    @objc private func useEngineOnce(_ item: NSMenuItem) {
        guard let choice = item.representedObject as? SearchEngineChoice, activeID == choice.tab else { return }
        menuAddressChoice = choice
    }
    @objc private func useDefaultEngine(_ item: NSMenuItem) {
        guard let choice = item.representedObject as? SearchEngineChoice, activeID == choice.tab, window.isKeyWindow else { return }
        guard let provider = choice.provider else { useEmbeddedAsDefault(); return }
        do { try saveDefaultSearchProvider(provider) }
        catch { showBoundary(title: "Search settings", message: "The search provider could not be saved.") }
    }
    private func useEmbeddedAsDefault() {
        guard !isPrivateWindow else { return }
        nextAddressSearch = nil
        defaults.removeObject(forKey:"ordinaryLocalSearchPort")
        defaults.set(true,forKey:"ordinaryEmbeddedSearch")
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows {
            controller.localSearchPort = nil
            controller.refreshSearchPresentation()
        }
        security.stringValue = "YNX Search · Local Python documentation"
    }

    private func saveDefaultSearchProvider(_ provider: BrowserSearchProvider) throws {
        guard BrowserOmnibox.isNavigable(try provider.searchURL("test")) else { throw BrowserOmniboxError.invalidProvider }
        let builtins = standardSearchProviders
        let previous = searchProvider
        let custom = [provider, previous].first { candidate in !builtins.contains { $0.template == candidate.template } }
        let encoded = try JSONEncoder().encode(provider)
        if let custom { defaults.set(try JSONEncoder().encode(custom), forKey: "ordinaryCustomSearchProvider") }
        defaults.set(encoded, forKey: "ordinarySearchProvider")
        defaults.removeObject(forKey:"ordinaryEmbeddedSearch")
        nextAddressSearch = nil
        defaults.removeObject(forKey: "ordinaryLocalSearchPort")
        localSearchPort = nil
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows { controller.refreshSearchPresentation() }
        security.stringValue = "Search destination: \(provider.destinationHost)"
    }
    @objc private func setSearchProvider() {
        let alert = NSAlert(); alert.messageText = "Search Provider"
        alert.informativeText = "Ordinary searches send your words to this HTTPS provider. Use one {query} query value. Bookmarks and history are never added to searches."
        let current = searchProvider
        let usingBuiltin = standardSearchProviders.contains { $0.template == current.template }
        let template = usingBuiltin ? savedProvider(forKey: "ordinaryCustomSearchProvider")?.template ?? current.template : current.template
        let field = NSTextField(string: template); field.frame = NSRect(x: 0, y: 0, width: 480, height: 24); alert.accessoryView = field
        alert.addButton(withTitle: "Save"); alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: "Use DuckDuckGo")
        if !isPrivateWindow {
            alert.addButton(withTitle: "YNX Search · Python docs")
        }
        let result = alert.runModal()
        switch result {
        case .alertFirstButtonReturn, .alertThirdButtonReturn: break
        case .alertSecondButtonReturn: return
        default:
            if result.rawValue == NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + 3 {
                useEmbeddedAsDefault()
            }
            return
        }
        do {
            let provider = result == .alertThirdButtonReturn ? BrowserSearchProvider.duckDuckGo : try BrowserSearchProvider(name: "Custom", template: field.stringValue)
            try saveDefaultSearchProvider(provider)
        } catch { showBoundary(title: "Invalid search provider", message: "Use an HTTPS URL with exactly one query parameter whose full value is {query}. Credentials and fragments are not allowed.") }
    }
    @objc private func chooseLocalSearch() { selectLocalSearch() }
    private func selectLocalSearch() {
        guard !isPrivateWindow else { return }
        let alert = NSAlert()
        alert.messageText = "YNX Search on This Mac"
        alert.informativeText = "Start your YNX Search service and enter its port. Searches in this window will go to 127.0.0.1 until you close the window or change providers."
        let field = NSTextField(string: String(effectiveLocalPort ?? BrowserOmnibox.localSearchDefaultPort))
        field.frame = NSRect(x: 0, y: 0, width: 180, height: 24)
        field.setAccessibilityLabel("YNX Search port")
        let remember = NSButton(checkboxWithTitle: "Use by default and confirm on first search in each new window", target: nil, action: nil)
        remember.state = pendingLocalPort == nil ? .off : .on
        let controls = NSStackView(views: [field, remember])
        controls.orientation = .vertical; controls.alignment = .leading
        controls.frame = NSRect(x: 0, y: 0, width: 454, height: 60)
        field.widthAnchor.constraint(equalToConstant: 180).isActive = true
        alert.accessoryView = controls
        alert.addButton(withTitle: "Use YNX Search")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        guard let port = UInt16(field.stringValue), port > 0 else {
            showBoundary(title: "Invalid port", message: "Enter a port from 1 to 65535.")
            return
        }
        nextAddressSearch = nil
        localSearchPort = port
        if remember.state == .on {
            defaults.removeObject(forKey:"ordinaryEmbeddedSearch")
            defaults.set(Int(port), forKey: "ordinaryLocalSearchPort")
        }
        else { defaults.removeObject(forKey: "ordinaryLocalSearchPort") }
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows { controller.refreshSearchPresentation() }
        security.stringValue = "YNX Search · \(searchDestination)"
    }
    private func refreshSearchPresentation() {
        let name = addressEngineName
        let label = "Search \(name) or enter URL"
        searchEngineButton.title = name
        let engineLabel = activeAddressChoice == nil ? "Search engine: \(name)" : "One-time search engine: \(name)"
        searchEngineButton.setAccessibilityLabel(engineLabel)
        searchEngineButton.toolTip = engineLabel
        address.placeholderAttributedString = NSAttributedString(string: label, attributes: [.foregroundColor: BrowserChromeTheme.muted])
        address.setAccessibilityLabel("Address or \(name) search query")
        // Hidden Home views are refreshed by renderActivePage when selected.
        if let id = activeID, let home = homeViews[id], home.superview === pageHost {
            home.updateSearchProvider(name:addressEngineName,host:addressEngineHost)
        }
    }
    @objc private func useLightTheme() { setAppearance("light") }
    @objc private func useDarkTheme() { setAppearance("dark") }
    private func setAppearance(_ value: String) {
        let root = coordinator ?? self
        root.defaults.set(value, forKey: "appearanceMode")
        let appearance = NSAppearance(named: value == "dark" ? .darkAqua : .aqua)
        NSApp.appearance = appearance
        for controller in [root] + root.ownedWindows { controller.window?.appearance = appearance }
        BrowserChromeTheme.refreshAll(); buildMenu()
    }

    private func refreshLibrary() {
        for view in libraryList.arrangedSubviews { libraryList.removeArrangedSubview(view); view.removeFromSuperview() }
        if selectedLibrary == "downloads" { refreshDownloadsList(); return }
        let values: [(String,String)]
        if isPrivateWindow && selectedLibrary != "bookmarks" {
            let empty = BrowserChromeTheme.label("Private window records are not saved.", size: 13, color: BrowserChromeTheme.secondary)
            libraryList.addArrangedSubview(empty); return
        }
        let pageSize = 30
        var savedCount = 0
        func visiblePage<Record>(_ records: [Record], _ row: (Record) -> (String, String)) -> [(String, String)] {
            savedCount = records.count
            let lastPage = max(0, (records.count - 1) / pageSize)
            libraryPageIndex = min(libraryPageIndex, lastPage)
            return records.dropFirst(libraryPageIndex * pageSize).prefix(pageSize).map(row)
        }
        switch selectedLibrary {
        case "bookmarks":
            let bookmarks = defaults.array(forKey: "bookmarks") as? [[String:String]] ?? []
            values = visiblePage(bookmarks) { ($0["title"] ?? "Untitled", $0["url"] ?? "") }
        case "permissions": values = ((try? JSONDecoder().decode([PermissionRecord].self, from: defaults.data(forKey: "permissions") ?? Data())) ?? []).prefix(30).map { ("\($0.permission) · \($0.decision)", $0.origin) }
        default:
            let history = (try? JSONDecoder().decode([VisitRecord].self, from: defaults.data(forKey: "history") ?? Data())) ?? []
            values = visiblePage(history) { ($0.title, $0.url) }
        }
        if values.isEmpty { let empty = NSTextField(wrappingLabelWithString: "Nothing here yet."); empty.textColor = .tertiaryLabelColor; empty.font = .systemFont(ofSize: 12); libraryList.addArrangedSubview(empty) }
        for (title, detail) in values {
            let titleView: NSView
            if ["bookmarks", "history"].contains(selectedLibrary) {
                let link = LibraryPageButton(title: String(title.prefix(30)), target: self, action: #selector(openLibraryPage(_:)))
                link.pageURL = detail; link.bezelStyle = .recessed; link.alignment = .left
                link.setAccessibilityLabel("Open \(title)"); titleView = link
            } else { titleView = NSTextField(labelWithString: String(title.prefix(30))) }
            let detailField = NSTextField(labelWithString: String(detail.prefix(40))); detailField.font = .systemFont(ofSize: 10); detailField.textColor = .secondaryLabelColor
            let item = NSStackView(views: [titleView, detailField]); item.orientation = .vertical; item.alignment = .leading; item.spacing = 1; libraryList.addArrangedSubview(item)
        }
        if savedCount > pageSize {
            let first = libraryPageIndex * pageSize
            let previous = NSButton(title: "Previous", target: self, action: #selector(changeLibraryPage(_:)))
            let next = NSButton(title: "Next", target: self, action: #selector(changeLibraryPage(_:)))
            previous.tag = -1
            next.tag = 1
            previous.isEnabled = first > 0
            next.isEnabled = first + values.count < savedCount
            let range = NSTextField(labelWithString: "\(first + 1)–\(first + values.count) of \(savedCount)")
            let controls = NSStackView(views: [previous, range, next])
            controls.spacing = 8
            libraryList.addArrangedSubview(controls)
        }
    }
    @objc private func changeLibraryPage(_ sender: NSButton) {
        guard showingLibrary, window.isKeyWindow, sender.isEnabled,
              sender.isDescendant(of: libraryList), sender.tag == -1 || sender.tag == 1 else { return }
        libraryPageIndex = max(0, libraryPageIndex + sender.tag)
        refreshLibrary()
        libraryList.enclosingScrollView?.documentView?.scroll(.zero)
    }
    private func refreshDownloadsList() {
        let activities = downloadActivities.filter { activity in
            activity.isPrivate == isPrivateWindow && (isPrivateWindow || activity.phase != .completed || activity.historyUnavailable)
        }
        for activity in activities {
            let name = BrowserChromeTheme.label(String(activity.title.prefix(80)), size: 13, weight: .medium)
            let status = BrowserChromeTheme.label(activity.status, size: 12, color: BrowserChromeTheme.secondary)
            let text = NSStackView(views: [name, status]); text.orientation = .vertical; text.alignment = .leading; text.spacing = 3
            let row = NSStackView(views: [text]); row.orientation = .horizontal; row.alignment = .centerY; row.spacing = 16
            if activity.canCancel {
                let exactID = activity.id
                let cancel = BrowserChromeTextButton("Cancel", symbol: "xmark") { [weak self] in
                    guard let self, let key = self.activeDownloads.first(where: { $0.value.activity.id == exactID })?.key else { return }
                    self.cancelOwnedDownload(key, exactActivityID: exactID)
                }
                cancel.setAccessibilityLabel("Cancel download \(activity.title)")
                row.addArrangedSubview(cancel)
            } else if activity.canSaveAgain {
                let save = BrowserChromeTextButton("Save As…", symbol: "square.and.arrow.down") { [weak self, weak activity] in
                    guard let activity else { return }
                    self?.saveDownloadAgain(activity)
                }
                save.setAccessibilityLabel("Save download \(activity.title) again")
                row.addArrangedSubview(save)
            }
            libraryList.addArrangedSubview(row)
        }
        // Private activities are transient, confined to this window and never backed by
        // the ordinary profile's completed-download records.
        let records = isPrivateWindow ? [] : Array(BrowserDownloadPersistence.decodeRecords(
            from: defaults.data(forKey: BrowserDownloadPersistence.defaultsKey)).prefix(30))
        for record in records {
            let name = BrowserChromeTheme.label(String(record.filename.prefix(80)), size: 13, weight: .medium)
            let status = BrowserChromeTheme.label("Completed", size: 12, color: BrowserChromeTheme.secondary)
            let source = BrowserChromeTheme.label(String(record.source.prefix(90)), size: 11, color: BrowserChromeTheme.secondary)
            let row = NSStackView(views: [name, status, source]); row.orientation = .vertical; row.alignment = .leading; row.spacing = 3
            libraryList.addArrangedSubview(row)
        }
        if activities.isEmpty && records.isEmpty {
            libraryList.addArrangedSubview(BrowserChromeTheme.label(isPrivateWindow
                ? "Downloads in this private window appear here temporarily. No download history is saved."
                : "No downloads yet.", size: 13, color: BrowserChromeTheme.secondary))
        }
    }
    private func refreshDownloadActivityList() {
        guard !closedWindow, !terminatingApp else { return }
        // Retain all in-flight activities and only the latest 30 terminal rows.
        var terminalCount = 0
        downloadActivities = downloadActivities.filter { activity in
            if !activity.isTerminal { return true }
            terminalCount += 1
            if terminalCount > 30, downloadRecoveryPanels[activity.id] == nil {
                activity.discardSaveRecovery()
                return false
            }
            return true
        }
        if showingLibrary && selectedLibrary == "downloads" { refreshLibrary() }
    }
    private func openSavedPage(_ addressString: String) {
        guard window.isKeyWindow else { return }
        guard let url = URL(string: addressString), BrowserOmnibox.isNavigable(url) else {
            security.stringValue = "This saved address cannot be opened."
            return
        }
        beginOrdinarySessionActivity()
        navigateTab(url)
    }
    @objc private func openLibraryPage(_ sender: LibraryPageButton) { openSavedPage(sender.pageURL) }
    private func selectLibrary(_ value: String, title: String, boundary: String) {
        selectedLibrary = value
        libraryPageIndex = 0
        libraryTitle.stringValue = title
        libraryBoundary.stringValue = boundary
        security.stringValue = title
        showingLibrary = true
        refreshLibrary()
        selectSidebar(value)
        if libraryPanel != nil { attachToPageHost(libraryPanel) }
        libraryList.enclosingScrollView?.documentView?.scroll(.zero)
        refreshChrome()
    }

    private func showAddressFeedback(_ hint: String) {
        let current = security.stringValue
        let previous = addressFeedback.flatMap { $0.hint == current ? $0.previous : nil } ?? current
        addressFeedback = (previous, hint)
        security.stringValue = hint
    }
    func controlTextDidEndEditing(_ obj: Notification) {
        guard obj.object as? NSTextField === address else { return }
        if let feedback = addressFeedback, security.stringValue == feedback.hint {
            security.stringValue = feedback.previous
        }
        addressFeedback = nil
    }
    func controlTextDidChange(_ obj: Notification) {
        guard let field = obj.object as? NSTextField, field === address else { return }
        if field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            showAddressFeedback("Enter a website address or search terms.")
        } else if BrowserOmnibox.isOnionInput(field.stringValue) {
            showAddressFeedback(validTorOnion(field.stringValue) ? "Press Return for Tor window options." : "Enter a complete Tor v3 address.")
        } else if let target = try? resolveOrdinaryInput(field.stringValue, provider: addressSearchProvider) {
            if target.isSearch && addressUsesEmbeddedSearch {
                showAddressFeedback("Press Return to search local Python documentation.")
                return
            }
            let host = target.url.host ?? ""
            showAddressFeedback(target.isSearch ? "Press Return to search \(host)." : "Press Return to open \(host).")
        } else {
            showAddressFeedback("Enter an HTTP(S) address or search terms.")
        }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        // AppKit ends editing on Return. Keep a rejected draft in its original
        // editor so the user can correct it; let the input method commit first.
        guard control === address, !textView.hasMarkedText() else { return false }
        if command == #selector(NSResponder.cancelOperation(_:)) {
            clearNextAddressSearch()
            return false
        }
        guard command == #selector(NSResponder.insertNewline(_:)) else { return false }
        if BrowserOmnibox.isOnionInput(textView.string) {
            clearNextAddressSearch()
            offerTorForOnion(textView.string)
            return true
        }
        let provider = addressSearchProvider
        if (try? resolveOrdinaryInput(textView.string, provider: provider)) != nil {
            if activeAddressChoice != nil || addressUsesEmbeddedSearch {
                submitAddressText(textView.string)
                return true
            }
            return false
        }
        showAddressFeedback("Address rejected. Enter an HTTP(S) address or search terms.")
        return true
    }
    private func recoverableFailureView(for id: UUID) -> WKWebView? {
        guard failedTargets[id] != nil,
              let retained = failedProvisionalDocuments[id],
              activeNavigationIDs[id] == retained.navigation,
              let tab = tabs.first(where: { $0.id == id }), !tab.crashed,
              let view = webViews[id], view.url == retained.url,
              view.backForwardList.currentItem?.url == retained.url,
              tab.url == retained.url.absoluteString else { return nil }
        return view
    }
    private func stoppableState(for id: UUID) -> (navigation: WKNavigation, committed: Bool, stopped: Bool)? {
        if let state = navigationStates[id] { return state }
        guard let start = pendingStarts[id]?.navigation, pendingTargets[id] != nil,
              stoppedNavigations[id]?.contains(start) != true else { return nil }
        return (start, false, false)
    }
    private func provisionalReturnView(for id: UUID) -> WKWebView? {
        guard pendingTargets[id] != nil,
              let tab = tabs.first(where: { $0.id == id }), !tab.crashed,
              let view = webViews[id], view.isLoading,
              let state = stoppableState(for: id), !state.committed, !state.stopped,
              activeNavigationIDs[id] == ObjectIdentifier(state.navigation),
              let current = view.backForwardList.currentItem?.url,
              BrowserOmnibox.isNavigable(current), tab.url == current.absoluteString else { return nil }
        return view
    }
    @objc private func goBack() {
        guard window.isKeyWindow, let id = activeID else { return }
        if showingLibrary {
            showingLibrary = false
            renderActivePage()
            refreshChrome()
            return
        }
        if let panel = localResultPanels.removeValue(forKey:id) {
            panel.invalidate()
            renderActivePage()
            refreshChrome()
            return
        }
        if homeOverlayTabIDs.remove(id) != nil {
            beginOrdinarySessionActivity()
            showingLibrary = false
            renderActivePage()
            refreshChrome()
            return
        }
        if recoverableFailureView(for: id) != nil {
            beginOrdinarySessionActivity()
            failedProvisionalDocuments.removeValue(forKey: id)
            pendingTargets.removeValue(forKey: id)
            failedTargets.removeValue(forKey: id)
            showingLibrary = false
            renderActivePage()
            refreshChrome()
            return
        }
        if provisionalReturnView(for: id) != nil {
            guard stoppableWebView() != nil else { return }
            // The target has not committed. A same-document goBack can consume an
            // old history item without cancelling that provisional load in WebKit.
            // Stop this exact generation first and reveal its retained document;
            // a subsequent Back performs the actual committed history traversal.
            beginOrdinarySessionActivity()
            stopLoading()
            return
        }
        guard activeWebView()?.canGoBack == true else { return }
        beginOrdinarySessionActivity()
        activeWebView()?.goBack()
    }
    @objc private func goForward() {
        guard window.isKeyWindow, !showingLibrary, let id = activeID, activeWebView()?.canGoForward == true else { return }
        if homeOverlayTabIDs.remove(id) != nil {
            showingLibrary = false
            renderActivePage()
            refreshChrome()
        }
        beginOrdinarySessionActivity()
        activeWebView()?.goForward()
    }
    private func rejectsStoppedCallback(_ navigation: WKNavigation?, tabID: UUID) -> Bool {
        if let navigation { return stoppedNavigations[tabID]?.contains(navigation) == true }
        // A nil callback has no identity and cannot terminate a known in-flight generation.
        return navigationStates[tabID] != nil || pendingStarts[tabID] != nil
    }

    private func loadingPageView() -> WKWebView? {
        // WebKit can keep isLoading set after a Stop before didStart, with no
        // further KVO change. Retire the Stop action with its navigation. A
        // replacement load clears this state before dispatching the next GET.
        guard !showingLibrary, let id = activeID, !homeOverlayTabIDs.contains(id),
              navigationStates[id]?.stopped != true,
              let view = webViews[id], view.isLoading else { return nil }
        return view
    }

    private func stoppableWebView() -> WKWebView? {
        guard canOperateTabs(), let id = activeID, let view = loadingPageView(),
              let state = stoppableState(for: id), !state.stopped,
              activeNavigationIDs[id] == ObjectIdentifier(state.navigation) else { return nil }
        return view
    }

    private func updateLoadingControl() {
        let loading = loadingPageView() != nil
        reloadButton?.image = BrowserChromeTheme.symbol(loading ? "xmark" : "arrow.clockwise", size: 17)
        reloadButton?.toolTip = loading ? "Stop Loading" : "Reload"
        reloadButton?.setAccessibilityLabel(loading ? "Stop Loading" : "Reload")
    }

    @objc private func reloadOrStop() {
        guard canOperateTabs() else { return }
        if loadingPageView() != nil { stopLoading() }
        else { reload() }
    }

    @objc private func stopLoading() {
        guard let view = stoppableWebView(), let id = activeID,
              let i = index(for: view), var state = stoppableState(for: id) else { return }
        // Bind the stop to this actual navigation before WebKit can deliver cancellation.
        state.stopped = true
        navigationStates[id] = state
        let stopped = stoppedNavigations[id] ?? NSHashTable<WKNavigation>.weakObjects()
        stopped.add(state.navigation)
        stoppedNavigations[id] = stopped
        #if YNX_STANDARD_TIMING
        navigationMetrics.invalidate(in: view)
        #endif
        view.stopLoading()
        pendingPageResponses.removeValue(forKey: id)
        pendingTargets.removeValue(forKey: id)
        failedTargets.removeValue(forKey: id)
        retryableGETTargets.removeValue(forKey: id)
        failedProvisionalDocuments.removeValue(forKey: id)
        let current = view.backForwardList.currentItem?.url
        if let current, BrowserOmnibox.isNavigable(current) {
            tabs[i].url = current.absoluteString
            homeTabIDs.remove(id)
            if state.committed, let title = view.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
                tabs[i].title = title
            }
        } else {
            tabs[i].url = BrowserLocalProfile.homeURL
            tabs[i].title = tabs[i].isPrivate ? "Private Window" : "New Tab"
            homeTabIDs.insert(id)
        }
        persistTabs()
        renderActivePage()
        refreshChrome()
        if homeTabIDs.contains(id) {
            homeView.updateNavigationFeedback(title: "Loading stopped", detail: "Enter an address or search to continue.", isLoading: false)
        }
        if let current, !homeTabIDs.contains(id), !tabs[i].isPrivate {
            security.stringValue = "Loading stopped. " + connectionDescription(for: id, url: current)
        } else {
            security.stringValue = "Loading stopped."
        }
    }

    @objc private func reload() {
        guard window.isKeyWindow, let id = activeID else { return }
        if showingLibrary { refreshLibrary(); return }
        if let results = localResultPanels[id] { results.refresh(); return }
        guard !homeTabIDs.contains(id), !homeOverlayTabIDs.contains(id) else { homeView.focusSearch(); return }
        guard let view = webViews[id] else { homeView.focusSearch(); return }
        if let target = pendingTargets[id] {
            guard retryableGETTargets[id] == target else {
                security.stringValue = "This request cannot be retried from its address. Return to the original page to submit it again."
                return
            }
            beginOrdinarySessionActivity()
            navigateTab(target)
        } else if view.url != nil {
            beginOrdinarySessionActivity()
            view.reload()
        } else {
            homeView.focusSearch()
        }
    }
    @objc private func saveDownload() {
        guard window.isKeyWindow else { return }
        guard let id = activeID, pageDocument(for: id) != nil else {
            showBoundary(title: "Page unavailable", message: "Wait for the page to finish loading before saving it."); return
        }
        guard let view = activeWebView(), let url = view.url, BrowserOmnibox.isNavigable(url), let i = index(for: view) else { return }
        let context = BrowserDownloadContext(source: url.absoluteString, isPrivate: tabs[i].isPrivate)
        view.startDownload(using: URLRequest(url: url)) { [weak self] download in
            guard let self, !self.closedWindow, !self.terminatingApp else { download.cancel { _ in }; return }
            self.registerDownload(download, context: context)
        }
    }
    private func saveDownloadAgain(_ activity: BrowserDownloadActivity) {
        guard !closedWindow, !terminatingApp, !isPrivateWindow, activity.canSaveAgain,
              downloadRecoveryPanels[activity.id] == nil else { return }
        let panel = NSSavePanel()
        panel.preventsApplicationTerminationWhenModal = false
        panel.nameFieldStringValue = activity.title
        downloadRecoveryPanels[activity.id] = panel
        panel.beginSheetModal(for: window) { [weak self, weak activity] result in
            guard let self, let activity, !self.closedWindow, !self.terminatingApp,
                  self.downloadRecoveryPanels[activity.id] === panel else { return }
            self.downloadRecoveryPanels.removeValue(forKey: activity.id)
            if result == .OK, let destination = panel.url {
                let saved = activity.saveAgain(to: destination, defaults: self.defaults)
                self.security.stringValue = saved ? "Download completed to the user-selected file." : "Could not save the download to that location."
            }
            self.refreshDownloadActivityList()
        }
    }
    @objc private func newTabAction() {
        guard window.isKeyWindow else { return }
        openHomeTab(isPrivate: isPrivateWindow)
        focusAddress()
    }
    @objc private func privateTabAction() { guard window.isKeyWindow else { return }; createWindow(privateMode: true) }
    @objc private func selectTab(_ sender: TabButton) { guard canOperateTabs() else { return }; if let id = sender.tabID { activate(id) } }
    @objc private func closeSpecifiedTab(_ sender: TabCloseButton) { closeTabFromControls(sender.tabID) }
    @objc private func closeTabAction() { closeTabFromControls(activeID) }

    private func closeTabFromControls(_ id: UUID?) {
        guard canOperateTabs(), let id else { return }
        let opener = webViews[id].flatMap { popupOpeners.object(forKey: $0) }
        closeTab(id, returningTo: opener as UUID?)
    }

    private func canReopenClosedTab() -> Bool {
        canOperateTabs() && !isPrivateWindow && !closedTabs.isEmpty
    }

    private func recordClosedTab(_ id: UUID, at index: Int) {
        guard !isPrivateWindow, (coordinator ?? self).sessionPersistence.allowsRecording,
              tabs.indices.contains(index), tabs[index].id == id,
              !tabs[index].isPrivate, !homeTabIDs.contains(id) else { return }
        var tab = tabs[index]
        if let view = webViews[id] {
            // Pending targets have never become a document. Reopen the actual last
            // committed page, including while its successor is still provisional.
            guard let current = view.backForwardList.currentItem?.url,
                  BrowserOmnibox.isNavigable(current), current.absoluteString == tab.url else { return }
            if pendingTargets[id] == current, retryableGETTargets[id] != current {
                // Same-address POST/unknown transitions cannot prove which request
                // produced an item whose remote commit has not reached this controller.
                tab.allowsAutomaticRestore = false
            }
            tab.url = current.absoluteString
        } else {
            // Retain the original static session restoration boundary for POST/legacy
            // records. A newly requested page always has its owned WKWebView above.
            guard pendingTargets[id] == nil, let url = URL(string: tab.url),
                  BrowserOmnibox.isNavigable(url) else { return }
        }
        closedTabs.record(tab, at: index)
    }

    @objc private func reopenClosedTab() {
        guard canReopenClosedTab(), let closed = closedTabs.pop(),
              let url = URL(string: closed.tab.url), BrowserOmnibox.isNavigable(url) else { return }
        beginOrdinarySessionActivity()
        var tab = closed.tab
        if BrowserOmnibox.requiresLocalSearchConfirmation(url) { tab.allowsAutomaticRestore = false }
        tabs.insert(tab, at: min(closed.index, tabs.count))
        documentGenerations[tab.id] = 0
        if tab.allowsAutomaticRestore == true {
            let view = makeWebView(isPrivate: false)
            webViews[tab.id] = view
            pendingTargets[tab.id] = url
            retryableGETTargets[tab.id] = url
            activate(tab.id)
            view.load(URLRequest(url: url))
        } else {
            // No replayable request exists. Native Home renders the saved-address
            // explanation and requires a deliberate user address submission.
            activate(tab.id)
        }
        persistTabs()
    }

    private func clearClosedTabHistory() {
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows where !controller.isPrivateWindow {
            controller.closedTabs.removeAll()
        }
    }

    @objc private func closeWindowAction() { guard window.isKeyWindow, !closedWindow else { return }; window.performClose(nil) }
    private func closeTab(_ id: UUID, returningTo opener: UUID? = nil) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        recordClosedTab(id, at: index)
        retryableGETTargets.removeValue(forKey: id)
        navigationStates.removeValue(forKey: id)
        pendingStarts.removeValue(forKey: id)
        stoppedNavigations.removeValue(forKey: id)
        failedProvisionalDocuments.removeValue(forKey: id)
        localResultPanels.removeValue(forKey:id)?.invalidate()
        homeOverlayTabIDs.remove(id)
        let wasActive = activeID == id
        pageResponses.removeValue(forKey: id)
        pendingPageResponses.removeValue(forKey: id)
        pageSelections.invalidate(tabID: id); documentGenerations.removeValue(forKey: id); pendingTargets.removeValue(forKey: id); failedTargets.removeValue(forKey: id); activeNavigationIDs.removeValue(forKey: id); downloadNavigationIDs.removeValue(forKey: id); homeTabIDs.remove(id)
        if let view = webViews[id] {
            pageFinder.dismissIfSearching(in: view)
            #if YNX_STANDARD_TIMING
            navigationMetrics.invalidate(in: view)
            #endif
            documentLoadingObservers.removeValue(forKey: ObjectIdentifier(view))
            documentURLObservers.removeValue(forKey: ObjectIdentifier(view))
            documentTitleObservers.removeValue(forKey: ObjectIdentifier(view))
        }
        observedDocumentURLs.removeValue(forKey: id)
        webViews[id]?.stopLoading(); webViews[id]?.removeFromSuperview(); webViews.removeValue(forKey: id); tabs.remove(at: index)
        homeViews.removeValue(forKey: id)
        persistTabs()
        if wasActive {
            if tabs.isEmpty { openHomeTab(isPrivate: isPrivateWindow, beginsSession: false) }
            else if let opener, tabs.contains(where: { $0.id == opener }) { activate(opener) }
            else { activate(tabs[min(index, tabs.count - 1)].id) }
        } else { refreshChrome() }
    }
    @objc private func bookmarkAction() {
        guard window.isKeyWindow else { return }
        guard let id = activeID, pageDocument(for: id) != nil else {
            showBoundary(title: "Page unavailable", message: "Open a web page and wait for it to finish loading before bookmarking it."); return
        }
        guard let tab = activeID.flatMap({ id in tabs.first(where: { $0.id == id }) }), let canonical = BrowserLocalProfile.canonicalBookmarkURL(tab.url) else { return }
        if tab.isPrivate {
            let alert = NSAlert(); alert.messageText = "Save this private page as a bookmark?"
            alert.informativeText = "This explicitly saves the page title and URL in your ordinary profile, where they remain after the private tab is closed."
            alert.addButton(withTitle: "Save Bookmark"); alert.addButton(withTitle: "Cancel")
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        let values = defaults.array(forKey: "bookmarks") as? [[String: String]] ?? []
        let exists = values.contains { BrowserLocalProfile.canonicalBookmarkURL($0["url"] ?? "") == canonical }
        BrowserLocalProfile.updateBookmark(defaults: defaults, url: canonical, title: tab.title, remove: exists && !tab.isPrivate)
        selectLibrary("bookmarks", title: "Bookmarks", boundary: "Open a bookmarked page and click its star to remove it.")
    }
    @objc private func showHistory() { selectLibrary("history", title: "History", boundary: "History is stored on this Mac. Private tabs never appear here.") }
    @objc private func showBookmarks() { selectLibrary("bookmarks", title: "Bookmarks", boundary: "Bookmarks sync is not configured; records remain on this Mac.") }
    @objc private func showDownloads() { selectLibrary("downloads", title: "Downloads", boundary: "Downloaded files may remain outside YNX even after browser data is cleared.") }
    @objc private func showPermissions() { selectLibrary("permissions", title: "Site permissions", boundary: "Decisions are bound to an exact origin. Private decisions are never saved.") }
    @objc private func showSecurity() {
        if showingLibrary {
            showBoundary(title: libraryTitle.stringValue, message: "This panel shows local browser data on this Mac.")
            return
        }
        guard let id = activeID, let tab = tabs.first(where: { $0.id == id }) else {
            showBoundary(title: "Page information", message: "No loaded website. No connection information is available.")
            return
        }
        if localResultPanels[id] != nil {
            showBoundary(title:"YNX Search", message:"This tab shows public Python documentation titles and links from the local index. The query stays on this Mac. A link opens online only when selected.")
            return
        }
        if homeOverlayTabIDs.contains(id) || (homeTabIDs.contains(id) && pendingTargets[id] == nil && failedTargets[id] == nil) {
            showBoundary(title: "Native Home", message: "This is the native Home page. No website identity is shown here.")
            return
        }
        let requestedOrigin = pendingTargets[id].flatMap { BrowserPageSelectionStore.canonicalOrigin($0.absoluteString) }
        if failedTargets[id] != nil {
            showBoundary(title: requestedOrigin ?? "Connection not completed", message: "The requested connection did not complete. No verified page identity or transport is shown for that request.")
            return
        }
        if pendingTargets[id] != nil {
            showBoundary(title: requestedOrigin ?? "Connecting", message: "This connection has not completed. No verified page identity is shown for the requested address.")
            return
        }
        guard let view = webViews[id] else {
            let savedOrigin = BrowserPageSelectionStore.canonicalOrigin(tab.url) ?? "Unavailable"
            showBoundary(title: "Page not loaded", message: "Saved address: \(savedOrigin)\n\nNo connection has been verified. A saved address is not a loaded website.")
            return
        }
        guard !tab.crashed, pageHost.subviews.contains(view), let url = view.url,
              BrowserOmnibox.isNavigable(url), let current = view.backForwardList.currentItem?.url,
              current.absoluteString.prefix(while: { $0 != "#" }) == url.absoluteString.prefix(while: { $0 != "#" }),
              let origin = BrowserPageSelectionStore.canonicalOrigin(url.absoluteString) else {
            showBoundary(title: "Page information", message: "No loaded website can be confirmed. No verified page identity or connection information is available.")
            return
        }
        let transport: String
        if url.scheme?.lowercased() == "https" {
            transport = "HTTPS transport; WebKit applies system certificate trust to this loaded document. A valid certificate does not prove that a site is trustworthy."
                + (view.hasOnlySecureContent ? "" : " Some page content is not secure.")
        } else {
            transport = "HTTP transport is not encrypted. Other people on the network may be able to read or change this connection."
        }
        showBoundary(title: origin, message: transport)
    }
    private func pageDocument(for id: UUID) -> BrowserPageDocument? {
        if showingLibrary && activeID == id { return nil }
        guard !homeTabIDs.contains(id), !homeOverlayTabIDs.contains(id), pendingTargets[id] == nil, failedTargets[id] == nil else { return nil }
        guard let tab = tabs.first(where: { $0.id == id }), let url = webViews[id]?.url,
              !tab.crashed, BrowserOmnibox.isNavigable(url), !webViews[id]!.isLoading else { return nil }
        let origin = BrowserPageSelectionStore.canonicalOrigin(url.absoluteString) ?? ""
        return BrowserPageDocument(tabID: id, profileID: environment["YNX_BROWSER_PROFILE_SUITE"] ?? "ordinary", generation: documentGenerations[id] ?? 0, origin: origin, isPrivate: tab.isPrivate)
    }
    private func extractPage(_ view: WKWebView, fields: [String]) async throws -> BrowserPageContent {
        let fieldData = try JSONSerialization.data(withJSONObject: fields)
        let fieldJSON = String(decoding: fieldData, as: UTF8.self)
        return try await withCheckedThrowingContinuation { continuation in
            view.evaluateJavaScript("(\(BrowserPageSelectionStore.extractionScript))(\(fieldJSON))", in: nil, in: .defaultClient) { result in
                switch result {
                case .failure(let error): continuation.resume(throwing: error)
                case .success(let value):
                    guard let data = value as? [String: String], let url = data["url"], let title = data["title"], let text = data["text"] else { continuation.resume(throwing: BrowserOmniboxError.invalidURL); return }
                    continuation.resume(returning: BrowserPageContent(url: url, title: title, text: text))
                }
            }
        }
    }
    @objc private func aiPageAction() {
        guard window.isKeyWindow else { return }
        guard let id = activeID, let document = pageDocument(for: id), let view = webViews[id] else {
            showBoundary(title: "Page unavailable", message: "Open a page and wait for it to finish loading before selecting it."); return
        }
        guard !document.isPrivate else { showBoundary(title: "Private page", message: "Private pages cannot be selected for a task. Ordinary browsing remains available."); return }
        let alert = NSAlert(); alert.messageText = "Select this page"
        alert.informativeText = "Page: \(view.title ?? document.origin)\nOrigin: \(document.origin)\n\nChoose fields for a local snapshot. Nothing is sent to a provider. Hidden content, forms and subframes are excluded. Navigation requires a new selection.\n\nTo prepare pages for an existing AI task, enter its task reference before selecting. Changing the reference clears the previous selections. Access is checked separately by AI."
        let title = NSButton(checkboxWithTitle: "Page title", target: nil, action: nil); title.state = .on
        let url = NSButton(checkboxWithTitle: "Page URL (including query)", target: nil, action: nil); url.state = .on
        let text = NSButton(checkboxWithTitle: "Visible page text", target: nil, action: nil); text.state = .on
        let taskReference = NSTextField(string: selectedPageTaskID ?? "")
        taskReference.placeholderString = "Task reference (optional; blank keeps pages local)"
        taskReference.setAccessibilityLabel("Selected pages task reference")
        taskReference.widthAnchor.constraint(equalToConstant: 440).isActive = true
        let choices = NSStackView(views: [title, url, text, taskReference]); choices.orientation = .vertical; choices.alignment = .leading; choices.frame = NSRect(x: 0, y: 0, width: 440, height: 114); alert.accessoryView = choices
        alert.addButton(withTitle: "Select Page"); alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let fields = [("title", title), ("url", url), ("text", text)].filter { $0.1.state == .on }.map { $0.0 }
        guard !fields.isEmpty else { return }
        let requestedReference = taskReference.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard requestedReference.utf8.count <= 1024, !requestedReference.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
            showBoundary(title: "Invalid task reference", message: "Use the reference shown by the existing AI task, or leave it blank to keep pages local."); return
        }
        let requestedTask = requestedReference.isEmpty ? localPageSetID : requestedReference
        selectionReviewGeneration &+= 1
        let selectionOperation = selectionReviewGeneration
        Task { @MainActor in
            do {
                let content = try await extractPage(view, fields: fields)
                guard !closedWindow, selectionReviewGeneration == selectionOperation else { return }
                guard pageDocument(for: id) == document else { security.stringValue = "Page changed. Select it again."; return }
                if !requestedTask.utf8.elementsEqual(pageSelectionTaskID.utf8) {
                    pageSelections.removeAll(); selectedSources.removeAll()
                    selectedPageTaskID = requestedReference.isEmpty ? nil : requestedReference
                }
                pageSelections.invalidate(tabID: id)
                let sources = try pageSelections.selectPages([BrowserPageConfirmation(document: document, taskID: requestedTask, allowedFields: fields, content: content, confirmed: true)])
                selectedSources.removeAll { $0.document.tabID == id }; selectedSources.append(contentsOf: sources)
                security.stringValue = "\(selectedSources.count) page(s) selected locally. Review in Navigate menu. No content has been sent."
            } catch { security.stringValue = "Page selection failed: \(error.localizedDescription)" }
        }
    }
    /// Local producer read port. The original task authority must independently authorize
    /// the AI task/profile and disclosure before it can consume this detached readout.
    private func readSelectedPageBatch(_ sources: [BrowserPageSource]) async throws -> BrowserPageReadBatch {
        guard !closedWindow, !isPrivateWindow else { throw BrowserPageSelectionError.denied }
        let selectedTask = pageSelectionTaskID
        let batch = try await pageSelections.readSelectedPageBatch(sources,
            taskID: selectedTask, profileID: environment["YNX_BROWSER_PROFILE_SUITE"] ?? "ordinary",
            currentDocument: { [self] id in pageDocument(for: id) },
            extract: { [self] source in
                guard !closedWindow, let view = webViews[source.document.tabID],
                      pageDocument(for: source.document.tabID) == source.document else { throw BrowserPageSelectionError.unavailable }
                return try await extractPage(view, fields: source.fields)
            })
        guard !closedWindow, !isPrivateWindow, pageSelectionTaskID.utf8.elementsEqual(selectedTask.utf8) else { throw BrowserPageSelectionError.denied }
        return batch
    }
    @objc private func reviewSelectedPages() {
        guard window.isKeyWindow else { return }
        guard !selectedSources.isEmpty else { showBoundary(title: "Selected pages", message: "No pages selected."); return }
        selectionReviewGeneration &+= 1; let expected = selectionReviewGeneration
        Task { @MainActor in
            var results: [String] = []
            do {
                let batch = try await readSelectedPageBatch(selectedSources)
                guard !closedWindow, selectionReviewGeneration == expected else { return }
                for result in batch.pages {
                    let source = result.source
                    if let bytes = result.snapshotBytes {
                        let values = try BrowserPageSelectionStore.previewFields(bytes, source: source)
                        let labels = ["url": "Page URL", "title": "Page title", "text": "Visible page text"]
                        let fields = source.fields.map { "\(labels[$0] ?? $0):\n\(values[$0] ?? "")" }.joined(separator: "\n\n")
                        results.append("\(source.document.origin) · AVAILABLE · \(bytes.count) bytes\n\(fields)")
                    } else {
                        results.append("\(source.document.origin) · \(result.state.rawValue) · select this page again")
                    }
                }
            } catch let error as BrowserPageSelectionError {
                results = ["Selected pages · \(error.rawValue) · no page content was released"]
            } catch {
                results = ["Selected pages · UNAVAILABLE · no page content was released"]
            }
            guard !closedWindow, selectionReviewGeneration == expected else { return }
            let alert = NSAlert(); alert.messageText = "Selected pages · human review"
            alert.informativeText = "Only the fields you selected are shown. These frozen snapshots stay on this Mac. No provider or Agent has received them."
            let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 720, height: 420))
            scroll.hasVerticalScroller = true; scroll.hasHorizontalScroller = false; scroll.borderType = .bezelBorder
            let text = NSTextView(frame: scroll.bounds); text.isEditable = false; text.isSelectable = true
            text.font = .systemFont(ofSize: 13); text.textContainerInset = NSSize(width: 12, height: 12)
            text.isHorizontallyResizable = false; text.isVerticallyResizable = true; text.autoresizingMask = [.width]
            text.textContainer?.widthTracksTextView = true
            text.string = results.isEmpty ? "No pages selected." : results.joined(separator: "\n\n────────────────────────\n\n")
            text.setAccessibilityLabel("Selected page snapshots"); scroll.documentView = text; alert.accessoryView = scroll
            alert.addButton(withTitle: "Close"); alert.runModal()
        }
    }
    @objc private func clearSelectedPages() {
        guard window.isKeyWindow else { return }
        selectionReviewGeneration &+= 1; pageSelections.removeAll(); selectedSources.removeAll(); selectedPageTaskID = nil
        security.stringValue = "Local page selections cleared. Browsing, bookmarks and downloaded files remain."
    }
    @objc private func startWalletSignIn() {
        guard window.isKeyWindow else { return }
        guard let tab = activeID.flatMap({ id in tabs.first(where: { $0.id == id }) }), !tab.isPrivate else {
            showBoundary(title: "Wallet unavailable in Private", message: "A separate private-session Wallet contract is not configured. Ordinary private browsing can continue.")
            return
        }
        do {
            let issued = Date()
            let expires = issued.addingTimeInterval(300)
            let nonce = try randomToken(32)
            let signingKey = try deviceSigningKey()
            let publicKey = try devicePublicKey(signingKey)
            let bindings = BrowserWalletCallbackBindings.macOS
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let request: [String: Any] = [
                "version": "1",
                "nonce": nonce,
                "chainId": bindings.chainId,
                "requestingProduct": bindings.requestingProduct,
                "productClientId": bindings.productClientId,
                "bundleId": bindings.bundleId,
                "productDeviceAlgorithm": bindings.productDeviceAlgorithm,
                "productDeviceKey": publicKey,
                "callback": bindings.callback,
                "scopes": bindings.orderedScopes,
                "purpose": "Sign in to YNX Browser",
                "issuedAt": formatter.string(from: issued),
                "expiresAt": formatter.string(from: expires)
            ]
            let data = try JSONSerialization.data(withJSONObject: request)
            var components = URLComponents()
            components.scheme = "ynxwallet"
            components.host = "authorize"
            components.queryItems = [URLQueryItem(name: "request", value: data.base64URLEncodedString())]
            guard let link = components.url else {
                throw NSError(domain: "YNXBrowser", code: 1, userInfo: [NSLocalizedDescriptionKey: "Wallet link creation failed"])
            }
            try BrowserWalletCallbackPolicy.persistPending(
                nonce: nonce,
                expiresAt: expires,
                defaults: defaults,
                signingKey: signingKey,
                bindings: bindings
            )
            auditLogger.notice("wallet_request_pending code=BR-WALLET-REQUEST-PENDING")
            if !NSWorkspace.shared.open(link) {
                BrowserWalletCallbackPolicy.clearPending(defaults: defaults)
                auditLogger.error("wallet_request_open_failed code=BR-WALLET-REQUEST-APP-UNAVAILABLE")
                security.stringValue = "YNX Wallet is unavailable. No session was created."
            }
        } catch {
            BrowserWalletCallbackPolicy.clearPending(defaults: defaults)
            auditLogger.error("wallet_request_failed code=BR-WALLET-REQUEST-INTERNAL")
            security.stringValue = "Wallet request failed. No session was created."
        }
    }
    @objc private func showAbout() { showBoundary(title: "YNX Browser · Testnet Preview", message: "Engine: Apple WebKit (WKWebView)\nOrdinary search: \(providerDisplayName) (\(searchDestination))\nPrivacy: no claim of perfect privacy\nSigning: the browser never signs; YNX Wallet performs final review.") }
    @objc private func clearData() {
        let alert = NSAlert()
        alert.messageText = "Clear browsing data?"
        alert.informativeText = isPrivateWindow ? "Only this private window's temporary cookies and pages are cleared. Ordinary history, accounts and downloads remain." : "Cookies, cache, history, permissions, recovery state and any pending Wallet review are cleared. Bookmarks and downloaded files remain."
        alert.addButton(withTitle: "Clear")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        selectionReviewGeneration &+= 1; pageSelections.removeAll(); selectedSources.removeAll()
        if isPrivateWindow {
            privateStore?.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
            retireWindowWebContent()
            tabs.removeAll(); homeTabIDs.removeAll(); pendingTargets.removeAll(); failedTargets.removeAll()
            openHomeTab(isPrivate: true); return
        }
        initialStandardView = nil
        clearClosedTabHistory()
        ordinaryWebsiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        defaults.removeObject(forKey: "history")
        defaults.removeObject(forKey: "permissions")
        let root = coordinator ?? self
        for controller in [root] + root.ownedWindows where !controller.isPrivateWindow {
            for panel in controller.localResultPanels.values { panel.invalidate() }
            let active = controller.activeID.map { controller.localResultPanels[$0] != nil } == true
            controller.localResultPanels.removeAll()
            if active { controller.renderActivePage(); controller.refreshChrome() }
        }
        _ = root.sessionPersistence.clear()
        defaults.removeObject(forKey: "tabs")
        defaults.removeObject(forKey: BrowserLocalProfile.activeTabKey)
        BrowserWalletCallbackPolicy.clearPending(defaults: defaults)
        auditLogger.notice("local_data_cleared code=BR-DATA-CLEAR")
        security.stringValue = "Local browsing data and pending Wallet review cleared. Bookmarks and downloaded files remain."
        refreshLibrary(); updateHomeData()
    }
    @objc private func checkUpdates() { showBoundary(title:"Signed update boundary",message:"No signed update feed is configured. Web pages and AI output cannot replace this app. Install only a signed and notarized application bundle from the reviewed release channel.") }

    private func confirmFormResubmission(to url: URL, in view: WKWebView) -> Bool {
        guard !closedWindow, !terminatingApp, window.isKeyWindow, window.attachedSheet == nil, NSApp.modalWindow == nil,
              let id = activeID, webViews[id] === view else { return false }
        let generation = documentGenerations[id]
        let displayedURL = view.url
        let alert = NSAlert()
        alert.messageText = "Send form again?"
        alert.informativeText = "Sending the form to \(url.host ?? "this site") again may repeat your last action."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Send again")
        return alert.runModal() == .alertSecondButtonReturn && !closedWindow && !terminatingApp
            && activeID == id && webViews[id] === view && documentGenerations[id] == generation && view.url == displayedURL
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if ["ynxwallet", "ynx-wallet"].contains(url.scheme?.lowercased() ?? "") { decisionHandler(.cancel); reviewWalletURL(url, initiatingOrigin: navigationAction.sourceFrame.securityOrigin); return }
        if navigationAction.shouldPerformDownload, navigationAction.sourceFrame.isMainFrame,
           BrowserOmnibox.isSameOriginBlobDownload(url, documentURL: webView.url) { markDownloadNavigation(webView); decisionHandler(.download); return }
        let sandboxedSubframe = navigationAction.targetFrame?.isMainFrame == false && ["about", "data", "blob"].contains(url.scheme?.lowercased() ?? "")
        guard BrowserOmnibox.isNavigable(url) || sandboxedSubframe else {
            decisionHandler(.cancel); security.stringValue = "Navigation rejected. Only HTTP(S) pages are supported."; return
        }
        let origin = "\(url.scheme ?? "")://\(url.host ?? "")"
        if phishingOrigins.contains(origin) { decisionHandler(.cancel); showBoundary(title: "Known-list warning", message: "This origin matches the configured operator blocklist. Navigation stopped. This list does not guarantee protection from other phishing sites."); return }
        let request = navigationAction.request
        let method = request.httpMethod?.uppercased()
        let hasBody = request.httpBody?.isEmpty == false || request.httpBodyStream != nil
        if [.formResubmitted, .reload, .backForward].contains(navigationAction.navigationType),
           (method != "GET" && method != "HEAD" || hasBody), !confirmFormResubmission(to: url, in: webView) {
            decisionHandler(.cancel); return
        }
        if navigationAction.shouldPerformDownload {
            if navigationAction.targetFrame?.isMainFrame == true { markDownloadNavigation(webView) }
            decisionHandler(.download); return
        }
        var presentNavigation = false
        if navigationAction.targetFrame?.isMainFrame == true, let i = index(for: webView) {
            let id = tabs[i].id; pageSelections.invalidate(tabID: id)
            // A toolbar click can pump the run loop while the request is still
            // waiting for policy. Do not let this callback resurrect a stopped GET.
            if let start = pendingStarts[id], start.url == url, method == "GET", !hasBody,
               navigationAction.navigationType == .other,
               activeNavigationIDs[id] == ObjectIdentifier(start.navigation),
               stoppedNavigations[id]?.contains(start.navigation) == true {
                pendingStarts.removeValue(forKey: id)
                decisionHandler(.cancel)
                return
            }
            // A failed form submission cannot be retried by inventing a GET for its URL.
            retryableGETTargets[id] = method == "GET" && !hasBody ? url : nil
            // An in-page anchor can receive a policy callback without a subsequent commit or finish.
            // Leave the rendered document in place so the URL observer can record the anchor.
            let canKeepPage = navigationAction.request.httpMethod == "GET" && navigationAction.navigationType != .reload
                && keepsDisplayedDocument(tabs[i], for: url)
            if !canKeepPage {
                // A typed load already owns its pending target. The policy callback for
                // that same load must not clear Stop or rebuild the main window again.
                let alreadyPresented = pendingTargets[id] == url && failedTargets[id] == nil
                    && !homeTabIDs.contains(id) && navigationAction.navigationType == .other
                if !alreadyPresented { navigationStates.removeValue(forKey: id) }
                pendingTargets[id] = url; failedTargets.removeValue(forKey: id); homeTabIDs.remove(id)
                presentNavigation = activeID == id && !alreadyPresented
            }
        }
        if navigationAction.navigationType != .other { beginOrdinarySessionActivity() }
        decisionHandler(.allow)
        if presentNavigation { renderActivePage(); refreshChrome() }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        #if YNX_STANDARD_TIMING
        if navigationResponse.isForMainFrame, let index = index(for: webView) {
            navigationMetrics.didReceive(in: webView, navigation: navigationStates[tabs[index].id]?.navigation, response: navigationResponse)
        }
        #endif
        // A 204 completes the request without replacing its source document.
        // Retire only the pending main navigation: WebKit's ensuing 102 policy
        // interruption is not a transport failure and must not hide that document.
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse, response.statusCode == 204,
           let responseURL = response.url, let i = index(for: webView), pendingTargets[tabs[i].id] == responseURL,
           let state = navigationStates[tabs[i].id], !state.committed, !state.stopped,
           activeNavigationIDs[tabs[i].id] == ObjectIdentifier(state.navigation) {
            let id = tabs[i].id
            let retired = stoppedNavigations[id] ?? NSHashTable<WKNavigation>.weakObjects()
            retired.add(state.navigation); stoppedNavigations[id] = retired
            navigationStates.removeValue(forKey: id); activeNavigationIDs.removeValue(forKey: id)
            pendingTargets.removeValue(forKey: id); failedTargets.removeValue(forKey: id)
            pendingPageResponses.removeValue(forKey: id); failedProvisionalDocuments.removeValue(forKey: id)
            if let current = webView.backForwardList.currentItem?.url, BrowserOmnibox.isNavigable(current) {
                tabs[i].url = current.absoluteString; homeTabIDs.remove(id)
                // The old document's committed method controls recovery; the
                // empty response's GET must never make a POST document replayable.
                retryableGETTargets[id] = tabs[i].allowsAutomaticRestore == true ? current : nil
            } else {
                tabs[i].url = BrowserLocalProfile.homeURL
                tabs[i].title = tabs[i].isPrivate ? "Private Window" : "New Tab"
                homeTabIDs.insert(id); retryableGETTargets.removeValue(forKey: id)
            }
            persistTabs()
            if activeID == id { renderActivePage(); refreshChrome() }
            decisionHandler(.cancel); return
        }
        // A server attachment may still have a renderable MIME type (such as text/plain).
        // Let WebKit supply its filename through the existing owned save-decision path.
        let response = navigationResponse.response as? HTTPURLResponse
        let shouldDownload = BrowserDownloadDisposition.shouldDownload(
            canShowMIMEType: navigationResponse.canShowMIMEType,
            contentDisposition: response?.value(forHTTPHeaderField: "Content-Disposition"))
        if navigationResponse.isForMainFrame {
            if shouldDownload {
                markDownloadNavigation(webView)
            } else if let response, let url = response.url, let i = index(for: webView) {
                pendingPageResponses[tabs[i].id] = (url, response.statusCode)
            }
        }
        decisionHandler(shouldDownload ? .download : .allow)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard let i = index(for: webView) else { return }
        let tabID = tabs[i].id
        if let navigation, stoppedNavigations[tabID]?.contains(navigation) == true {
            // stopLoading can run before WebKit has applied its policy decision.
            // Only repeat the cancellation for that exact, still-current load.
            if pendingStarts[tabID]?.navigation === navigation, activeNavigationIDs[tabID] == ObjectIdentifier(navigation) {
                pendingStarts.removeValue(forKey: tabID)
                webView.stopLoading()
                pendingTargets.removeValue(forKey: tabID)
                retryableGETTargets.removeValue(forKey: tabID)
                if activeID == tabID { renderActivePage(); refreshChrome() }
            }
            return
        }
        if navigation == nil && pendingStarts[tabID] != nil { return }
        pendingStarts.removeValue(forKey: tabID)
        #if YNX_STANDARD_TIMING
        navigationMetrics.didStart(in: webView, navigation: navigation)
        #endif
        pageFinder.dismissIfSearching(in: webView)
        let id = tabs[i].id
        failedProvisionalDocuments.removeValue(forKey: id)
        downloadNavigationIDs.removeValue(forKey: id)
        pendingPageResponses.removeValue(forKey: id)
        if let navigation {
            activeNavigationIDs[id] = ObjectIdentifier(navigation)
            navigationStates[id] = (navigation, committed: false, stopped: false)
        } else {
            navigationStates.removeValue(forKey: id)
            activeNavigationIDs.removeValue(forKey: id)
        }
        if activeID == id { refreshChrome() }
        documentGenerations[id] = (documentGenerations[id] ?? 0) + 1
        pageSelections.invalidate(tabID: id)
    }
    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        guard let navigation, let i = index(for: webView) else { return }
        let id = tabs[i].id
        #if YNX_STANDARD_TIMING
        navigationMetrics.didRedirect(in: webView, navigation: navigation, url: webView.url)
        #endif
        // A redirect gets another action-policy decision but no new didStart. WebKit
        // supplies the original navigation here, so Stop can cancel that exact load.
        guard activeNavigationIDs[id] == ObjectIdentifier(navigation),
              navigationStates[id] == nil, pendingTargets[id] != nil, failedTargets[id] == nil,
              !rejectsStoppedCallback(navigation, tabID: id) else { return }
        navigationStates[id] = (navigation, committed: false, stopped: false)
        if activeID == id { refreshChrome() }
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let i = index(for: webView), let url = webView.url else { return }
        let id = tabs[i].id
        if rejectsStoppedCallback(navigation, tabID: id) { return }
        if let navigation, let expected = activeNavigationIDs[id], expected != ObjectIdentifier(navigation) { return }
        #if YNX_STANDARD_TIMING
        navigationMetrics.didCommit(in: webView, navigation: navigation)
        #endif
        // Keep the displayed document's status until WebKit replaces that document.
        pageResponses[id] = pendingPageResponses.removeValue(forKey: id)
        if let navigation, navigationStates[id]?.navigation === navigation {
            navigationStates[id]?.committed = true
        }
        failedProvisionalDocuments.removeValue(forKey: id)
        // Only a committed document changes recovery eligibility. A failed or cancelled
        // form submission must not destroy the previous document's safe GET recovery.
        tabs[i].allowsAutomaticRestore = retryableGETTargets[id] == url
        tabs[i].url = url.absoluteString; pendingTargets.removeValue(forKey: id); failedTargets.removeValue(forKey: id); homeTabIDs.remove(id)
        if activeID == id { renderActivePage(); refreshChrome() }
    #if YNX_STANDARD_TIMING
        if activeID == id, webView.superview === pageHost { navigationMetrics.didShow(in: webView) }
    #endif
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard !closedWindow, !terminatingApp, navigationAction.targetFrame == nil,
              let url = navigationAction.request.url, BrowserOmnibox.isNavigable(url),
              let i = index(for: webView),
              configuration.websiteDataStore === webView.configuration.websiteDataStore else { return nil }
        let view = makeWebView(configuration: configuration)
        popupOpeners.setObject(tabs[i].id as NSUUID, forKey: view)
        attachTab(view, pendingURL: url, isPrivate: tabs[i].isPrivate)
        // WebKit loads the original navigation, including form method and body.
        return view
    }
    func webViewDidClose(_ webView: WKWebView) {
        guard !closedWindow, !terminatingApp, let i = index(for: webView),
              let opener = popupOpeners.object(forKey: webView) else { return }
        popupOpeners.removeObject(forKey: webView)
        closeTab(tabs[i].id, returningTo: opener as UUID)
    }
    private func reviewWalletURL(_ url: URL, initiatingOrigin: WKSecurityOrigin) {
        do {
            let fields = try BrowserWalletReviewQuery.parse(url)
            let origin = "\(initiatingOrigin.protocol)://\(initiatingOrigin.host):\(initiatingOrigin.port)"
            let detail = ["Initiating frame origin: \(origin)",
                          "Claimed requester (unverified): \(fields["requestingProduct"] ?? "not supplied")",
                          "Claimed callback (unverified): \(fields["callback"] ?? "not supplied")",
                          "Scopes: \(fields["scopes"] ?? "must be reviewed in Wallet")",
                          "Recipient: \(fields["recipient"] ?? "not supplied")",
                          "YNXT amount: \(fields["amount"] ?? "not supplied")",
                          "Fee: \(fields["fee"] ?? "not supplied")",
                          "Contract data: \(fields["data"] ?? "not supplied")",
                          "Network: ynx_6423-1",
                          "Expiry: \(fields["expiresAt"] ?? "must be reviewed in Wallet")"].joined(separator: "\n")
            showBoundary(title: "Wallet signing review", message: "\(detail)\n\nThese URL fields are untrusted review data. Continue only after YNX Wallet verifies exact bindings. This browser never signs or reports a completed transaction.")
        } catch {
            showBoundary(title: "Wallet review rejected", message: "The request URL contains ambiguous, unsupported or unsafe review fields. Nothing was sent to Wallet.")
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let i = index(for: webView) else { return }
        let id = tabs[i].id
        if rejectsStoppedCallback(navigation, tabID: id) { return }
        if let navigation, let expected = activeNavigationIDs[id], expected != ObjectIdentifier(navigation) { return }
        #if YNX_STANDARD_TIMING
        navigationMetrics.didFinish(in: webView, navigation: navigation)
        #endif
        navigationStates.removeValue(forKey: id)
        failedProvisionalDocuments.removeValue(forKey: id)
        pendingTargets.removeValue(forKey: id); failedTargets.removeValue(forKey: id); homeTabIDs.remove(id)
        tabs[i].url = webView.url?.absoluteString ?? tabs[i].url
        let title = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        tabs[i].title = title.isEmpty ? (webView.url?.host ?? "Untitled") : title; tabs[i].crashed = false
        if (coordinator ?? self).sessionPersistence.allowsRecording { BrowserLocalProfile.recordVisit(tabs[i], defaults: defaults) }
        persistTabs(); refreshChrome()
        if showingLibrary { refreshLibrary() }
        if activeID == id { renderActivePage() }
        if activeID == id, !showingLibrary, !homeOverlayTabIDs.contains(id) {
            security.stringValue = tabs[i].isPrivate ? "Private · no YNX history, recovery, permission persistence or AI context" : webView.url.map { connectionDescription(for: id, url: $0) } ?? "Connection status unavailable"
        }
    }
    private func connectionDescription(for id: UUID, url: URL) -> String {
        let transport = url.scheme == "https" ? "HTTPS · WebKit system trust · certificate validity does not prove site identity" : "Not HTTPS · connection is not encrypted"
        // The fragment is local to the document and is never sent in an HTTP request.
        if let response = pageResponses[id], response.status >= 400,
           response.url.absoluteString.prefix(while: { $0 != "#" }) == url.absoluteString.prefix(while: { $0 != "#" }) {
            return "HTTP \(response.status) · \(url.host ?? "Site") refused this request. \(transport). No other search engine or route was used."
        }
        return transport
    }
    private func reportNavigationFailure(_ error: Error, from webView: WKWebView, navigation: WKNavigation?) {
        guard let i = index(for: webView) else { return }
        let id = tabs[i].id
        if rejectsStoppedCallback(navigation, tabID: id) { return }
        if let navigation, let expected = activeNavigationIDs[id], expected != ObjectIdentifier(navigation) { return }
        #if YNX_STANDARD_TIMING
        navigationMetrics.didFail(in: webView, navigation: navigation, error: error)
        #endif
        if let navigation, pendingStarts[id]?.navigation === navigation { pendingStarts.removeValue(forKey: id) }
        let failure = error as NSError
        pendingPageResponses.removeValue(forKey: id)
        // Only a conversion already acknowledged by this exact navigation can consume this
        // WebKit policy interruption. Genuine transport errors and other navigations still fail.
        if failure.domain == "WebKitErrorDomain", failure.code == 102,
           let navigation, downloadNavigationIDs[id] == ObjectIdentifier(navigation) { return }
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled {
            if let navigation, navigationStates[id]?.navigation === navigation {
                navigationStates.removeValue(forKey: id)
            }
            if activeID == id { updateLoadingControl() }
            return
        }
        navigationStates.removeValue(forKey: id)
        pageFinder.dismissIfSearching(in: webView)
        if pendingTargets[id] == nil { pendingTargets[id] = webView.url }
        failedTargets[id] = error.localizedDescription
        pageSelections.invalidate(tabID: id)
        if activeID == id { showingLibrary = false; renderActivePage(); refreshChrome() }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        reportNavigationFailure(error, from: webView, navigation: navigation)
        if let i = index(for: webView), rejectsStoppedCallback(navigation, tabID: tabs[i].id) { return }
        let failure = error as NSError
        guard failure.domain == NSURLErrorDomain, failure.code != NSURLErrorCancelled,
              let navigation, let i = index(for: webView),
              activeNavigationIDs[tabs[i].id] == ObjectIdentifier(navigation),
              failedTargets[tabs[i].id] != nil, !tabs[i].crashed,
              let current = webView.backForwardList.currentItem?.url,
              webView.url == current, tabs[i].url == current.absoluteString,
              BrowserOmnibox.isNavigable(current) else { return }
        let id = tabs[i].id
        failedProvisionalDocuments[id] = (ObjectIdentifier(navigation), current)
        if activeID == id { refreshChrome() }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { reportNavigationFailure(error, from: webView, navigation: navigation) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let i = index(for: webView) else { return }
        pageFinder.dismissIfSearching(in: webView)
        let id = tabs[i].id
        failedProvisionalDocuments.removeValue(forKey: id)
        pageSelections.invalidate(tabID: id); tabs[i].crashed = true
        pendingTargets[id] = pendingTargets[id] ?? webView.url
        failedTargets[id] = "The page process stopped. Press Reload to try again."
        persistTabs(); refreshChrome()
        if activeID == id { renderActivePage() }
    }
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if let i = index(for: webView), tabs[i].id == activeID, !tabs[i].isPrivate,
           !showingLibrary, !homeOverlayTabIDs.contains(tabs[i].id) {
            security.stringValue = challenge.protectionSpace.serverTrust == nil ? "Certificate trust unavailable" : "TLS certificate received · WebKit system trust evaluation applies"
        }
        completionHandler(.performDefaultHandling,nil)
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) { let permission=type == .camera ? "camera" : type == .microphone ? "microphone" : "camera and microphone";let exactOrigin="\(origin.protocol)://\(origin.host):\(origin.port)";let alert=NSAlert();alert.messageText="Site permission";alert.informativeText="Allow \(permission) once for exact origin \(exactOrigin)? Persistent allow is not offered in this preview.";alert.addButton(withTitle:"Allow once");alert.addButton(withTitle:"Deny");let granted=alert.runModal() == .alertFirstButtonReturn;if let i=index(for:webView),!tabs[i].isPrivate{var values=(try? JSONDecoder().decode([PermissionRecord].self,from:defaults.data(forKey:"permissions") ?? Data())) ?? [];values.insert(PermissionRecord(origin:exactOrigin,permission:permission,decision:granted ? "allow-once" : "deny",decidedAt:Date()),at:0);if let data=try? JSONEncoder().encode(Array(values.prefix(500))){defaults.set(data,forKey:"permissions")};refreshLibrary()};decisionHandler(granted ? .grant : .deny) }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) { let panel=NSOpenPanel();panel.canChooseFiles=true;panel.canChooseDirectories=parameters.allowsDirectories;panel.allowsMultipleSelection=parameters.allowsMultipleSelection;panel.beginSheetModal(for:window){completionHandler($0 == .OK ? panel.urls : nil)} }
    private func registerDownload(_ download: WKDownload, context: BrowserDownloadContext) {
        let key = ObjectIdentifier(download)
        guard !closedWindow, !terminatingApp else { download.cancel { _ in }; return }
        let activity = BrowserDownloadActivity(context: context) { [weak self] in self?.refreshDownloadActivityList() }
        activeDownloads[key] = (download, activity)
        downloadActivities.insert(activity, at: 0)
        let exactID = activity.id
        downloadProgressObservers[key] = download.progress.observe(\.fractionCompleted, options: [.initial, .new]) { [weak self] progress, _ in
            let completed = progress.completedUnitCount, total = progress.totalUnitCount, indeterminate = progress.isIndeterminate
            Task { @MainActor [weak self] in
                guard let current = self?.activeDownloads[key]?.activity, current.id == exactID else { return }
                current.updateProgress(completed: completed, total: total, indeterminate: indeterminate)
            }
        }
        download.delegate = self
        refreshDownloadActivityList()
    }
    private func endOwnedDownloadPanel(_ key: ObjectIdentifier) {
        guard let item = downloadPanels.removeValue(forKey: key) else { return }
        savePanelStateObservation.end(item.ticket); pendingSaveQuitShortcut.end(item.ticket)
        item.ticket.cancel()
        if let parent = item.panel.sheetParent { parent.endSheet(item.panel, returnCode: .cancel) }
        item.panel.orderOut(nil)
    }
    private func cancelOwnedDownload(_ key: ObjectIdentifier, exactActivityID: UUID? = nil) {
        guard let (download, activity) = activeDownloads[key], exactActivityID == nil || activity.id == exactActivityID else { return }
        let staging = downloadFiles.removeValue(forKey: key)?.staging
        let cleanup: @MainActor () -> Void = { if let staging { BrowserDownloadFile.discardOrdinaryStaging(staging) } }
        let cancelled = activity.cancel(revokePanel: { self.endOwnedDownloadPanel(key) }, cancelTransport: { completion in
            self.activeDownloads.removeValue(forKey: key)
            self.downloadProgressObservers.removeValue(forKey: key)
            download.cancel { _ in completion() } // Opaque resume data is neither retained nor logged.
        }, cleanupOwnPartial: cleanup)
        if cancelled, !closedWindow, !terminatingApp { security.stringValue = "Download cancelled. No completion was recorded." }
        refreshDownloadActivityList()
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        // A conversion may arrive after its source tab was closed. Do not attach
        // that unowned download (or its save sheet) to the remaining active tab.
        guard let i = index(for: webView) else { download.cancel { _ in }; return }
        let tab = tabs[i]
        let context = BrowserDownloadContext(
            source: navigationResponse.response.url?.absoluteString ?? webView.url?.absoluteString ?? "unknown",
            isPrivate: tab.isPrivate,
            destinationFilename: nil
        )
        restorePageAfterDownloadConversion(webView)
        registerDownload(download, context: context)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        guard let i = index(for: webView) else { download.cancel { _ in }; return }
        let tab = tabs[i]
        let context = BrowserDownloadContext(source: navigationAction.request.url?.absoluteString ?? "unknown", isPrivate: tab.isPrivate)
        restorePageAfterDownloadConversion(webView)
        registerDownload(download, context: context)
    }
    private func closeOwnedDownloads() {
        // Revoke before ending sheets/cancelling WebKit: either can reenter callbacks.
        for activity in downloadActivities { activity.prepareCancellation() }
        downloadDecisions.close()
        let recoveryPanels = Array(downloadRecoveryPanels.values); downloadRecoveryPanels.removeAll()
        for panel in recoveryPanels { if let parent = panel.sheetParent { parent.endSheet(panel, returnCode: .cancel) }; panel.orderOut(nil) }
        for activity in downloadActivities { activity.discardSaveRecovery() }
        savePanelStateObservation.stop()
        pendingSaveQuitShortcut.stop()
        let panels = Array(downloadPanels.values); downloadPanels.removeAll()
        for item in panels { if let parent = item.panel.sheetParent { parent.endSheet(item.panel, returnCode: .cancel) }; item.panel.orderOut(nil) }
        for key in Array(activeDownloads.keys) { cancelOwnedDownload(key) }
        activeDownloads.removeAll(); downloadProgressObservers.removeAll()
        for files in downloadFiles.values { BrowserDownloadFile.discardOrdinaryStaging(files.staging) }
        downloadFiles.removeAll()
        downloadActivities.removeAll()
    }
    private func rejectUnsuccessfulDownloadResponse(_ download: WKDownload, response: URLResponse,
        completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) -> Bool {
        guard let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) else { return false }
        let identifier = ObjectIdentifier(download)
        guard let active = activeDownloads[identifier], active.download === download else { completionHandler(nil); return true }
        // Fence completion before revoking a decision or ending a sheet: either can reenter.
        active.activity.fail("Failed · HTTP \(http.statusCode), no completion recorded")
        activeDownloads.removeValue(forKey: identifier)
        downloadProgressObservers.removeValue(forKey: identifier)
        endOwnedDownloadPanel(identifier)
        if let files = downloadFiles.removeValue(forKey: identifier) { BrowserDownloadFile.discardOrdinaryStaging(files.staging) }
        // Replacing any older exact decision revokes it too. A nil destination cancels
        // this response without presenting a Save panel or publishing error-page bytes.
        let ticket = downloadDecisions.begin(downloadID: identifier, completion: completionHandler)
        ticket.cancel()
        if !closedWindow, !terminatingApp {
            security.stringValue = "Download failed: HTTP \(http.statusCode). No file or completion was recorded."
            refreshDownloadActivityList()
        }
        return true
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        if rejectUnsuccessfulDownloadResponse(download, response: response, completionHandler: completionHandler) { return }
        let identifier = ObjectIdentifier(download)
        guard let active = activeDownloads[identifier], active.download === download else { completionHandler(nil); return }
        let activity = active.activity
        let ticket = downloadDecisions.begin(downloadID: identifier, completion: completionHandler)
        guard ticket.isPending, !closedWindow, !terminatingApp else { ticket.cancel(); return }
        guard activity.attachDecision(ticket,
            suggestedFilename: BrowserDownloadFile.safeFilename(suggestedFilename)) else { ticket.cancel(); return }
        if let previous = downloadPanels.removeValue(forKey: identifier) {
            savePanelStateObservation.end(previous.ticket)
            pendingSaveQuitShortcut.end(previous.ticket)
            if let parent = previous.panel.sheetParent { parent.endSheet(previous.panel, returnCode: .cancel) }
        }
        let panel = NSSavePanel()
        // A pending new download has no unsaved user document. Permit normal Quit;
        // the existing owner revokes its destination and cancels the sheet first.
        panel.preventsApplicationTerminationWhenModal = false
        panel.nameFieldStringValue = BrowserDownloadFile.safeFilename(suggestedFilename)
        panel.delegate = savePanelValidationObservation
        downloadPanels[identifier] = (ticket, panel)
        savePanelStateObservation.begin(ticket)
        pendingSaveQuitShortcut.begin(ticket)
        panel.beginSheetModal(for: window) { [weak self, ticket] result in
            self?.recordSavePanelEvidence(result == .OK ? .panelAccepted : .panelCancelled, panel: panel)
            self?.savePanelStateObservation.end(ticket)
            self?.pendingSaveQuitShortcut.end(ticket)
            guard let self, ticket.isPending, !self.closedWindow, !self.terminatingApp else { ticket.cancel(); return }
            if self.downloadPanels[identifier]?.ticket === ticket { self.downloadPanels.removeValue(forKey: identifier) }
            guard result == .OK, let destination = panel.url else {
                self.cancelOwnedDownload(identifier, exactActivityID: activity.id)
                return
            }
            guard activity.destinationChosen(filename: destination.lastPathComponent) else { ticket.cancel(); return }
            let staging: URL
            do { staging = try BrowserDownloadFile.makeOrdinaryStagingURL() }
            catch {
                activity.fail("Could not prepare the download destination")
                self.activeDownloads.removeValue(forKey: identifier)
                self.downloadProgressObservers.removeValue(forKey: identifier)
                ticket.cancel()
                return
            }
            self.downloadFiles[identifier] = (staging, destination)
            // Leave ViewBridge before WebKit requests its sandbox extension, retaining the
            // exact revocable decision so a queued callback cannot outlive this window.
            DispatchQueue.main.async { [weak self, ticket] in
                guard let self, !self.closedWindow, !self.terminatingApp, activity.canFinish else { ticket.cancel(); return }
                ticket.resolve(staging)
            }
        }
        recordSavePanelEvidence(.sheetBeginReturned, panel: panel)
        DispatchQueue.main.async { [weak self, weak panel] in
            guard let panel, ticket.isPending else { return }
            self?.recordSavePanelEvidence(.sheetNextMainTurn, panel: panel)
        }
    }
    func downloadDidFinish(_ download: WKDownload) {
        let identifier = ObjectIdentifier(download)
        guard let active = activeDownloads[identifier], active.download === download else { return }
        activeDownloads.removeValue(forKey: identifier)
        downloadProgressObservers.removeValue(forKey: identifier)
        let activity = active.activity
        guard !closedWindow, !terminatingApp, activity.canFinish else {
            if let files = downloadFiles.removeValue(forKey: identifier) { BrowserDownloadFile.discardOrdinaryStaging(files.staging) }
            return
        }
        guard let files = downloadFiles.removeValue(forKey: identifier) else {
            security.stringValue = "Download destination unavailable. No completion was recorded."
            activity.fail("Failed · destination unavailable, no completion recorded"); return
        }
        guard activity.finishSave(staging: files.staging, destination: files.destination, defaults: defaults) else {
            security.stringValue = activity.canSaveAgain ? "Could not save. Choose Save As in Downloads to try another location." : activity.status
            return
        }
        if activity.isPrivate {
            security.stringValue = "Private download completed. The selected file remains on disk; no YNX Downloads record was written."
            refreshDownloadActivityList()
            return
        }
        security.stringValue = "Download completed to the user-selected file."
        refreshLibrary()
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let identifier = ObjectIdentifier(download)
        guard let active = activeDownloads[identifier], active.download === download else { return }
        activeDownloads.removeValue(forKey: identifier)
        downloadProgressObservers.removeValue(forKey: identifier)
        let activity = active.activity
        let failure = error as NSError
        let reason: String
        switch (failure.domain, failure.code) {
        case (NSURLErrorDomain, NSURLErrorTimedOut): reason = "Request timed out"
        case (NSURLErrorDomain, NSURLErrorNetworkConnectionLost): reason = "Connection lost"
        case (NSURLErrorDomain, NSURLErrorNotConnectedToInternet): reason = "Offline"
        case (NSURLErrorDomain, NSURLErrorCannotWriteToFile): reason = "File could not be written"
        case (NSURLErrorDomain, NSURLErrorCancelled): reason = "Request cancelled"
        default: reason = "Transfer error (\(failure.code))"
        }
        activity.fail("Failed · \(reason) · no completion recorded")
        endOwnedDownloadPanel(identifier)
        if let files = downloadFiles.removeValue(forKey: identifier) { BrowserDownloadFile.discardOrdinaryStaging(files.staging) }
        guard !closedWindow, !terminatingApp else { return }
        if activity.phase == .cancelling || activity.phase == .cancelled {
            security.stringValue = "Download cancelled. No completion was recorded."; refreshDownloadActivityList(); return
        }
        guard activity.phase == .failed else { return } // Ignore late failure after a terminal completion.
        security.stringValue = activity.isPrivate ? "Private download failed. No YNX Downloads record was written." : "Download failed: \(error.localizedDescription)"
        refreshDownloadActivityList()
    }
    private func showBoundary(title: String, message: String) { let alert=NSAlert();alert.messageText=title;alert.informativeText=message;alert.alertStyle = .informational;alert.addButton(withTitle:"Close");alert.runModal() }

    private func applyEvidenceState() { guard let state = environment["YNX_BROWSER_EVIDENCE_STATE"] else { return }; if state == "private" { privateTabAction() }; if state == "crash", let id=activeID, let i=tabs.firstIndex(where:{$0.id==id}){tabs[i].crashed=true;refreshChrome();security.stringValue="Web content process crashed · session recovery preserved · press Reload to continue"}; if state == "permissions" { showPermissions() }; if state == "downloads" { showDownloads() } }
    func application(_ application: NSApplication, open urls: [URL]) {
        // LaunchServices may deliver several links in one event. Bound the batch without
        // silently dropping every ordinary link after the first. Wallet callbacks retain
        // their original single-callback boundary and never consume a mixed URL batch.
        if urls.contains(where: { $0.scheme?.lowercased() == BrowserWalletCallbackBindings.macOS.scheme }) {
            guard urls.count == 1, let value = urls.first else {
                auditLogger.error("external_link_rejected code=BR-DEEPLINK-MIXED-CALLBACK")
                return
            }
            handleWalletCallback(value)
            return
        }
        for value in urls.prefix(16) {
            guard let scheme = value.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  BrowserOmnibox.isNavigable(value) else {
                auditLogger.error("external_link_rejected code=BR-DEEPLINK-TARGET")
                continue
            }
            // No restore, home-tab or closed-window dependency on an existing WKWebView.
            if !launchCompleted {
                if queuedExternalNavigations.count < 16 { queuedExternalNavigations.append(value) }
            } else { openExternalNavigation(value) }
        }
    }
    private func ordinaryNavigationController() -> BrowserController? {
        let root = coordinator ?? self
        let candidates = ([root] + root.ownedWindows).filter { !$0.isPrivateWindow && !$0.closedWindow }
        if let current = candidates.first(where: { $0.window.isKeyWindow }) { return current }
        if let recent = candidates.max(by: { $0.lastOrdinaryWindowActivation < $1.lastOrdinaryWindowActivation }) {
            return recent
        }
        root.createWindow(privateMode: false)
        return root.ownedWindows.last(where: { !$0.isPrivateWindow && !$0.closedWindow })
    }
    private func openExternalNavigation(_ url: URL) {
        guard BrowserOmnibox.isNavigable(url), let target = ordinaryNavigationController() else { return }
        if target.window.isMiniaturized { target.window.deminiaturize(nil) }
        target.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        target.openTab(url: url, isPrivate: false)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if launchCompleted, !hasVisibleWindows, let target = ordinaryNavigationController() {
            if target.window.isMiniaturized { target.window.deminiaturize(nil) }
            target.window.makeKeyAndOrderFront(nil)
        }
        return true
    }
    private func handleWalletCallback(_ url: URL) {
        do {
            let key = try deviceSigningKey()
            let message = try BrowserWalletCallbackPolicy.validateAndConsume(
                url: url,
                defaults: defaults,
                verificationKey: key.publicKey,
                bindings: .macOS
            )
            auditLogger.notice("wallet_callback_preliminary_valid code=BR-WALLET-CALLBACK-PRELIMINARY")
            security.stringValue = message
        } catch let error as BrowserWalletCallbackError {
            auditLogger.error("wallet_callback_rejected code=\(error.code, privacy: .public)")
            security.stringValue = "Wallet callback rejected [\(error.code)]: \(error.localizedDescription). No session was created."
        } catch {
            auditLogger.error("wallet_callback_rejected code=BR-WALLET-CALLBACK-INTERNAL")
            security.stringValue = "Wallet callback rejected [BR-WALLET-CALLBACK-INTERNAL]. No session was created."
        }
    }
    private func randomToken(_ count: Int) throws -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else {
            throw NSError(domain: "YNXBrowser", code: 6, userInfo: [NSLocalizedDescriptionKey: "secure random generation failed"])
        }
        return Data(bytes).base64URLEncodedString()
    }
    private func deviceSigningKey() throws -> P256.Signing.PrivateKey {
        let service = "com.ynxweb4.browser.macos"
        let account = "wallet-product-device-p256"
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
           let data = item as? Data {
            return try P256.Signing.PrivateKey(rawRepresentation: data)
        }
        let key = P256.Signing.PrivateKey()
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: key.rawRepresentation
        ]
        SecItemDelete(query as CFDictionary)
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else {
            throw NSError(domain: "YNXBrowser", code: 4, userInfo: [NSLocalizedDescriptionKey: "device key storage failed"])
        }
        return key
    }
    private func devicePublicKey(_ key: P256.Signing.PrivateKey) throws -> String {
        guard let compact = key.publicKey.compactRepresentation else {
            throw NSError(domain: "YNXBrowser", code: 5, userInfo: [NSLocalizedDescriptionKey: "device key encoding failed"])
        }
        return compact.base64URLEncodedString()
    }
    func applicationWillTerminate(_ notification: Notification) {
        terminatingApp = true
        closeOwnedDownloads()
        originalPagesProducer?.close(); originalPagesProducer = nil
        if !isPrivateWindow {
            persistTabs()
            defaults.synchronize()
        }
        pageSelections.removeAll(); retireWindowWebContent()
        for controller in ownedWindows { controller.closeOwnedDownloads(); controller.originalPagesProducer?.close(); controller.originalPagesProducer = nil; controller.pageSelections.removeAll(); controller.retireWindowWebContent() }
    }
}

// Immutable, headless proof-helper role is handled before AppKit startup, ordinary profile
// restoration or Wallet callbacks. A marker on another role is rejected by the helper preflight.
let publicDiagnosticArgumentRequested = ProcessInfo.processInfo.arguments.dropFirst().contains {
    $0.hasPrefix("--public-nym") || $0.hasPrefix("--public-snowflake")
        || $0.hasPrefix("--check-public-nym") || $0.hasPrefix("--check-public-snowflake")
}
let publicDiagnosticRoleRequested = Bundle.main.bundleIdentifier == "com.ynxweb4.browser.qa.tor.public-search"
    || Bundle.main.bundleIdentifier == "com.ynxweb4.browser.qa.tor.public-search.snowflake"
    || Bundle.main.bundleIdentifier == "com.ynxweb4.browser.qa.nym.public-search"
    || ["YNXPublicSearchDiagnostic", "YNXPublicSnowflakeSearchDiagnostic", "YNXPublicNymSearchDiagnostic",
        "YNXPublicSnowflakeLaunchSHA256", "YNXPublicArtiChannelTimeoutExperiment"].contains {
        Bundle.main.object(forInfoDictionaryKey: $0) != nil
    }
// Experimental browser roles are separately bundled QA applications. Merely
// attaching their identifier or marker must never fall through to normal startup.
let interactiveExperimentRoleRequested = ["com.ynxweb4.browser.qa.interactive",
                                          "com.ynxweb4.browser.qa.tor.interactive",
                                          "com.ynxweb4.browser.qa.nym.interactive"].contains(Bundle.main.bundleIdentifier ?? "")
    || Bundle.main.object(forInfoDictionaryKey: "YNXInteractiveRouteExperiment") != nil
// An operator must explicitly launch a fresh, installed mode process. A rejected
// measurement must never fall through to a routed window or Standard restoration.
let measurementMarker = "--ynx-routed-measurement"
if CommandLine.arguments.dropFirst().contains(where: { $0.hasPrefix(measurementMarker) }) {
    #if YNX_PRIVACY_ACCEPTANCE
    FileHandle.standardError.write(Data("Measurement requires an installed production artifact.\n".utf8))
    exit(78)
    #else
    // This requests a succession of independent reviews, never permission
    // to run a second operation on the first scope.
    let proposingNymStages = CommandLine.arguments.count == 4 &&
        CommandLine.arguments[1] == measurementMarker + "-network" &&
        CommandLine.arguments[3] == "--request-nym-stages"
    guard (CommandLine.arguments.count == 3 || proposingNymStages),
          [measurementMarker, measurementMarker + "-network"].contains(CommandLine.arguments[1]),
          !publicDiagnosticRoleRequested, !interactiveExperimentRoleRequested,
          Bundle.main.object(forInfoDictionaryKey: "YNXNymProofHelper") == nil,
          let name = Bundle.main.object(forInfoDictionaryKey: "YNXPrivacyRouteMode") as? String,
          let mode = PrivacyRouteMode(launchValue: name), mode.bundleIdentifier == Bundle.main.bundleIdentifier,
          !proposingNymStages || mode == .nym,
          CommandLine.arguments[2].wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil,
          CommandLine.arguments[2].contains(where: { $0 != "0" }) else {
        FileHandle.standardError.write(Data("Invalid measurement role or scope digest.\n".utf8))
        exit(78)
    }
    let scope = CommandLine.arguments[2]
    if CommandLine.arguments[1] == measurementMarker + "-network" {
        ControlledMeasurementRunner.runAndExit(mode:mode,scope:scope,requestNymStages:proposingNymStages)
    }
    Task { @MainActor in
        do {
            let record = try await RoutedProductionQualification.observeMeasurementPreflight(
                mode: mode, scopeSHA256: scope)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let data = try encoder.encode(record)
            try FileHandle.standardOutput.write(contentsOf: data + Data([10]))
            exit(0)
        } catch let rejection as RoutedMeasurementPreflightError {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            if let data = try? encoder.encode(rejection) {
                FileHandle.standardError.write(data + Data([10]))
            }
            exit(78)
        } catch {
            let reason = (error as? RoutedQualificationFailure)?.rawValue ?? "observation-or-retirement-unconfirmed"
            FileHandle.standardError.write(Data("Measurement refused (\(name)): \(reason). No network access.\n".utf8))
            exit(78)
        }
    }
    dispatchMain()
    #endif
}
#if !YNX_PRIVACY_ACCEPTANCE
if publicDiagnosticRoleRequested || publicDiagnosticArgumentRequested {
    FileHandle.standardError.write(Data("Public-search diagnostics are unavailable in this production build.\n".utf8))
    exit(78)
}
if interactiveExperimentRoleRequested {
    FileHandle.standardError.write(Data("Interactive route experiments are unavailable in this production build.\n".utf8))
    exit(78)
}
if let code = NymProofHelper.runIfRequested() { exit(code) }
#endif
#if YNX_PRIVACY_ACCEPTANCE
let interactiveExperiment = BrowserInteractiveRouteExperimentApplicationDelegate.claims()
if interactiveExperimentRoleRequested && !interactiveExperiment {
    FileHandle.standardError.write(Data("Interactive route experiment role rejected before ordinary startup.\n".utf8))
    exit(78)
}
let publicSearchDiagnostic = TorPublicSearchDiagnosticApplicationDelegate.claims()
if interactiveExperiment && (publicDiagnosticRoleRequested || publicDiagnosticArgumentRequested || publicSearchDiagnostic) {
    FileHandle.standardError.write(Data("Mixed route experiment roles rejected before ordinary startup.\n".utf8))
    exit(78)
}
if interactiveExperiment && ProcessInfo.processInfo.arguments.dropFirst().contains(where: { $0.hasPrefix("--") }) {
    FileHandle.standardError.write(Data("Interactive route experiment options are unavailable.\n".utf8))
    exit(78)
}
if !publicSearchDiagnostic && (publicDiagnosticRoleRequested || publicDiagnosticArgumentRequested) {
    FileHandle.standardError.write(Data("Public-search diagnostic role rejected before ordinary startup.\n".utf8))
    exit(78)
}
if ProcessInfo.processInfo.arguments.contains(where: { $0.hasPrefix("--public-snowflake-check-only") }) {
    guard ProcessInfo.processInfo.arguments.count == 2,
          ProcessInfo.processInfo.arguments[1] == "--public-snowflake-check-only",
          TorPublicSearchDiagnosticApplicationDelegate.claimsSnowflake() else {
        FileHandle.standardError.write(Data("Snowflake input check rejected before ordinary startup.\n".utf8))
        exit(78)
    }
    do {
        let launch = try TorSnowflakePublicBrowserBackend.load()
        try launch.requireLaunchBudget()
        let result: [String: Any] = [
            "status": "FIXED_PUBLIC_INPUTS_VERIFIED_NO_NETWORK",
            "runID": launch.runID,
            "helperSHA256": TorSnowflakePublicBrowserBackend.helperSHA256,
            "sourceInputsSHA256": TorSnowflakePublicBrowserBackend.sourceInputsSHA256,
            "scopeSHA256": launch.scopeSHA256,
            "attemptClaimed": false, "normalPrivacyAdmission": false
        ]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]))
        FileHandle.standardOutput.write(Data("\n".utf8))
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("Snowflake input check failed; no backend or window created.\n".utf8))
        exit(78)
    }
}
if ProcessInfo.processInfo.arguments.contains(where: { $0.hasPrefix("--public-nym-check-only") }) {
    guard ProcessInfo.processInfo.arguments.count == 2,
          ProcessInfo.processInfo.arguments[1] == "--public-nym-check-only",
          TorPublicSearchDiagnosticApplicationDelegate.claimsNym() else {
        FileHandle.standardError.write(Data("Nym input check rejected before ordinary startup.\n".utf8))
        exit(78)
    }
    do {
        try NymPublicSearchRole.require(.main)
        _ = try NymPublicExecutableSupply.load(bundle: .main)
        let result: [String: Any] = [
            "status": "FIXED_PUBLIC_NYM_SUPPLY_VERIFIED_NO_NETWORK",
            "directorySHA256": NymPublicExecutableSupply.directorySHA256,
            "runtimeSHA256": NymPublicExecutableSupply.runtimeSHA256,
            "profileCreated": false, "normalPrivacyAdmission": false
        ]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]))
        FileHandle.standardOutput.write(Data("\n".utf8))
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("Nym input check failed; no backend or window created.\n".utf8))
        exit(78)
    }
}
if publicSearchDiagnostic && ProcessInfo.processInfo.arguments.dropFirst().contains(where: { $0.hasPrefix("--") }) {
    // Recognized checks have already exited above. A mistyped check must not
    // silently open a window and wait for input.
    FileHandle.standardError.write(Data("Unknown public diagnostic argument rejected before AppKit startup.\n".utf8))
    exit(78)
}
if !publicSearchDiagnostic && !interactiveExperiment, let code = NymProofHelper.runIfRequested() { exit(code) }
let protectedAcceptanceLaunch: ProtectedAcceptanceDispatcher.Launch?
do { protectedAcceptanceLaunch = try ProtectedAcceptanceDispatcher.parse(ProcessInfo.processInfo.arguments) }
catch {
    FileHandle.standardError.write(Data("Protected acceptance rejected before ordinary startup, input or WebKit admission: \(String(describing: type(of: error))).\n".utf8))
    exit(78)
}
#else
if ProcessInfo.processInfo.arguments.contains(where: {
    $0.hasPrefix("--p05-synthetic-run") || $0.hasPrefix("--p05-probe-manifest") ||
    $0.hasPrefix("--p05-protected-acceptance") || $0.hasPrefix("--ynx-nym-synthetic-proof")
}) {
    FileHandle.standardError.write(Data("Synthetic acceptance is unavailable in this production build.\n".utf8))
    exit(78)
}
#endif
let app = NSApplication.shared
let delegate: any NSApplicationDelegate
let role: BrowserProcessRole
do {
    #if YNX_PRIVACY_ACCEPTANCE
    if publicSearchDiagnostic || interactiveExperiment { role = .ordinary }
    else if let protectedAcceptanceLaunch { role = .routed(protectedAcceptanceLaunch.mode) }
    else {
        role = try BrowserProcessRole.resolve(arguments: ProcessInfo.processInfo.arguments,
            bundleMode: Bundle.main.object(forInfoDictionaryKey: "YNXPrivacyRouteMode") as? String,
            bundleProofRole: Bundle.main.object(forInfoDictionaryKey: "YNXNymProofHelper") as? Bool ?? false)
    }
    #else
    role = try BrowserProcessRole.resolve(arguments: ProcessInfo.processInfo.arguments,
    bundleMode: Bundle.main.object(forInfoDictionaryKey: "YNXPrivacyRouteMode") as? String,
    bundleProofRole: Bundle.main.object(forInfoDictionaryKey: "YNXNymProofHelper") as? Bool ?? false)
    #endif
}
catch { FileHandle.standardError.write(Data("Routed launch rejected before ordinary startup.\n".utf8)); exit(78) }
if case .routed(let mode) = role {
    #if YNX_PRIVACY_ACCEPTANCE
    if let protectedAcceptanceLaunch { delegate = RoutedBrowserApplicationDelegate(acceptanceLaunch: protectedAcceptanceLaunch) }
    else { delegate = RoutedBrowserApplicationDelegate(mode: mode) }
    #else
    delegate = RoutedBrowserApplicationDelegate(mode: mode)
    #endif
} else {
    #if YNX_PRIVACY_ACCEPTANCE
    if interactiveExperiment {
        delegate = BrowserInteractiveRouteExperimentApplicationDelegate()
    } else if publicSearchDiagnostic {
        delegate = TorPublicSearchDiagnosticApplicationDelegate()
    } else if BrowserSyntheticProbe.requested(ProcessInfo.processInfo.arguments) {
        do { delegate = try BrowserSyntheticProbe(arguments: ProcessInfo.processInfo.arguments) }
        catch { FileHandle.standardError.write(Data("Synthetic probe rejected before ordinary startup.\n".utf8)); exit(78) }
    } else { delegate = BrowserController() }
    #else
    delegate = BrowserController()
    #endif
}
app.delegate = delegate
app.run()

extension Data {
    func base64URLEncodedString() -> String { base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"") }
    init?(base64URLEncoded:String) { var value=base64URLEncoded.replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/");value+=String(repeating:"=",count:(4-value.count%4)%4);self.init(base64Encoded:value) }
}
