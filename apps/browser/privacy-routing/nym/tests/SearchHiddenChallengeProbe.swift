import AppKit
import WebKit

/// Owned, nonvisible WebKit DOM only. No remote navigation, challenge solving or route authority.
@MainActor final class LocalDocument: NSObject, WKNavigationDelegate {
    let web: WKWebView
    var loaded: CheckedContinuation<Void, Error>?
    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        super.init()
        web.navigationDelegate = self
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == "about" ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded?.resume(); loaded = nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loaded?.resume(throwing: error); loaded = nil
    }
    func begin() async throws {
        try await withCheckedThrowingContinuation { continuation in
            loaded = continuation
            web.loadHTMLString("<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><body></body>", baseURL: nil)
        }
    }
}

@main @MainActor enum SearchHiddenChallengeProbe {
    static func observationWorld(_ source: String, after scriptEnd: String.Index) throws -> WKContentWorld {
        guard let call = source.range(of: "web.evaluateJavaScript(script", range: scriptEnd..<source.endIndex),
              let closure = source[call.lowerBound...].firstIndex(of: "{") else {
            throw NSError(domain: "SearchWorldCall", code: 1)
        }
        let expression = source[call.lowerBound..<closure].filter { !$0.isWhitespace }
        if expression == "web.evaluateJavaScript(script,in:nil,in:.defaultClient)" { return .defaultClient }
        if expression == "web.evaluateJavaScript(script)" { return .page }
        throw NSError(domain: "SearchWorldCall", code: 2) // Unknown API must not silently pick a world.
    }

    static func worldIsolation(_ document: LocalDocument, script: String, world: WKContentWorld) async throws -> Bool {
        // A page library owns a local routing URL class and a DOM-query wrapper. These
        // are fixture compatibility changes, never injected into an external website.
        _ = try await document.web.evaluateJavaScript("""
        window.__fixtureQueries = 0;
        const originalQueryAll = document.querySelectorAll.bind(document);
        document.querySelectorAll = function(selector) {
          window.__fixtureQueries += 1;
          return originalQueryAll(selector);
        };
        window.URL = class LocalRouteURL {
          constructor(value) { this.route = String(value); }
        };
        true; // Return a bridgeable setup result, not the page's constructor object.
        """, in: nil, contentWorld: .page)
        var rows: [[String: Any]] = []
        func setDocument(_ html: String) async throws {
            _ = try await document.web.callAsyncJavaScript("document.body.innerHTML = html; return true",
                arguments: ["html": html], in: nil, contentWorld: .page)
        }
        func inspect(_ name: String, challenge expected: Bool) async throws {
            let observation = try await document.web.evaluateJavaScript(script, in: nil, contentWorld: world)
            guard let value = observation as? [String: Any] else { throw NSError(domain: "SearchWorldDOM", code: 1) }
            guard let challenge = value["challenge"] as? Bool else { throw NSError(domain: "SearchWorldDOM", code: 2) }
            guard let results = value["results"] as? Int else { throw NSError(domain: "SearchWorldDOM", code: 3) }
            rows.append(["name": name, "challenge": challenge, "results": results,
                         "expectedChallenge": expected, "expectedResults": 1,
                         "passed": challenge == expected && results == 1])
        }
        let result = "<a class='result__a' href='https://example.invalid/'>Public offline result</a>"
        try await setDocument("<form id='challenge-form'>Manual verification</form>" + result)
        try await inspect("visible-challenge-takes-priority", challenge: true)
        try await setDocument(result)
        try await inspect("ordinary-visible-result", challenge: false)
        try await setDocument("<form id='challenge-form'>Manual verification</form>" + result)
        try await inspect("before-manual-document-update", challenge: true)
        // Only a static DOM update representing manual completion; no validation or submission.
        _ = try await document.web.evaluateJavaScript("document.getElementById('challenge-form').hidden = true",
                                                     in: nil, contentWorld: .page)
        try await inspect("same-document-after-manual-update", challenge: false)
        let queries = try await document.web.evaluateJavaScript("window.__fixtureQueries", in: nil, contentWorld: .page) as? Int
        let defaultClient = world === WKContentWorld.defaultClient
        let passed = rows.allSatisfy { $0["passed"] as? Bool == true } && defaultClient && queries == 0
        let report: [String: Any] = ["status": passed ? "PASS" : "FAIL",
            "world": defaultClient ? "defaultClient" : "page", "observations": rows,
            "pageQueryWrapperCalls": queries ?? -1, "actualWK": true,
            "nonPersistent": true, "visibleWindow": false, "network": false,
            "manualVerificationPerformed": false, "routeOrQualification": false]
        print(String(decoding: try JSONSerialization.data(withJSONObject: report, options: .sortedKeys), as: UTF8.self))
        return passed
    }

    static func main() async {
        do { exit(try await run()) }
        catch {
            let failure = error as NSError
            FileHandle.standardError.write(Data("Search DOM fixture failed: \(failure.domain) code \(failure.code).\n".utf8))
            exit(2)
        }
    }

    static func run() async throws -> Int32 {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let worldOnly = CommandLine.arguments.contains("--world-isolation-only")
        precondition(CommandLine.arguments.count == (worldOnly ? 3 : 2))
        let source = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
        let method = source.range(of: "private func inspectSearchDocument(")!
        let start = source.range(of: "let script = \"\"\"", range: method.upperBound..<source.endIndex)!
        let end = source.range(of: "\"\"\"", range: start.upperBound..<source.endIndex)!
        let script = String(source[start.upperBound..<end.lowerBound])
        let world = try observationWorld(source, after: end.upperBound)
        let document = LocalDocument()
        try await document.begin()
        defer { document.web.stopLoading(); document.web.navigationDelegate = nil }
        if worldOnly {
            return try await worldIsolation(document, script: script, world: world) ? 0 : 1
        }
        let cases: [(String, String, Bool)] = [
            ("visible-zero-height-form", "<form id='challenge-form'></form>", true),
            ("disabled-visible-challenge", "<form id='challenge-form'><fieldset disabled>Manual verification</fieldset></form>", true),
            ("hidden-form", "<form id='challenge-form' hidden>Completed</form>", false),
            ("display-none-form", "<form id='challenge-form' style='display:none'>Completed</form>", false),
            ("hidden-ancestor", "<section style='display:none'><form id='challenge-form'>Completed</form></section>", false),
            ("inherited-hidden", "<section style='visibility:hidden'><form id='challenge-form'>Completed</form></section>", false),
            ("visibility-restored-child", "<section style='visibility:hidden'><form id='challenge-form' style='visibility:visible'>Manual verification</form></section>", true),
            ("transparent-ancestor", "<section style='opacity:0'><form id='challenge-form'>Completed</form></section>", false),
            ("hidden-first-visible-second", "<form id='challenge-form' hidden>Completed</form><form action='/anomaly/'>Manual verification</form>", true)
        ]
        var rows: [[String: Any]] = []
        func inspect(_ name: String, expected: Bool) async throws {
            guard let result = try await document.web.evaluateJavaScript(script, in: nil, contentWorld: world) as? [String: Any],
                  let challenge = result["challenge"] as? Bool, let results = result["results"] as? Int else { throw CocoaError(.fileReadCorruptFile) }
            precondition(challenge == expected && results == 1, "Incorrect DOM classification: \(name)")
            rows.append(["name": name, "challenge": challenge, "results": results])
        }
        for (name, html, expected) in cases {
            _ = try await document.web.callAsyncJavaScript("document.body.innerHTML = html + '<a class=\"result__a\" href=\"https://example.invalid/\">Public offline result</a>'; return true",
                arguments: ["html": html], in: nil, contentWorld: .page)
            try await inspect(name, expected: expected)
        }
        _ = try await document.web.callAsyncJavaScript("document.body.innerHTML = '<form id=\"challenge-form\">Manual verification</form><a class=\"result__a\" href=\"https://example.invalid/\">Public offline result</a>'; return true", arguments: [:], in: nil, contentWorld: .page)
        try await inspect("before-user-completed-widget-update", expected: true)
        // Simulates only the page's DOM update after manual completion, never performs validation.
        _ = try await document.web.evaluateJavaScript("document.querySelector('#challenge-form').hidden = true")
        try await inspect("same-document-after-widget-hidden", expected: false)
        print(String(decoding: try JSONSerialization.data(withJSONObject: rows, options: .sortedKeys), as: UTF8.self))
        return 0
    }
}
