import AppKit
import WebKit
import Darwin

@main @MainActor
enum SearchWindowCheck {
    static func evaluate(_ view: WKWebView, _ script: String) async throws -> Any? {
        try await view.evaluateJavaScript(script)
    }

    static func wait(_ view: WKWebView, for condition: String, stage: String) async throws {
        let end = ContinuousClock.now.advanced(by: .seconds(18))
        while ContinuousClock.now < end {
            if let ready = try? await evaluate(view, condition) as? Bool, ready { return }
            try await Task.sleep(for: .milliseconds(80))
        }
        let snapshot = try? await evaluate(view, "JSON.stringify({path:location.pathname,committed:history.state?.ynxSearchNavigation,draft:document.querySelector('#query')?.value,source:document.querySelector('#source')?.value,freshness:document.querySelector('#freshness')?.value,opt:document.querySelector('#external-opt-in')?.checked,hidden:document.hidden,rows:document.querySelectorAll('#results article').length,hosts:Array.from(document.querySelectorAll('#results h3 a'),a=>a.hostname),status:document.querySelector('#state')?.innerText})")
        print("Observed DOM at deadline", snapshot ?? "no snapshot")
        print("Document lifecycle", (try? await evaluate(view, "JSON.stringify(window.qaEvents)")) ?? "unknown")
        throw NSError(domain: "SearchWindowCheck", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out during " + stage])
    }

    static func main() async {
        do {
            guard let url = URL(string: CommandLine.arguments[1]), url.host == "127.0.0.1",
                  url.scheme == "http", url.port != nil else { throw URLError(.badURL) }
            NSApplication.shared.setActivationPolicy(.prohibited)
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.userContentController.addUserScript(WKUserScript(source: "(() => {\nwindow.qaEvents=[];\nfunction note(k, p) {\n  const row={event:k,ms:Math.round(performance.now()),history:history.state?.ynxSearchNavigation?.query || '',value:document.querySelector('#query')?.value,count:document.querySelectorAll('#results article').length,persisted:p};\n  if (window.qaEvents.length < 70) window.qaEvents.push(row);\n}\nfor(const k of ['pageshow','pagehide','load','DOMContentLoaded','popstate']) {\n  addEventListener(k,e=>{\n    note(k,e.persisted);\n    queueMicrotask(()=>note(k+' microtask'));\n    setTimeout(()=>note(k+' timer'));\n    if(k==='pageshow') setTimeout(()=>note(k+' after 500ms'),500);\n  });\n}\n})()", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 800), configuration: config)
            view.load(URLRequest(url: url))
            try await wait(view, for: "document.querySelector('#source')?.options.length === 3 && typeof document.querySelector('#search-form').onsubmit === 'function'", stage: "initialization")
            _ = try await evaluate(view, "document.querySelector('#query').value='amberflow'; document.querySelector('#search-form').requestSubmit(); true")
            try await wait(view, for: "document.querySelectorAll('#results article').length === 10 && document.querySelector('#pages [aria-current=page]')?.textContent === '1'", stage: "first search")
            print("Submitted amberflow; displayed ten results on page 1.")
            _ = try await evaluate(view, "document.querySelector('#query').value='unsent native draft'; document.querySelector('#pages [aria-label=\"Page 2\"]').click(); true")
            try await wait(view, for: "document.querySelector('#pages [aria-current=page]')?.textContent === '2' && document.querySelector('#query').value === 'unsent native draft'", stage: "paging with draft")
            print("Page 2 displayed without replacing or submitting the draft.")
            _ = try await evaluate(view, "const filter=document.querySelector('#source'); filter.value='owned-nav-b'; filter.dispatchEvent(new Event('change')); true")
            let filtered = "document.querySelectorAll('#results article').length === 4 && Array.from(document.querySelectorAll('#results h3 a')).every(a=>a.hostname==='owned-control.example')"
            try await wait(view, for: filtered + " && document.querySelector('#query').value === 'unsent native draft'", stage: "filtering with draft")
            print("Rendered four matching records from source B.")
            view.load(URLRequest(url: url.appendingPathComponent("api/health")))
            try await wait(view, for: "location.pathname === '/api/health' && document.readyState === 'complete'", stage: "leaving search")
            guard view.canGoBack, view.goBack() != nil else { throw URLError(.cannotLoadFromNetwork) }
            try await wait(view, for: filtered + " && document.querySelector('#query').value === 'amberflow' && document.querySelector('#source').value === 'owned-nav-b' && document.querySelector('#external-opt-in').checked === false", stage: "returning to filtered results")
            // Check after the actual cached page's delayed native form reset has had a chance to run.
            try await wait(view, for: "window.qaEvents.some(e => e.event === 'pageshow' && e.persisted === true) && window.qaEvents.filter(e => e.event === 'pageshow after 500ms').length >= 2", stage: "settled back-forward cache restore")
            guard await (try evaluate(view, "document.querySelector('#query').value === 'amberflow'")) as? Bool == true else {
                throw NSError(domain: "SearchWindowCheck", code: 2, userInfo: [NSLocalizedDescriptionKey: "Committed query was lost after returning"])
            }
            _ = try await evaluate(view, "const input=document.querySelector('#query'); input.focus(); input.value='draft after returning'; input.dispatchEvent(new Event('input', {bubbles:true})); true")
            try await Task.sleep(for: .milliseconds(130))
            guard await (try evaluate(view, "document.querySelector('#query').value === 'draft after returning'")) as? Bool == true else {
                throw NSError(domain: "SearchWindowCheck", code: 3, userInfo: [NSLocalizedDescriptionKey: "A delayed restore overwrote fresh input"])
            }
            print("Document lifecycle", (try? await evaluate(view, "JSON.stringify(window.qaEvents)")) ?? "unknown")
            print("Back restored the submitted query, selected source and four results. External provider opt-in was off.")
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8))
            Darwin.exit(1)
        }
    }
}

