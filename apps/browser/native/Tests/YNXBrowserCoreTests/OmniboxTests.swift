import XCTest
@testable import YNXBrowserCore

final class OmniboxTests: XCTestCase {
    func testRoutedAddressesAndKeywordsHaveDistinctDestinations() throws {
        for mode in PrivacyRouteMode.allCases {
            let page = try PrivacyRouteWebTarget.resolveAddressInput("example.org:8443/article?edition=2#part", mode: mode)
            XCTAssertEqual(page.absoluteString, "https://example.org:8443/article?edition=2#part")
            let query = "浏览器 隐私 & DNS"
            let search = try PrivacyRouteWebTarget.resolveAddressInput(query, mode: mode)
            XCTAssertEqual(search.host, mode == .tor ? BrowserSearchProvider.duckOnionHost : "duckduckgo.com")
            XCTAssertEqual(URLComponents(url: search, resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "q", value: query)])
            for unsupported in ["localhost:8443", "127.0.0.1:8080", "router.local/settings", "example.org:65536", "//example.org/path"] {
                XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(unsupported, mode: mode), unsupported)
            }
        }
        let onion = "aaaqeayeaudaocajbifqydiob4ibceqtcqkrmfyydenbwha5dyp3kead.onion"
        XCTAssertEqual(try PrivacyRouteWebTarget.resolveAddressInput(onion, mode: .tor).host, onion)
        XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(onion, mode: .nym))
    }

    func testP0504BlobDownloadsStayBoundToInitiatingOrigin() {
        let document = URL(string: "https://example.org/page")!
        XCTAssertTrue(BrowserOmnibox.isSameOriginBlobDownload(URL(string: "blob:https://example.org/id")!, documentURL: document))
        for value in ["blob:https://other.example/id", "blob:http://example.org/id", "blob:null/id", "file:///tmp/file"] {
            XCTAssertFalse(BrowserOmnibox.isSameOriginBlobDownload(URL(string: value)!, documentURL: document))
        }
    }
    func testP0501ExplicitHTTPAndHTTPSWithoutWallet() throws {
        XCTAssertEqual(try BrowserOmnibox.resolveOmnibox(" https://example.com/a?x=1&y=2 ").absoluteString, "https://example.com/a?x=1&y=2")
        XCTAssertEqual(try BrowserOmnibox.resolveOmnibox("http://localhost:8787/").host, "localhost")
    }
    func testP0501ChineseQueryCannotInjectParameters() throws {
        let query = "中文 搜索&private=1#x+%"
        let url = try BrowserOmnibox.resolveOmnibox(query)
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        XCTAssertEqual(parts.host, "duckduckgo.com")
        XCTAssertEqual(parts.queryItems, [URLQueryItem(name: "q", value: query)])
        XCTAssertNil(parts.fragment)
        XCTAssertEqual(try BrowserOmnibox.resolveOmnibox("example.com").host, "duckduckgo.com")
    }
    func testP0501RejectsDangerousAndMalformedSchemes() {
        for value in ["javascript:alert(1)", "JaVaScRiPt://example.com", "file:///etc/passwd", "data:text/html,test", "ynxwallet://connect", "https://", "https://user:pass@example.com", "https://example.com/has space", ""] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveOmnibox(value), value)
        }
    }
    func testP0509ValidatedReplaceableHTTPSProvider() throws {
        let provider = try BrowserSearchProvider(name: "Example Search", template: "https://example.org/search?lang=zh&q={query}")
        XCTAssertEqual(provider.destinationHost, "example.org")
        XCTAssertEqual(URLComponents(url: try BrowserOmnibox.resolveOmnibox("a&b", provider: provider), resolvingAgainstBaseURL: false)?.queryItems?.last?.value, "a&b")
        for template in ["http://example.org/?q={query}", "javascript:{query}", "https://u:p@example.org/?q={query}", "https://example.org/{query}", "https://example.org/?q={query}{query}", "https://example.org/?q=prefix{query}", "https://example.org/?q={query}#fragment", "https://example.org:65536/?q={query}", "https://example.org/?q=YNXQUERYPLACEHOLDER&{query}=fixed"] {
            XCTAssertThrowsError(try BrowserSearchProvider(name: "Invalid", template: template), template)
        }
    }
}

final class RouteEngineChoiceTests: XCTestCase {
    func testPersistOnlyExplicitSettingsAndKeepRoutesIndependent() throws {
        let name = "test.ynx.search." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let tor = RoutedSearchPreferences(mode: .tor, defaults: defaults)
        let nym = RoutedSearchPreferences(mode: .nym, defaults: defaults)
        XCTAssertEqual(tor.preferred, .duckOnion)
        XCTAssertEqual(nym.preferred, .duckDuckGo)
        XCTAssertNil(defaults.persistentDomain(forName: name)?.keys.first)
        try tor.save(.google)
        try nym.save(.yandex)
        XCTAssertThrowsError(try nym.save(.duckOnion))
        XCTAssertThrowsError(try tor.save(BrowserSearchProvider(name: "Custom", template: "https://127.0.0.1/?q={query}")))
        let one = try PrivacyRouteWebTarget.resolveAddressInput("中文 A +&%?", mode: .tor, provider: .bing)
        XCTAssertEqual(one.absoluteString, "https://www.bing.com/search?q=%E4%B8%AD%E6%96%87%20A%20%2B%26%25%3F")
        XCTAssertEqual(RoutedSearchPreferences(mode: .tor, defaults: defaults).preferred, .google)
        XCTAssertEqual(RoutedSearchPreferences(mode: .nym, defaults: defaults).preferred, .yandex)
        let custom = try BrowserSearchProvider(name: "Custom", template: "https://example.org/search?word={query}")
        try tor.save(custom)
        try tor.save(.duckOnion)
        XCTAssertEqual(tor.custom, custom)
        XCTAssertNil(nym.custom)
    }

    func testOnionRoutingAndNoDisclosure() throws {
        let host = BrowserSearchProvider.duckOnionHost
        XCTAssertEqual(host, "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion")
        for input in [host, "https://" + host + "/file", host + ":80/page"] {
            let address = try PrivacyRouteWebTarget.resolveAddressInput(input, mode: .tor, provider: .google)
            XCTAssertEqual(address.host, host)
            XCTAssertNil(address.query)
            XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(input, mode: .nym, provider: .google))
        }
        for input in ["info " + host, "https://" + host, "site:" + host + " abc", "bad%2Eonion", host + " private", "a。ONION/"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input, provider: .yandex))
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input, localSearchPort: 4318))
        }
        XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput("bad.onion", mode: .tor))
        XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput("private", mode: .nym, provider: .duckOnion))
        for engine in BrowserSearchProvider.builtins(for: .standard) {
            let text = "中文 + ? = & % # /"
            let result = try BrowserOmnibox.resolveAddressBarInput(text, provider: engine)
            XCTAssertEqual(URLComponents(url: result.url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, text)
        }
    }
}
