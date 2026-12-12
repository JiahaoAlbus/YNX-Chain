import AppKit

// Model only the modal choice and system setup boundary. No system settings,
// installed application, website or personal profile is accessed by this probe.
@MainActor final class NSAlert {
    static var response = NSApplication.ModalResponse.alertSecondButtonReturn
    static var shown: [(buttons: [String], detail: String)] = []
    var messageText = ""
    var informativeText = ""
    var buttons: [String] = []
    func addButton(withTitle title: String) { buttons.append(title) }
    func runModal() -> NSApplication.ModalResponse {
        Self.shown.append((buttons, informativeText))
        return Self.response
    }
}

@MainActor enum BrowserRouteFilterSetup {
    enum Failure: LocalizedError {
        case unbound
        var errorDescription: String? { "Owned QA: setup component binding was rejected." }
    }
    static var supplied = false
    static var requests = 0
    static var fail = false
    static func isSupplied(in bundle: Bundle) -> Bool { supplied }
    static func open() async throws {
        requests += 1
        if fail { throw Failure.unbound }
    }
}

@MainActor final class ActualSettingsController: NSObject {
    struct Window { var isKeyWindow = true }
    struct Provider { let name = "Owned QA search" }
    var window = Window()
    let searchProvider = Provider()
    var closedWindow = false
    var terminatingApp = false
    var searchChanges = 0
    var clearRequests = 0
    var notices: [(title: String, message: String)] = []
    func setSearchProvider() { searchChanges += 1 }
    func clearData() { clearRequests += 1 }
    func showBoundary(title: String, message: String) { notices.append((title, message)) }
}

@main @MainActor enum BrowserSettingsProbe {
    static var checks: [String: Bool] = [:]
    static func check(_ value: Bool, _ label: String) throws {
        checks[label] = value
        if !value { throw NSError(domain: label, code: 1) }
    }
    static func settle() async throws { try await Task.sleep(for: .milliseconds(20)) }
    static func run() async throws {
        let c = ActualSettingsController()
        let originalButtons = ["Search Settings", "Cancel", "Clear Browsing Data"]
        c.showSettingsFixture()
        try await settle()
        try check(NSAlert.shown.last?.buttons == originalButtons, "missing-component-keeps-original-buttons")
        try check(NSAlert.shown.last?.detail.contains("This Browser build does not include Route Filter Setup.") == true,
                  "missing-component-reason-visible")
        try check(BrowserRouteFilterSetup.requests == 0, "opening-unbound-settings-does-not-request-setup")

        BrowserRouteFilterSetup.supplied = true
        c.showSettingsFixture()
        try await settle()
        try check(NSAlert.shown.last?.buttons == originalButtons + ["Route Filter Setup…"],
                  "supplied-component-adds-fourth-button")
        try check(BrowserRouteFilterSetup.requests == 0, "opening-or-cancelling-settings-does-not-request-setup")

        NSAlert.response = .alertFirstButtonReturn
        c.showSettingsFixture()
        NSAlert.response = .alertThirdButtonReturn
        c.showSettingsFixture()
        try await settle()
        try check(c.searchChanges == 1 && c.clearRequests == 1 && BrowserRouteFilterSetup.requests == 0,
                  "original-search-and-clear-actions-retain-indices")

        NSAlert.response = .init(rawValue: NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + 3)
        c.showSettingsFixture()
        try await settle()
        try check(BrowserRouteFilterSetup.requests == 1 && c.notices.isEmpty,
                  "explicit-fourth-choice-alone-opens-setup")
        BrowserRouteFilterSetup.fail = true
        c.showSettingsFixture()
        try await settle()
        try check(BrowserRouteFilterSetup.requests == 2
                  && c.notices.last?.message == BrowserRouteFilterSetup.Failure.unbound.localizedDescription,
                  "setup-error-preserves-localized-reason")

        BrowserRouteFilterSetup.supplied = false
        c.openSetupFixture()
        try await settle()
        try check(BrowserRouteFilterSetup.requests == 2
                  && c.notices.last?.message.contains("This Browser build does not include Route Filter Setup.") == true,
                  "direct-unbound-action-does-not-request-system-setup")
        BrowserRouteFilterSetup.supplied = true
        c.window.isKeyWindow = false
        c.openSetupFixture()
        c.window.isKeyWindow = true
        c.closedWindow = true
        c.openSetupFixture()
        c.closedWindow = false
        c.terminatingApp = true
        c.openSetupFixture()
        c.terminatingApp = false
        try await settle()
        try check(BrowserRouteFilterSetup.requests == 2, "inactive-closed-terminating-window-does-not-open-setup")
        c.openSetupFixture()
        c.closedWindow = true
        try await settle()
        try check(BrowserRouteFilterSetup.requests == 2, "window-close-before-task-does-not-open-setup")
    }
    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do {
                try await run()
                emit(status: "PASS")
                exit(0)
            } catch {
                emit(status: "FAIL")
                FileHandle.standardError.write(Data((String(describing: error) + "\n").utf8))
                exit(1)
            }
        }
        NSApplication.shared.run()
    }
    static func emit(status: String) {
        let data = try! JSONSerialization.data(withJSONObject: ["status": status, "checks": checks], options: [.sortedKeys])
        print("RESULT " + String(decoding: data, as: UTF8.self))
    }
}
