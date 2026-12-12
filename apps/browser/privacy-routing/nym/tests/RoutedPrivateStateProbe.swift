import AppKit

// AppKit controls/editors are real. Route, WebKit and download transports are inert seams.
enum PrivacyRouteMode: String { case tor, nym }
enum PrivacyRouteError: Error { case blocked, unsafeTarget }
final class PrivacyRouteSession {}
struct PrivacyRouteReadiness {
    struct Check {
        enum State { case failed, ready, blocked }
        let state: State
        let reason: String
    }
}
enum PrivacyRouteWebTarget {
    static func allowsDownloadRedirect(from: URL?, to: URL, mode: PrivacyRouteMode) -> Bool { false }
    static func resolveAddressInput(_ input: String, mode: PrivacyRouteMode) throws -> URL {
        URL(string: input)!
    }
}
final class WKNavigation: NSObject {}
final class WKBackForwardListItem { let url = URL(string: "https://fixture.invalid/document")! }
final class History { var currentItem: WKBackForwardListItem? = WKBackForwardListItem() }
@MainActor final class WKWebView: NSView {
    var url: URL? = URL(string: "https://fixture.invalid/document")
    var title: String? = "Fixture"
    let backForwardList = History()
    weak var navigationDelegate: AnyObject?
    weak var uiDelegate: AnyObject?
    var stops = 0
    func stopLoading() { stops += 1 }
}
@MainActor final class WKDownload {
    enum RedirectPolicy { case allow, cancel }
    weak var delegate: AnyObject?
    var cancels = 0
    var completion: (@MainActor (Data?) -> Void)?
    func cancel(_ callback: @escaping @MainActor (Data?) -> Void) {
        cancels += 1
        completion = callback
    }
    func completeCancellation() {
        let callback = completion
        completion = nil
        callback?(nil)
    }
}
@MainActor final class RoutedDownloadFileLease {
    var cleanupFailure: String?
    var revokes = 0
    func revoke() { revokes += 1 }
    func cancelTransport(_ action: (@escaping @MainActor @Sendable () -> Void) -> Void) { action({}) }
}
@MainActor final class BrowserDownloadDecision { func cancel() {} }
@MainActor final class BrowserDownloadDecisionLedger { func close() {} }
@MainActor final class Protection {
    var closes = 0
    var onClose: (() -> Void)?
    func close() {
        closes += 1
        onClose?()
    }
    func registerDownload(_ download: WKDownload) throws -> UInt64 { 1 }
    func forgetDownload(_ download: WKDownload) {}
}
@MainActor final class Retry {
    var isPending = true
    var canRetry = false
    func clear() { isPending = false }
    func discard(_ navigation: WKNavigation?) {}
    func matches(_ navigation: WKNavigation?) -> Bool { false }
    func failed(_ navigation: WKNavigation?) {}
}

// PRODUCT_RETIREMENT

@MainActor final class Page: NSObject {
    let pageLoading = RoutedPageLoadingState()
    var loadingObservation: NSKeyValueObservation?
    func updateLoadingControl() {}
    let view: NSView = CommandLine.arguments.contains("--before") ? NSView() : NSStackView()
    let address = NSTextField()
    let status = NSTextField(labelWithString: "")
    let checkResultsButton = NSButton()
    let protection = Protection()
    let session: AnyObject = PrivacyRouteSession()
    let mode: PrivacyRouteMode
    weak var window: NSWindow?
    var web: WKWebView? = WKWebView()
    var blocked = false
    let addressGETRetry = Retry()
    var provisionalSearchNavigation: WKNavigation? = WKNavigation()
    var activeNavigation: ObjectIdentifier? = ObjectIdentifier(WKNavigation())
    var downloadNavigation: ObjectIdentifier? = ObjectIdentifier(WKNavigation())
    var requestedURL: URL? = URL(string: "https://fixture.invalid/private-draft")
    var displayedDocument: (item: WKBackForwardListItem, navigation: WKNavigation, status: Int?, searchContext: Bool)?
    var searchRequestContext = true
    var searchNavigationPending = true
    var siteResponseStatus: Int? = 202
    var searchObservation: Task<Void, Never>?
    var searchGeneration = UUID()
    var searchObservationFinished = true
    var reconnectButton: NSButton?
    var onReconnectRequested: (@MainActor () -> Void)?
    var onRetiredDownloadActivity: (@MainActor () -> Void)?
    let destinationDecisions = BrowserDownloadDecisionLedger()
    var destinationTickets: [ObjectIdentifier: BrowserDownloadDecision] = [:]
    var tickets: [ObjectIdentifier: UInt64] = [:]
    var files: [ObjectIdentifier: RoutedDownloadFileLease] = [:]
    var downloads: [ObjectIdentifier: WKDownload] = [:]
    var panels: [ObjectIdentifier: NSSavePanel] = [:]
    let downloadRetirement = RoutedDownloadRetirement()
    var requestedLoads = 0
    var recordedSearches = 0

    init(_ mode: PrivacyRouteMode, window: NSWindow) {
        self.mode = mode
        self.window = window
        super.init()
        address.frame = NSRect(x: 0, y: 0, width: 380, height: 26)
        address.stringValue = "synthetic-private-draft"
        if let root = view as? NSStackView { root.orientation = .vertical }
        appendControl(address)
        appendControl(web!)
        window.contentView = view
        displayedDocument = (WKBackForwardListItem(), WKNavigation(), 200, true)
        searchObservation = Task { try? await Task.sleep(for: .seconds(10)) }
    }
    func appendControl(_ control: NSView) {
        if let root = view as? NSStackView { root.addArrangedSubview(control) }
        else { view.addSubview(control) }
    }
    func authorize(_ request: URLRequest) throws { throw PrivacyRouteError.blocked }
    func authorizeProtection() throws { throw PrivacyRouteError.blocked }
    func navigate(_ request: URLRequest, in web: WKWebView, retryableAddressGET: Bool) throws { requestedLoads += 1 }
    func isSearchWebsite(_ url: URL) -> Bool { true }
    func isSearchResultEndpoint(_ url: URL) -> Bool { true }
    var searchResponseIssue: PrivacyRouteReadiness.Check? { nil }
    func recordSearchAvailability(_ check: PrivacyRouteReadiness.Check) { recordedSearches += 1 }
    func observeSearchWebsite(_ url: URL) {}

    // PRODUCT_METHODS

    func lateDownloadRedirect(_ download: WKDownload) -> WKDownload.RedirectPolicy? {
        let url = URL(string: "https://fixture.invalid/late-redirect")!
        let response = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!
        var result: WKDownload.RedirectPolicy?
        self.download(download, willPerformHTTPRedirection: response, newRequest: URLRequest(url: url)) { result = $0 }
        return result
    }
    func lateLoad() { load("https://fixture.invalid/late") }
    func reconnect() { requestReconnect() }
    func downloadReturn(_ navigation: WKNavigation) { restoreDisplayedDocument(navigation) }
    func register(_ download: WKDownload) { accept(download) }
    func lateCallbacks(_ web: WKWebView, navigation: WKNavigation, generation: UUID) {
        webView(web, didFinish: navigation)
        navigationFailed(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut), navigation: navigation)
        restoreDisplayedDocument(navigation)
        completeSearchObservation(.init(state: .ready, reason: "late-fixture"), status: "late", url: web.url!, generation: generation, navigation: ObjectIdentifier(navigation))
    }
}

@MainActor final class UndoOwner: NSObject, NSWindowDelegate {
    let manager = UndoManager()
    var value = 1
    override init() {
        super.init()
        manager.groupsByEvent = false
        manager.beginUndoGrouping()
        manager.registerUndo(withTarget: self) { $0.value = 0 }
        manager.endUndoGrouping()
    }
    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? { manager }
}

@main struct Main {
    @MainActor static func main() async throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let before = CommandLine.arguments.contains("--before")
        var checks: [String] = []
        func check(_ value: Bool, _ name: String) {
            if !value { fatalError(name) }
            checks.append(name)
        }
        func hiddenWindow() -> NSWindow {
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            return window
        }
        if CommandLine.arguments.contains("--address-editing-only") {
            var rows: [[String: Any]] = []
            for mode in [PrivacyRouteMode.tor, .nym] {
                for callback in ["finish", "download-return"] {
                    for input in ["draft", "composition", "composition-same-value", "ended-draft", "idle", "other-control"] {
                        let window = hiddenWindow()
                        let page = Page(mode, window: window)
                        let web = page.web!
                        let navigation = WKNavigation()
                        let originalURL = URL(string: "https://fixture.invalid/pending")!
                        let finalURL = callback == "finish"
                            ? URL(string: "https://fixture.invalid/final")! : web.backForwardList.currentItem!.url
                        page.requestedURL = originalURL
                        page.address.stringValue = originalURL.absoluteString
                        page.searchNavigationPending = false
                        page.activeNavigation = ObjectIdentifier(navigation)
                        page.downloadNavigation = ObjectIdentifier(navigation)
                        page.displayedDocument = (web.backForwardList.currentItem!, WKNavigation(), 200, false)
                        web.url = finalURL
                        var editor: NSTextView?
                        var editingUndo: UndoManager?
                        var other: NSTextField?
                        if input == "draft" || input.hasPrefix("composition") {
                            page.address.selectText(nil)
                            guard let fieldEditor = page.address.currentEditor() as? NSTextView else {
                                throw NSError(domain: "AddressEditingFixture", code: 1)
                            }
                            editor = fieldEditor
                            if input.hasPrefix("composition") {
                                let composing = input == "composition" ? "下一条网址" : originalURL.absoluteString
                                fieldEditor.setMarkedText(composing, selectedRange: NSRange(location: 3, length: 0),
                                    replacementRange: NSRange(location: 0, length: fieldEditor.string.utf16.count))
                                guard fieldEditor.hasMarkedText() else { throw NSError(domain: "AddressEditingFixture", code: 2) }
                            } else {
                                fieldEditor.string = "next-draft-before-edit"
                                guard let undo = fieldEditor.undoManager else {
                                    throw NSError(domain: "AddressEditingFixture", code: 3)
                                }
                                undo.groupsByEvent = false
                                undo.beginUndoGrouping()
                                fieldEditor.insertText("next-unsubmitted-draft",
                                    replacementRange: NSRange(location: 0, length: fieldEditor.string.utf16.count))
                                undo.endUndoGrouping()
                                editingUndo = undo
                                fieldEditor.setSelectedRange(NSRange(location: 4, length: 5))
                            }
                        } else if input == "ended-draft" {
                            page.address.stringValue = "next-ended-unsubmitted-draft"
                        } else if input == "other-control" {
                            let field = NSTextField(string: "other-unsubmitted-draft")
                            page.appendControl(field)
                            field.selectText(nil)
                            field.currentEditor()?.string = "other-live-edit"
                            other = field
                        }
                        let model = page.address.stringValue
                        let text = editor?.string
                        let marked = editor?.markedRange()
                        let selection = editor?.selectedRange()
                        let otherText = other?.currentEditor()?.string
                        if callback == "finish" { page.webView(web, didFinish: navigation) }
                        else { page.downloadReturn(navigation) }
                        let editing = input == "draft" || input.hasPrefix("composition")
                        let keepDraft = editing || (input == "ended-draft" && callback == "download-return")
                        let expectedModel = keepDraft ? model : finalURL.absoluteString
                        let preserved = page.address.stringValue == expectedModel &&
                            (!editing || (editor?.string == text && editor?.markedRange() == marked &&
                                editor?.selectedRange() == selection && page.address.currentEditor() === editor)) &&
                            (other == nil || other?.currentEditor()?.string == otherText)
                        rows.append(["name": "\(mode)-\(callback)-\(input)", "passed": preserved,
                                     "actualFieldEditor": editing, "actualMarkedText": input.hasPrefix("composition"),
                                     "modelPreservedOrUpdated": page.address.stringValue == expectedModel])
                        if let undo = editingUndo {
                            var undoPreserved = false
                            if preserved && undo.canUndo {
                                undo.undo()
                                let undone = editor?.string == "next-draft-before-edit"
                                if undo.canRedo { undo.redo() }
                                undoPreserved = undone && editor?.string == text
                            }
                            rows.append(["name": "\(mode)-\(callback)-active-input-undo-redo", "passed": undoPreserved])
                        }
                        // Retirement remains stronger than the editor-preservation rule.
                        page.block("address-fixture-first-cause")
                        let firstStatus = page.status.stringValue
                        page.lateCallbacks(web, navigation: navigation, generation: page.searchGeneration)
                        page.block("late-cause")
                        let retired = page.address.stringValue.isEmpty && page.address.currentEditor() == nil &&
                            (editor == nil || editor?.string.isEmpty == true) && page.requestedURL == nil &&
                            page.status.stringValue == firstStatus && page.protection.closes == 1 &&
                            (other == nil || other?.currentEditor()?.string == otherText)
                        rows.append(["name": "\(mode)-\(callback)-\(input)-retirement", "passed": retired])
                        var reconnects = 0
                        page.onReconnectRequested = { reconnects += 1 }
                        page.reconnect()
                        rows.append(["name": "\(mode)-\(callback)-\(input)-explicit-reconnect",
                                     "passed": reconnects == 1 && page.web == nil && page.address.stringValue.isEmpty])
                        _ = other?.abortEditing()
                        window.close()
                    }
                }
            }
            let result: [String: Any] = ["passed": rows.allSatisfy { $0["passed"] as? Bool == true },
                "cases": rows, "actualAppKitEditors": true, "actualWebKit": false,
                "publicNetwork": false, "visibleWindows": app.windows.filter(\.isVisible).count,
                "qualification": false, "scope": "actual product finish/download-return/block methods with inert WebKit and real AppKit editors"]
            print(String(decoding: try JSONSerialization.data(withJSONObject: result, options: .sortedKeys), as: UTF8.self))
            return
        }
        for mode in [PrivacyRouteMode.tor, .nym] {
            let window = hiddenWindow()
            let page = Page(mode, window: window)
            let other = NSTextField(string: "same-window-other-control")
            page.appendControl(other)
            let undo = UndoOwner()
            window.delegate = undo
            let ordinary = hiddenWindow()
            let ordinaryField = NSTextField(string: "ordinary-draft")
            ordinary.contentView = ordinaryField
            let ordinaryUndo = UndoOwner()
            ordinary.delegate = ordinaryUndo
            ordinaryField.selectText(nil)
            let ordinaryEditor = ordinaryField.currentEditor()!
            ordinaryEditor.string = "ordinary-in-progress"
            page.address.selectText(nil)
            guard let editor = page.address.currentEditor() as? NSTextView else { fatalError("real-address-editor-missing") }
            editor.string = "synthetic-private-before-edit"
            let addressUndo = editor.undoManager!
            addressUndo.groupsByEvent = false
            addressUndo.beginUndoGrouping()
            editor.insertText("synthetic-private-in-progress", replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
            addressUndo.endUndoGrouping()
            check(addressUndo.canUndo, "\(mode)-address-editing-undo-available")
            addressUndo.undo()
            check(editor.string == "synthetic-private-before-edit", "\(mode)-address-editing-undo-works")
            addressUndo.redo()
            check(editor.string == "synthetic-private-in-progress", "\(mode)-address-editing-redo-works")
            check(!window.isVisible && !ordinary.isVisible, "\(mode)-hidden-real-AppKit")
            let oldWeb = page.web!
            let oldNavigation = WKNavigation()
            let oldGeneration = page.searchGeneration
            let observation = page.searchObservation!
            let download = WKDownload()
            let lateDownload = WKDownload()
            page.register(download)
            let file = RoutedDownloadFileLease()
            page.files[ObjectIdentifier(download)] = file
            var closeSawClearedReferences = false
            var closePrecededUI = false
            var retiredActivity = 0
            page.onRetiredDownloadActivity = { retiredActivity += 1 }
            let otherBefore = other.stringValue
            let ordinaryModelBefore = ordinaryField.stringValue
            let ordinaryEditorBefore = ordinaryEditor.string
            page.protection.onClose = {
                closeSawClearedReferences = page.blocked && page.web == nil && page.requestedURL == nil && page.provisionalSearchNavigation == nil && page.activeNavigation == nil && page.displayedDocument == nil && !page.searchRequestContext && !page.searchNavigationPending && page.siteResponseStatus == nil
                closePrecededUI = editor.string == "synthetic-private-in-progress" && page.address.isEnabled && !page.checkResultsButton.isHidden
                page.register(lateDownload)
                page.lateCallbacks(oldWeb, navigation: oldNavigation, generation: oldGeneration)
            }
            // Alternate the actual protection-layer removal ordering across both modes.
            let originalClose = page.protection.onClose
            page.protection.onClose = {
                if mode == .nym { oldWeb.removeFromSuperview() }
                originalClose?()
            }
            page.block("fixture-first-cause")
            if before {
                check(!page.address.stringValue.isEmpty && page.requestedURL != nil && page.searchRequestContext && page.searchNavigationPending && page.siteResponseStatus == 202, "\(mode)-BEFORE-retained-private-input-and-references")
                check(page.address.stringValue.contains("synthetic-private"), "\(mode)-BEFORE-retained-address-model")
            } else {
                check(closeSawClearedReferences && closePrecededUI, "\(mode)-kill-switch-before-AppKit-cleanup")
                check(page.address.stringValue.isEmpty && editor.string.isEmpty && page.address.currentEditor() == nil && !page.address.isEnabled, "\(mode)-model-and-real-editor-cleared")
                check(page.requestedURL == nil && page.displayedDocument == nil && page.activeNavigation == nil && page.downloadNavigation == nil && page.provisionalSearchNavigation == nil && !page.searchRequestContext && !page.searchNavigationPending && page.siteResponseStatus == nil, "\(mode)-route-references-cleared")
            }
            check(page.web == nil && oldWeb.stops == 1 && oldWeb.superview == nil, "\(mode)-web-detached")
            check(observation.isCancelled && page.searchObservation == nil && page.searchGeneration != oldGeneration && page.checkResultsButton.isHidden, "\(mode)-search-observation-cancelled")
            check(download.cancels == 1 && lateDownload.cancels == 1 && retiredActivity == 1 && page.downloadRetirement.pendingCount == 2 && file.revokes > 0, "\(mode)-original-and-late-download-custody")
            let prematurelyClosed = await page.downloadRetirement.awaitClosure(timeout: .milliseconds(30))
            check(!prematurelyClosed, "\(mode)-pending-download-not-cleanup-success")
            download.completeCancellation()
            lateDownload.completeCancellation()
            let closed = await page.downloadRetirement.awaitClosure(timeout: .milliseconds(30))
            check(closed, "\(mode)-download-terminal-cleanup")
            let firstStatus = page.status.stringValue
            page.lateCallbacks(oldWeb, navigation: oldNavigation, generation: oldGeneration)
            page.lateLoad()
            let lateRedirectDecision = page.lateDownloadRedirect(lateDownload)
            check(lateRedirectDecision == .cancel, "\(mode)-late-download-redirect-still-cancelled")
            page.block("late-cause")
            if !before {
                check(page.status.stringValue == firstStatus && page.address.stringValue.isEmpty && page.requestedURL == nil && page.recordedSearches == 0 && page.requestedLoads == 0 && page.protection.closes == 1, "\(mode)-late-callbacks-preserve-first-cause")
            }
            check(other.stringValue == otherBefore && ordinaryField.stringValue == ordinaryModelBefore && ordinaryEditor.string == ordinaryEditorBefore, "\(mode)-other-controls-and-ordinary-editor-preserved")
            check(undo.manager.canUndo && ordinaryUndo.manager.canUndo, "\(mode)-window-undo-records-preserved")
            for _ in 0..<4 where undo.value != 0 && undo.manager.canUndo {
                undo.manager.undo()
                if !before { check(editor.string.isEmpty, "\(mode)-window-undo-cannot-restore-retired-address") }
            }
            ordinaryUndo.manager.undo()
            check(undo.value == 0 && ordinaryUndo.value == 0, "\(mode)-other-undo-actions-still-work")
            var reconnects = 0
            page.onReconnectRequested = { reconnects += 1 }
            page.reconnect()
            check(reconnects == 1, "\(mode)-explicit-reconnect-callback-preserved")
            _ = ordinaryField.abortEditing()
            window.close()
            ordinary.close()

            let otherWindow = hiddenWindow()
            let inactivePage = Page(mode, window: otherWindow)
            let activeOther = NSTextField(string: "other-model")
            inactivePage.appendControl(activeOther)
            activeOther.selectText(nil)
            let otherEditor = activeOther.currentEditor()!
            otherEditor.string = "other-in-progress"
            check(inactivePage.address.currentEditor() == nil, "\(mode)-address-not-editor-owner")
            inactivePage.block("inactive-address")
            check(activeOther.currentEditor() === otherEditor && otherEditor.string == "other-in-progress" && activeOther.isEnabled, "\(mode)-same-window-active-other-editor-preserved")
            _ = activeOther.abortEditing()
            otherWindow.close()
        }
        let result: [String: Any] = ["passed": true, "before": before, "checks": checks, "actualAppKitEditors": true, "actualWebKit": false, "publicNetwork": false, "visibleWindows": app.windows.filter(\.isVisible).count, "qualification": false, "rootContainer": before ? "plain-NSView-to-isolate-input-retention" : "real-NSStackView"]
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
        print(String(decoding: data, as: UTF8.self))
    }
}
