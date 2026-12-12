// Production menu -> window -> page method slices. WebKit, route authority and
// window state below are controlled boundaries; no window/socket/clipboard exists.
import AppKit
import Foundation

@MainActor final class WindowFixture {
    var isKeyWindow = true
    var contentView: NSObject?
    var attachedSheet: NSObject?
}
@MainActor final class ApplicationFixture {
    var keyWindow: WindowFixture?
    var modalWindow: WindowFixture?
}
@MainActor let NSApp = ApplicationFixture()
enum CommandFailure: Error { case blocked }
enum PrivacyRouteError: Error { case blocked }
@MainActor protocol PrivacyRouteRequestAuthorizing: AnyObject {
    var endpoint: Int? { get }
    func authorize(_ url: URL) throws
}
@MainActor final class PrivacyRouteSession: PrivacyRouteRequestAuthorizing {
    enum State { case connected, connecting }
    var state = State.connected
    var endpoint: Int? = 50000
    var permitsTarget = true
    var authorizationCalls = 0
    func authorize(_ url: URL) throws {
        authorizationCalls += 1
        guard permitsTarget, state == .connected, endpoint != nil else { throw CommandFailure.blocked }
    }
}
@MainActor final class SyntheticSessionFixture: PrivacyRouteRequestAuthorizing {
    var endpoint: Int? = 50000
    func authorize(_ url: URL) throws {}
}
@MainActor final class ProtectionFixture {
    var live = true
    var onCheck: (() -> Void)?
    func close() { live = false }
    func authorizeNewRequest() throws {
        onCheck?()
        guard live else { throw CommandFailure.blocked }
    }
}
@MainActor final class AddressFixture {
    var window: WindowFixture?
    var stringValue = "https://example.invalid/controlled"
    var isEnabled = true, isEditable = true, isSelectable = true
    var isHiddenOrHasHiddenAncestor = false
}
@MainActor final class NavigationItemFixture {
    let url = URL(string: "https://example.invalid/controlled")!
}
@MainActor final class BackForwardFixture {
    var backItem: NavigationItemFixture? = NavigationItemFixture()
    var forwardItem: NavigationItemFixture? = NavigationItemFixture()
    var currentItem: NavigationItemFixture? = NavigationItemFixture()
}
@MainActor final class WebFixture {
    var window: WindowFixture?
    var canGoBack = true, canGoForward = true, isLoading = true
    var isHiddenOrHasHiddenAncestor = false
    var url = URL(string: "https://example.invalid/controlled")
    let backForwardList = BackForwardFixture()
    var backs = 0, forwards = 0, reloads = 0, stops = 0, loads = 0
    func goBack() -> NSObject? { backs += 1; return NSObject() }
    func goForward() -> NSObject? { forwards += 1; return NSObject() }
    func reload() -> NSObject? { reloads += 1; return NSObject() }
    func stopLoading() { stops += 1; isLoading = false }
    var operations: Int { backs + forwards + reloads + stops + loads }
}
typealias WKWebView = WebFixture
@MainActor final class RetryFixture {
    var canRetry = false, isPending = false
    var failedURL: URL?
    func clear() { canRetry = false; isPending = false; failedURL = nil }
    func takeFailedURL() -> URL? { let result = failedURL; clear(); return result }
}
@MainActor final class LoadingFixture {
    var stoppedByUser = false
    var tracked = 0
    func track(_ navigation: NSObject?) { tracked += 1 }
    func stop() { stoppedByUser = true }
}
@MainActor final class DownloadFixture {
    var isHidden = false, isEnabled = true, opens = 0
    func performClick(_ sender: Any?) { opens += 1 }
}
@MainActor final class StatusFixture { var stringValue = "" }
@MainActor final class HostFixture { var subviews: [NSObject] = [] }
@MainActor final class ViewFixture: NSObject { var isHiddenOrHasHiddenAncestor = false }
@MainActor final class RoutedBrowserPage: NSObject {
    var blocked = false
    var session: any PrivacyRouteRequestAuthorizing = PrivacyRouteSession()
    let protection = ProtectionFixture()
    let view = ViewFixture()
    var window: WindowFixture?
    var isSelectedTab: (@MainActor () -> Bool)?
    var web: WebFixture? = WebFixture()
    let address = AddressFixture(), downloadMenu = DownloadFixture()
    let addressGETRetry = RetryFixture(), pageLoading = LoadingFixture(), status = StatusFixture()
    var searchNavigationPending = false, searchRequestContext = false
    var provisionalSearchNavigation: NSObject?, activeNavigation: NSObject?
    var siteResponseStatus: Int?, requestedURL: URL?
    var oneShot: Bool?
    func resetChoice() { oneShot = nil }
    func load(_ input: String, retryableAddressGET: Bool) { web?.loads += 1 }
    func sendPage(_ action: String) { _ = perform(NSSelectorFromString(action)) }
    func block(_ reason: String) { blocked = true; web = nil; protection.live = false }
    func focusAddress() -> Bool { canFocusAddress }
    func invalidateSearchObservation() {}
    func updateLoadingControl() {}
    func navigate(_ request: URLRequest, in web: WebFixture, retryableAddressGET: Bool) throws {
        try authorize(request.url!); web.loads += 1
    }
    // ACTUAL_PAGE_METHODS
}
@MainActor final class PrivacyRouteWindowController {
    var closing = false
    var reconnectTask: Task<Void, Never>?, lateRetirementTask: Task<Void, Never>?
    var page: RoutedBrowserPage?
    var tabs: [RoutedBrowserPage] = []
    let connectedView = NSObject(), pageHost = HostFixture()
    var window: WindowFixture?
    var canFocusAddress: Bool { !closing && page?.canFocusAddress == true }
    func focusAddress() { _ = page?.focusAddress() }
    var canNewTab = false, canCloseTab = false, canSwitchTab = false
    func newTab() {}
    func closeTab() {}
    func nextTab() {}
    func previousTab() {}
    // ACTUAL_WINDOW_METHODS
}
@MainActor final class ActualRoutedDelegate: NSObject, NSMenuItemValidation {
    var terminationPending = false
    var controller: PrivacyRouteWindowController?
    // ACTUAL_DELEGATE_METHODS
    func send(_ action: Selector) { _ = perform(action) }
}
@main @MainActor enum NavigationProbe {
    static func main() throws {
        var checks = [String: Bool]()
        let actions = ["goBack", "goForward", "reloadPage", "showDownloads", "stopPage"].map(NSSelectorFromString)
        func item(_ action: Selector) -> NSMenuItem { NSMenuItem(title: "controlled", action: action, keyEquivalent: "") }
        func fresh() -> (ActualRoutedDelegate, PrivacyRouteWindowController, RoutedBrowserPage, WebFixture) {
            NSApp.modalWindow = nil
            let window = WindowFixture(), controller = PrivacyRouteWindowController()
            let page = RoutedBrowserPage(), delegate = ActualRoutedDelegate()
            page.window = window; page.web!.window = window; page.address.window = window
            window.contentView = page.view; NSApp.keyWindow = window
            controller.window = window; controller.page = page; delegate.controller = controller
            return (delegate, controller, page, page.web!)
        }
        for mode in ["Tor", "Nym"] {
            do {
                let (_, _, page, web) = fresh()
                page.webViewWebContentProcessDidTerminate(WebFixture())
                checks[mode + "/unrelated-web-termination-cannot-close-route"] = !page.blocked && page.protection.live
                page.blocked = true; page.web = nil // Already locally retired tab.
                page.webViewWebContentProcessDidTerminate(web)
                checks[mode + "/closed-tab-late-termination-cannot-close-sibling-route"] = page.protection.live
            }
            do {
                let (_, _, page, web) = fresh()
                page.webViewWebContentProcessDidTerminate(web)
                checks[mode + "/current-web-termination-still-revokes-route"] = page.blocked && !page.protection.live
            }
            do {
                let (delegate, _, page, web) = fresh()
                checks[mode + "/live-commands-enabled"] = actions.allSatisfy { delegate.validateMenuItem(item($0)) }
                for action in actions { delegate.send(action) }
                checks[mode + "/commands-use-existing-protected-handlers"] = web.backs == 1 && web.forwards == 1 && web.reloads == 1 && web.stops == 1 && page.downloadMenu.opens == 1 && (page.session as! PrivacyRouteSession).authorizationCalls == 3
                checks[mode + "/stop-does-not-reload-or-start-download"] = page.pageLoading.stoppedByUser && web.loads == 0 && !delegate.validateMenuItem(item(NSSelectorFromString("stopPage")))
            }
            let refusals: [(String, (ActualRoutedDelegate, PrivacyRouteWindowController, RoutedBrowserPage, WebFixture) -> Void)] = [
                ("blocked", { _,_,p,_ in p.block("controlled") }),
                ("connecting", { _,_,p,_ in (p.session as! PrivacyRouteSession).state = .connecting }),
                ("no-endpoint", { _,_,p,_ in (p.session as! PrivacyRouteSession).endpoint = nil }),
                ("closing", { _,c,_,_ in c.closing = true }),
                ("termination", { d,_,_,_ in d.terminationPending = true }),
                ("reconnect", { _,c,_,_ in c.reconnectTask = Task {} }),
                ("late-retirement", { _,c,_,_ in c.lateRetirementTask = Task {} }),
                ("different-key-window", { _,_,_,_ in NSApp.keyWindow = WindowFixture() }),
                ("different-content", { _,c,_,_ in c.window?.contentView = NSObject() }),
                ("background-tab", { _,_,p,_ in p.isSelectedTab = { false } }),
                ("inactive-same-window", { _,c,_,_ in c.window?.isKeyWindow = false }),
                ("hidden-page-or-ancestor", { _,_,p,_ in p.view.isHiddenOrHasHiddenAncestor = true }),
                ("hidden-web-or-ancestor", { _,_,_,w in w.isHiddenOrHasHiddenAncestor = true }),
                ("hidden-address-or-ancestor", { _,_,p,_ in p.address.isHiddenOrHasHiddenAncestor = true }),
                ("sheet", { _,c,_,_ in c.window?.attachedSheet = NSObject() }),
                ("modal", { _,_,_,_ in NSApp.modalWindow = WindowFixture() }),
                ("different-web-window", { _,_,_,w in w.window = WindowFixture() }),
                ("synthetic-not-normal-session", { _,_,p,_ in p.session = SyntheticSessionFixture() }),
                ("lost-protection", { _,_,p,_ in p.protection.live = false }),
                ("synchronous-invalidation", { _,_,p,_ in p.protection.onCheck = { [weak p] in p?.block("during-check") } })
            ]
            for (label, refuse) in refusals {
                let (delegate, controller, page, web) = fresh()
                refuse(delegate, controller, page, web)
                let allDisabled = actions.allSatisfy { !delegate.validateMenuItem(item($0)) }
                for action in actions { delegate.send(action) }
                checks[mode + "/" + label + "/no-command-effects"] = allDisabled && web.operations == 0 && page.downloadMenu.opens == 0
                controller.reconnectTask?.cancel(); controller.lateRetirementTask?.cancel()
            }
            do {
                let (_, _, page, web) = fresh()
                page.sendPage("go")
                page.isSelectedTab = { false }
                page.sendPage("go"); page.sendPage("reloadOrStopFromToolbar")
                checks[mode + "/late-background-toolbar-and-address-have-no-effect"] = web.loads == 1 && web.stops == 0 && web.reloads == 0
            }
            do {
                let (delegate, _, page, web) = fresh()
                checks[mode + "/validation-before-loss"] = delegate.validateMenuItem(item(actions[0]))
                page.protection.live = false
                delegate.send(actions[0])
                checks[mode + "/dispatch-rechecks-after-menu-open"] = page.blocked && web.operations == 0
            }
            do {
                let (delegate, _, page, web) = fresh()
                (page.session as! PrivacyRouteSession).permitsTarget = false
                delegate.send(actions[0])
                checks[mode + "/existing-target-authorize-still-rejects"] = page.blocked && web.operations == 0
            }
            do {
                let (delegate, _, page, web) = fresh()
                web.canGoBack = false; web.canGoForward = false; web.url = nil; web.isLoading = false
                page.downloadMenu.isHidden = true
                checks[mode + "/unavailable-document-history-transfers-disabled"] = actions.allSatisfy { !delegate.validateMenuItem(item($0)) }
            }
            do {
                let (delegate, controller, old, oldWeb) = fresh()
                let replacement = RoutedBrowserPage(), replacementWeb = replacement.web!
                replacement.window = controller.window; replacement.web!.window = controller.window; replacement.address.window = controller.window
                controller.page = replacement
                delegate.send(actions[0])
                checks[mode + "/replacement-not-current-content-disabled"] = oldWeb.operations == 0 && replacementWeb.operations == 0
                controller.window?.contentView = replacement.view
                old.block("retired")
                delegate.send(actions[0])
                checks[mode + "/commands-select-only-current-page"] = oldWeb.operations == 0 && replacementWeb.backs == 1
            }
        }
        let result: [String: Any] = ["checks": checks, "actualAppKitMenuItemsAndObjCDispatch": true,
            "productionSlices": "delegate actions/validation, window ownership forwarding, page command validation and original back/forward/reload/stop methods",
            "boundaries": "Controlled windows, WebKit operation counters, lease/session authority; no real privacy admission",
            "network": "NOT_RUN", "windowsCreated": false, "clipboardAccess": false]
        print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
