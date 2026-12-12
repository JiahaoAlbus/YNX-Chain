import AppKit
import WebKit

private struct ProbeFailure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

@main @MainActor private final class PageFindProbe: NSObject, WKNavigationDelegate {
    private let finder = BrowserPageFinder()
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 400),
                                  styleMask: .borderless, backing: .buffered, defer: false)
    private let host = NSView(frame: NSRect(x: 0, y: 0, width: 720, height: 400))
    private var loaded = false

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let probe = PageFindProbe()
        Task {
            do {
                try await probe.run()
                print("PASS: live find, next, previous, wrap, no match, close and page isolation")
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("FAIL: \(error)\n".utf8))
                exit(1)
            }
        }
        app.run()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = true }

    private func wait(_ description: String, until condition: () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while try await !condition() {
            if ContinuousClock.now >= deadline { throw ProbeFailure(description) }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    private func controls(in view: NSView) -> [NSView] {
        view.subviews.flatMap { [$0] + controls(in: $0) }
    }

    private func field() throws -> NSTextField {
        guard let root = window.contentView,
              let input = controls(in: root).compactMap({ $0 as? NSTextField })
                .first(where: { $0.placeholderString == "Find on Page" }) else { throw ProbeFailure("Missing find field") }
        return input
    }

    private func type(_ value: String, in field: NSTextField) throws -> NSTextView {
        guard window.makeFirstResponder(field), let editor = field.currentEditor() as? NSTextView else {
            throw ProbeFailure("No active find field editor")
        }
        editor.selectAll(nil)
        editor.insertText(value, replacementRange: editor.selectedRange())
        return editor
    }

    private func selectedParagraph(_ page: WKWebView) async throws -> String {
        try await page.evaluateJavaScript("document.getSelection()?.anchorNode?.parentElement?.id ?? ''") as? String ?? ""
    }

    private func run() async throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let page = WKWebView(frame: host.bounds, configuration: config)
        page.navigationDelegate = self
        window.contentView!.addSubview(host)
        host.addSubview(page)
        page.loadHTMLString("<p id='first'>Harbor</p><p id='second' style='margin-top:100vh'>HARBOR</p>", baseURL: nil)
        try await wait("Local page did not load") { self.loaded }

        finder.show(in: page, anchoredTo: host)
        let input = try field()
        _ = try type("harbor", in: input)
        try await wait("First match was not selected") { try await self.selectedParagraph(page) == "first" }
        finder.move(in: page, anchoredTo: host, backwards: false)
        try await wait("Next did not select second occurrence") { try await self.selectedParagraph(page) == "second" }
        finder.move(in: page, anchoredTo: host, backwards: false)
        try await wait("Next did not wrap") { try await self.selectedParagraph(page) == "first" }
        finder.move(in: page, anchoredTo: host, backwards: true)
        try await wait("Previous did not wrap") { try await self.selectedParagraph(page) == "second" }

        _ = try type("unmatched phrase", in: input)
        try await wait("Missing no-match feedback") {
            self.controls(in: self.window.contentView!).compactMap { $0 as? NSTextField }.contains { $0.stringValue == "No matches" }
        }

        let otherPage = WKWebView(frame: host.bounds, configuration: config)
        finder.dismissIfSearching(in: otherPage)
        guard try field() === input else { throw ProbeFailure("A background page closed the find bar") }
        finder.dismissUnlessSearching(in: otherPage)
        guard (try? field()) == nil else { throw ProbeFailure("Find bar survived leaving its page") }
        finder.show(in: page, anchoredTo: host)
        let fresh = try field()
        guard fresh.stringValue.isEmpty else { throw ProbeFailure("Old query restored on a new session") }
        let editor = try type("harbor", in: fresh)
        editor.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        guard (try? field()) == nil else { throw ProbeFailure("Escape did not close the bar") }
        try await Task.sleep(for: .milliseconds(200))
        guard (try? field()) == nil else { throw ProbeFailure("Pending search reopened the bar") }
    }
}
