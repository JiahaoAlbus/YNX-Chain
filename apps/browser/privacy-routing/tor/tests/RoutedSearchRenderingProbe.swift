import AppKit
import WebKit

@MainActor private final class LocalDocumentLoad: NSObject, WKNavigationDelegate {
    var completion: CheckedContinuation<Void, Error>?
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        completion?.resume(); completion = nil
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        completion?.resume(throwing: error); completion = nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        completion?.resume(throwing: error); completion = nil
    }
}

@main @MainActor enum SearchRendering {
    static func main() async throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
        let source = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
        guard let method = source.range(of: "private func inspectSearchDocument("),
              let start = source.range(of: "let script = \"\"\"", range: method.upperBound..<source.endIndex),
              let end = source.range(of: "\"\"\"", range: start.upperBound..<source.endIndex) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let script = String(source[start.upperBound..<end.lowerBound])
        // These inert anchors are inspected only. No URL is loaded or followed.
        let sameDocumentOnly = CommandLine.arguments.contains("--same-document-only")
        let current = "https://search.invalid/lite/?q=LOCAL"
        let loader = LocalDocumentLoad()
        if sameDocumentOnly {
            view.navigationDelegate = loader
            // loadHTMLString supplies these bytes locally; the base URL is not fetched.
            try await withCheckedThrowingContinuation { continuation in
                loader.completion = continuation
                view.loadHTMLString("<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><meta http-equiv='x-dns-prefetch-control' content='off'><main>Local fixture</main>", baseURL: URL(string: current)!)
            }
            guard try await view.evaluateJavaScript("document.URL") as? String == current else { exit(3) }
        }
        let documents: [(String, String, Int, Bool)] = sameDocumentOnly ? [
            ("absolute-same-document", "<a class='result__a' href='\(current)'>Self</a>", 0, false),
            ("absolute-same-document-fragment", "<a class='result__a' href='\(current)#result'>Self section</a>", 0, false),
            ("normalized-self-url", "<a class='result__a' href='https://SEARCH.invalid:443/lite/./?q=LOCAL#x'>Self normalized</a>", 0, false),
            ("modern-self-link", "<a data-testid='result-title-a' href='\(current)#x'>Self modern</a>", 0, false),
            ("lite-self-link", "<a class='result-link' href='\(current)#x'>Self lite</a>", 0, false),
            ("external-result", "<a class='result__a' href='https://example.invalid/'>External</a>", 1, false),
            ("same-site-other-page", "<a class='result__a' href='https://search.invalid/article'>Other page</a>", 1, false),
            ("same-site-other-query", "<a class='result__a' href='https://search.invalid/lite/?q=OTHER'>Other query</a>", 1, false),
            ("standard-ddg-redirect", "<a class='result__a' href='https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.invalid'>Redirect</a>", 1, false),
            ("base-element-cannot-make-external-self", "<base href='https://example.invalid/'><a class='result__a' href='https://example.invalid/'>External despite base</a>", 1, false)
        ] : [
            ("title-placeholder", "<a class='result__a'>Loading</a>", 0, false),
            ("css-hidden-title", "<a class='result__a' href='https://example.invalid/' style='visibility:hidden'>Hidden</a>", 0, false),
            ("empty-result-title", "<a class='result__a' style='display:block;width:20px;height:10px' href='https://example.invalid/'></a>", 0, false),
            ("fragment-placeholder", "<a class='result__a' href='#result'>Loading</a>", 0, false),
            ("hidden-parent", "<div style='opacity:0'><a class='result__a' href='https://example.invalid/'>Result</a></div>", 0, false),
            ("classic-result", "<a class='result__a' href='https://example.invalid/'>Result</a>", 1, false),
            ("modern-result", "<a data-testid='result-title-a' href='https://example.invalid/'><span>Result</span></a>", 1, false),
            ("redirect-result", "<a class='result__a' href='/l/?uddg=https%3A%2F%2Fexample.invalid'>Result</a>", 1, false),
            ("manual-challenge", "<form id='challenge-form'></form>", 0, true)
        ]
        var failures = 0
        for (name, body, expected, challenge) in documents {
            let base = name == "base-element-cannot-make-external-self" ? "" : "<base href='https://search.invalid/'>"
            let html = "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><meta http-equiv='x-dns-prefetch-control' content='off'>" + base + "<main>" + body + "</main>"
            _ = try await view.callAsyncJavaScript("document.documentElement.innerHTML = html; return true", arguments: ["html":html], in: nil, contentWorld: .page)
            if name == "base-element-cannot-make-external-self" {
                guard try await view.evaluateJavaScript("document.baseURI") as? String == "https://example.invalid/" else { exit(4) }
            }
            guard let result = try await view.evaluateJavaScript(script) as? [String: Any],
                  let count = result["results"] as? Int, let seen = result["challenge"] as? Bool else { exit(2) }
            print("\(name) results=\(count) challenge=\(seen) expected=\(expected),\(challenge)")
            if count != expected || seen != challenge { failures += 1 }
        }
        exit(failures == 0 ? 0 : 1)
    }
}
