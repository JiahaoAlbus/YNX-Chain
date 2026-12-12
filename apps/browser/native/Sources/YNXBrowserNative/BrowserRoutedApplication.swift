import AppKit
import CryptoKit
import Security
import OSLog
import YNXBrowserCore

enum BrowserRoutedLaunchError: Error {
    case standardOnly
    case routeNotIncluded(PrivacyRouteMode)
    case unverifiedPackage
    case workspace(domain: String, code: Int)
    case unexpectedProcess
    case processExited

    var diagnosis: String {
        switch self {
        case .standardOnly: return "此安装包仅提供 Standard 普通浏览。Tor 和 Nym 需要包含隐私路由组件的版本。"
        case let .routeNotIncluded(mode): return "此安装包未包含 \(mode.rawValue) 路线。"
        case .unverifiedPackage: return "独立路由应用未通过安装校验。"
        case let .workspace(domain, code): return "macOS 未能打开独立路由应用（\(domain) \(code)）。"
        case .unexpectedProcess: return "macOS 返回的进程与所选路由应用不符。"
        case .processExited: return "路由应用已在启动时退出，无法打开隐私窗口。"
        }
    }
}

/// LaunchServices gives each routed mode its own app/process responsibility. The filter still
/// requires actual NE source-app attribution; this launch alone grants no network admission.
@MainActor enum BrowserRoutedApplicationLauncher {
    private static var opening: Set<PrivacyRouteMode> = []

    /// A user-initiated mode switch never forwards a URL, query, or tab.
    static func launchTorFromNym() async throws(BrowserRoutedLaunchError) {
        let me = Bundle.main.bundleURL.standardizedFileURL
        let root = me.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard let browser = Bundle(url: root), browser.bundleIdentifier == "com.ynxweb4.browser.macos",
              (try? BrowserRoutedPackage.verifiedApplication(.nym, in: browser)) == me else {
            throw .unverifiedPackage
        }
        try await launch(.tor, parent: browser)
    }
    static func launch(_ mode: PrivacyRouteMode, parent: Bundle = .main) async throws(BrowserRoutedLaunchError) {
        guard opening.insert(mode).inserted else { return }
        defer { opening.remove(mode) }
        let application: URL
        do { application = try BrowserRoutedPackage.verifiedApplication(mode, in: parent) }
        catch let error as BrowserRoutedLaunchError { throw error }
        catch { throw .unverifiedPackage }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        configuration.addsToRecentItems = false
        configuration.arguments = ["--ynx-routed-mode", mode.launchValue]
        // No URL, private profile, history, Wallet token, target or parent launch environment is sent.
        configuration.environment = ["PATH": "/usr/bin:/bin"]
        let launched: NSRunningApplication
        do { launched = try await NSWorkspace.shared.openApplication(at: application, configuration: configuration) }
        catch {
            let error = error as NSError
            let domain = [NSCocoaErrorDomain, NSOSStatusErrorDomain, NSPOSIXErrorDomain].contains(error.domain)
                ? error.domain : "LaunchServices"
            throw .workspace(domain: domain, code: error.code)
        }
        guard launched.processIdentifier > 0,
              launched.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              launched.bundleIdentifier == mode.bundleIdentifier,
              launched.bundleURL?.standardizedFileURL.path == application.path else { throw .unexpectedProcess }
        guard !launched.isTerminated else { throw .processExited }
    }
}

enum BrowserRoutedPackage {
    static func verifiedApplication(_ mode: PrivacyRouteMode, in parentBundle: Bundle) throws -> URL {
        if parentBundle.object(forInfoDictionaryKey: "YNXStandardBrowserOnly") as? Bool == true {
            throw BrowserRoutedLaunchError.standardOnly
        }
        let pins = parentBundle.object(forInfoDictionaryKey: "YNXRoutedExecutableSHA256") as? [String: String]
        let knownModes = Set(PrivacyRouteMode.allCases.map(\.launchValue))
        if let declaration = parentBundle.object(forInfoDictionaryKey: "YNXPackagedRouteModes") {
            guard let modes = declaration as? [String], !modes.isEmpty, let pins,
                  let supplies = parentBundle.object(forInfoDictionaryKey: "YNXBundledPrivacyBackends") as? [String: Any],
                  modes == Set(modes).sorted(), Set(modes).isSubset(of: knownModes),
                  Set(modes) == Set(pins.keys), Set(modes) == Set(supplies.keys)
            else { throw BrowserRoutedLaunchError.unverifiedPackage }
            guard modes.contains(mode.launchValue) else { throw BrowserRoutedLaunchError.routeNotIncluded(mode) }
        } else {
            // Before route declarations, every routed package pinned both nested applications.
            guard let pins, Set(pins.keys) == knownModes else { throw BrowserRoutedLaunchError.unverifiedPackage }
        }
        let parent = parentBundle.bundleURL.standardizedFileURL
        let application = parent.appendingPathComponent("Contents/Helpers/\(mode.applicationName)").standardizedFileURL
        guard application.resolvingSymlinksInPath() == application,
              let bundle = Bundle(url: application), bundle.bundleIdentifier == mode.bundleIdentifier,
              bundle.object(forInfoDictionaryKey: "YNXPrivacyRouteMode") as? String == mode.launchValue,
              bundle.object(forInfoDictionaryKey: "CFBundleURLTypes") == nil,
              let expected = pins?[mode.launchValue], expected.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
              let executable = bundle.executableURL?.standardizedFileURL, executable.resolvingSymlinksInPath() == executable,
              SHA256.hash(data: try Data(contentsOf: executable)).map({ String(format: "%02x", $0) }).joined() == expected else { throw BrowserRoutedLaunchError.unverifiedPackage }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(application as CFURL, SecCSFlags(), &code) == errSecSuccess,
              let code, SecStaticCodeCheckValidity(code, SecCSFlags(), nil) == errSecSuccess else { throw BrowserRoutedLaunchError.unverifiedPackage }
        return application
    }
}

/// Opens the companion's settings only. macOS authorization is a separate action in that app.
@MainActor enum BrowserRouteFilterSetup {
    private static var opening = false
    private static var setupApplication: NSRunningApplication?

    static func isSupplied(in browser: Bundle) -> Bool {
        ReviewedRouteFilterSetup.isSupplied(in: browser)
    }

    enum Failure: LocalizedError {
        case unsupportedSystem, unexpectedProcess, processExited
        case launch(Int)
        var errorDescription: String? {
            switch self {
            case .unsupportedSystem: "Route filter setup requires macOS 15 or later."
            case .unexpectedProcess: "macOS returned a different filter host than the one packaged with this Browser."
            case .processExited: "The route filter setup app exited during launch."
            case .launch(let code): "macOS could not open the route filter setup app (error \(code))."
            }
        }
    }

    static func open() async throws {
        guard #available(macOS 15, *) else { throw Failure.unsupportedSystem }
        guard !opening else { return }
        opening = true
        defer { opening = false }
        let host = try await Task.detached(priority: .userInitiated) {
            try ReviewedRouteFilterSetup.verifiedHostForCurrentBrowser()
        }.value
        if let existing = setupApplication, !existing.isTerminated, existing.bundleURL?.standardizedFileURL.path == host.path,
           existing.activate(options: []) { return }

        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        configuration.arguments = ["--show-filter-setup"]
        configuration.environment = ["PATH": "/usr/bin:/bin"]
        configuration.addsToRecentItems = false
        let launched: NSRunningApplication
        do { launched = try await NSWorkspace.shared.openApplication(at: host, configuration: configuration) }
        catch { throw Failure.launch((error as NSError).code) }
        guard launched.processIdentifier > 0, launched.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              launched.bundleIdentifier == ReviewedRouteFilterSetup.hostIdentifier,
              launched.bundleURL?.standardizedFileURL.path == host.path else { throw Failure.unexpectedProcess }
        guard !launched.isTerminated else { throw Failure.processExited }
        setupApplication = launched
    }
}

/// Contains no ordinary BrowserController, preferences, restore, URL callback or Wallet consumer.
@MainActor final class RoutedBrowserApplicationDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private let mode: PrivacyRouteMode
    private var controller: PrivacyRouteWindowController?
    private var terminationPending = false
    #if YNX_PRIVACY_ACCEPTANCE
    private var acceptanceLaunch: ProtectedAcceptanceDispatcher.Launch?
    private var acceptanceDispatcher: ProtectedAcceptanceDispatcher?
    private var acceptanceCleanupUnknown = false
    private var syntheticController: ProtectedSyntheticWindowController?
    convenience init(acceptanceLaunch: ProtectedAcceptanceDispatcher.Launch) {
        self.init(mode: acceptanceLaunch.mode); self.acceptanceLaunch = acceptanceLaunch
    }
    #endif
    init(mode: PrivacyRouteMode) { self.mode = mode }
    func applicationDidFinishLaunching(_ notification: Notification) {
        guard NSRunningApplication.current.bundleURL?.standardizedFileURL.path == Bundle.main.bundleURL.standardizedFileURL.path,
              Bundle.main.bundleIdentifier == mode.bundleIdentifier else { NSApp.terminate(nil); return }
        NSApp.setActivationPolicy(.regular)
        NSApp.mainMenu = RoutedBrowserMenu.make(addressTarget: self, addressAction: #selector(focusAddress),
                                                quitTitle: "Quit \(mode.rawValue)",
                                                navigationActions: (back: #selector(goBack), forward: #selector(goForward),
                                                    reload: #selector(reloadPage), stop: #selector(stopPage),
                                                    downloads: #selector(showDownloads)),
                                                tabActions: (new: #selector(newTab), close: #selector(closeTab),
                                                    next: #selector(nextTab), previous: #selector(previousTab)))
        #if YNX_PRIVACY_ACCEPTANCE
        if let acceptanceLaunch {
            do {
                let dispatcher = try ProtectedAcceptanceDispatcher(launch: acceptanceLaunch,
                    hostFactory: { self }, record: { [weak self] record in
                        guard let data = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]) else { return }
                        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
                        if record["kind"] == "cleanup-unknown" { self?.acceptanceCleanupUnknown = true }
                        if record["kind"] == "whole-window-closed" { self?.acceptanceCleanupUnknown = false }
                        if record["kind"] == "finished", self?.acceptanceCleanupUnknown == false {
                            DispatchQueue.main.async { NSApp.terminate(nil) }
                        }
                    })
                acceptanceDispatcher = dispatcher; dispatcher.startCommandLoop()
            } catch {
                FileHandle.standardError.write(Data("Protected acceptance dispatcher refused before page startup.\n".utf8))
                NSApp.terminate(nil)
            }
            return
        }
        #endif
        let window = PrivacyRouteWindowController(mode: mode)
        controller = window; window.showWindow(nil); window.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc private func focusAddress() {
        guard !terminationPending else { return }
        controller?.focusAddress()
    }
    @objc private func goBack() {
        guard !terminationPending else { return }
        controller?.goBack()
    }
    @objc private func goForward() {
        guard !terminationPending else { return }
        controller?.goForward()
    }
    @objc private func reloadPage() {
        guard !terminationPending else { return }
        controller?.reloadPage()
    }
    @objc private func stopPage() {
        guard !terminationPending else { return }
        controller?.stopPage()
    }
    @objc private func showDownloads() {
        guard !terminationPending else { return }
        controller?.showDownloads()
    }
    @objc private func newTab() { guard !terminationPending else { return }; controller?.newTab() }
    @objc private func closeTab() { guard !terminationPending else { return }; controller?.closeTab() }
    @objc private func nextTab() { guard !terminationPending else { return }; controller?.nextTab() }
    @objc private func previousTab() { guard !terminationPending else { return }; controller?.previousTab() }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem.action == #selector(focusAddress) {
            return !terminationPending && controller?.canFocusAddress == true
        }
        if menuItem.action == #selector(goBack) { return !terminationPending && controller?.canGoBack == true }
        if menuItem.action == #selector(goForward) { return !terminationPending && controller?.canGoForward == true }
        if menuItem.action == #selector(reloadPage) { return !terminationPending && controller?.canReloadPage == true }
        if menuItem.action == #selector(stopPage) { return !terminationPending && controller?.canStopPage == true }
        if menuItem.action == #selector(showDownloads) { return !terminationPending && controller?.canShowDownloads == true }
        if menuItem.action == #selector(newTab) { return !terminationPending && controller?.canNewTab == true }
        if menuItem.action == #selector(closeTab) { return !terminationPending && controller?.canCloseTab == true }
        if menuItem.action == #selector(nextTab) || menuItem.action == #selector(previousTab) {
            return !terminationPending && controller?.canSwitchTab == true
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        #if YNX_PRIVACY_ACCEPTANCE
        if acceptanceLaunch != nil { return false } // Explicit close/rebuild keeps the command owner alive.
        #endif
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !terminationPending else { return .terminateLater }
        terminationPending = true
        Task { @MainActor [weak self] in
            guard let self else { sender.reply(toApplicationShouldTerminate: false); return }
            #if YNX_PRIVACY_ACCEPTANCE
            await acceptanceDispatcher?.terminate()
            guard !acceptanceCleanupUnknown else {
                terminationPending = false; syntheticController?.presentCleanupBlocked()
                sender.reply(toApplicationShouldTerminate: false); return
            }
            #endif
            var confirmed = await controller?.shutdown() ?? true
            #if YNX_PRIVACY_ACCEPTANCE
            if let syntheticController { confirmed = await syntheticController.shutdown() && confirmed }
            #endif
            terminationPending = false
            if !confirmed { controller?.presentCleanupBlocked() }
            sender.reply(toApplicationShouldTerminate: confirmed)
        }
        return .terminateLater
    }
    func applicationWillTerminate(_ notification: Notification) {
        #if YNX_PRIVACY_ACCEPTANCE
        acceptanceDispatcher = nil
        syntheticController = nil
        #endif
        controller = nil
    }
}

#if YNX_PRIVACY_ACCEPTANCE
extension RoutedBrowserApplicationDelegate: ProtectedAcceptanceWindowHosting {
    func openAcceptanceRoute(mode: PrivacyRouteMode, runID: String, inputs: ProtectedAcceptanceTrialInputs) async throws -> ProtectedAcceptanceAttachment {
        guard acceptanceLaunch != nil, self.mode == mode, syntheticController == nil, !terminationPending else { throw PrivacyRouteError.stale }
        let next = ProtectedSyntheticWindowController(mode: mode)
        syntheticController = next; next.showWindow(nil); next.window?.makeKeyAndOrderFront(nil)
        return try await next.start(runID: runID, inputs: inputs)
    }
    func closeAcceptanceRoute() async -> Bool {
        guard acceptanceLaunch != nil, let current = syntheticController else { return false }
        let confirmed = await current.shutdown()
        guard confirmed else { current.presentCleanupBlocked(); return false }
        current.close(); syntheticController = nil
        return true
    }
}
#endif


@MainActor enum RoutedBrowserMenu {
    // AppKit routes these commands to the active text field or web content.
    static func makeTextEditMenu() -> NSMenu {
        let menu = NSMenu(title: "Edit")
        let undo = menu.addItem(withTitle: "Undo", action: NSSelectorFromString("undo:"), keyEquivalent: "z")
        undo.target = nil
        let redo = menu.addItem(withTitle: "Redo", action: NSSelectorFromString("redo:"), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        redo.target = nil
        menu.addItem(.separator())
        for (title, action, key) in [
            ("Cut", #selector(NSText.cut(_:)), "x"),
            ("Copy", #selector(NSText.copy(_:)), "c"),
            ("Paste", #selector(NSText.paste(_:)), "v"),
            ("Select All", #selector(NSText.selectAll(_:)), "a")
        ] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.target = nil
        }
        return menu
    }

    static func make(addressTarget: AnyObject, addressAction: Selector,
                     quitTitle: String = "Quit YNX Browser",
                     navigationActions: (back: Selector, forward: Selector, reload: Selector,
                                         stop: Selector, downloads: Selector)? = nil,
                     tabActions: (new: Selector, close: Selector, next: Selector, previous: Selector)? = nil) -> NSMenu {
        let menu = NSMenu()
        let application = NSMenu()
        application.addItem(withTitle: quitTitle, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let navigation = NSMenu(title: "Navigate")
        let address = navigation.addItem(withTitle: "Open Address", action: addressAction, keyEquivalent: "l")
        address.target = addressTarget
        if let actions = navigationActions {
            navigation.addItem(.separator())
            for (title, action, key, modifiers) in [
                ("Back", actions.back, "[", NSEvent.ModifierFlags.command),
                ("Forward", actions.forward, "]", .command),
                ("Reload Page", actions.reload, "r", .command),
                ("Stop Loading", actions.stop, ".", .command),
                ("Downloads", actions.downloads, "j", [.command, .option])
            ] {
                let item = navigation.addItem(withTitle: title, action: action, keyEquivalent: key)
                item.target = addressTarget
                item.keyEquivalentModifierMask = modifiers
            }
        }
        if let actions = tabActions {
            navigation.addItem(.separator())
            for (title, action, key, modifiers) in [
                ("New Tab", actions.new, "t", NSEvent.ModifierFlags.command),
                ("Close Tab", actions.close, "w", .command),
                ("Next Tab", actions.next, "]", [.command, .shift]),
                ("Previous Tab", actions.previous, "[", [.command, .shift])
            ] {
                let item = navigation.addItem(withTitle: title, action: action, keyEquivalent: key)
                item.target = addressTarget; item.keyEquivalentModifierMask = modifiers
            }
        }
        for submenu in [application, makeTextEditMenu(), navigation] {
            let item = NSMenuItem()
            item.submenu = submenu
            menu.addItem(item)
        }
        return menu
    }
}
