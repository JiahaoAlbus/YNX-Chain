// Exact production tab/container/retirement methods; AppKit views and controls are
// real. Window, route authority, WebKit pages and download completion are injected.
// No NSWindow, WKWebView, socket, clipboard or application loop is created.
import AppKit
import Foundation

enum PrivacyRouteMode: String { case tor = "Tor", nym = "Nym" }
enum PrivacyRouteError: Error { case stale, blocked }
@MainActor final class NSWindow: NSObject {
    var contentView: NSView?
    var title = ""
    var isKeyWindow = true
}
@MainActor final class ApplicationFixture { var keyWindow: NSWindow? }
@MainActor let NSApp = ApplicationFixture()
@MainActor final class PrivacyRouteSession {
    enum State { case connected, blocked }
    var state = State.connected
    var confirmations = 0, stops = 0
    var createdViews = 0, bindingConfirmedBeforeView = false, browserBound = false
    func confirmBrowserRouteBinding() throws {
        confirmations += 1
        if createdViews == 0 { bindingConfirmedBeforeView = true }
        guard state == .connected else { throw PrivacyRouteError.blocked }
        browserBound = true
    }
    func stop() async { stops += 1; state = .blocked }
}
@MainActor final class BrowserRouteProtection {
    var live = true, closes = 0, authorizations = 0
    var observers: [UUID: @MainActor () -> Void] = [:]
    func authorizeNewRequest() throws {
        authorizations += 1
        guard live else { throw PrivacyRouteError.blocked }
    }
    func observePageInvalidation(_ action: @escaping @MainActor () -> Void) throws -> UUID {
        guard live else { throw PrivacyRouteError.stale }
        let id = UUID(); observers[id] = action; return id
    }
    func forgetPageInvalidation(_ id: UUID) { observers.removeValue(forKey: id) }
    func close() {
        guard live else { return }
        live = false; closes += 1
        let callbacks = Array(observers.values); observers.removeAll()
        for callback in callbacks { callback() }
    }
}
@MainActor final class RoutedBrowserPage: NSObject {
    static var constructed = 0
    let tabID = UUID(), view = NSView()
    private struct Document { let title: String?; let url: URL? }
    private var web: Document? = Document(title: "Controlled page", url: nil)
    // ACTUAL_PAGE_TITLE
    let session: PrivacyRouteSession, protection: BrowserRouteProtection
    var isSelectedTab: (@MainActor () -> Bool)?
    var onTitleChanged: (@MainActor () -> Void)?
    var onReconnectRequested: (@MainActor () -> Void)?
    var onRetiredDownloadActivity: (@MainActor () -> Void)?
    var invalidationObserver: UUID?
    var retiringOnlyThisTab = false, blocked = false, downloadsClosed = true
    var focusCount = 0, document = UUID(), navigations = 0
    var onRetire: (() -> Void)?
    init(mode: PrivacyRouteMode, window: NSWindow, session: PrivacyRouteSession, protection: BrowserRouteProtection) throws {
        try protection.authorizeNewRequest()
        self.session = session; self.protection = protection
        super.init()
        Self.constructed += 1
        // Controlled WebKit creation boundary, matching the real Page initializer:
        // only the already-created view may be confirmed as a browser binding.
        session.createdViews += 1
        try session.confirmBrowserRouteBinding()
        invalidationObserver = try protection.observePageInvalidation { [weak self] in self?.block("lost") }
    }
    var canFocusAddress: Bool { !blocked && session.browserBound && session.state == .connected && isSelectedTab?() == true }
    var canCreateSiblingTab: Bool {
        guard canFocusAddress else { return false }
        do { try protection.authorizeNewRequest(); return canFocusAddress }
        catch { block("lost"); return false }
    }
    @discardableResult func focusAddress() -> Bool { guard canFocusAddress else { return false }; focusCount += 1; return true }
    func block(_ reason: String) {
        guard !blocked else { return }; blocked = true
        web = nil
        if !retiringOnlyThisTab { protection.close() }
        // Real Page.block removes its WK view, keeping the root/blocked notice
        // in the tab container. Keep that distinction in this authority fixture.
        onRetire?()
        onTitleChanged?()
    }
    func awaitDownloadRetirement() async -> Bool { await Task.yield(); return downloadsClosed }
    // ACTUAL_PAGE_RETIREMENT
}

@MainActor final class PrivacyRouteWindowController: NSObject {
    let mode: PrivacyRouteMode
    let window = Optional(NSWindow())
    var session: PrivacyRouteSession? = PrivacyRouteSession()
    var protection: BrowserRouteProtection? = BrowserRouteProtection()
    var page: RoutedBrowserPage?
    var tabs: [RoutedBrowserPage] = []
    let connectedView = NSStackView(), tabBar = NSStackView(), pageHost = NSView()
    var closing = false, attemptID = UUID()
    var reconnectTask: Task<Void, Never>?, lateRetirementTask: Task<Void, Never>?
    var startupTask: Task<Void, Never>?, shutdownTask: Task<Bool, Never>?
    var retiredPages: [ObjectIdentifier: RoutedBrowserPage] = [:]
    var retirementRevision: UInt64 = 0
    var cleanup: @MainActor () async -> Bool = { true }
    var backendFailureDetail: @MainActor () -> String? = { nil }
    let reasonLabel = NSTextField(labelWithString: "")
    let reconnectButton = NSButton()
    var attempts = 0
    init(mode: PrivacyRouteMode) { self.mode = mode; super.init() }
    func beginAttempt() { attempts += 1 }
    func setStatus(_ value: String) { window?.title = value }
    func showBlockedView() { window?.contentView = NSView() }
    func bootstrapFixture() throws {
        NSApp.keyWindow = window
        prepareTabContainer()
        try appendConnectedTab(session: session!, protection: protection!, window: window!)
    }
    func selected() -> RoutedBrowserPage? { page }
    func clickClose(_ tab: RoutedBrowserPage) {
        let button = NSButton(); button.identifier = .init(tab.tabID.uuidString); closeTabButton(button)
    }
    func clickSelect(_ tab: RoutedBrowserPage) {
        let button = NSButton(); button.identifier = .init(tab.tabID.uuidString); chooseTab(button)
    }
    func reconnect() { requestReconnect() }
    // ACTUAL_WINDOW_TABS
}

@main @MainActor enum RoutedTabsProbe {
    static func main() async throws {
        var checks: [String: Bool] = [:]
        func fresh(_ mode: PrivacyRouteMode) throws -> PrivacyRouteWindowController {
            let controller = PrivacyRouteWindowController(mode: mode)
            try controller.bootstrapFixture(); return controller
        }
        for mode in [PrivacyRouteMode.tor, .nym] {
            let prefix = mode.rawValue + "/"
            do {
                let c = try fresh(mode), session = c.session!, owner = c.protection!, first = c.page!
                checks[prefix + "first-tab-confirms-binding-only-after-view-creation"] = session.browserBound && session.createdViews == 1 && !session.bindingConfirmedBeforeView
                let originalDocument = first.document
                c.newTab(); let second = c.page!
                checks[prefix + "two-real-page-objects-one-route"] = c.tabs.count == 2 && first !== second &&
                    first.session === session && second.session === session && first.protection === owner && second.protection === owner
                checks[prefix + "selected-page-alone-in-container"] = c.pageHost.subviews == [second.view] && first.view.superview == nil && c.window?.contentView === c.connectedView
                checks[prefix + "new-tab-does-not-load-or-replay"] = first.navigations == 0 && second.navigations == 0 && second.focusCount == 1
                checks[prefix + "background-page-has-no-command-authority"] = !first.canFocusAddress && second.canFocusAddress
                c.previousTab()
                checks[prefix + "previous-tab-preserves-document"] = c.page === first && first.document == originalDocument && first.canFocusAddress && !second.canFocusAddress
                c.nextTab(); c.nextTab()
                checks[prefix + "next-tab-wraps"] = c.page === first
                c.clickSelect(second)
                checks[prefix + "click-selects-exact-object"] = c.page === second && second.canFocusAddress
                c.clickClose(first)
                checks[prefix + "close-background-retires-only-that-page"] = first.blocked && !second.blocked && owner.live && c.tabs.count == 1 && c.page === second && c.retiredPages[ObjectIdentifier(first)] === first
                checks[prefix + "closed-page-observer-removed"] = owner.observers.count == 1
                c.clickSelect(first); c.clickClose(first)
                checks[prefix + "stale-tab-buttons-cannot-select-replacement"] = c.page === second && c.tabs.count == 1 && owner.live
                c.newTab(); let third = c.page!; c.closeTab()
                checks[prefix + "close-active-selects-existing-sibling"] = c.page === second && third.blocked && !second.blocked && owner.live
                second.downloadsClosed = false
                c.closeTab()
                let lastClose = c.lateRetirementTask; await lastClose?.value
                checks[prefix + "last-tab-revokes-route-without-empty-network-page"] = c.tabs.isEmpty && c.page == nil && !owner.live && !c.canNewTab
                checks[prefix + "last-tab-actually-stops-shared-session"] = session.stops == 1
                c.reconnect(); let originalReconnect = c.reconnectTask; await originalReconnect?.value
                checks[prefix + "unconfirmed-download-prevents-new-attempt"] = c.attempts == 0 && c.retiredPages.count == 3
                second.downloadsClosed = true
                c.reconnect(); let confirmedReconnect = c.reconnectTask; await confirmedReconnect?.value
                checks[prefix + "explicit-retry-after-all-downloads-retire"] = c.attempts == 1 && c.tabs.isEmpty && c.session == nil
            }
            do {
                let c = try fresh(mode), first = c.page!, owner = c.protection!
                c.newTab(); let second = c.page!
                owner.close()
                let count = RoutedBrowserPage.constructed
                c.newTab(); c.nextTab(); c.closeTab()
                checks[prefix + "route-loss-withdraws-all-tabs-before-further-command"] = first.blocked && second.blocked && !c.canNewTab && RoutedBrowserPage.constructed == count
            }
            do {
                let c = try fresh(mode), owner = c.protection!, first = c.page!
                c.newTab(); let second = c.page!, originalSession = c.session!
                first.downloadsClosed = false
                owner.close()
                let authorizations = owner.authorizations, count = RoutedBrowserPage.constructed
                checks[prefix + "blocked-tab-local-close-available"] = c.canCloseTab && !c.canNewTab && !c.canSwitchTab
                let closeButtons = c.tabBar.arrangedSubviews.compactMap { $0 as? NSStackView }
                    .flatMap(\.arrangedSubviews).compactMap { $0 as? NSButton }.filter { $0.title == "×" }
                checks[prefix + "blocked-tab-close-buttons-available"] = closeButtons.count == 2 && closeButtons.allSatisfy(\.isEnabled)
                c.closeTab()
                checks[prefix + "blocked-close-selects-only-retired-notice"] = c.tabs.count == 1 && c.page === first &&
                    second.blocked && c.window?.title.contains("已阻断") == true && !first.canFocusAddress
                c.closeTab(); await c.lateRetirementTask?.value
                checks[prefix + "blocked-last-close-waits-original-route-and-downloads"] = c.tabs.isEmpty && c.page == nil &&
                    originalSession.stops == 1 && c.retiredPages.count == 2 && !owner.live
                checks[prefix + "blocked-close-does-not-requalify-or-create"] = owner.authorizations == authorizations && RoutedBrowserPage.constructed == count
                c.reconnect(); await c.reconnectTask?.value
                checks[prefix + "blocked-close-unknown-download-prevents-reconnect"] = c.attempts == 0
                first.downloadsClosed = true
                c.reconnect(); await c.reconnectTask?.value
                checks[prefix + "blocked-close-explicit-clean-retry-only"] = c.attempts == 1
            }
            do {
                let c = try fresh(mode), owner = c.protection!
                c.newTab(); let pages = c.tabs
                pages[0].downloadsClosed = false
                let closed = await c.shutdown()
                checks[prefix + "shutdown-retains-and-blocks-every-page"] = !closed && pages.allSatisfy(\.blocked) && c.retiredPages.count == 2 && !owner.live
                pages[0].downloadsClosed = true
                checks[prefix + "shutdown-retry-needs-all-download-confirmations"] = await c.shutdown()
                let count = RoutedBrowserPage.constructed
                c.newTab(); c.nextTab()
                checks[prefix + "closed-window-cannot-create-or-select"] = RoutedBrowserPage.constructed == count
            }
            do {
                let c = try fresh(mode), first = c.page!
                c.newTab(); let second = c.page!
                c.clickClose(first)
                first.onRetiredDownloadActivity?()
                let task = c.lateRetirementTask; await task?.value
                checks[prefix + "late-closed-page-download-fences-current-route"] = c.retirementRevision == 1 && second.blocked && c.protection?.live == false && c.attempts == 0
                first.onRetiredDownloadActivity?()
                let repeatTask = c.lateRetirementTask; await repeatTask?.value
                checks[prefix + "repeated-late-event-does-not-create-tab-or-attempt"] = c.retirementRevision == 2 && c.tabs.count == 1 && c.attempts == 0
            }
            do {
                let c = try fresh(mode), first = c.page!
                c.newTab(); let second = c.page!
                // Synchronous reentry at cancellation must already find old-page custody.
                first.onRetire = { first.onRetiredDownloadActivity?() }
                c.clickClose(first)
                let task = c.lateRetirementTask; await task?.value
                checks[prefix + "synchronous-retirement-reentry-keeps-all-pages-fenced"] = c.retiredPages[ObjectIdentifier(first)] === first && second.blocked && c.protection?.live == false && c.attempts == 0
            }
            do {
                let c = try fresh(mode), first = c.page!, session = c.session!
                session.state = .blocked
                let count = RoutedBrowserPage.constructed
                c.newTab()
                checks[prefix + "disconnected-session-cannot-create-tab"] = RoutedBrowserPage.constructed == count && c.page === first
                session.state = .connected
                NSApp.keyWindow = NSWindow()
                c.newTab(); c.closeTab()
                checks[prefix + "other-key-window-cannot-issue-tab-commands"] = RoutedBrowserPage.constructed == count && c.page === first
            }
        }
        let result: [String: Any] = ["checks": checks, "actualAppKitViewsAndControls": true,
            "productionSlices": "Window tab/container/retirement/reconnect/shutdown and Page local retirement",
            "boundaries": "Injected window identity, route/session authority, WebKit page objects and finite download completion",
            "network": "NOT_RUN", "windowsCreated": false, "kernelIsolation": "NOT_TESTED"]
        print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
