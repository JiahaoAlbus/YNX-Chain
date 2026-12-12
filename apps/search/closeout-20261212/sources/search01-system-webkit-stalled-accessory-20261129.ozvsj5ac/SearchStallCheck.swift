import AppKit
import WebKit
import Darwin

@main @MainActor
enum SearchStallCheck {
    static func evaluate(_ view: WKWebView, _ script: String) async throws -> Any? {
        try await view.evaluateJavaScript(script)
    }
    static func wait(_ view: WKWebView, for condition: String, stage: String) async throws {
        let end = ContinuousClock.now.advanced(by: .seconds(18))
        while ContinuousClock.now < end {
            if let ready = try? await evaluate(view, condition) as? Bool, ready { return }
            try await Task.sleep(for: .milliseconds(80))
        }
        let snapshot = try? await evaluate(view, "JSON.stringify({committed:history.state?.ynxSearchNavigation,draft:document.querySelector('#query')?.value,rows:document.querySelectorAll('#results article').length,hidden:document.hidden,status:document.querySelector('#state')?.innerText})")
        print("Observed DOM at deadline", snapshot ?? "no snapshot")
        throw NSError(domain: "SearchStallCheck", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out during " + stage])
    }
    static func main() async {
        do {
            guard CommandLine.arguments.count == 2,
                  let url = URL(string: CommandLine.arguments[1]), url.host == "127.0.0.1",
                  url.scheme == "http", url.port != nil else { throw URLError(.badURL) }
            NSApplication.shared.setActivationPolicy(.accessory)
            NSApplication.shared.finishLaunching()
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 800), configuration: configuration)
            // The production Retry deliberately ignores hidden documents.
            // Keep only this isolated test view visible, without activating or
            // controlling any user application or window.
            let panel = NSPanel(contentRect: NSRect(x: 24, y: 24, width: 1000, height: 800),
                                styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.title = "Owned local Search transport verification"
            panel.isReleasedWhenClosed = false
            panel.hidesOnDeactivate = false
            panel.contentView = view
            panel.orderFront(nil)
            defer { view.stopLoading(); panel.orderOut(nil); panel.close() }
            view.load(URLRequest(url: url))
            try await wait(view, for: "document.querySelector('#source')?.options.length === 3 && typeof document.querySelector('#search-form').onsubmit === 'function'", stage: "initialization")
            try await wait(view, for: "document.hidden === false", stage: "isolated view visibility")
            // Select the existing language UI, rather than assuming host locale.
            _ = try await evaluate(view, "document.querySelector('#locale').value='en'; document.querySelector('#locale').dispatchEvent(new Event('change')); true")
            let started = ContinuousClock.now
            _ = try await evaluate(view, "document.querySelector('#query').value='amberflow'; document.querySelector('#search-form').requestSubmit(); true")
            try await wait(view, for: "document.querySelector('#state h3')?.textContent === 'Searching authorized sources…'", stage: "search submission")
            print("Submitted amberflow through the original form; waiting for real loopback response timeout.")
            try await wait(view, for: "document.querySelector('#state h3')?.textContent === 'Search is unavailable' && document.querySelector('#state button')?.textContent === 'Retry' && document.querySelectorAll('#results article').length === 0", stage: "native fetch timeout")
            let elapsed = started.duration(to: ContinuousClock.now)
            guard elapsed >= .seconds(9) else { throw NSError(domain: "SearchStallCheck", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failure was earlier than the expected native transport timeout"]) }
            print("Original fetch became retryable after", elapsed)
            _ = try await evaluate(view, "const input=document.querySelector('#query'); input.value='UNSUBMITTED_SYSTEM_WK_DRAFT'; input.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#state button').click(); true")
            try await wait(view, for: "document.querySelectorAll('#results article').length === 10 && document.querySelector('#query').value === 'UNSUBMITTED_SYSTEM_WK_DRAFT' && history.state?.ynxSearchNavigation?.query === 'amberflow' && document.querySelector('#external-opt-in').checked === false", stage: "Retry against the original service")
            try await Task.sleep(for: .milliseconds(150))
            guard await (try evaluate(view, "document.querySelector('#query').value === 'UNSUBMITTED_SYSTEM_WK_DRAFT' && document.querySelectorAll('#results article').length === 10")) as? Bool == true else { throw NSError(domain: "SearchStallCheck", code: 3, userInfo: [NSLocalizedDescriptionKey: "Retry overwrote the unsubmitted draft or lost results"]) }
            print("PASS Retry loaded ten original-service results for amberflow; unsubmitted draft retained and external opt-in off.")
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            Darwin.exit(1)
        }
    }
}
