import AppKit
import WebKit
import YNXBrowserCore
import CryptoKit

/// Retry DATA belongs to one known, bodyless GET and its original WebKit navigation.
/// It never authorizes a request; reload must obtain the current route authorization again.
@MainActor final class RoutedAddressGETRetry {
    private struct Attempt {
        let url: URL
        let navigation: WKNavigation
        var awaitsAction = true
        var failed = false
    }
    private var attempt: Attempt?
    var isPending: Bool { attempt != nil }
    var canRetry: Bool { attempt?.failed == true }
    func clear() { attempt = nil }
    func begin(_ request: URLRequest, navigation: WKNavigation?, mode: PrivacyRouteMode) {
        clear()
        guard request.httpMethod == "GET", request.httpBody == nil, request.httpBodyStream == nil,
              let url = request.url, ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              PrivacyRouteWebTarget.allows(url, mode: mode), let navigation else { return }
        attempt = Attempt(url: url, navigation: navigation)
    }
    func matches(_ navigation: WKNavigation?) -> Bool {
        guard let navigation, let attempt else { return false }
        return attempt.navigation === navigation
    }
    func mainAction(_ action: WKNavigationAction) {
        guard action.targetFrame?.isMainFrame == true, let current = attempt else { return }
        guard current.awaitsAction, action.navigationType == .other, !action.shouldPerformDownload,
              action.request.url == current.url, action.request.httpMethod == "GET",
              action.request.httpBody == nil, action.request.httpBodyStream == nil else { clear(); return }
        attempt?.awaitsAction = false
    }
    func started(_ navigation: WKNavigation?) { if !matches(navigation) { clear() } }
    func discard(_ navigation: WKNavigation?) { if matches(navigation) { clear() } }
    func failed(_ navigation: WKNavigation?) {
        guard matches(navigation), attempt?.awaitsAction == false else { return }
        attempt?.failed = true
    }
    func takeFailedURL() -> URL? {
        guard let current = attempt, current.failed else { return nil }
        clear(); return current.url
    }
}

/// Loading identity only; this never grants a route or permission to send a request.
@MainActor final class RoutedPageLoadingState {
    private var navigation: WKNavigation?
    private let stopped = NSHashTable<WKNavigation>.weakObjects()
    private(set) var stoppedByUser = false
    func track(_ navigation: WKNavigation?) {
        guard let navigation, !stopped.contains(navigation) else { return }
        self.navigation = navigation
        stoppedByUser = false
    }
    func stop() {
        if let navigation { stopped.add(navigation) }
        navigation = nil
        stoppedByUser = true
    }
    func retire(_ completed: WKNavigation) {
        stopped.add(completed)
        if navigation === completed { navigation = nil }
    }
    func rejects(_ navigation: WKNavigation?) -> Bool {
        if let navigation { return stopped.contains(navigation) }
        return stoppedByUser
    }
}

/// Dedicated routed-process UI. It has no ordinary profile, restore/history, Wallet callback,
/// AI context or provider preference. Construction requires both live controls and OS admission.
@MainActor final class RoutedBrowserPage: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let view: NSView
    private var web: WKWebView?
    private let protection: BrowserRouteProtection
    private let session: any PrivacyRouteRequestAuthorizing
    private weak var window: NSWindow?
    private let mode: PrivacyRouteMode
    private let address = NSTextField()
    private let engineControl = NSPopUpButton(frame: .zero, pullsDown: true)
    private var oneShot: BrowserSearchProvider?
    private var preferences: RoutedSearchPreferences { .init(mode: mode) }
    private let status = NSTextField(labelWithString: "")
    private let checkResultsButton = NSButton(title: "检查搜索结果", target: nil, action: nil)
    private var blocked = false
    var onReconnectRequested: (@MainActor () -> Void)?
    var onRetiredDownloadActivity: (@MainActor () -> Void)?
    let tabID = UUID()
    var isSelectedTab: (@MainActor () -> Bool)?
    var onTitleChanged: (@MainActor () -> Void)?
    private var invalidationObserver: UUID?
    private var retiringOnlyThisTab = false
    var tabTitle: String { blocked ? "已阻断" : String((web?.title ?? web?.url?.host ?? "新标签页").prefix(40)) }
    private var reconnectButton: NSButton?
    private let addressGETRetry = RoutedAddressGETRetry()
    private let pageLoading = RoutedPageLoadingState()
    private var loadingObservation: NSKeyValueObservation?
    private var reloadButton: NSButton?
    private var activeNavigation: ObjectIdentifier?
    private var downloadNavigation: ObjectIdentifier?
    private let destinationDecisions = BrowserDownloadDecisionLedger()
    private var destinationTickets: [ObjectIdentifier: BrowserDownloadDecision] = [:]
    private var tickets: [ObjectIdentifier: UInt64] = [:]
    private let downloadMenu = RoutedDownloadMenu()
    private var files: [ObjectIdentifier: RoutedDownloadFileLease] = [:] {
        didSet { downloadMenu.update(files) }
    }
    private var downloads: [ObjectIdentifier: WKDownload] = [:]
    private var panels: [ObjectIdentifier: NSSavePanel] = [:]
    private let downloadRetirement = RoutedDownloadRetirement()
    private var siteResponseStatus: Int?
    private var searchObservation: Task<Void, Never>?
    private var searchGeneration = UUID()
    private var searchObservationFinished = false
    private var searchRequestContext = false
    private var searchNavigationPending = false
    private var provisionalSearchNavigation: WKNavigation?
    private var requestedURL: URL?
    // A main-frame request can turn into a download without replacing the document.
    private var displayedDocument: (item: WKBackForwardListItem, navigation: WKNavigation, status: Int?, searchContext: Bool)?
    #if YNX_PRIVACY_ACCEPTANCE
    var acceptanceRecord: ((String, [String: String]) -> Void)?
    private var acceptanceAttached = false
    private var acceptanceDownloads: [ObjectIdentifier: UUID] = [:]
    private var acceptanceProgress: [ObjectIdentifier: NSKeyValueObservation] = [:]
    func installAcceptanceBootstrap(html: String, baseURL: URL, handler: any WKScriptMessageHandler) throws {
        guard !acceptanceAttached, !blocked, let web, web.url == nil else { throw PrivacyRouteError.stale }
        try authorize(baseURL)
        acceptanceAttached = true
        web.configuration.userContentController.removeScriptMessageHandler(forName: "p05Acceptance")
        web.configuration.userContentController.add(handler, name: "p05Acceptance")
        web.loadHTMLString(html, baseURL: baseURL)
    }
    func performAcceptancePhase(_ phase: String) async throws {
        guard acceptanceAttached, !blocked, let web, ["baseline", "fault-retry", "user-retry"].contains(phase) else { throw PrivacyRouteError.unsafeTarget }
        try authorizeProtection()
        _ = try await web.evaluateJavaScript("window.__p05Acceptance.begin('\(phase)')")
    }
    func removeAcceptanceHandler() {
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "p05Acceptance")
        acceptanceRecord = nil; acceptanceProgress.removeAll(); acceptanceDownloads.removeAll()
    }
    func acceptanceCloseSnapshot() -> [String: String] {
        ["blocked": String(blocked), "webViewRetained": String(web != nil),
         "pendingDownloads": String(tickets.count), "pendingDestinationDecisions": String(destinationDecisions.pendingCount),
         "pendingDownloadRetirements": String(downloadRetirement.pendingCount), "savePanels": String(panels.count)]
    }
    func acceptanceInFlightDownloadIDs() -> Set<String> {
        guard acceptanceAttached, !blocked, web != nil else { return [] }
        return Set(acceptanceDownloads.compactMap { id, evidenceID in
            guard let download = downloads[id], download.progress.completedUnitCount >= 16384,
                  tickets[id] != nil, files[id]?.state == .pending,
                  panels[id] == nil, destinationTickets[id] == nil else { return nil }
            return evidenceID.uuidString.lowercased()
        })
    }
    private func recordAcceptance(_ kind: String, id: ObjectIdentifier, fields: [String: String] = [:]) {
        guard let observer = acceptanceRecord, let key = acceptanceDownloads[id] else { return }
        observer(kind, fields.merging(["downloadID": key.uuidString.lowercased()]) { first, _ in first })
    }
    private func recordAcceptanceDownloadFailure(_ id: ObjectIdentifier) {
        let evidenceID = acceptanceDownloads.removeValue(forKey: id)
        acceptanceProgress.removeValue(forKey: id)
        guard let evidenceID else { return }
        acceptanceRecord?("download-failed", ["downloadID": evidenceID.uuidString.lowercased(), "committed": "false"])
    }
    #endif

    init(mode: PrivacyRouteMode, window: NSWindow, session: any PrivacyRouteRequestAuthorizing, protection: BrowserRouteProtection) throws {
        guard let endpoint = session.endpoint else { throw PrivacyRouteError.blocked }
        self.mode = mode; self.window = window; self.session = session; self.protection = protection
        let web: WKWebView
        #if YNX_PRIVACY_ACCEPTANCE
        if session is PrivacySyntheticTrialSession { web = try protection.makeSyntheticWebView(endpoint: endpoint) }
        else { web = try protection.makeWebView(endpoint: endpoint) }
        #else
        web = try protection.makeWebView(endpoint: endpoint)
        #endif
        web.allowsLinkPreview = false
        self.web = web
        let root = NSStackView(); root.orientation = .vertical; root.spacing = 0
        self.view = root
        super.init()
        address.font = .systemFont(ofSize: 14)
        address.target = self; address.action = #selector(go)
        // Synthetic qualification has only its reviewed bootstrap, never an ordinary URL input.
        address.isEnabled = session is PrivacyRouteSession
        engineControl.isEnabled = address.isEnabled
        updateEngineMenu()
        let reloadControl = button("arrow.clockwise", "重新载入", #selector(reloadOrStopFromToolbar))
        reloadButton = reloadControl
        let bar = NSStackView(views: [button("chevron.left", "后退", #selector(goBackFromMenu)), button("chevron.right", "前进", #selector(goForwardFromMenu)), reloadControl, engineControl, address])
        bar.spacing = 10; bar.edgeInsets = NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
        let separator = NSBox(); separator.boxType = .separator
        status.font = .systemFont(ofSize: 12); status.maximumNumberOfLines = 2
        status.stringValue = session is PrivacyRouteSession
            ? "\(mode.rawValue) · 不写入 YNX 浏览历史；保存的文件仍保留在所选文件夹。"
            : "\(mode.rawValue) · 合成流量安全验收，尚未获准用于隐私浏览。"
        checkResultsButton.target = self
        checkResultsButton.action = #selector(recheckSearchResults)
        checkResultsButton.isHidden = true
        downloadMenu.onCancel = { [weak self] id, file in self?.cancelSelectedDownload(id, file: file) }
        let footer = NSStackView(views: [status, checkResultsButton, downloadMenu]); footer.edgeInsets = NSEdgeInsets(top: 7, left: 12, bottom: 7, right: 12)
        let contentViews: [NSView] = [bar, separator, web, footer]
        for item in contentViews { root.addArrangedSubview(item); item.translatesAutoresizingMaskIntoConstraints = false; item.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true }
        address.widthAnchor.constraint(greaterThanOrEqualToConstant: 350).isActive = true
        web.heightAnchor.constraint(greaterThanOrEqualToConstant: 320).isActive = true
        web.navigationDelegate = self; web.uiDelegate = self
        observePageLoading(web)
        try session.confirmBrowserRouteBinding()
        invalidationObserver = try protection.observePageInvalidation { [weak self] in self?.block("保护连接已失效。") }
    }
    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let item = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label)!, target: self, action: action)
        item.bezelStyle = .texturedRounded; item.setAccessibilityLabel(label); return item
    }
    private func observePageLoading(_ web: WKWebView) {
        loadingObservation = web.observe(\.isLoading, options: [.initial, .new]) { [weak self] web, _ in
            Task { @MainActor [weak self, weak web] in
                guard let self, let web, self.web === web, !self.blocked else { return }
                self.updateLoadingControl()
            }
        }
    }
    private func updateLoadingControl() {
        let loading = !blocked && !pageLoading.stoppedByUser && !addressGETRetry.canRetry &&
            (web?.isLoading == true || searchNavigationPending)
        let label = loading ? "停止载入" : "重新载入"
        reloadButton?.image = NSImage(systemSymbolName: loading ? "xmark" : "arrow.clockwise", accessibilityDescription: label)
        reloadButton?.toolTip = label
        reloadButton?.setAccessibilityLabel(label)
        reloadButton?.isEnabled = !blocked && web != nil
    }
    private func updateEngineMenu() {
        let selected = preferences.preferred
        let effective = oneShot ?? selected
        let label = effective.name == "Custom" ? effective.destinationHost : effective.name
        address.placeholderString = "\(label) 搜索或网址"
        address.setAccessibilityLabel("\(mode.rawValue) 地址或 \(label) 查询")
        engineControl.setAccessibilityLabel("搜索引擎 · \(label)")
        engineControl.toolTip = effective.destinationHost
        engineControl.removeAllItems()
        engineControl.addItem(withTitle: (oneShot == nil ? "" : "本次 · ") + String(label.prefix(22)))
        guard let menu = engineControl.menu else { return }
        var engines = BrowserSearchProvider.builtins(for: .init(mode))
        if let custom = preferences.custom { engines.append(custom) }
        for save in [false, true] {
            let section = NSMenuItem(title: save ? "设为此模式默认" : "仅下次搜索", action: nil, keyEquivalent: "")
            section.isEnabled = false
            menu.addItem(section)
            for engine in engines {
                let text = engine.name == "Custom" ? engine.destinationHost : engine.name
                let item = NSMenuItem(title: text, action: #selector(selectEngine(_:)), keyEquivalent: "")
                item.target = self; item.tag = save ? 1 : 0; item.representedObject = engine
                item.state = (save ? selected : oneShot) == engine ? .on : .off
                menu.addItem(item)
            }
            menu.addItem(.separator())
        }
        if oneShot != nil { menu.addItem(withTitle: "取消临时选择", action: #selector(resetChoice), keyEquivalent: "").target = self }
        menu.addItem(withTitle: "自定义搜索引擎…", action: #selector(customEngine), keyEquivalent: "").target = self
    }
    @objc private func resetChoice() {
        oneShot = nil
        updateEngineMenu()
    }
    @objc private func selectEngine(_ sender: NSMenuItem) {
        guard !blocked, engineControl.isEnabled, let engine = sender.representedObject as? BrowserSearchProvider else { return }
        if sender.tag == 1 {
            do { try preferences.save(engine) }
            catch { status.stringValue = "引擎与当前路线不兼容，已保留原设置。"; return }
            oneShot = nil
        } else { oneShot = engine }
        updateEngineMenu()
        window?.makeFirstResponder(address)
    }
    @objc private func customEngine() {
        guard !blocked, engineControl.isEnabled, let window, window.attachedSheet == nil else { return }
        let panel = NSAlert()
        panel.messageText = "自定义 \(mode.rawValue) 搜索"
        panel.informativeText = "输入受信任的 HTTPS 模板，以 {query} 表示搜索词。只保存到当前模式。"
        let field = NSTextField(string: preferences.custom?.template ?? "")
        field.placeholderString = "https://example.org/search?q={query}"
        field.frame = NSRect(x: 0, y: 0, width: 390, height: 24)
        panel.accessoryView = field
        panel.addButton(withTitle: "设为默认"); panel.addButton(withTitle: "取消")
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.blocked, result == .alertFirstButtonReturn else { return }
            do {
                try self.preferences.save(.init(name: "Custom", template: field.stringValue))
                self.resetChoice()
            } catch { self.status.stringValue = "模板无效，或目标不符合此路线的访问规则。原设置已保留。" }
        }
    }
    private func offerTorWindow() {
        guard let window, window.attachedSheet == nil else { return }
        let panel = NSAlert()
        panel.messageText = "此地址需要 Tor"
        panel.informativeText = "独立 Nym 不解析 onion 地址。可以打开新的 Tor 窗口，连接后请重新输入地址。"
        panel.addButton(withTitle: "打开 Tor 窗口"); panel.addButton(withTitle: "取消")
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.blocked, result == .alertFirstButtonReturn else { return }
            Task { @MainActor [weak self] in
                guard let self, !self.blocked else { return }
                do throws(BrowserRoutedLaunchError) { try await BrowserRoutedApplicationLauncher.launchTorFromNym() }
                catch { if !self.blocked { self.status.stringValue = error.diagnosis } }
            }
        }
    }
    func openHome() {
        guard var parts = URLComponents(string: preferences.preferred.template) else { return }
        parts.path = "/"; parts.query = nil
        if let home = parts.url { load(home.absoluteString, retryableAddressGET: true) }
    }
    private var isCurrentPageContainer: Bool {
        if let isSelectedTab { return isSelectedTab() }
        return window?.contentView === view // Existing single-page acceptance host.
    }
    var canFocusAddress: Bool {
        guard !blocked, let session = session as? PrivacyRouteSession,
              session.state == .connected, session.endpoint != nil,
              let window, window.isKeyWindow, NSApp.keyWindow === window,
              isCurrentPageContainer, window.attachedSheet == nil, NSApp.modalWindow == nil,
              let web, web.window === window, address.window === window,
              !view.isHiddenOrHasHiddenAncestor, !web.isHiddenOrHasHiddenAncestor,
              !address.isHiddenOrHasHiddenAncestor,
              address.isEnabled, address.isEditable, address.isSelectable else { return false }
        return true
    }
    @discardableResult func focusAddress() -> Bool {
        guard canFocusAddress, let window, window.makeFirstResponder(address),
              canFocusAddress else { return false }
        address.selectText(nil)
        return address.currentEditor() != nil
    }
    private var canPerformPageCommand: Bool {
        guard canFocusAddress else { return false }
        do { try authorizeProtection() }
        catch { block("保护连接已失效。"); return false }
        // Qualification may synchronously withdraw the page while being checked.
        return canFocusAddress
    }
    var canGoBack: Bool { canPerformPageCommand && web?.canGoBack == true }
    var canGoForward: Bool { canPerformPageCommand && web?.canGoForward == true }
    var canReloadPage: Bool { canPerformPageCommand && (addressGETRetry.canRetry || web?.url != nil) }
    var canStopPage: Bool {
        canPerformPageCommand && !pageLoading.stoppedByUser &&
            (web?.isLoading == true || searchNavigationPending)
    }
    var canShowDownloads: Bool { canPerformPageCommand && !downloadMenu.isHidden && downloadMenu.isEnabled }
    var canCreateSiblingTab: Bool { canPerformPageCommand }
    @objc func goBackFromMenu() { guard canGoBack else { return }; back() }
    @objc func goForwardFromMenu() { guard canGoForward else { return }; forward() }
    func reloadFromMenu() { guard canReloadPage else { return }; reload() }
    func stopFromMenu() { guard canStopPage else { return }; stopLoading() }
    func showDownloadsFromMenu() {
        guard canShowDownloads else { return }
        downloadMenu.performClick(nil) // Existing local transfer/cancellation menu only.
    }
    @objc private func reloadOrStopFromToolbar() {
        guard canPerformPageCommand else { return }
        reloadOrStop()
    }
    /// Closing one tab withdraws only its page effects; the shared route remains
    /// authoritative for the other pages. The window retains this page's downloads.
    func retireForTabClose() {
        retiringOnlyThisTab = true
        if let invalidationObserver { protection.forgetPageInvalidation(invalidationObserver) }
        invalidationObserver = nil
        block("此标签页已关闭。")
    }
    func block(_ reason: String) {
        guard !blocked else { return }; blocked = true
        addressGETRetry.clear()
        provisionalSearchNavigation = nil
        requestedURL = nil
        searchRequestContext = false; searchNavigationPending = false; siteResponseStatus = nil
        activeNavigation = nil; downloadNavigation = nil; displayedDocument = nil
        let retiringWeb = web
        web = nil // Keep only the local cleanup reference; late callbacks cannot regain this view.
        loadingObservation = nil
        if !retiringOnlyThisTab { protection.close() }
        invalidateSearchObservation()
        clearPrivateAddressInput()
        // Resolve pending destinations before cancelling panels or WebKit can reenter.
        destinationDecisions.close(); destinationTickets.removeAll()
        // Own cancellation before removing the WK view or triggering any terminal delegate.
        for download in Array(downloads.values) { cancelDownload(download) }
        for file in files.values { file.revoke() }
        files.removeAll()
        retiringWeb?.stopLoading(); retiringWeb?.navigationDelegate = nil; retiringWeb?.uiDelegate = nil
        retiringWeb?.removeFromSuperview()
        #if YNX_PRIVACY_ACCEPTANCE
        retiringWeb?.configuration.userContentController.removeScriptMessageHandler(forName: "p05Acceptance")
        acceptanceRecord?("blocked", ["nativeWebViewRemoved": "true"])
        removeAcceptanceHandler()
        #endif
        if let root = view as? NSStackView {
            let heading = NSTextField(labelWithString: "\(mode.rawValue) · 已阻断")
            heading.font = .systemFont(ofSize: 18, weight: .semibold)
            let explanation = NSTextField(wrappingLabelWithString: "保护路由不可用。重新连接会先等待旧路线和下载退出，再检查此安装版的资格；网址不会交给普通窗口。")
            let notice = NSStackView(views: [heading, explanation]); notice.orientation = .vertical; notice.alignment = .leading; notice.spacing = 12
            if session is PrivacyRouteSession, onReconnectRequested != nil {
                let reconnect = NSButton(title: "重新连接", target: self, action: #selector(requestReconnect))
                reconnectButton = reconnect; notice.addArrangedSubview(reconnect)
            }
            notice.edgeInsets = NSEdgeInsets(top: 32, left: 24, bottom: 32, right: 24)
            root.insertArrangedSubview(notice, at: min(2, root.arrangedSubviews.count))
            notice.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
            notice.heightAnchor.constraint(greaterThanOrEqualToConstant: 300).isActive = true
        }
        let pendingPanels = Array(panels.values); panels.removeAll()
        tickets.removeAll()
        for panel in pendingPanels {
            if let parent = panel.sheetParent { parent.endSheet(panel, returnCode: .cancel) }
            panel.orderOut(nil)
        }
        status.stringValue = "\(mode.rawValue) · 已阻断。\(reason) 不会转为直连。"
        if !retiringOnlyThisTab { window?.title = "\(mode.rawValue) · 已阻断" }
        onTitleChanged?()
    }
    private func clearPrivateAddressInput() {
        // The window's field editor is shared; only touch it while this control owns it.
        if let editor = address.currentEditor() {
            (editor as? NSTextView)?.unmarkText()
            editor.string = ""
            _ = address.abortEditing()
        }
        address.stringValue = ""
        oneShot = nil; engineControl.isEnabled = false
        address.isEnabled = false
    }
    @objc private func requestReconnect() {
        guard blocked, session is PrivacyRouteSession, let onReconnectRequested else { return }
        reconnectButton?.isEnabled = false
        onReconnectRequested()
    }
    func awaitDownloadRetirement() async -> Bool { await downloadRetirement.awaitClosure() }
    private func authorizeProtection() throws {
        #if YNX_PRIVACY_ACCEPTANCE
        if session is PrivacySyntheticTrialSession { try protection.authorizeSyntheticRequest(); return }
        #endif
        try protection.authorizeNewRequest()
    }
    private func authorize(_ url: URL) throws {
        guard !blocked else { throw PrivacyRouteError.blocked }
        try authorizeProtection(); try session.authorize(url)
    }
    private func authorize(_ request: URLRequest) throws {
        guard !blocked, let url = request.url else { throw PrivacyRouteError.blocked }
        try authorizeProtection()
        #if YNX_PRIVACY_ACCEPTANCE
        if let trial = session as? PrivacySyntheticTrialSession {
            try trial.authorize(request: request)
            return
        }
        #endif
        try session.authorize(url)
    }
    private func navigate(_ request: URLRequest, in web: WKWebView, retryableAddressGET: Bool = false) throws {
        addressGETRetry.clear()
        guard session is PrivacyRouteSession, !blocked, self.web === web, let url = request.url else {
            throw PrivacyRouteError.blocked
        }
        try authorize(request)
        provisionalSearchNavigation = nil
        address.stringValue = url.absoluteString
        invalidateSearchObservation()
        searchRequestContext = isSearchResultEndpoint(url) && hasSearchQuery(url)
        searchNavigationPending = true
        requestedURL = url
        if isSearchWebsite(url) {
            recordSearchAvailability(.init(state: .checking, reason: "Search website requested through the current route; results not yet verified"))
            // Recording rechecks qualification and may synchronously retire this view.
            guard !blocked, self.web === web else { throw PrivacyRouteError.blocked }
        }
        let navigation = web.load(request)
        pageLoading.track(navigation)
        if retryableAddressGET { addressGETRetry.begin(request, navigation: navigation, mode: mode) }
        status.stringValue = "\(mode.rawValue) · 正在载入"
        updateLoadingControl()
    }

    private func load(_ input: String, retryableAddressGET: Bool = false) {
        guard !blocked else { return }
        addressGETRetry.clear()
        do {
            guard let web else { throw PrivacyRouteError.blocked }
            if mode == .nym, BrowserOmnibox.isOnionInput(input),
               (try? PrivacyRouteWebTarget.resolveAddressInput(input, mode: .tor)) != nil {
                offerTorWindow()
                return
            }
            let url = try PrivacyRouteWebTarget.resolveAddressInput(input, mode: mode, provider: oneShot ?? preferences.preferred)
            try navigate(URLRequest(url: url), in: web, retryableAddressGET: retryableAddressGET)
        } catch {
            guard !blocked else { return }
            let protocols = mode == .tor ? "仅支持 HTTPS 和有效的 Tor v3 .onion 地址。" : "请使用 HTTPS。"
            status.stringValue = "当前隐私路线不可用，或网址不受支持。\(protocols)不会直连。"
        }
    }
    @objc private func go() {
        guard canPerformPageCommand else { return }
        defer { if oneShot != nil { resetChoice() } }
        load(address.stringValue, retryableAddressGET: true)
    }
    @objc private func back() {
        addressGETRetry.clear()
        do {
            guard !blocked, let web, let url = web.backForwardList.backItem?.url else { return }
            try authorize(url)
            provisionalSearchNavigation = nil
            pageLoading.track(web.goBack())
        } catch { block("保护状态已失效。") }
    }
    @objc private func forward() {
        addressGETRetry.clear()
        do {
            guard !blocked, let web, let url = web.backForwardList.forwardItem?.url else { return }
            try authorize(url)
            provisionalSearchNavigation = nil
            pageLoading.track(web.goForward())
        } catch { block("保护状态已失效。") }
    }
    @objc private func reload() {
        guard !blocked, let web else { return }
        do {
            if let failedURL = addressGETRetry.takeFailedURL() {
                try navigate(URLRequest(url: failedURL), in: web, retryableAddressGET: true)
            } else if addressGETRetry.isPending {
                status.stringValue = "该地址仍在载入，尚未确认失败。不会重发或重载前一页面。"
            } else if let url = web.url {
                try authorize(url)
                provisionalSearchNavigation = nil
                pageLoading.track(web.reload())
            }
        } catch { block("保护状态已失效。") }
    }

    @objc private func reloadOrStop() {
        guard !blocked, let web else { return }
        if !pageLoading.stoppedByUser && !addressGETRetry.canRetry && (web.isLoading || searchNavigationPending) { stopLoading() }
        else { reload() }
    }
    @objc private func stopLoading() {
        guard !blocked, let web, web.isLoading || searchNavigationPending else { return }
        // Retire the exact page navigation before stopLoading can reenter delegates.
        // WKDownload objects and their destination/retirement custody remain independent.
        pageLoading.stop()
        addressGETRetry.clear()
        invalidateSearchObservation()
        activeNavigation = nil; provisionalSearchNavigation = nil
        searchNavigationPending = false; searchRequestContext = false
        siteResponseStatus = nil
        requestedURL = web.backForwardList.currentItem?.url
        web.stopLoading()
        status.stringValue = "已停止网页载入。可主动重新载入或输入新网址；不会自动重试或更换路线。"
        updateLoadingControl()
    }

    private func confirmFormResubmission(_ request: URLRequest, in originalWeb: WKWebView) -> Bool {
        guard !blocked, web === originalWeb, let originalWindow = window,
              originalWeb.window === originalWindow, originalWindow.isKeyWindow,
              NSApp.modalWindow == nil, let endpoint = session.endpoint else { return false }
        let originalSession = session
        let document = searchGeneration, navigation = activeNavigation
        let alert = NSAlert()
        alert.messageText = "重新提交表单？"
        alert.informativeText = "重新发送到 \(request.url?.host ?? "此网站") 可能重复搜索、验证或上一次操作。取消会保留当前页面。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "重新提交")
        alert.buttons[0].keyEquivalent = "\r" // Return defaults to cancellation.
        alert.buttons[1].keyEquivalent = ""
        guard alert.runModal() == .alertSecondButtonReturn else { return false }
        // runModal processes events: a close/reconnect/navigation can invalidate
        // this exact approval. It is never retained for a different attempt.
        guard !blocked, web === originalWeb, window === originalWindow,
              originalWeb.window === originalWindow, originalWindow.isKeyWindow,
              session === originalSession, searchGeneration == document,
              activeNavigation == navigation else { return false }
        guard session.endpoint == endpoint else { block("重新提交前路线绑定已失效。"); return false }
        do { try authorize(request) }
        catch { block("重新提交前保护状态已失效。"); return false }
        guard !blocked, web === originalWeb, window === originalWindow,
              originalWeb.window === originalWindow, session === originalSession,
              session.endpoint == endpoint, searchGeneration == document,
              activeNavigation == navigation else { return false }
        return true
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard !blocked, let web, web === webView else { decisionHandler(.cancel); return }
        guard let url = action.request.url else { addressGETRetry.clear(); decisionHandler(.cancel); return }
        addressGETRetry.mainAction(action)
        do {
            if url.scheme == "about", action.targetFrame?.isMainFrame == false,
               ["about:blank", "about:srcdoc"].contains(url.absoluteString), let document = web.url { try authorize(document) }
            else if action.shouldPerformDownload,
                    BrowserOmnibox.isSameOriginBlobDownload(url, documentURL: web.url, allowTorOnion: mode == .tor),
                    let document = web.url { try authorize(document) }
            else { try authorize(action.request) }
            let method = action.request.httpMethod?.uppercased() ?? "GET"
            if [.formResubmitted, .reload, .backForward].contains(action.navigationType),
               (method != "GET" && method != "HEAD") || action.request.httpBody != nil || action.request.httpBodyStream != nil,
               !confirmFormResubmission(action.request, in: web) {
                if !blocked { status.stringValue = "已取消重新提交，保留当前页面。未重发请求，也不会切换路线。" }
                decisionHandler(.cancel); return
            }
            // An explicit download keeps the current document and its search state.
            if action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload {
                updateSearchNavigationContext(action)
                invalidateSearchObservation(); requestedURL = url
            }
            if action.shouldPerformDownload, action.sourceFrame.isMainFrame { downloadNavigation = activeNavigation }
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
        } catch { addressGETRetry.clear(); status.stringValue = "已阻止当前路线不允许的导航。"; decisionHandler(.cancel) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        guard !blocked, let web, web === webView else { decisionHandler(.cancel); return }
        do {
            guard let url = response.response.url else { throw PrivacyRouteError.unsafeTarget }
            if !response.isForMainFrame, ["about:blank", "about:srcdoc"].contains(url.absoluteString), let document = web.url { try authorize(document) }
            else if BrowserOmnibox.isSameOriginBlobDownload(url, documentURL: web.url, allowTorOnion: mode == .tor), let document = web.url { try authorize(document) }
            else { try authorize(url) }
            if response.isForMainFrame, let http = response.response as? HTTPURLResponse {
                if http.statusCode == 204 {
                    finishNoContentNavigation(to: url)
                    decisionHandler(.cancel); return
                }
                siteResponseStatus = http.statusCode
                if isSearchWebsite(url), http.statusCode >= 400 {
                    recordSearchAvailability(.init(state: .failed, reason: "Search website returned HTTP \(http.statusCode); route safety is unchanged"))
                    guard !blocked, self.web === web else { decisionHandler(.cancel); return }
                }
            }
            let shouldDownload = BrowserDownloadDisposition.shouldDownload(canShowMIMEType: response.canShowMIMEType,
                contentDisposition: (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition"))
            if shouldDownload, let http = response.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                addressGETRetry.clear()
                status.stringValue = "下载未开始：网站返回 HTTP \(http.statusCode)。不会保存错误页面或自动重试。"
                decisionHandler(.cancel); return
            }
            if shouldDownload, response.isForMainFrame { addressGETRetry.clear(); downloadNavigation = activeNavigation }
            decisionHandler(shouldDownload ? .download : .allow)
        }
        catch { decisionHandler(.cancel) }
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard !blocked, web === webView, !pageLoading.rejects(navigation) else { return }
        pageLoading.track(navigation)
        addressGETRetry.started(navigation)
        invalidateSearchObservation(); siteResponseStatus = nil
        provisionalSearchNavigation = navigation
        searchNavigationPending = false
        activeNavigation = navigation.map(ObjectIdentifier.init); downloadNavigation = nil
    }
    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        guard !blocked, web === webView, !pageLoading.rejects(navigation) else { return }
        addressGETRetry.discard(navigation)
        // WebKit checks another main-frame action for a server redirect, but
        // continues the same provisional navigation without another didStart.
        guard let navigation, navigation === provisionalSearchNavigation,
              activeNavigation == ObjectIdentifier(navigation), searchNavigationPending,
              let target = requestedURL, webView.url == target else { return }
        searchNavigationPending = false
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard !blocked, web === webView, !pageLoading.rejects(navigation) else { return }
        addressGETRetry.discard(navigation)
        if navigation === provisionalSearchNavigation { provisionalSearchNavigation = nil }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !blocked, !searchNavigationPending, let web, web === webView,
              !pageLoading.rejects(navigation), navigation.map(ObjectIdentifier.init) == activeNavigation else { return }
        addressGETRetry.discard(navigation)
        // Preserve the live address editor, including its marked IME text and undo.
        if let url = web.url, address.currentEditor() == nil {
            address.stringValue = url.absoluteString
        }
        if let navigation, let item = web.backForwardList.currentItem, item.url == web.url {
            displayedDocument = (item, navigation, siteResponseStatus, searchRequestContext)
        } else {
            displayedDocument = nil
        }
        if isCurrentPageContainer { window?.title = "\(mode.rawValue) · \(web.title ?? web.url?.host ?? "YNX Browser")" }
        onTitleChanged?()
        if let code = siteResponseStatus, code >= 400 {
            status.stringValue = "网站返回 HTTP \(code)。此为网站访问结果；不会直连或更换路线。"
        } else {
            status.stringValue = "\(mode.rawValue) · 已载入网页。不写入 YNX 历史。"
        }
        // HTTP refusal pages may still contain a manual challenge. Inspect that
        // page without ever promoting an HTTP error to verified search results.
        if let url = web.url, isSearchWebsite(url) { observeSearchWebsite(url) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { navigationFailed(error, navigation: navigation) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { navigationFailed(error, navigation: navigation) }
    private func navigationFailed(_ error: Error, navigation: WKNavigation?) {
        guard !blocked, !pageLoading.rejects(navigation) else { return }
        defer { updateLoadingControl() }
        if navigation === provisionalSearchNavigation { provisionalSearchNavigation = nil }
        if searchNavigationPending, !addressGETRetry.matches(navigation) { return }
        if let navigation, let activeNavigation, ObjectIdentifier(navigation) != activeNavigation,
           !addressGETRetry.matches(navigation) { return }
        let value = error as NSError
        // Reuse ordinary navigation's exact conversion boundary; never suppress a transport
        // error merely because another download exists in this window.
        if value.domain == "WebKitErrorDomain", value.code == 102,
           let navigation, downloadNavigation == ObjectIdentifier(navigation) {
            addressGETRetry.discard(navigation)
            restoreDisplayedDocument(navigation)
            return
        }
        if value.domain == NSURLErrorDomain && value.code == NSURLErrorCancelled { addressGETRetry.discard(navigation); return }
        addressGETRetry.failed(navigation)
        invalidateSearchObservation()
        let destination = requestedURL ?? web?.url
        if let url = destination, isSearchWebsite(url) {
            guard let original = web else { return }
            recordSearchAvailability(.init(state: .failed, reason: "Search website navigation failed; no alternative route or provider was selected"))
            // Recording may synchronously revoke the session. Keep the original
            // protection error and never offer Retry on a retired page.
            guard !blocked, web === original else { return }
        }
        // Neither an arbitrary localized description nor a failing URL is safe
        // to display. An opaque proxy error cannot identify an exit or site.
        let failure: String
        switch (value.domain, value.code) {
        case (NSURLErrorDomain, NSURLErrorTimedOut): failure = "请求超时"
        case (NSURLErrorDomain, NSURLErrorNetworkConnectionLost): failure = "连接中断"
        case (NSURLErrorDomain, NSURLErrorSecureConnectionFailed): failure = "无法建立安全连接"
        case (NSURLErrorDomain, NSURLErrorServerCertificateHasBadDate),
             (NSURLErrorDomain, NSURLErrorServerCertificateNotYetValid),
             (NSURLErrorDomain, NSURLErrorServerCertificateUntrusted),
             (NSURLErrorDomain, NSURLErrorServerCertificateHasUnknownRoot):
            failure = "无法验证网站证书"
        default: failure = "网页未能载入"
        }
        if destination?.host?.lowercased() == BrowserSearchProvider.duckOnionHost {
            let suggestion = addressGETRetry.canRetry ? "可点重新载入重试，或手动选择其他引擎。" : "请重新输入或手动选择其他引擎。"
            status.stringValue = "DuckDuckGo onion · \(failure)。\(suggestion)未切换路线。"
            return
        }
        status.stringValue = addressGETRetry.canRetry
            ? "\(failure)。可点重新载入重试。不会直连或切换搜索引擎。"
            : "\(failure)。请重新输入网址。未重发原请求，不会直连或切换搜索引擎。"
    }
    private func finishNoContentNavigation(to url: URL) {
        guard !blocked, !searchNavigationPending, requestedURL == url,
              let navigation = provisionalSearchNavigation, activeNavigation == ObjectIdentifier(navigation),
              let web else { return }
        // WebKit leaves the current document in place and may subsequently send a 102 error.
        pageLoading.retire(navigation)
        provisionalSearchNavigation = nil
        addressGETRetry.discard(navigation)
        if let document = displayedDocument, document.item === web.backForwardList.currentItem {
            restoreDisplayedDocument(navigation, observeSearch: false)
        } else {
            displayedDocument = nil
            requestedURL = web.backForwardList.currentItem?.url
            activeNavigation = nil; downloadNavigation = nil
            siteResponseStatus = nil; searchRequestContext = false
            if address.currentEditor() == nil, address.stringValue == url.absoluteString {
                address.stringValue = requestedURL?.absoluteString ?? ""
            }
        }
        status.stringValue = "网站返回 HTTP 204，没有新页面。"
        if isSearchWebsite(url) {
            recordSearchAvailability(.init(state: .failed, reason: "Search website returned HTTP 204 without a result document"))
        }
        updateLoadingControl()
    }
    private func restoreDisplayedDocument(_ converted: WKNavigation, observeSearch: Bool = true) {
        guard !blocked, !searchNavigationPending, let web, let document = displayedDocument,
              activeNavigation == ObjectIdentifier(converted), document.navigation !== converted,
              web.backForwardList.currentItem === document.item else { return }
        let url = document.item.url
        // A new address draft may already be in the field while the response arrives.
        if address.currentEditor() == nil, address.stringValue == requestedURL?.absoluteString {
            address.stringValue = url.absoluteString
        }
        requestedURL = url
        siteResponseStatus = document.status
        searchRequestContext = document.searchContext
        activeNavigation = ObjectIdentifier(document.navigation)
        downloadNavigation = nil
        status.stringValue = "\(mode.rawValue) · 正在显示原网页。"
        if observeSearch, web.url == url, isSearchWebsite(url) { observeSearchWebsite(url) }
    }
    private func isSearchWebsite(_ url: URL) -> Bool {
        // Bare v3 onion input becomes HTTP. Recognize only this exact Tor search
        // service for observation; request authorization and result gates are separate.
        if mode == .tor, url.scheme?.lowercased() == "http",
           url.user == nil, url.password == nil, url.port == nil || url.port == 80,
           url.host?.lowercased() == BrowserSearchProvider.duckOnionHost,
           URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedHost?.lowercased()
                == BrowserSearchProvider.duckOnionHost { return true }
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let host = url.host?.lowercased() else { return false }
        return host == "duckduckgo.com" || host.hasSuffix(".duckduckgo.com") ||
            (mode == .tor && host == BrowserSearchProvider.duckOnionHost)
    }
    private func isSearchResultEndpoint(_ url: URL) -> Bool {
        isSearchWebsite(url) && ["/", "/html", "/html/", "/lite", "/lite/"].contains(url.path)
    }
    private func hasSearchQuery(_ url: URL) -> Bool {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: {
            $0.name == "q" && !($0.value ?? "").isEmpty
        }) == true
    }
    private func updateSearchNavigationContext(_ action: WKNavigationAction) {
        guard action.targetFrame?.isMainFrame == true, let target = action.request.url else { return }
        // A second action has superseded a decision that WebKit has not yet
        // associated with a navigation. A late redirect cannot claim it.
        if searchNavigationPending { provisionalSearchNavigation = nil }
        let sourceIsSearch = action.sourceFrame.isMainFrame && action.sourceFrame.request.url.map(isSearchWebsite) == true
        let submittedSearch = sourceIsSearch && isSearchResultEndpoint(target) && action.request.httpMethod == "POST" &&
            (action.navigationType == .formSubmitted || action.navigationType == .formResubmitted)
        // Keep only a boolean from the trusted main-document navigation, never
        // the POST body or query text. Redirect/challenge continuation stays local.
        let continuation = searchRequestContext && sourceIsSearch && target.path != "/"
        searchRequestContext = isSearchWebsite(target) &&
            ((isSearchResultEndpoint(target) && hasSearchQuery(target)) || submittedSearch || continuation)
        searchNavigationPending = true
    }
    private func recordSearchAvailability(_ check: PrivacyRouteReadiness.Check) {
        (session as? PrivacyRouteSession)?.recordSearchAvailability(check)
    }
    private func invalidateSearchObservation() {
        checkResultsButton.isHidden = true
        searchGeneration = UUID(); searchObservationFinished = false
        searchObservation?.cancel(); searchObservation = nil
        if blocked {
            pageLoading.stop()
            loadingObservation?.invalidate(); loadingObservation = nil
            updateLoadingControl()
        }
    }
    @objc private func recheckSearchResults() {
        guard !checkResultsButton.isHidden, !blocked, !searchNavigationPending, searchObservationFinished,
              let url = web?.url, isSearchWebsite(url) else { return }
        // Manual verification can update the existing document without another navigation.
        observeSearchWebsite(url)
    }
    private func searchObservationIsCurrent(_ url: URL, generation: UUID, navigation: ObjectIdentifier?) -> Bool {
        !blocked && !searchNavigationPending && !searchObservationFinished && searchGeneration == generation &&
            activeNavigation == navigation && web?.url == url
    }
    private var searchResponseIssue: PrivacyRouteReadiness.Check? {
        guard let code = siteResponseStatus else {
            return .init(state: .notRun, reason: "No HTTP response status observed for this main document")
        }
        guard (200...299).contains(code), code != 204, code != 205 else {
            return .init(state: .failed, reason: "Search website returned HTTP \(code); results remain unverified")
        }
        return nil
    }
    private func observeSearchWebsite(_ url: URL) {
        invalidateSearchObservation()
        guard isSearchWebsite(url), !searchNavigationPending else { return }
        do { try authorizeProtection() }
        catch { block("搜索观测前保护状态已失效。"); return }
        let expected = searchGeneration, navigation = activeNavigation
        let resultContext = isSearchResultEndpoint(url) && (hasSearchQuery(url) || searchRequestContext)
        let responseIssue = searchResponseIssue
        // DuckDuckGo can serve its refusal document with HTTP 200. Preserve the
        // observed status separately from the error number in the document path.
        let refusal = siteResponseStatus.flatMap { code -> String? in
            guard let host = url.host?.lowercased(), ["duckduckgo.com", "html.duckduckgo.com", BrowserSearchProvider.duckOnionHost].contains(host),
                  url.path == "/static-pages/home-error/418.html",
                  code == 200 || (400...499).contains(code) else { return nil }
            return "DuckDuckGo 返回了拒绝访问页面（HTTP \(code)）。当前路线保持不变。"
        }
        let refusalCheck = refusal.map { PrivacyRouteReadiness.Check(state: .failed, reason: $0) }
        recordSearchAvailability(refusalCheck ?? responseIssue ?? (resultContext
            ? .init(state: .checking, reason: "Search page loaded; actual results are not yet verified")
            : .init(state: .notRun, reason: "Search home or unrelated page loaded; no trusted search submission was observed")))
        guard searchObservationIsCurrent(url, generation: expected, navigation: navigation) else { return }
        if let refusal { status.stringValue = refusal }
        searchObservation = Task { @MainActor [weak self] in
            for attempt in 0..<5 {
                if attempt > 0 { try? await Task.sleep(for: .seconds(1)) }
                guard !Task.isCancelled, let self,
                      self.searchObservationIsCurrent(url, generation: expected, navigation: navigation) else { return }
                self.inspectSearchDocument(url, generation: expected, navigation: navigation)
            }
            // Give the last callback one interval, then withdraw all pending completions.
            // A stalled/empty/unsupported page is a website observation, never LeakSafe.
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, let self else { return }
            let outcome = refusalCheck ?? responseIssue ?? (resultContext
                ? .init(state: .failed, reason: "Visible search-result links were not verified within the bounded page observation; route safety is unchanged")
                : .init(state: .notRun, reason: "No trusted search submission or manual verification was observed on this page"))
            var message = refusal
            if resultContext, message == nil {
                if responseIssue != nil {
                    message = self.siteResponseStatus.map { "网站返回 HTTP \($0)，当前搜索结果尚未验证。" }
                        ?? "未取得本页的 HTTP 状态，当前搜索结果尚未验证。"
                } else {
                    message = "未在限定时间内观察到可见搜索结果。不会自动重试、直连或更换搜索引擎。"
                }
            }
            self.completeSearchObservation(outcome, status: message, url: url, generation: expected, navigation: navigation)
        }
    }
    private func completeSearchObservation(_ check: PrivacyRouteReadiness.Check, status message: String?, url: URL, generation: UUID, navigation: ObjectIdentifier?) {
        guard searchObservationIsCurrent(url, generation: generation, navigation: navigation) else { return }
        do { try authorizeProtection() }
        catch { block("搜索观测完成前保护状态已失效。"); return }
        searchObservationFinished = true
        searchObservation?.cancel(); searchObservation = nil
        recordSearchAvailability(check)
        // Recording can synchronously revoke the session and remove the view.
        guard !blocked, searchGeneration == generation, activeNavigation == navigation, web?.url == url else { return }
        checkResultsButton.isHidden = !(check.state == .blocked ||
            (check.state == .failed && searchResponseIssue == nil && isSearchResultEndpoint(url)))
        if let message { status.stringValue = message }
    }
    /// Local, bounded result observation only. No content/URL leaves this window, and neither
    /// a result nor a CAPTCHA changes route, leak qualification or release admission.
    private func inspectSearchDocument(_ url: URL, generation: UUID, navigation: ObjectIdentifier?) {
        guard isSearchWebsite(url), searchObservationIsCurrent(url, generation: generation, navigation: navigation), let web else { return }
        do { try authorizeProtection() }
        catch { block("搜索观测前保护状态已失效。"); return }
        let script = """
        (() => {
          const challenge = [...document.querySelectorAll('form#challenge-form,form[action*="anomaly"],iframe[src*="captcha"]')].some(element => {
            // Manual verification may hide its widget while results update in the same DOM.
            // Keep zero-size/disabled widgets conservative; only explicit CSS hiding is ignored.
            if (getComputedStyle(element).visibility !== 'visible') return false;
            for (let parent = element; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              if (style.display === 'none' || style.opacity === '0') return false;
            }
            return true;
          });
          let results = 0;
          // Lite uses result-link; do not broaden matching on other documents.
          const liteDocument = ['/lite', '/lite/'].includes(document.location.pathname);
          const resultSelector = 'a.result__a[href],a[data-testid="result-title-a"][href]' +
            (liteDocument ? ',a.result-link[href]' : '');
          const documentURL = new URL(document.location.href);
          documentURL.hash = '';
          for (const link of document.querySelectorAll(resultSelector)) {
            const href = link.getAttribute('href').trim();
            if (!href || href.startsWith('#') || !['https:', 'http:'].includes(link.protocol)) continue;
            // An absolute self-link is not evidence of a clickable result destination.
            // Use the document URL, not baseURI, and ignore only fragment differences.
            try {
              const targetURL = new URL(link.href);
              targetURL.hash = '';
              if (targetURL.href === documentURL.href) continue;
            } catch { continue; }
            if (!link.innerText.trim() || getComputedStyle(link).visibility !== 'visible') continue;
            if (![...link.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) continue;
            let parent = link;
            while (parent && getComputedStyle(parent).opacity !== '0') parent = parent.parentElement;
            if (parent) continue;
            results += 1;
            if (results === 100) break;
          }
          return {challenge, results};
        })()
        """
        // Inspect the rendered main document using WebKit's client-world DOM APIs.
        // Site scripts can change their own JavaScript globals while a challenge is active.
        web.evaluateJavaScript(script, in: nil, in: .defaultClient) { [weak self, weak web] result in
            guard let self, let web, self.web === web,
                  self.searchObservationIsCurrent(url, generation: generation, navigation: navigation) else { return }
            do { try self.authorizeProtection() }
            catch { self.block("搜索回调返回时保护状态已失效。"); return }
            guard case .success(let value) = result, let data = value as? [String: Any], let challenge = data["challenge"] as? Bool,
                  let count = data["results"] as? NSNumber, CFGetTypeID(count) != CFBooleanGetTypeID(),
                  count.doubleValue == Double(count.intValue), (0...100).contains(count.intValue) else { return }
            if challenge {
                self.completeSearchObservation(.init(state: .blocked, reason: "Search website requires manual verification; this is not a route-safety failure"),
                    status: "请在网页中完成验证。如果页面没有跳转，可点“检查搜索结果”。", url: url, generation: generation, navigation: navigation)
            } else if count.intValue > 0, self.searchResponseIssue == nil, self.isSearchResultEndpoint(url),
                      self.hasSearchQuery(url) || self.searchRequestContext {
                self.completeSearchObservation(.init(state: .ready, reason: "Actual visible search-result links observed in this routed window"),
                    status: "当前隐私窗口已显示搜索结果。", url: url, generation: generation, navigation: navigation)
            }
        }
    }
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard !blocked, web === webView, session.endpoint != nil,
              challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
            completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        do {
            try authorizeProtection()
            guard !blocked, web === webView, session.endpoint != nil else { completionHandler(.cancelAuthenticationChallenge, nil); return }
            // System certificate evaluation only. Never select stored credentials or a client identity.
            completionHandler(.performDefaultHandling, nil)
        } catch { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !blocked, web === webView else { return }
        protection.close(); block("网页进程已停止。")
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard !blocked, session is PrivacyRouteSession, self.web === webView, action.targetFrame == nil,
              configuration.websiteDataStore === webView.configuration.websiteDataStore else { return nil }
        let request = action.request
        // A popup stays in this view. A form or upload must never be reissued as a GET.
        guard request.httpMethod == "GET", request.httpBody == nil, request.httpBodyStream == nil else {
            status.stringValue = "隐私窗口已阻止在新窗口中提交表单或重发请求。"
            return nil
        }
        do { try navigate(request, in: webView) }
        catch { status.stringValue = "当前路线已阻止新窗口导航。" }
        return nil
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        status.stringValue = "此隐私窗口未启用摄像头或麦克风。"; decisionHandler(.deny)
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { accept(download) }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { accept(download) }
    private func accept(_ download: WKDownload) {
        download.delegate = self
        guard !blocked else {
            if downloadRetirement.begin(download, file: nil) {
                onRetiredDownloadActivity?()
            }
            downloadRetirement.cancel(download)
            return
        }
        do {
            let id = ObjectIdentifier(download)
            tickets[id] = try protection.registerDownload(download)
            downloads[id] = download
        }
        catch {
            downloadRetirement.begin(download, file: nil)
            downloadRetirement.cancel(download)
            block("下载前保护状态已失效。")
        }
        #if YNX_PRIVACY_ACCEPTANCE
        let id = ObjectIdentifier(download)
        if tickets[id] != nil, acceptanceRecord != nil {
            acceptanceDownloads[id] = UUID()
            recordAcceptance("download-accepted", id: id, fields: ["committed": "false"])
            acceptanceProgress[id] = download.progress.observe(\.completedUnitCount, options: [.new]) { [weak self] progress, _ in
                Task { @MainActor [weak self] in
                    guard let self, !self.blocked, self.tickets[id] != nil else { return }
                    self.recordAcceptance("download-progress", id: id, fields: ["bytes": String(progress.completedUnitCount), "committed": "false"])
                }
            }
        }
        #endif
    }
    private func cancelSelectedDownload(_ id: ObjectIdentifier, file: RoutedDownloadFileLease) {
        guard !blocked, files[id] === file, let download = downloads[id] else { return }
        cancelDownload(download)
        if !blocked { status.stringValue = "已请求取消这项下载。" }
    }
    private func cancelDownload(_ download: WKDownload) {
        retireDownload(download, terminal: false)
    }
    private func retireDownload(_ download: WKDownload, terminal: Bool) {
        let id = ObjectIdentifier(download)
        guard downloads[id] === download else { return }
        downloads.removeValue(forKey: id)
        tickets.removeValue(forKey: id) // Fence commit before any reentrant callback.
        let file = files.removeValue(forKey: id)
        // Adopt cleanup before WebKit, the panel or evidence callbacks can reenter.
        downloadRetirement.begin(download, file: file)
        #if YNX_PRIVACY_ACCEPTANCE
        recordAcceptanceDownloadFailure(id)
        #endif
        file?.revoke()
        destinationTickets.removeValue(forKey: id)?.cancel()
        if let panel = panels.removeValue(forKey: id) {
            if let parent = panel.sheetParent { parent.endSheet(panel, returnCode: .cancel) }
            panel.orderOut(nil)
        }
        protection.forgetDownload(download)
        if terminal { downloadRetirement.didTerminate(download) }
        else { downloadRetirement.cancel(download) }
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        let id = ObjectIdentifier(download)
        let decision = destinationDecisions.begin(downloadID: id, completion: completionHandler)
        guard decision.isPending, !blocked, downloads[id] === download,
              let ticket = tickets[id], session.endpoint != nil, let window else {
            cancelDownload(download); decision.cancel(); return
        }
        // A saved ticket is not a live lease. Deadline/qualification loss may be
        // detected here before its invalidation callback reaches the page.
        // Admit the native sheet itself, not only the later staging destination.
        do { try authorizeProtection() }
        catch {
            cancelDownload(download); decision.cancel()
            block("下载选择保存位置前保护状态已失效。")
            return
        }
        guard decision.isPending, !blocked, downloads[id] === download,
              tickets[id] == ticket, session.endpoint != nil else {
            cancelDownload(download); decision.cancel(); return
        }
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            cancelDownload(download); decision.cancel()
            if !blocked { status.stringValue = "下载已取消：网站返回 HTTP \(http.statusCode)。未保存错误页面，不会自动重试。" }
            return
        }
        destinationTickets[id] = decision
        let panel = NSSavePanel()
        // A pending new download has no unsaved user document. Permit normal Quit;
        // the existing owner revokes its destination and cancels the sheet first.
        panel.preventsApplicationTerminationWhenModal = false
        panel.nameFieldStringValue = BrowserDownloadFile.safeFilename(suggestedFilename); panels[id] = panel
        panel.beginSheetModal(for: window) { [weak self, decision] result in
            guard let self, decision.isPending else { decision.cancel(); return }
            self.panels.removeValue(forKey: id)
            guard !self.blocked, self.tickets[id] == ticket, result == .OK, let destination = panel.url else { self.cancelDownload(download); decision.cancel(); return }
            let file: RoutedDownloadFileLease
            do {
                try self.authorizeProtection()
                file = try RoutedDownloadFileLease(destination: destination)
            }
            catch { self.cancelDownload(download); decision.cancel(); return }
            self.files[id] = file
            DispatchQueue.main.async { [weak self, decision] in
                guard let self, decision.isPending, !self.blocked, self.tickets[id] == ticket,
                      (try? self.authorizeProtection()) != nil else {
                    self?.cancelDownload(download); file.revoke(); decision.cancel(); return
                }
                #if YNX_PRIVACY_ACCEPTANCE
                self.recordAcceptance("download-destination", id: id, fields: ["generation": String(ticket), "committed": "false"])
                #endif
                self.destinationTickets.removeValue(forKey: id)
                decision.resolve(file.staging)
            }
        }
    }
    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, decisionHandler: @escaping @MainActor (WKDownload.RedirectPolicy) -> Void) {
        let id = ObjectIdentifier(download)
        do {
            // A 307/308 can carry the original upload or form to another host.
            // Only follow a body-free read on the original, live transfer.
            guard !blocked, downloads[id] === download, let ticket = tickets[id],
                  let endpoint = session.endpoint, let url = request.url,
                  request.httpMethod == "GET" || request.httpMethod == "HEAD",
                  request.httpBody == nil, request.httpBodyStream == nil,
                  PrivacyRouteWebTarget.allowsDownloadRedirect(from: response.url, to: url, mode: mode) else {
                throw PrivacyRouteError.unsafeTarget
            }
            try authorize(request)
            // Authorization can synchronously retire the page or revoke its lease.
            guard !blocked, downloads[id] === download, tickets[id] == ticket,
                  session.endpoint == endpoint else { throw PrivacyRouteError.unsafeTarget }
            #if YNX_PRIVACY_ACCEPTANCE
            recordAcceptance("download-redirect", id: id, fields: ["policy": "allow", "scheme": url.scheme?.lowercased() ?? "other", "crossOrigin": String(url.host != response.url?.host)])
            guard !blocked, downloads[id] === download, tickets[id] == ticket,
                  session.endpoint == endpoint else { throw PrivacyRouteError.unsafeTarget }
            #endif
            decisionHandler(.allow)
        } catch {
            #if YNX_PRIVACY_ACCEPTANCE
            recordAcceptance("download-redirect", id: id, fields: ["policy": "cancel", "scheme": request.url?.scheme?.lowercased() == "http" ? "http" : "other"])
            #endif
            if !blocked { status.stringValue = "已阻止下载重定向。不会直连或降低 TLS 保护。" }
            decisionHandler(.cancel)
        }
    }
    func download(_ download: WKDownload, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let id = ObjectIdentifier(download)
        guard !blocked, downloads[id] === download, let ticket = tickets[id], session.endpoint != nil,
              challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
            completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        do {
            try authorizeProtection()
            guard !blocked, downloads[id] === download, tickets[id] == ticket, session.endpoint != nil else {
                completionHandler(.cancelAuthenticationChallenge, nil); return
            }
            completionHandler(.performDefaultHandling, nil)
        } catch { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    func downloadDidFinish(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        downloadRetirement.didTerminate(download) // A late completion cannot publish after withdrawal.
        #if YNX_PRIVACY_ACCEPTANCE
        defer { acceptanceProgress.removeValue(forKey: id); acceptanceDownloads.removeValue(forKey: id) }
        #endif
        guard !blocked, downloads[id] === download,
              let ticket = tickets.removeValue(forKey: id), let file = files.removeValue(forKey: id) else {
            retireDownload(download, terminal: true); return
        }
        downloads.removeValue(forKey: id)
        do {
            #if YNX_PRIVACY_ACCEPTANCE
            var hash: String?
            if acceptanceRecord != nil, let size = try FileManager.default.attributesOfItem(atPath: file.staging.path)[.size] as? NSNumber, size.int64Value <= 8_388_608 {
                hash = SHA256.hash(data: try Data(contentsOf: file.staging)).map { String(format: "%02x", $0) }.joined()
            }
            #endif
            try file.commit(authorize: {
                try authorizeProtection()
            }, beforePublish: {
                try protection.finishDownload(download, generation: ticket)
                try authorizeProtection()
            })
            #if YNX_PRIVACY_ACCEPTANCE
            recordAcceptance("download-committed", id: id, fields: ["generation": String(ticket), "committed": "true", "sha256": hash ?? "not-observed"])
            #endif
            status.stringValue = "下载已保存。文件保留在所选文件夹；不写入 YNX 下载历史。"
        }
        catch {
            file.revoke(); protection.forgetDownload(download)
            downloadRetirement.begin(download, file: file)
            downloadRetirement.didTerminate(download)
            #if YNX_PRIVACY_ACCEPTANCE
            recordAcceptanceDownloadFailure(id)
            #endif
            status.stringValue = file.cleanupFailure == nil
                ? "下载未记为完成；已撤销临时文件，不会自动重试或直连。"
                : "下载未记为完成；未能移除应用的临时文件。"
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let id = ObjectIdentifier(download)
        let file = files[id]
        downloadRetirement.didTerminate(download)
        retireDownload(download, terminal: true)
        if !blocked {
            status.stringValue = file?.cleanupFailure == nil
                ? "下载已取消或中断，未记为完成；不会自动重试或直连。"
                : "下载已取消或中断；未能移除应用的临时文件。"
        }
    }
}

/// Keeps each exact download until WebKit reports a terminal event and its staging path is removed.
@MainActor final class RoutedDownloadRetirement {
    private final class ObservedDownload {
        weak var download: WKDownload?
        init(_ download: WKDownload) { self.download = download }
    }
    private struct Entry {
        let download: WKDownload
        let file: RoutedDownloadFileLease?
        var cancellationRequested = false
        var terminal = false
    }
    private var pending: [ObjectIdentifier: Entry] = [:]
    private var observed: [ObjectIdentifier: ObservedDownload] = [:]
    var pendingCount: Int { pending.count }

    @discardableResult func begin(_ download: WKDownload, file: RoutedDownloadFileLease?) -> Bool {
        let id = ObjectIdentifier(download)
        guard observed[id]?.download !== download else { return false }
        observed = observed.filter { $0.value.download != nil }
        observed[id] = ObservedDownload(download)
        pending[id] = Entry(download: download, file: file)
        return true
    }
    func cancel(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        guard let entry = pending[id], !entry.cancellationRequested, !entry.terminal else { return }
        pending[id]?.cancellationRequested = true
        let complete: @MainActor @Sendable () -> Void = { [self, download] in didCancel(download) }
        if let file = entry.file {
            file.cancelTransport { cleaned in download.cancel { _ in cleaned(); complete() } }
        } else { download.cancel { _ in complete() } }
    }
    func didTerminate(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        guard let entry = pending[id], entry.download === download, !entry.cancellationRequested else { return }
        pending[id]?.terminal = true
        removeTerminalEntry(id)
    }
    private func didCancel(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        guard pending[id]?.download === download else { return }
        pending[id]?.terminal = true
        removeTerminalEntry(id)
    }
    private func removeTerminalEntry(_ id: ObjectIdentifier) {
        guard let entry = pending[id], entry.terminal else { return }
        entry.file?.revoke() // Re-check the exact staging path after the terminal notification.
        if entry.file?.cleanupFailure == nil { pending.removeValue(forKey: id) }
    }
    func awaitClosure(timeout: Duration = .seconds(2)) async -> Bool {
        let deadline = ContinuousClock.now.advanced(by: timeout)
        for id in Array(pending.keys) { removeTerminalEntry(id) }
        while !pending.isEmpty, ContinuousClock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(20)) }
            catch { return false }
        }
        return pending.isEmpty
    }
}

/// Exact local file lifetime only. This object grants no route, Source or release authority.
/// Retain it through WKDownload.cancel's callback so a late writer cannot leave an orphan.
@MainActor final class RoutedDownloadFileLease {
    enum State { case pending, revoked, committed }
    let staging: URL
    let destination: URL
    private(set) var state: State = .pending
    private(set) var cleanupFailure: NSError?
    private var cancellationRequested = false

    init(destination: URL) throws {
        self.destination = destination
        staging = try BrowserDownloadFile.makeOrdinaryStagingURL()
    }
    func revoke() {
        guard state != .committed else { return }
        state = .revoked // Fence before I/O or arbitrary completion code.
        cleanOwnPartial()
    }
    func cancelTransport(_ cancel: (@escaping @MainActor () -> Void) -> Void) {
        guard state != .committed else { return }
        revoke()
        guard !cancellationRequested else { return }
        cancellationRequested = true
        cancel { [self] in cleanOwnPartial() } // Independent of the retired window's lifetime.
    }
    func commit(authorize: () throws -> Void, beforePublish: () throws -> Void = {}) throws {
        guard state == .pending else { throw CocoaError(.userCancelled) }
        do {
            try authorize()
            guard state == .pending else { throw CocoaError(.userCancelled) }
            try BrowserDownloadFile.commitOrdinary(staging: staging, destination: destination) {
                try beforePublish()
                guard state == .pending else { throw CocoaError(.userCancelled) }
            }
            state = .committed
        } catch { revoke(); throw error }
    }
    private func cleanOwnPartial() {
        guard state == .revoked else { return }
        do { try FileManager.default.removeItem(at: staging.deletingLastPathComponent()); cleanupFailure = nil }
        catch {
            let value = error as NSError
            if value.domain == NSCocoaErrorDomain,
               [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(value.code) { cleanupFailure = nil }
            else { cleanupFailure = value }
        }
    }
}
