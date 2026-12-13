import AppKit
import YNXBrowserCore

/// Normal routed windows share this process-lifetime ledger. An issued number is burned
/// even when startup fails; it is never returned when a page or backend retires.
/// This is not an OS reservation: the original backend/listener ownership checks still
/// have to reject a port already in use. It performs no socket or availability probe.
@MainActor private enum RoutedGenerationSOCKSPorts {
    static let process = Ledger()

    enum Failure: Error { case exhausted }
    final class Ledger {
        private var next: UInt32
        private let first: UInt32
        private let last: UInt32
        private var remaining: UInt32
        init(range: ClosedRange<UInt16> = 49152...65535, start: UInt16? = nil) {
            precondition(range.lowerBound >= 1024)
            let initial = start ?? UInt16.random(in: range)
            precondition(range.contains(initial))
            next = UInt32(initial); first = UInt32(range.lowerBound); last = UInt32(range.upperBound)
            remaining = last - first + 1
        }
        func take() throws -> UInt16 {
            guard remaining > 0 else { throw Failure.exhausted }
            let issued = UInt16(next)
            remaining -= 1
            next = next == last ? first : next + 1
            return issued
        }
    }
}

/// A separate window with no WebKit instance until a route AND platform isolation are admitted.
/// No address, restore state, Wallet session, native download or AI context enters the ordinary controller.
@MainActor final class PrivacyRouteWindowController: NSWindowController, NSWindowDelegate {
    let mode: PrivacyRouteMode
    private var session: PrivacyRouteSession?
    private let statusLabel = NSTextField(labelWithString: "")
    private var protection: BrowserRouteProtection?
    private var page: RoutedBrowserPage?
    private var tabs: [RoutedBrowserPage] = []
    private let connectedView = NSStackView()
    private let tabBar = NSStackView()
    private let pageHost = NSView()
    private var closing = false
    private var startupRefused = false
    private var startupTask: Task<Void, Never>?
    private var shutdownTask: Task<Bool, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var lateRetirementTask: Task<Void, Never>?
    private var retiredPages: [ObjectIdentifier: RoutedBrowserPage] = [:]
    private var retirementRevision: UInt64 = 0
    private var attemptID = UUID()
    private let reasonLabel = NSTextField(wrappingLabelWithString: "")
    private let reconnectButton = NSButton(title: "重新连接", target: nil, action: nil)
    private let blockedView = NSView()
    private let disclosure = NSButton(title: "查看连接详情", target: nil, action: nil)
    private let diagnostics = NSTextView()
    private let detailPanel = NSScrollView()

    @objc private func toggleConnectionDetails() {
        detailPanel.isHidden.toggle()
        disclosure.title = detailPanel.isHidden ? "查看连接详情" : "收起连接详情"
        if !detailPanel.isHidden { diagnostics.scrollToBeginningOfDocument(nil) }
    }

    private func setDiagnostics(_ text: String) {
        diagnostics.string = text
        diagnostics.setFont(.monospacedSystemFont(ofSize: 12, weight: .regular), range: NSRange(location: 0, length: diagnostics.textStorage?.length ?? 0))
        diagnostics.textColor = .secondaryLabelColor
        disclosure.isHidden = text.isEmpty
        if text.isEmpty {
            disclosure.title = "查看连接详情"
            detailPanel.isHidden = true
        }
    }
    private var cleanup: @MainActor () async -> Bool = { true }
    private var backendFailureDetail: @MainActor () -> String? = { nil }
    private var refreshReadiness: @MainActor () -> Void = {}
    init(mode: PrivacyRouteMode) {
        self.mode = mode
        let window = NSWindow(contentRect: NSRect(x: 180, y: 180, width: 720, height: 520), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "\(mode.rawValue) · 已阻断"
        window.appearance = NSAppearance(named: .aqua)
        window.isRestorable = false; window.isReleasedWhenClosed = false
        super.init(window: window)
        window.delegate = self
        reconnectButton.target = self; reconnectButton.action = #selector(requestReconnect)
        statusLabel.font = .systemFont(ofSize: 22, weight: .semibold)
        reasonLabel.font = .systemFont(ofSize: 14)
        reasonLabel.preferredMaxLayoutWidth = 634
        disclosure.target = self; disclosure.action = #selector(toggleConnectionDetails)
        disclosure.isBordered = false
        disclosure.contentTintColor = NSColor(srgbRed: 0, green: 47.0/255.0, blue: 167.0/255.0, alpha: 1)
        let actions = NSStackView(views: [reconnectButton, disclosure])
        actions.orientation = .horizontal; actions.spacing = 16
        detailPanel.hasVerticalScroller = true
        detailPanel.borderType = .bezelBorder
        diagnostics.isEditable = false
        diagnostics.isSelectable = true
        diagnostics.textContainerInset = NSSize(width: 8, height: 8)
        diagnostics.isVerticallyResizable = true
        diagnostics.autoresizingMask = [.width]
        diagnostics.textContainer?.widthTracksTextView = true
        detailPanel.documentView = diagnostics
        detailPanel.isHidden = true
        let stack = NSStackView(views: [statusLabel, reasonLabel, actions, detailPanel])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 18
        stack.detachesHiddenViews = true
        let detailHeight = detailPanel.heightAnchor.constraint(equalToConstant: 245)
        detailHeight.priority = .defaultHigh
        detailHeight.isActive = true
        let detailWidth = detailPanel.widthAnchor.constraint(equalTo: stack.widthAnchor)
        detailWidth.priority = .defaultHigh
        detailWidth.isActive = true
        stack.translatesAutoresizingMaskIntoConstraints = false
        blockedView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: blockedView.leadingAnchor, constant: 28),
            stack.trailingAnchor.constraint(equalTo: blockedView.trailingAnchor, constant: -28),
            stack.topAnchor.constraint(equalTo: blockedView.topAnchor, constant: 28)
        ])
        beginAttempt()
    }

    private func isCurrentAttempt(_ expected: UUID) -> Bool {
        !closing && attemptID == expected
    }

    var canFocusAddress: Bool { !closing && page?.canFocusAddress == true }

    func focusAddress() {
        guard !closing else { return }
        page?.focusAddress()
    }

    /// Commands belong only to this window's current protected page. Retirement
    /// keeps old pages alive for cleanup, never as navigation command targets.
    private var commandPage: RoutedBrowserPage? {
        guard !closing, reconnectTask == nil, lateRetirementTask == nil,
              let page, let window, NSApp.keyWindow === window,
              !page.view.isHiddenOrHasHiddenAncestor,
              (window.contentView === page.view ||
                (window.contentView === connectedView && pageHost.subviews.contains(where: { $0 === page.view }))),
              tabs.isEmpty || tabs.contains(where: { $0 === page }) else { return nil }
        return page
    }
    var canGoBack: Bool { commandPage?.canGoBack == true }
    var canGoForward: Bool { commandPage?.canGoForward == true }
    var canReloadPage: Bool { commandPage?.canReloadPage == true }
    var canStopPage: Bool { commandPage?.canStopPage == true }
    var canShowDownloads: Bool { commandPage?.canShowDownloads == true }
    func goBack() { commandPage?.goBackFromMenu() }
    func goForward() { commandPage?.goForwardFromMenu() }
    func reloadPage() { commandPage?.reloadFromMenu() }
    func stopPage() { commandPage?.stopFromMenu() }
    func showDownloads() { commandPage?.showDownloadsFromMenu() }

    var canNewTab: Bool { commandPage?.canCreateSiblingTab == true }
    // Retiring a local tab never needs a new network qualification. Keep the
    // exact active-window/container ownership checks, even after its route failed.
    var canCloseTab: Bool { commandPage != nil && !tabs.isEmpty }
    var canSwitchTab: Bool { canNewTab && tabs.count > 1 }
    func newTab() {
        guard canNewTab, let session, let protection, let window else { return }
        do {
            try appendConnectedTab(session: session, protection: protection, window: window)
            page?.focusAddress() // A new tab starts empty; no URL or query is replayed.
        } catch { protection.close(); retireCurrentPages("新标签页的保护绑定已失效。") }
    }
    func closeTab() {
        guard canCloseTab, let page else { return }
        closeTab(page)
    }
    private func closeTab(_ original: RoutedBrowserPage) {
        guard canCloseTab, let index = tabs.firstIndex(where: { $0 === original }) else { return }
        let expected = attemptID
        // Establish custody before block/cancel can synchronously deliver a download.
        retainRetiredPage(original)
        original.retireForTabClose()
        guard isCurrentAttempt(expected), tabs.contains(where: { $0 === original }) else { return }
        tabs.removeAll { $0 === original }
        if tabs.isEmpty {
            page = nil
            retireEmptyTabRoute()
        } else if page === original {
            selectConnectedTab(tabs[min(index, tabs.count - 1)])
        } else { rebuildTabBar() }
    }
    private func retireEmptyTabRoute() {
        attemptID = UUID(); startupTask?.cancel(); protection?.close()
        let originalSession = session, originalStartup = startupTask, originalCleanup = cleanup
        showBlockedView(); setStatus("正在关闭旧路线")
        reconnectButton.isEnabled = false
        guard lateRetirementTask == nil else { return }
        lateRetirementTask = Task { @MainActor [self] in
            await originalSession?.stop()
            await originalStartup?.value
            let backendClosed = await originalCleanup()
            let downloadsClosed = await awaitRetiredDownloads()
            lateRetirementTask = nil
            guard !closing else { return }
            setStatus("已关闭全部标签页")
            reasonLabel.stringValue = backendClosed && downloadsClosed
                ? "旧路线和全部下载已退出。可重新连接；不会恢复网址或重发请求。"
                : "旧路线或下载退出尚未确认。重新连接前必须完成清理。"
            reconnectButton.isEnabled = reconnectTask == nil
        }
    }
    func nextTab() { moveTab(by: 1) }
    func previousTab() { moveTab(by: -1) }
    private func moveTab(by offset: Int) {
        guard canSwitchTab, let page, let index = tabs.firstIndex(where: { $0 === page }) else { return }
        selectConnectedTab(tabs[(index + offset + tabs.count) % tabs.count])
    }
    @objc private func chooseTab(_ sender: NSButton) {
        guard canNewTab, let original = tabs.first(where: { $0.tabID.uuidString == sender.identifier?.rawValue }) else { return }
        selectConnectedTab(original)
    }
    @objc private func closeTabButton(_ sender: NSButton) {
        guard let original = tabs.first(where: { $0.tabID.uuidString == sender.identifier?.rawValue }) else { return }
        closeTab(original)
    }
    @objc private func newTabButton() { newTab() }
    private func prepareTabContainer() {
        guard connectedView.arrangedSubviews.isEmpty else { return }
        connectedView.orientation = .vertical; connectedView.spacing = 0
        tabBar.orientation = .horizontal; tabBar.spacing = 6
        tabBar.edgeInsets = NSEdgeInsets(top: 5, left: 8, bottom: 5, right: 8)
        let scroll = NSScrollView()
        scroll.hasHorizontalScroller = true; scroll.drawsBackground = false
        scroll.documentView = tabBar
        tabBar.translatesAutoresizingMaskIntoConstraints = false
        tabBar.heightAnchor.constraint(equalTo: scroll.contentView.heightAnchor).isActive = true
        tabBar.widthAnchor.constraint(greaterThanOrEqualTo: scroll.contentView.widthAnchor).isActive = true
        connectedView.addArrangedSubview(scroll); connectedView.addArrangedSubview(pageHost)
        for item in [scroll, pageHost] {
            item.translatesAutoresizingMaskIntoConstraints = false
            item.widthAnchor.constraint(equalTo: connectedView.widthAnchor).isActive = true
        }
        scroll.heightAnchor.constraint(equalToConstant: 42).isActive = true
        pageHost.heightAnchor.constraint(greaterThanOrEqualToConstant: 400).isActive = true
    }
    private func rebuildTabBar() {
        let mayCreate = canNewTab
        let mayClose = canCloseTab
        for item in tabBar.arrangedSubviews { tabBar.removeArrangedSubview(item); item.removeFromSuperview() }
        for tab in tabs {
            let select = NSButton(title: tab.tabTitle, target: self, action: #selector(chooseTab(_:)))
            select.identifier = NSUserInterfaceItemIdentifier(tab.tabID.uuidString)
            select.state = tab === page ? .on : .off
            select.setButtonType(.toggle)
            select.setAccessibilityLabel("选择标签页 · \(tab.tabTitle)")
            select.isEnabled = mayCreate
            let close = NSButton(title: "×", target: self, action: #selector(closeTabButton(_:)))
            close.identifier = select.identifier; close.setAccessibilityLabel("关闭标签页 · \(tab.tabTitle)")
            close.isEnabled = mayClose
            let pair = NSStackView(views: [select, close]); pair.spacing = 2
            tabBar.addArrangedSubview(pair)
        }
        let add = NSButton(title: "+", target: self, action: #selector(newTabButton))
        add.setAccessibilityLabel("新建标签页"); add.isEnabled = mayCreate
        tabBar.addArrangedSubview(add)
    }
    private func selectConnectedTab(_ selected: RoutedBrowserPage) {
        guard !closing, tabs.contains(where: { $0 === selected }) else { return }
        page = selected
        for old in pageHost.subviews { old.removeFromSuperview() }
        let view = selected.view
        view.translatesAutoresizingMaskIntoConstraints = false; pageHost.addSubview(view)
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: pageHost.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: pageHost.trailingAnchor), view.topAnchor.constraint(equalTo: pageHost.topAnchor),
            view.bottomAnchor.constraint(equalTo: pageHost.bottomAnchor)])
        window?.contentView = connectedView
        window?.title = "\(mode.rawValue) · \(selected.tabTitle)"
        rebuildTabBar()
    }
    private func appendConnectedTab(session: PrivacyRouteSession, protection: BrowserRouteProtection, window: NSWindow) throws {
        try protection.authorizeNewRequest()
        guard !closing, self.session === session, self.protection === protection else { throw PrivacyRouteError.stale }
        let expected = attemptID
        let next = try RoutedBrowserPage(mode: mode, window: window, session: session, protection: protection)
        do {
            try protection.authorizeNewRequest()
            try session.confirmBrowserRouteBinding()
            guard isCurrentAttempt(expected), self.session === session, self.protection === protection else { throw PrivacyRouteError.stale }
        } catch { next.retireForTabClose(); throw error }
        next.isSelectedTab = { [weak self, weak next] in
            guard let self, let next, self.isCurrentAttempt(expected), self.page === next,
                  self.tabs.contains(where: { $0 === next }), self.window?.contentView === self.connectedView else { return false }
            return self.pageHost.subviews.contains(where: { $0 === next.view })
        }
        next.onTitleChanged = { [weak self, weak next] in
            guard let self, let next, self.isCurrentAttempt(expected), self.tabs.contains(where: { $0 === next }) else { return }
            self.rebuildTabBar()
        }
        next.onReconnectRequested = { [weak self] in
            guard let self, self.isCurrentAttempt(expected) else { return }
            self.requestReconnect()
        }
        tabs.append(next); selectConnectedTab(next)
    }
    private func retireCurrentPages(_ reason: String) {
        let originals = tabs.isEmpty ? page.map { [$0] } ?? [] : tabs
        for original in originals { retainRetiredPage(original) }
        for original in originals { original.block(reason) }
        rebuildTabBar()
    }
    func windowDidBecomeKey(_ notification: Notification) { rebuildTabBar() }

    private func showBlockedView() {
        window?.contentView = blockedView
    }

    private func beginAttempt() {
        guard !closing else { return }
        attemptID = UUID()
        let expected = attemptID
        startupRefused = false
        reconnectButton.isEnabled = false
        showBlockedView()
        setDiagnostics("")
        reasonLabel.stringValue = "检查系统保护和当前线路，确认后才会加载网页。"
        setStatus("正在检查连接")
        startupTask = Task { @MainActor [weak self] in
            guard let self, self.isCurrentAttempt(expected), !Task.isCancelled else { return }
            await self.startProtectedAttempt(expected)
        }
    }

    private func startProtectedAttempt(_ expected: UUID) async {
        var protectionDetail = ""
        do {
            let lost: @MainActor (ProtectionLeaseFailure) -> Void = { [weak self] failure in
                guard let self, self.isCurrentAttempt(expected) else { return }
                self.setStatus("已阻断")
                self.retireCurrentPages("保护连接已失效。")
                let originalSession = self.session
                Task {
                    await originalSession?.block("Protection lease lost: \(failure.rawValue)")
                    guard self.isCurrentAttempt(expected) else { return }
                    self.reconnectButton.isEnabled = self.reconnectTask == nil
                    self.refreshReadiness()
                }
            }
            let owner = try await BrowserRouteProtection.acquire(mode: mode, onLeaseLost: lost)
            guard isCurrentAttempt(expected), !Task.isCancelled else { owner.close(); return }
            protection = owner
        } catch let denial as RouteApprovalRejection {
            guard isCurrentAttempt(expected), !Task.isCancelled else { return }
            recordRefusal(.revoked)
            switch denial {
            case .capture:
                protectionDetail = "\n\n无法从系统过滤扩展确认当前应用版本。请检查过滤组件是否已获授权且正在运行。"
            case .evidence:
                protectionDetail = "\n\n未取得适用于本机、本版本和这条线路的有效防泄漏验收记录。"
            case .protection:
                protectionDetail = "\n\n批准服务无法确认过滤扩展仍在保护当前会话。请检查系统过滤设置。"
            case .signer:
                protectionDetail = "\n\n本机批准服务未能签发本次连接许可。请联系发行方检查服务的签名密钥配置。"
            case .unavailable:
                protectionDetail = "\n\n未及时收到本机批准服务的有效回复。请检查服务是否已安装且运行正常。"
            }
        } catch ProtectionLeaseFailure.signingNotConfigured {
            guard isCurrentAttempt(expected), !Task.isCancelled else { return }
            recordRefusal(.signingNotConfigured)
            protectionDetail = "\n\n系统过滤组件尚未配置开发者签名，保护控制通道未启动。"
        } catch let failure as RoutedQualificationFailure {
            guard isCurrentAttempt(expected), !Task.isCancelled else { return }
            recordRefusal(failure)
            switch failure {
            case .signingNotConfigured:
                protectionDetail = "\n\n尚未配置经核准的 Apple 开发者团队签名，保护控制通道未启动。"
            case .qualificationIssuerNotSupplied:
                protectionDetail = "\n\n当前安装包未绑定本团队审核过的批准服务，无法申请连接许可。"
            default:
                protectionDetail = "\n\n安装版安全资格已拒绝或失效：\(failure.rawValue)。保护控制通道未启动。"
            }
        } catch {
            guard isCurrentAttempt(expected), !Task.isCancelled else { return }
            recordRefusal(.invalidSignature)
            protectionDetail = "\n\n保护组件身份校验未通过，保护控制通道未启动。"
        }
        if protection == nil {
            let missing = RouteApprovalInventory.missingPackageInputs
            if !missing.isEmpty {
                protectionDetail += "\n\n安装包缺少" + missing.joined(separator: "、")
                    + "。需要发行方提供匹配的版本。尚未发出网页请求。"
            } else {
                protectionDetail += "\n\n可在主窗口的 Settings 查看 Route Filter Setup。"
            }
        }
        if let protection {
            do {
                // Qualification (including NO TEAM) precedes even local port allocation.
                // One ledger spans both modes, all windows, failed attempts and reconnects.
                let entryPort = try RoutedGenerationSOCKSPorts.process.take()
                if mode == .tor {
                    let provider = TorProtectedRouteProvider(protection: protection,
                        helperSHA256: Bundle.main.object(forInfoDictionaryKey: "YNXBackendStartGateSHA256") as? String ?? "",
                        explicitUserAction: UUID(), entryPort: entryPort)
                    session = try protection.makeSession(provider: provider)
                    cleanup = { await provider.awaitCleanupConfirmation() }
                    backendFailureDetail = { provider.firstFailure.map { Self.failureMessage($0.rawValue, mode: .tor) } }
                } else {
                    let provider = try NymModeRouteFactory.make(protection: protection, explicitUserAction: UUID(), port: entryPort)
                    session = try protection.makeSession(provider: provider)
                    cleanup = { await provider.awaitCleanupConfirmation() }
                    backendFailureDetail = { provider.firstFailure.map { Self.failureMessage($0.rawValue, mode: .nym) } }
                }
            } catch RoutedGenerationSOCKSPorts.Failure.exhausted {
                startupRefused = true; protection.close()
                protectionDetail = "\n\n此进程可用的新路线端口已耗尽，当前连接保持阻断。请关闭浏览器后重新启动；不会复用旧页面端口。"
            } catch {
                startupRefused = true; protection.close()
                recordRefusal((error as? RoutedQualificationFailure) ?? .closed)
                protectionDetail = "\n\n专属身份、受保护 DNS 或已核启动资料尚未就绪，未启动客户端。"
            }
        }
        setStatus("已阻断")
        let reason = reasonLabel
        let detail = protectionDetail.trimmingCharacters(in: .whitespacesAndNewlines)
        let missing = RouteApprovalInventory.missingPackageInputs
        let incompletePackage = protection == nil && !missing.isEmpty
        refreshReadiness = { [weak self, weak reason] in
            guard let self, let reason, self.isCurrentAttempt(expected) else { return }
            let outcome = self.backendFailureDetail()
            let summary: String
            if let outcome {
                summary = outcome
            } else if let failure = self.session?.qualificationFailure {
                summary = Self.qualificationMessage(failure)
            } else if incompletePackage {
                summary = "此版本尚未配齐网络保护组件。请安装带有完整保护组件的签名版本，再打开此窗口。"
            } else if !detail.isEmpty {
                summary = detail
            } else {
                summary = "保护连接不可用。请检查网络和系统过滤设置，然后重新连接。"
            }
            reason.stringValue = summary + "\n\n隐私请求不会转到普通窗口。"
            self.setDiagnostics([outcome ?? "", detail, self.readinessDescription(),
                "搜索网站的验证码、地区限制或出口拒绝不作为路由安全判定。"]
                .filter { !$0.isEmpty }.joined(separator: "\n\n"))
        }
        refreshReadiness()
        guard isCurrentAttempt(expected), !Task.isCancelled else { return }
        guard let session, !startupRefused else { reconnectButton.isEnabled = true; return }
        await session.start {
            setStatus("连接中")
            reason.stringValue = self.mode == .tor ? "正在等待 Tor 网桥和出口就绪。" : "正在检查目录、网关和 Mixnet 出口。"
        }
        guard isCurrentAttempt(expected), !Task.isCancelled else { return }
        let status = await session.status()
        guard isCurrentAttempt(expected), !Task.isCancelled else { return }
        switch status {
        case .connected:
            do { try showConnectedPage(session: session); return }
            catch {
                protection?.close()
                await session.block("Protected page creation was refused")
                guard isCurrentAttempt(expected), !Task.isCancelled else { return }
            }
        case .blocked, .connecting: break
        }
        setStatus("已阻断")
        refreshReadiness()
        reconnectButton.isEnabled = true
    }

    @objc private func requestReconnect() {
        guard !closing, reconnectTask == nil, lateRetirementTask == nil else { return }
        // Fence the old callback epoch and all page effects before the first await.
        attemptID = UUID()
        startupTask?.cancel()
        let originalStartup = startupTask, originalSession = session
        let originalCleanup = cleanup
        retireCurrentPages("正在关闭旧路线，随后重新检查资格。")
        protection?.close()
        reconnectButton.isEnabled = false
        showBlockedView()
        setStatus("正在关闭旧路线")
        let expected = attemptID
        reconnectTask = Task { @MainActor [self] in
            await originalSession?.stop()
            await originalStartup?.value
            let backendClosed = await originalCleanup()
            let downloadsClosed = await awaitRetiredDownloads()
            // A late delivery can install a cleanup task during either await.
            // That task never joins this reconnect worker.
            await lateRetirementTask?.value
            reconnectTask = nil
            guard isCurrentAttempt(expected) else {
                if !closing, lateRetirementTask == nil { reconnectButton.isEnabled = true }
                return
            }
            guard backendClosed && downloadsClosed else {
                reasonLabel.stringValue = "旧路线或下载退出尚未确认。可再次检查清理；确认前无法建立新路线。"
                setStatus("已阻断")
                reconnectButton.isEnabled = true
                return
            }
            // Only a completed retirement permits a fresh protection owner, user
            // action, provider, session and WebKit binding. Never revive the old owner.
            page = nil; tabs.removeAll(); session = nil; protection = nil; startupTask = nil
            cleanup = { true }; backendFailureDetail = { nil }
            // The new attempt owns the retry button while its route is connecting.
            beginAttempt()
        }
    }
    private func retainRetiredPage(_ original: RoutedBrowserPage) {
        let id = ObjectIdentifier(original)
        guard retiredPages[id] == nil else { return }
        retiredPages[id] = original
        original.onRetiredDownloadActivity = { [weak self, weak original] in
            guard let self, let original else { return }
            self.retiredDownloadActivity(original)
        }
    }

    private func retiredDownloadActivity(_ original: RoutedBrowserPage) {
        guard retiredPages[ObjectIdentifier(original)] === original else { return }
        retirementRevision &+= 1
        // The page already owns the exact late download. Fence the current
        // attempt synchronously before the old page requests cancellation.
        attemptID = UUID(); startupTask?.cancel()
        let originalSession = session, originalStartup = startupTask, originalCleanup = cleanup
        retireCurrentPages("旧页面仍有下载退出待确认。")
        protection?.close()
        guard !closing else { return } // shutdown owns the same retained set.
        reconnectButton.isEnabled = false
        showBlockedView(); setStatus("正在关闭路线")
        guard lateRetirementTask == nil else { return }
        lateRetirementTask = Task { @MainActor [self] in
            defer {
                lateRetirementTask = nil
                if !closing, reconnectTask == nil { reconnectButton.isEnabled = true }
            }
            await originalSession?.stop()
            await originalStartup?.value
            let backendClosed = await originalCleanup()
            let downloadsClosed = await awaitRetiredDownloads()
            guard !closing else { return }
            setStatus("已阻断")
            reasonLabel.stringValue = backendClosed && downloadsClosed
                ? "旧页面迟到的下载已退出。可以重新连接并重新检查资格。"
                : "旧页面或路线退出尚未确认。确认前无法建立新路线。"
        }
    }

    private func awaitRetiredDownloads() async -> Bool {
        let expected = retirementRevision
        for original in Array(retiredPages.values) {
            guard await original.awaitDownloadRetirement() else { return false }
        }
        // Empty is a snapshot. A newly observed retirement invalidates it.
        return retirementRevision == expected
    }
    private func recordRefusal(_ failure: RoutedQualificationFailure) {
        session = PrivacyRouteSession(provider: mode == .tor ? TorRouteProvider() : NymRouteAdapter(), qualification: .failure(failure))
    }
    private func showConnectedPage(session: PrivacyRouteSession) throws {
        guard !closing, let protection, let window,
              session.readiness.releaseApproved.state == .ready else { throw PrivacyRouteError.blocked }
        prepareTabContainer()
        try appendConnectedTab(session: session, protection: protection, window: window)
        window.styleMask.insert(.resizable); window.minSize = NSSize(width: 760, height: 520)
        window.setContentSize(NSSize(width: 1000, height: 700))
        setStatus("已连接")
        page?.openHome()
    }
    private func setStatus(_ status: String) {
        let title = "\(mode.rawValue) · \(status)"
        statusLabel.stringValue = title
        window?.title = title
    }
    private static func qualificationMessage(_ failure: RoutedQualificationFailure) -> String {
        switch failure {
        case .signingNotConfigured:
            "此安装版尚未配置 Apple 开发者签名。请安装发行方提供的完整签名版本。"
        case .qualificationIssuerNotSupplied:
            "此安装版尚未绑定批准服务。需要发行方提供匹配的服务和安装配置。"
        case .wrongMode, .invalidSignature, .helperNotBound:
            "应用或路由组件的身份校验未通过。请从发行方取得同版完整安装包。"
        case .installationChanged:
            "应用、组件或系统版本绑定已变化。请确认同版组件完整后重新连接。"
        case .expired:
            "本次连接许可已到期。保护组件就绪后，可重新连接取得新许可。"
        case .revoked:
            "连接许可尚未取得或已撤销，网页请求保持阻断。展开详情检查批准服务和过滤状态。"
        case .closed:
            "旧保护连接已关闭。重新连接会先等待旧路线和下载退出，再检查资格。"
        }
    }
    private static func failureMessage(_ reason: String, mode: PrivacyRouteMode) -> String {
        switch (mode, reason) {
        case (.tor, TorCoordinatorFailure.systemSleep.rawValue), (.nym, NymProtectedFailure.systemSleep.rawValue):
            "Mac 进入睡眠，当前路线已关闭。唤醒后可选择重新连接。"
        case (.tor, TorCoordinatorFailure.systemWake.rawValue), (.nym, NymProtectedFailure.systemWake.rawValue):
            "Mac 已唤醒，旧路线已关闭。选择重新连接可重新检查网络和保护状态。"
        case (.tor, TorCoordinatorFailure.networkPathChanged.rawValue), (.nym, NymProtectedFailure.networkChanged.rawValue):
            "收到网络路径更新，当前路线已关闭。网络稳定后可选择重新连接。"
        case (.tor, TorCoordinatorFailure.helperControlClosed.rawValue), (.nym, NymProtectedFailure.helperControlClosed.rawValue):
            "路由组件的控制连接已关闭。网页访问已阻断，后台进程是否退出仍待确认。"
        case (.tor, TorCoordinatorFailure.bootstrapTimedOut.rawValue), (.tor, TorCoordinatorFailure.transportStartupTimedOut.rawValue):
            "Tor 网桥或引导超时。可以选择重新连接，待旧路线退出后重新检查资格。"
        case (.tor, TorCoordinatorFailure.bootstrapOutputReadFailed.rawValue):
            "读取 Tor 引导日志失败，无法确认引导状态。旧路线退出后可以重新连接。"
        case (.tor, TorCoordinatorFailure.networkUnavailable.rawValue):
            "当前没有可用的网络路径。网络恢复后请重新连接 Tor。"
        case (.tor, TorCoordinatorFailure.artiTerminatedBySignal.rawValue):
            "Tor 客户端收到终止信号。旧进程退出后请重新连接。"
        case (.tor, TorCoordinatorFailure.artiExitNonzero.rawValue):
            "Tor 客户端异常退出。请重新连接。"
        case (.tor, TorCoordinatorFailure.transportProtocolRejected.rawValue):
            "Tor 网桥组件的启动响应未通过校验。请检查安装版本。"
        case (.tor, TorCoordinatorFailure.protectionLost.rawValue), (.nym, NymProtectedFailure.controlLeaseLost.rawValue):
            "当前连接的网络保护已失效。重新连接时会再次校验。"
        case (.tor, TorCoordinatorFailure.cleanupUnconfirmed.rawValue), (.nym, NymProtectedFailure.cleanupUnconfirmed.rawValue):
            "尚未确认旧路线已安全退出。为避免同时运行两条路线，暂不能重新连接。"
        case (.tor, TorCoordinatorFailure.cancelled.rawValue), (.nym, NymProtectedFailure.cancelled.rawValue):
            "本次连接已取消。"
        case (.nym, NymProtectedFailure.directoryTimedOut.rawValue):
            "等待 Nym 目录读取完成超时。可重新连接以获取新目录。"
        case (.nym, NymProtectedFailure.gatewayTimedOut.rawValue):
            "读取 Nym 已注册网关清单超时。可稍后重新连接。"
        case (.nym, NymProtectedFailure.staleNumericPlan.rawValue):
            "本次 Nym 网络配置已过期。重新连接时会重新检查配置和上次操作状态。"
        case (.nym, NymProtectedFailure.provisioningUnknown.rawValue):
            "上次 Nym 初始化或网关变更的结果尚未确认。已保留记录，不会自动重复操作。"
        case (.nym, NymProtectedFailure.bootstrapTimedOut.rawValue):
            "等待 Nym 客户端就绪超时。旧连接关闭后可重新连接。"
        case (.nym, NymProtectedFailure.bootstrapFailed.rawValue):
            "Nym 启动未完成，路线已阻断。"
        case (.nym, NymProtectedFailure.backendOutputClosed.rawValue):
            "Nym 输出管道提前关闭，未收到完整的启动或出口验证结果。"
        case (.nym, NymProtectedFailure.backendOutputReadFailed.rawValue):
            "读取 Nym 启动或出口验证数据时发生错误，路线已阻断。"
        case (.nym, NymProtectedFailure.backendOutputIdentityLost.rawValue):
            "Nym 输出管道的身份已改变，路线已阻断。"
        case (.nym, NymProtectedFailure.backendExited.rawValue):
            "Nym 路由组件已退出，路线已阻断。"
        case (.nym, NymProtectedFailure.directoryFailed.rawValue):
            "Nym 目录读取失败。可以选择重新连接。"
        case (.nym, NymProtectedFailure.noEligibleTLSGateway.rawValue):
            "已读取 Nym 目录，但没有入口网关的身份、地址和 TLS 端口同时通过两份目录记录的核对。可稍后重新连接。"
        case (.nym, NymProtectedFailure.gatewayFailed.rawValue):
            "Nym 网关连接失败。可以选择重新连接。"
        case (.nym, NymProtectedFailure.proofNotSupplied.rawValue), (.nym, NymProtectedFailure.proofScopeNotSupplied.rawValue):
            "此安装版缺少 Nym 出口验证所需的资料。"
        case (.nym, NymProtectedFailure.proofTLSFailed.rawValue):
            "Nym 出口验证未能建立受信任的 HTTPS 连接。网页访问已阻断。"
        case (.nym, NymProtectedFailure.proofTransportFailed.rawValue):
            "Nym 出口验证的 HTTPS 请求发生网络错误。网页访问已阻断。"
        case (.nym, NymProtectedFailure.proofTimedOut.rawValue):
            "等待 Nym 出口验证超时。可以重新连接。"
        case (.nym, NymProtectedFailure.proofResponseRejected.rawValue):
            "Nym 出口验证服务返回的响应不符合要求。网页访问已阻断。"
        case (.nym, NymProtectedFailure.proofRedirectRejected.rawValue):
            "Nym 出口验证服务要求跳转，验证已停止。"
        case (.nym, NymProtectedFailure.proofBodyTooLarge.rawValue):
            "Nym 出口验证响应超过大小限制，验证已停止。"
        case (.nym, NymProtectedFailure.proofBodyMismatch.rawValue):
            "Nym 出口验证收到的内容与本版预期不符。网页访问已阻断。"
        case (.nym, NymProtectedFailure.proofScopeLost.rawValue), (.nym, NymProtectedFailure.qualificationLost.rawValue):
            "Nym 出口验证期间保护授权已失效。重新连接时将重新检查授权。"
        case (.tor, TorCoordinatorFailure.helperPinMissing.rawValue), (.tor, TorCoordinatorFailure.codeRejected.rawValue),
             (.nym, NymProtectedFailure.helperPinMissing.rawValue), (.nym, NymProtectedFailure.supplyRejected.rawValue):
            "路由组件缺失或校验失败。"
        default:
            "\(mode.rawValue) 路线未就绪（\(reason)）。"
        }
    }
    private func readinessDescription() -> String {
        guard let state = session?.readiness else { return "" }
        func line(_ name: String, _ check: PrivacyRouteReadiness.Check) -> String {
            "\(name): \(check.state) — \(check.reason)"
        }
        // Keep the evidence behind each check available, including which build was tested.
        reasonLabel.toolTip = state.leakSafe.reason
        let failed = PrivacyRouteReadiness.LeakSurface.allCases.filter { state.leakSafe.check($0).state == .failed }.map(\.rawValue)
        let remaining = PrivacyRouteReadiness.LeakSurface.allCases.filter { state.leakSafe.check($0).state != .ready && state.leakSafe.check($0).state != .failed }.map(\.rawValue)
        var qualificationDetails: [String] = []
        if !failed.isEmpty { qualificationDetails.append("未通过的验收记录（\(failed.joined(separator: "、"))）") }
        if !remaining.isEmpty { qualificationDetails.append("待验证（\(remaining.joined(separator: "、"))）") }
        let leakDetail = qualificationDetails.isEmpty ? state.leakSafe.currentRoute.reason : qualificationDetails.joined(separator: "，")
        return [line("TransportReady", state.transportReady), line("BrowserRouteReady", state.browserRouteReady),
                "LeakSafe: \(state.leakSafe.state) — \(leakDetail)", line("SearchAvailable", state.searchAvailable),
                line("ReleaseApproved", state.releaseApproved)].joined(separator: "\n")
    }
    func shutdown() async -> Bool {
        if let shutdownTask { return await shutdownTask.value }
        closing = true; attemptID = UUID(); startupTask?.cancel()
        retireCurrentPages("隐私窗口已关闭。")
        protection?.close()
        let originalStartup = startupTask, originalReconnect = reconnectTask, originalLateRetirement = lateRetirementTask
        let task = Task { @MainActor [self] in
            await session?.stop()
            await originalStartup?.value
            await originalReconnect?.value
            await originalLateRetirement?.value
            let backendClosed = await cleanup()
            let downloadsClosed = await awaitRetiredDownloads()
            return backendClosed && downloadsClosed
        }
        shutdownTask = task
        let confirmed = await task.value
        shutdownTask = nil
        return confirmed
    }
    func presentCleanupBlocked() {
        closing = true; statusLabel.stringValue = "\(mode.rawValue) · 已阻断；后台退出尚未确认"
        retireCurrentPages("后台退出尚未确认，请重试退出。")
        window?.title = "\(mode.rawValue) · 已阻断"
        showWindow(nil); window?.makeKeyAndOrderFront(nil)
    }
    override func close() {
        closing = true; retireCurrentPages("隐私窗口已关闭。"); protection?.close()
        Task { _ = await shutdown() }; super.close()
    }
    func windowWillClose(_ notification: Notification) {
        closing = true; retireCurrentPages("隐私窗口已关闭。"); protection?.close()
        Task { _ = await shutdown() }
    }
    required init?(coder: NSCoder) { nil }
}
