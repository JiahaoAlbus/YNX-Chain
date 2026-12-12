import AppKit
import Darwin
import WebKit

enum ProfileProbeError: Error { case unexpectedData(String) }

@MainActor final class ProfilePage: NSObject, WKNavigationDelegate, WKDownloadDelegate {
    var view: WKWebView?
    let destination: URL
    private var navigation: CheckedContinuation<Void, any Error>?
    private var download: CheckedContinuation<Void, any Error>?

    init(store: WKWebsiteDataStore, destination: URL) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store
        view = WKWebView(frame: .zero, configuration: configuration)
        self.destination = destination
        super.init()
        view?.navigationDelegate = self
    }

    func load(_ url: URL) async throws {
        try await withCheckedThrowingContinuation { continuation in
            navigation = continuation
            view!.load(URLRequest(url: url))
        }
    }

    func read() async throws -> [String: String] {
        guard let data = try await view!.evaluateJavaScript(
            "({cookie: document.cookie, storage: localStorage.getItem('ynxProfileFixture') || ''})"
        ) as? [String: String] else { throw ProfileProbeError.unexpectedData("read") }
        return data
    }

    func receiveDownload(_ url: URL) async throws {
        try await withCheckedThrowingContinuation { continuation in
            download = continuation
            view!.load(URLRequest(url: url))
        }
    }

    func releaseView() {
        view?.stopLoading()
        view?.navigationDelegate = nil
        view = nil
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        let pending = self.navigation; self.navigation = nil; pending?.resume()
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        let pending = self.navigation; self.navigation = nil; pending?.resume(throwing: error)
    }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        let pending = self.navigation; self.navigation = nil; pending?.resume(throwing: error)
    }
    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.response.url?.path == "/download" ? .download : .allow)
    }
    func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        completionHandler(destination)
    }
    func downloadDidFinish(_ download: WKDownload) {
        let pending = self.download; self.download = nil; pending?.resume()
    }
    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        let pending = self.download; self.download = nil; pending?.resume(throwing: error)
    }
}

@main @MainActor struct ProfileStoreProbe {
    static func require(_ value: Bool, _ label: String) throws {
        guard value else { throw ProfileProbeError.unexpectedData(label) }
    }
    static func expect(_ page: ProfilePage, token: String) async throws {
        let data = try await page.read()
        try require(data["storage"] == token && data["cookie"] == (token.isEmpty ? "" : "ynx_profile=" + token), "profile contents")
    }
    static func clear(_ store: WKWebsiteDataStore) async {
        await withCheckedContinuation { continuation in
            store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
                continuation.resume()
            }
        }
    }
    static func main() async throws {
        guard CommandLine.arguments.count == 6,
              let base = URL(string: CommandLine.arguments[1]), base.scheme == "http",
              base.host == "127.0.0.1", base.port != nil,
              CommandLine.arguments[3].hasPrefix("ynx-owned-profile-"),
              CommandLine.arguments[4].hasPrefix("ynx-owned-profile-") else {
            throw ProfileProbeError.unexpectedData("owned arguments")
        }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let phase = CommandLine.arguments[2], suiteA = CommandLine.arguments[3], suiteB = CommandLine.arguments[4]
        let directory = URL(fileURLWithPath: CommandLine.arguments[5], isDirectory: true)
        try require(BrowserProfileWebsiteDataStore.identifier(profileSuite: nil) == nil, "default selection")
        let storeA = BrowserProfileWebsiteDataStore.ordinary(profileSuite: suiteA)
        let storeB = BrowserProfileWebsiteDataStore.ordinary(profileSuite: suiteB)
        try require(storeA.isPersistent && storeB.isPersistent && storeA.identifier != nil && storeA.identifier != storeB.identifier,
                    "separate persistent named stores")
        let a = ProfilePage(store: storeA, destination: directory.appendingPathComponent("download-A"))
        let b = ProfilePage(store: storeB, destination: directory.appendingPathComponent("download-B"))
        if phase == "write" {
            try await a.load(base.appendingPathComponent("set/A"))
            try await b.load(base.appendingPathComponent("set/B"))
            try await expect(a, token: "A"); try await expect(b, token: "B")
            let sameA = ProfilePage(store: BrowserProfileWebsiteDataStore.ordinary(profileSuite: suiteA),
                                    destination: directory.appendingPathComponent("unused"))
            try await sameA.load(base.appendingPathComponent("read"))
            try await expect(sameA, token: "A")
            let privateStore = WKWebsiteDataStore.nonPersistent()
            let privateA = ProfilePage(store: privateStore, destination: directory.appendingPathComponent("private-unused"))
            try await privateA.load(base.appendingPathComponent("read"))
            try await expect(privateA, token: "")
            try require(!privateStore.isPersistent && privateStore.identifier == nil, "private remains ephemeral")
            try await a.receiveDownload(base.appendingPathComponent("download"))
            try await b.receiveDownload(base.appendingPathComponent("download"))
            try require(try Data(contentsOf: a.destination) == Data("owned download A".utf8), "download A")
            try require(try Data(contentsOf: b.destination) == Data("owned download B".utf8), "download B")
            sameA.releaseView(); privateA.releaseView()
            // Round trips to the real cookie process complete before the cold reader.
            _ = await storeA.httpCookieStore.allCookies(); _ = await storeB.httpCookieStore.allCookies()
            print("PASS named profiles isolate Cookie/localStorage; same-profile tabs share; private is empty; downloads carry exact cookies")
        } else if phase == "reopen-clear" {
            try await a.load(base.appendingPathComponent("read")); try await b.load(base.appendingPathComponent("read"))
            try await expect(a, token: "A"); try await expect(b, token: "B")
            a.releaseView()
            await clear(storeA)
            let reopenedA = ProfilePage(store: BrowserProfileWebsiteDataStore.ordinary(profileSuite: suiteA),
                                       destination: directory.appendingPathComponent("unused-clear"))
            try await reopenedA.load(base.appendingPathComponent("read"))
            try await expect(reopenedA, token: ""); try await expect(b, token: "B")
            reopenedA.releaseView()
            print("PASS cold process reopens both stores; clearing A clears A only")
        } else if phase == "reopen-cleared" {
            try await a.load(base.appendingPathComponent("read")); try await b.load(base.appendingPathComponent("read"))
            try await expect(a, token: ""); try await expect(b, token: "B")
            a.releaseView(); b.releaseView()
            await clear(storeB)
            print("PASS cold process retains A clear and B contents")
        } else { throw ProfileProbeError.unexpectedData("phase") }
        a.releaseView(); b.releaseView()
        print("PASS no window was created or activated; no default store opened")
    }
}
