#if YNX_ROUTED_MENU_PROBE
import AppKit
import Foundation

// Actual AppKit menus only. Do not send edit actions, read a pasteboard,
// construct a window, start NSApplication.run, or use the workspace doubles below.
@MainActor private final class MenuAddressTarget: NSObject {
    @objc func focusMenuAddress(_ sender: Any?) {}
    @objc func back() {}
    @objc func forward() {}
    @objc func reload() {}
    @objc func stop() {}
    @objc func downloads() {}
    @objc func newTab() {}
    @objc func closeTab() {}
    @objc func nextTab() {}
    @objc func previousTab() {}
}
@main @MainActor enum RoutedMenuProbe {
    static func descendants(_ menu: NSMenu) -> [NSMenuItem] {
        menu.items.flatMap { item in [item] + (item.submenu.map(descendants) ?? []) }
    }
    static func main() throws {
        let command = NSEvent.ModifierFlags.command
        let edits: [(String, String, NSEvent.ModifierFlags)] = [
            ("undo:", "z", command), ("redo:", "z", [command, .shift]),
            ("cut:", "x", command), ("copy:", "c", command),
            ("paste:", "v", command), ("selectAll:", "a", command)
        ]
        var checks = [String: Bool]()
        let target = MenuAddressTarget(), other = MenuAddressTarget()
        let action = #selector(MenuAddressTarget.focusMenuAddress(_:))
        func verifyEdits(_ menu: NSMenu, prefix: String) {
            let items = descendants(menu)
            for (selector, key, modifiers) in edits {
                let matches = items.filter { $0.action == NSSelectorFromString(selector) }
                checks[prefix + selector] = matches.count == 1 && matches[0].target == nil &&
                    matches[0].keyEquivalent == key && matches[0].keyEquivalentModifierMask == modifiers
            }
        }
        for label in ["default", "Quit Tor", "Quit Nym"] {
            let menu = label == "default" ? RoutedBrowserMenu.make(addressTarget: target, addressAction: action) :
                RoutedBrowserMenu.make(addressTarget: target, addressAction: action, quitTitle: label)
            let items = descendants(menu)
            verifyEdits(menu, prefix: label + "/responder/")
            let quit = items.filter { $0.action == #selector(NSApplication.terminate(_:)) }
            checks[label + "/quit"] = quit.count == 1 && quit[0].title == (label == "default" ? "Quit YNX Browser" : label) &&
                quit[0].keyEquivalent == "q" && quit[0].keyEquivalentModifierMask == command && quit[0].target == nil
            let address = items.filter { $0.action == action }
            checks[label + "/address-binding"] = address.count == 1 && address[0].target === target &&
                address[0].keyEquivalent == "l" && address[0].keyEquivalentModifierMask == command
            let editMenus = menu.items.compactMap(\.submenu).filter { candidate in
                let actions = Set(descendants(candidate).compactMap { $0.action.map(NSStringFromSelector) })
                return Set(edits.map { $0.0 }).isSubset(of: actions)
            }
            checks[label + "/one-edit-submenu"] = editMenus.count == 1
        }
        let commands: [(Selector, String, NSEvent.ModifierFlags)] = [
            (#selector(MenuAddressTarget.back), "[", command),
            (#selector(MenuAddressTarget.forward), "]", command),
            (#selector(MenuAddressTarget.reload), "r", command),
            (#selector(MenuAddressTarget.stop), ".", command),
            (#selector(MenuAddressTarget.downloads), "j", [.command, .option])
        ]
        for title in ["Quit Tor", "Quit Nym"] {
            let menu = RoutedBrowserMenu.make(addressTarget: target, addressAction: action, quitTitle: title,
                navigationActions: (commands[0].0, commands[1].0, commands[2].0, commands[3].0, commands[4].0))
            let items = descendants(menu)
            for (selector, key, modifiers) in commands {
                let matching = items.filter { $0.action == selector }
                checks[title + "/navigation/" + NSStringFromSelector(selector)] = matching.count == 1 &&
                    matching[0].target === target && matching[0].keyEquivalent == key &&
                    matching[0].keyEquivalentModifierMask == modifiers
            }
            verifyEdits(menu, prefix: title + "/navigation-keeps-responder/")
            checks[title + "/no-find-or-save-bypass"] = !items.contains { $0.action.map(NSStringFromSelector) == "performFindPanelAction:" || $0.action.map(NSStringFromSelector) == "saveDocument:" }
        }
        verifyEdits(RoutedBrowserMenu.makeTextEditMenu(), prefix: "shared-text-edit/")
        let tabCommands: [(Selector, String, NSEvent.ModifierFlags)] = [
            (#selector(MenuAddressTarget.newTab), "t", .command),
            (#selector(MenuAddressTarget.closeTab), "w", .command),
            (#selector(MenuAddressTarget.nextTab), "]", [.command, .shift]),
            (#selector(MenuAddressTarget.previousTab), "[", [.command, .shift])]
        for mode in ["Tor", "Nym"] {
            let menu = RoutedBrowserMenu.make(addressTarget: target, addressAction: action,
                tabActions: (tabCommands[0].0, tabCommands[1].0, tabCommands[2].0, tabCommands[3].0))
            for (selector, key, modifiers) in tabCommands {
                let matches = descendants(menu).filter { $0.action == selector }
                checks[mode + "/tabs/" + NSStringFromSelector(selector)] = matches.count == 1 &&
                    matches[0].target === target && matches[0].keyEquivalent == key && matches[0].keyEquivalentModifierMask == modifiers
            }
        }
        let replacement = RoutedBrowserMenu.make(addressTarget: other, addressAction: action)
        let address = descendants(replacement).filter { $0.action == action }
        checks["new-menu-uses-new-address-owner"] = address.count == 1 && address[0].target === other
        let result: [String: Any] = ["checks": checks, "actualAppKit": true,
            "workspaceDoublesCompiled": false, "clipboardReadOrWrite": false,
            "windowsCreated": false, "network": "NOT_RUN"]
        print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
#else
import AppKit
import Foundation
import os

enum ReviewedRouteFilterSetup {
    static let hostIdentifier = "com.ynxweb4.browser.routefilter.host"
    static let host = URL(fileURLWithPath: "/test-only/YNX Route Filter Host.app", isDirectory: true)
    static let supplied = OSAllocatedUnfairLock(initialState: false)
    static func isSupplied(in browser: Bundle) -> Bool { supplied.withLock { $0 } }
    static func verifiedHostForCurrentBrowser() throws -> URL {
        guard isSupplied(in: .main) else { throw CocoaError(.fileReadNoPermission) }
        return host
    }
}

struct NSRunningApplication {
    var processIdentifier: Int32 = 700_000
    var bundleURL: URL?
    var bundleIdentifier: String?
    var isTerminated = false
    func activate(options: NSApplication.ActivationOptions) -> Bool { true }
}
@MainActor enum ControlledPackage {
    static var refuses = false
    static var standardOnly = false
    static var parentBundle: Bundle?
    static func path(_ mode: PrivacyRouteMode) -> URL { URL(fileURLWithPath: "/test-only/").appendingPathComponent(mode.applicationName) }
    static func verifiedApplication(_ mode: PrivacyRouteMode, in bundle: Bundle) throws -> URL {
        if standardOnly { throw BrowserRoutedLaunchError.standardOnly }
        if let parentBundle { return try BrowserRoutedPackage.verifiedApplication(mode, in: parentBundle) }
        if refuses { throw NSError(domain: "private-path-filter", code: 987) }
        return path(mode)
    }
}
@MainActor final class NSWorkspace {
    final class OpenConfiguration {
        var environment = [String:String]()
        var arguments = [String]()
        var createsNewApplicationInstance = false
        var addsToRecentItems = true
    }
    static let shared = NSWorkspace()
    var waits: [String: CheckedContinuation<NSRunningApplication, Error>] = [:]
    var calls = [String]()
    var routedRecentItemsOptions = [Bool]()
    func openApplication(at: URL, configuration: OpenConfiguration) async throws -> NSRunningApplication {
        if at == ReviewedRouteFilterSetup.host {
            precondition(configuration.arguments == ["--show-filter-setup"] && configuration.createsNewApplicationInstance)
            precondition(!configuration.addsToRecentItems && configuration.environment == ["PATH": "/usr/bin:/bin"])
            calls.append("setup")
            return try await withCheckedThrowingContinuation { waits["setup"] = $0 }
        }
        precondition(configuration.arguments.count == 2 && configuration.arguments[0] == "--ynx-routed-mode")
        precondition(configuration.environment == ["PATH": "/usr/bin:/bin"] && configuration.createsNewApplicationInstance)
        let key = configuration.arguments[1]
        routedRecentItemsOptions.append(configuration.addsToRecentItems)
        precondition(waits[key] == nil)
        calls.append(key)
        return try await withCheckedThrowingContinuation { waits[key] = $0 }
    }
}
@main @MainActor enum Probe {
    static func start(_ mode: PrivacyRouteMode) -> Task<String, Never> {
        Task { @MainActor in
            do throws(BrowserRoutedLaunchError) { try await BrowserRoutedApplicationLauncher.launch(mode); return "opened-or-coalesced" }
            catch { return error.diagnosis }
        }
    }
    static func wait(_ mode: PrivacyRouteMode) async -> CheckedContinuation<NSRunningApplication, Error> {
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while ContinuousClock.now < deadline {
            if let pending = NSWorkspace.shared.waits.removeValue(forKey: mode.launchValue) { return pending }
            await Task.yield()
        }
        fatalError("missing LaunchServices call")
    }
    static func runMismatch(_ app: NSRunningApplication) async {
        let job = start(.tor)
        let action = await wait(.tor)
        action.resume(returning: app)
        let msg = await job.value
        precondition(msg == BrowserRoutedLaunchError.unexpectedProcess.diagnosis)
    }
    static func checkPackagedModes() async throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer {
            ControlledPackage.parentBundle = nil
            try? fm.removeItem(at: root)
        }
        func check(_ declaration: Any?, pins: [String], supplies: [String], mode: PrivacyRouteMode,
                   expected: BrowserRoutedLaunchError) async throws {
            let id = UUID().uuidString
            let app = root.appendingPathComponent(id + ".app", isDirectory: true)
            let contents = app.appendingPathComponent("Contents", isDirectory: true)
            try fm.createDirectory(at: contents, withIntermediateDirectories: true)
            var info: [String: Any] = [
                "CFBundleIdentifier": "test.ynx.pkg." + id, "CFBundlePackageType": "APPL",
                "YNXRoutedExecutableSHA256": Dictionary(uniqueKeysWithValues: pins.map { ($0, String(repeating: "1", count: 64)) }),
                "YNXBundledPrivacyBackends": Dictionary(uniqueKeysWithValues: supplies.map { ($0, [String: String]()) })
            ]
            info["YNXPackagedRouteModes"] = declaration
            let plist = try PropertyListSerialization.data(fromPropertyList: info, format: .binary, options: 0)
            try plist.write(to: contents.appendingPathComponent("Info.plist"))
            guard let bundle = Bundle(url: app) else { fatalError("failed to open package fixture") }
            ControlledPackage.parentBundle = bundle
            let result = await start(mode).value
            precondition(result == expected.diagnosis && NSWorkspace.shared.calls.isEmpty)
        }
        for (included, other) in [(PrivacyRouteMode.tor, PrivacyRouteMode.nym), (.nym, .tor)] {
            let one = [included.launchValue]
            try await check(one, pins: one, supplies: one, mode: other, expected: .routeNotIncluded(other))
            // Selected route still needs a real, hash-checked and signed companion.
            try await check(one, pins: one, supplies: one, mode: included, expected: .unverifiedPackage)
            try await check(nil, pins: one, supplies: one, mode: other, expected: .unverifiedPackage)
        }
        let both = ["nym", "tor"]
        for invalid: Any in [[], ["tor", "tor"], ["tor", "nym"], ["invalid"], "tor"] as [Any] {
            try await check(invalid, pins: both, supplies: both, mode: .nym, expected: .unverifiedPackage)
        }
        try await check(["tor"], pins: both, supplies: ["tor"], mode: .nym, expected: .unverifiedPackage)
        try await check(["tor"], pins: ["tor"], supplies: both, mode: .nym, expected: .unverifiedPackage)
        try await check(both, pins: both, supplies: both, mode: .nym, expected: .unverifiedPackage)
        try await check(nil, pins: both, supplies: ["nym"], mode: .tor, expected: .unverifiedPackage)
        print("PASS single-route declarations, absent routes reported before launch, inconsistent declarations and missing companions rejected")
    }

    static func main() async throws {
        try await checkPackagedModes()
        ControlledPackage.standardOnly = true
        for mode in [PrivacyRouteMode.tor, .nym] {
            let message = await start(mode).value
            precondition(message == BrowserRoutedLaunchError.standardOnly.diagnosis && NSWorkspace.shared.calls.isEmpty)
        }
        ControlledPackage.standardOnly = false
        ControlledPackage.refuses = true
        let package = await start(.tor).value
        precondition(package == BrowserRoutedLaunchError.unverifiedPackage.diagnosis && NSWorkspace.shared.calls.isEmpty)
        ControlledPackage.refuses = false
        let tor = start(.tor)
        let first = await wait(.tor)
        let coalesced = await start(.tor).value
        precondition(NSWorkspace.shared.calls == ["tor"] && coalesced == "opened-or-coalesced")
        let nym = start(.nym)
        let second = await wait(.nym)
        let nymApp = NSRunningApplication(bundleURL: ControlledPackage.path(.nym), bundleIdentifier: PrivacyRouteMode.nym.bundleIdentifier)
        second.resume(returning: nymApp)
        let independent = await nym.value
        precondition(independent == "opened-or-coalesced")
        first.resume(throwing: NSError(domain: "/private/secret",code:-777,userInfo:[NSLocalizedDescriptionKey:"secret QA path"]))
        let redacted = await tor.value
        precondition(redacted == BrowserRoutedLaunchError.workspace(domain:"LaunchServices",code:-777).diagnosis && !redacted.contains("secret"))
        let retry = start(.tor)
        let retryAction = await wait(.tor)
        retryAction.resume(throwing:NSError(domain:NSOSStatusErrorDomain,code:-54))
        let denied = await retry.value
        precondition(denied == BrowserRoutedLaunchError.workspace(domain:NSOSStatusErrorDomain,code:-54).diagnosis)
        let t = ControlledPackage.path(.tor); let ident = PrivacyRouteMode.tor.bundleIdentifier
        await runMismatch(.init(processIdentifier:0,bundleURL:t,bundleIdentifier:ident))
        await runMismatch(.init(processIdentifier:ProcessInfo.processInfo.processIdentifier,bundleURL:t,bundleIdentifier:ident))
        await runMismatch(.init(bundleURL:t,bundleIdentifier:"wrong.identity"))
        await runMismatch(.init(bundleURL:ControlledPackage.path(.nym),bundleIdentifier:ident))
        let stopped = start(.tor)
        let stopping = await wait(.tor)
        stopping.resume(returning: .init(bundleURL: t, bundleIdentifier: ident, isTerminated: true))
        let stoppedOutcome = await stopped.value
        let reportedStoppedHelper = stoppedOutcome == BrowserRoutedLaunchError.processExited.diagnosis
        let excludedFromRecents = NSWorkspace.shared.routedRecentItemsOptions.allSatisfy { !$0 }
        guard reportedStoppedHelper && excludedFromRecents else {
            FileHandle.standardError.write(Data("terminated helper rejected=\(reportedStoppedHelper), recent items disabled=\(excludedFromRecents)\n".utf8))
            exit(1)
        }
        print("PASS package refusal, duplicate-click suppression, independent modes, relaunch after failure, redacted OS rejection, returned PID, bundle and path controls, terminated helper rejection and recent-items exclusion")
        if #available(macOS 15, *) { await checkSetupLaunch() }
    }

    static func checkSetupLaunch() async {
        let workspace = NSWorkspace.shared
        let previousCalls = workspace.calls
        do { try await BrowserRouteFilterSetup.open(); fatalError("unbound setup opened") }
        catch { precondition(workspace.calls == previousCalls) }
        ReviewedRouteFilterSetup.supplied.withLock { $0 = true }
        for (pathMatches, alreadyExited) in [(false, false), (true, true), (true, false)] {
            let task = Task { try await BrowserRouteFilterSetup.open() }
            let deadline = ContinuousClock.now.advanced(by: .seconds(2))
            while workspace.waits["setup"] == nil && ContinuousClock.now < deadline { await Task.yield() }
            guard let pending = workspace.waits.removeValue(forKey: "setup") else { fatalError("missing setup launch") }
            do { try await BrowserRouteFilterSetup.open() } catch { fatalError("overlapping open failed") }
            pending.resume(returning: .init(bundleURL: pathMatches ? ReviewedRouteFilterSetup.host : URL(fileURLWithPath: "/other.app"),
                                            bundleIdentifier: ReviewedRouteFilterSetup.hostIdentifier, isTerminated: alreadyExited))
            switch await task.result {
            case .success: precondition(pathMatches && !alreadyExited)
            case .failure: precondition(!pathMatches || alreadyExited)
            }
        }
        do { try await BrowserRouteFilterSetup.open() } catch { fatalError("could not reuse setup") }
        precondition(workspace.calls == previousCalls + ["setup", "setup", "setup"])
        print("PASS unbound setup refused, explicit setup-only arguments, other installation refused, overlapping requests coalesced, same running setup reused")
    }
}

#endif
