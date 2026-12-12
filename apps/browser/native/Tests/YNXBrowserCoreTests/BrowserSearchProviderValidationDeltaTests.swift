import Foundation
import XCTest
@testable import YNXBrowserCore

final class BrowserSearchProviderValidationDeltaTests: XCTestCase {
    func testSavedLocalQueriesNeedConfirmationAfterReopening() throws {
        let found = try BrowserOmnibox.resolveAddressBarInput("sqlite3", localSearchPort: BrowserOmnibox.localSearchDefaultPort)
        XCTAssertEqual(found.url.absoluteString, "http://127.0.0.1:4318/?q=sqlite3")
        XCTAssertTrue(BrowserOmnibox.requiresLocalSearchConfirmation(found.url))
        XCTAssertTrue(BrowserOmnibox.requiresLocalSearchConfirmation(try XCTUnwrap(URL(string: "http://127.0.0.1:4317/?page=2&%71=test"))))
        for other in ["https://docs.python.org/3/search.html?q=sqlite3", "http://127.0.0.1:4318/", "http://127.0.0.1:4318/other?q=test"] {
            XCTAssertFalse(BrowserOmnibox.requiresLocalSearchConfirmation(try XCTUnwrap(URL(string: other))))
        }
    }

    func testExplicitLocalSearchKeepsQueryAndAddressBoundaries() throws {
        let result = try BrowserOmnibox.resolveAddressBarInput("  C++ & 中文 #1  ", localSearchPort: 4313)
        XCTAssertTrue(result.isSearch)
        XCTAssertEqual(result.url.absoluteString, "http://127.0.0.1:4313/?q=C%2B%2B%20%26%20%E4%B8%AD%E6%96%87%20%231")
        let site = try BrowserOmnibox.resolveAddressBarInput("docs.python.org/3/", localSearchPort: 4313)
        XCTAssertFalse(site.isSearch)
        XCTAssertEqual(site.url.absoluteString, "https://docs.python.org/3/")
        XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput("example.onion", localSearchPort: 4313))
        XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput("term", localSearchPort: 0))
        XCTAssertThrowsError(try BrowserSearchProvider(name: "Local", template: "http://127.0.0.1:4313/?q={query}"))
        XCTAssertEqual(try BrowserOmnibox.resolveAddressBarInput("term").url.host, "duckduckgo.com")
    }

    func testRoutedRestrictedNumericAddressesNeverBecomeSearchQueries() throws {
        let provider = try BrowserSearchProvider(name: "Offline Fixture", template: "https://search.invalid/?q={query}")
        let restricted = ["0", "0.0.0.0", "10.0.0.1", "167772161", "127.1", "127.0.0.1", "2130706433",
                          "0x7f000001", "017700000001", "100.64.0.1", "169.254.1.1", "172.16.0.1", "192.168.0.1",
                          "224.0.0.1", "255.255.255.255", "localhost", "sub.localhost", "device.local",
                          "[::1]", "[fc00::1]", "[fe80::1]", "[::ffff:127.0.0.1]"]
        for mode in PrivacyRouteMode.allCases {
            for host in restricted {
                let existing = try XCTUnwrap(URL(string: "https://" + host + "/"))
                XCTAssertNil(PrivacyRouteWebTarget.publicWebURL(existing, mode: mode), host)
                for suffix in ["/private", ":8443/private?q=sample%26value#part", "?document=sample"] {
                    for prefix in ["", "https://", "http://"] {
                        XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(prefix + host + suffix, mode: mode, provider: provider), mode.rawValue + ": " + prefix + host + suffix)
                    }
                }
                for port in ["0", "65536", "not-a-port"] {
                    XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(host + ":" + port + "/private", mode: mode, provider: provider), host + ":" + port)
                }
            }
            for query in ["2026", "中文%26value", "127.1 documentation", "search 2130706433/private"] {
                let target = try PrivacyRouteWebTarget.resolveAddressInput(query, mode: mode, provider: provider)
                XCTAssertEqual(target.host, "search.invalid")
                XCTAssertEqual(URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "q", value: query)])
            }
        }
    }

    func testRoutedMixedUnicodeAndEscapesKeepPolicyAndURLBytes() throws {
        let suffix = "/文章%2Fpart?q=中文%26value%2f&literal=100%#一%2F二"
        let encoded = "/%E6%96%87%E7%AB%A0%2Fpart?q=%E4%B8%AD%E6%96%87%26value%2f&literal=100%25#%E4%B8%80%2F%E4%BA%8C"
        let onion = "aaaqeayeaudaocajbifqydiob4ibceqtcqkrmfyydenbwha5dyp3kead.onion"
        for mode in PrivacyRouteMode.allCases {
            for host in ["example.org:8443", "例子.测试:8443", "[2001:db8::1]:8443", "134744072:8443"] {
                let canonicalHost = host == "例子.测试:8443" ? "xn--fsqu00a.xn--0zwm56d:8443" : host
                for prefix in ["", "https://"] {
                    let target = try PrivacyRouteWebTarget.resolveAddressInput(prefix + host + suffix, mode: mode)
                    XCTAssertEqual(target.absoluteString, "https://" + canonicalHost + encoded, mode.rawValue + ": " + prefix + host)
                    XCTAssertTrue(PrivacyRouteWebTarget.allows(target, mode: mode))
                    XCTAssertEqual(URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems,
                                   [URLQueryItem(name: "q", value: "中文&value/"), URLQueryItem(name: "literal", value: "100%")])
                }
            }
            for invalid in ["//example.org/path", "https://user:password@example.org/path", "https://example.org/has space",
                            "https://example.org:0/path", "https://example.org:65536/path", "file:///private", "wss://example.org/",
                            "https://bad.onion/", "https://" + String(repeating: "a", count: 56) + ".onion/",
                            "https://%61" + onion.dropFirst() + "/", "https://" + onion + "./"] {
                XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(invalid, mode: mode), invalid)
            }
            let http = try PrivacyRouteWebTarget.resolveAddressInput("http://example.org/path", mode: mode)
            XCTAssertEqual(http.scheme, "http")
            XCTAssertFalse(PrivacyRouteWebTarget.allows(http, mode: mode))
        }
        let tor = try PrivacyRouteWebTarget.resolveAddressInput("https://" + onion + suffix, mode: .tor)
        XCTAssertEqual(tor.absoluteString, "https://" + onion + encoded)
        XCTAssertTrue(PrivacyRouteWebTarget.allows(tor, mode: .tor))
        XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput("https://" + onion + suffix, mode: .nym))
        XCTAssertEqual(try PrivacyRouteWebTarget.resolveAddressInput(onion, mode: .tor).scheme, "http")
    }


    func testNativeIPv4LiteralsWithExplicitPortsAreAddresses() throws {
        let provider = try BrowserSearchProvider(name: "Offline Fixture", template: "https://search.invalid/?q={query}")
        for host in ["127.1", "127.0.1", "2130706433", "0x7f000001", "0177.0.0.1", "localhost", "[::1]"] {
            let input = host + ":8443/a%2Fb?q=中文%26value#part"
            let target = try BrowserOmnibox.resolveAddressBarInput(input, provider: provider)
            XCTAssertFalse(target.isSearch, input)
            XCTAssertEqual(target.url.absoluteString, "https://" + host + ":8443/a%2Fb?q=%E4%B8%AD%E6%96%87%26value#part", input)
            for port in ["0", "65536", "not-a-port"] {
                XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(host + ":" + port + "/a", provider: provider), host + ":" + port)
            }
        }
        // Validate the complete host before using a native C numeric parser.
        // It must never consume only a prefix before whitespace, NUL or junk.
        for query in ["127.1", "2130706433", "0x7f000001", "3.14", "3.14/pi",
                      "127.1 文档", "127.1 extra:8443/a", "2130706433\0suffix:8443/a",
                      "0x7f000001junk:8443/a", "127.1tail:8443/a"] {
            let target = try BrowserOmnibox.resolveAddressBarInput(query, provider: provider)
            XCTAssertTrue(target.isSearch, query)
            XCTAssertEqual(URLComponents(url: target.url, resolvingAgainstBaseURL: false)?.queryItems,
                           [URLQueryItem(name: "q", value: query)], query)
        }
        let domain = try BrowserOmnibox.resolveAddressBarInput("0x7f000001.example:8443/a", provider: provider)
        XCTAssertFalse(domain.isSearch)
        XCTAssertEqual(domain.url.host, "0x7f000001.example")
        for unsafe in ["javascript:123", "data:123", "file:123", "unknown:8443"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(unsafe, provider: provider), unsafe)
        }
    }

    func testOrdinaryMixedUnicodeAndEscapesPreserveEachURLComponent() throws {
        for host in ["example.org:8443", "例子.测试:8443", "localhost:8443", "[::1]:8443", "127.1:8443"] {
            let canonicalHost = host == "例子.测试:8443" ? "xn--fsqu00a.xn--0zwm56d:8443" : host
            let suffix = "/文章%2Fpart?q=中文%26value%2f&literal=100%#一%2F二"
            let expected = "https://" + canonicalHost + "/%E6%96%87%E7%AB%A0%2Fpart?q=%E4%B8%AD%E6%96%87%26value%2f&literal=100%25#%E4%B8%80%2F%E4%BA%8C"
            for prefix in ["", "//", "https://"] {
                let destination = try BrowserOmnibox.resolveAddressBarInput(prefix + host + suffix)
                XCTAssertFalse(destination.isSearch)
                XCTAssertEqual(destination.url.absoluteString, expected, prefix + host)
                XCTAssertEqual(URLComponents(url: destination.url, resolvingAgainstBaseURL: false)?.queryItems,
                               [URLQueryItem(name: "q", value: "中文&value/"), URLQueryItem(name: "literal", value: "100%")])
            }
        }
        for input in ["https://user:password@localhost:8443/文章%2F", "https://localhost:0/文章%2F",
                      "https://localhost:65536/文章%2F", "https://bad host/文章%2F", "https:///文章%2F"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input), input)
        }
        for query in ["中文%26value", "中文 example.org/a%2Fb", "C++ %2F 文档"] {
            let destination = try BrowserOmnibox.resolveAddressBarInput(query)
            XCTAssertTrue(destination.isSearch)
            XCTAssertEqual(URLComponents(url: destination.url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, query)
        }
        // The protected-route resolver retains its existing explicit URL contract.
        let routeInput = "https://example.org/文章%2F?q=中文%26value"
        XCTAssertEqual(try BrowserOmnibox.resolveOmnibox(routeInput), URL(string: routeInput))
    }

    func testInvalidIPv4AddressSuffixNeverFallsBackToSearch() throws {
        let provider = try BrowserSearchProvider(name: "Offline Fixture", template: "https://search.invalid/?q={query}")
        for input in ["192.168.1.256/private", "192.168.1.256:8080/private", "256.2.3.4:80",
                      "999.0.0.1?document=example", "192.168.1.999#note", "1.2.3.999/",
                      "192.168.1.256.:8443/a%2Fb", "//192.168.1.256/private"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input, provider: provider), input) { error in
                XCTAssertEqual(error as? BrowserOmniboxError, .invalidURL, input)
            }
        }
        for (input, expected) in [
            ("192.0.2.1:8443/a%2Fb?q=a%26b#part", "https://192.0.2.1:8443/a%2Fb?q=a%26b#part"),
            ("example.org:8443/中文", "https://example.org:8443/%E4%B8%AD%E6%96%87"),
            ("例子.测试:8443/path", "https://xn--fsqu00a.xn--0zwm56d:8443/path")
        ] {
            let target = try BrowserOmnibox.resolveAddressBarInput(input, provider: provider)
            XCTAssertFalse(target.isSearch, input)
            XCTAssertEqual(target.url.absoluteString, expected, input)
        }
        for query in ["1.2.3.999", "256.2.3.4", "2.7.0", "3.14", "3.14/pi", "v1.2.3.4",
                      "1.2.3.999 发布说明", "如何检查 192.168.1.256/private"] {
            let target = try BrowserOmnibox.resolveAddressBarInput(query, provider: provider)
            XCTAssertTrue(target.isSearch, query)
            XCTAssertEqual(URLComponents(url: target.url, resolvingAgainstBaseURL: false)?.queryItems,
                           [URLQueryItem(name: "q", value: query)], query)
        }
    }

    func testBareLoginAndPrivatePathNeverBecomeASearch() throws {
        for input in ["reader@example.org/private", "reader@example.org:8443/path",
                      "reader@intranet?document=example", "reader@例子。测试#note"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input), input)
            for mode in PrivacyRouteMode.allCases {
                XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(input, mode: mode), input)
            }
        }
        for query in ["reader@example.org", "help with reader@example.org/private", "inurl:reader@example.org/private"] {
            let target = try BrowserOmnibox.resolveAddressBarInput(query)
            XCTAssertTrue(target.isSearch)
            XCTAssertEqual(URLComponents(url: target.url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, query)
        }
        XCTAssertEqual(try BrowserOmnibox.resolveAddressBarInput("example.org/people/@reader").url.absoluteString,
                       "https://example.org/people/@reader")
    }

    func testPastedNetworkPathsNavigateOrAreRejectedLocally() throws {
        for (input, expected) in [
            ("//www.rfc-editor.org/rfc/rfc1928.txt", "https://www.rfc-editor.org/rfc/rfc1928.txt"),
            ("//intranet:8443/a%2Fb?q=a%26b#part", "https://intranet:8443/a%2Fb?q=a%26b#part"),
            ("//[::1]:8443/a", "https://[::1]:8443/a"),
            ("//192.0.2.1/path", "https://192.0.2.1/path")
        ] {
            let destination = try BrowserOmnibox.resolveAddressBarInput(input)
            XCTAssertFalse(destination.isSearch, input)
            XCTAssertEqual(destination.url.absoluteString, expected, input)
        }
        for input in ["//user:password@example.org/private", "//@example.org", "//", "///private",
                      "//?token=sample", "//example.org:99999/a", "//bad name/file", "//example.org\\private",
                      "//example..org/private", "//example.onion/private", "//site。onion/path"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input), input)
        }
    }

    func testInternationalDomainSeparatorsOnlyAffectTheHostname() throws {
        for separator in ["。", "．", "｡"] {
            let input = "例子" + separator + "测试/文章。全文?q=中文．内容#一｡二"
            let reference = try XCTUnwrap(URL(string: "https://例子.测试/文章。全文?q=中文．内容#一｡二"))
            for address in [input, "//" + input] {
                let target = try BrowserOmnibox.resolveAddressBarInput(address)
                XCTAssertFalse(target.isSearch, address)
                XCTAssertEqual(target.url.absoluteString, reference.absoluteString, address)
            }
        }
        for query in ["你好。", "网页 怎么打开。", "搜索 //example.org", "site:example.org 文档"] {
            let target = try BrowserOmnibox.resolveAddressBarInput(query)
            XCTAssertTrue(target.isSearch, query)
            XCTAssertEqual(URLComponents(url: target.url, resolvingAgainstBaseURL: false)?.queryItems,
                           [URLQueryItem(name: "q", value: query)])
        }
    }

    func testOrdinaryAddressBarNavigatesSitesWithoutSendingTheirPathToSearch() throws {
        for (input, expected) in [
            ("www.apple.com.cn/mac/", "https://www.apple.com.cn/mac/"),
            ("example.org:8443/a%2Fb?q=a%26b#part", "https://example.org:8443/a%2Fb?q=a%26b#part"),
            ("[::1]:8443/page", "https://[::1]:8443/page"),
            ("localhost:8000/a", "https://localhost:8000/a"),
            ("192.0.2.1/page", "https://192.0.2.1/page"),
            ("例子.测试", "https://xn--fsqu00a.xn--0zwm56d"),
            ("duckduckgo.com/about", "https://duckduckgo.com/about"),
            ("https://duckduckgo.com/about", "https://duckduckgo.com/about")
        ] {
            let destination = try BrowserOmnibox.resolveAddressBarInput(input)
            XCTAssertFalse(destination.isSearch, input)
            XCTAssertEqual(destination.url.absoluteString, expected, input)
        }
        for input in ["浏览器 隐私", "site:example.org 浏览器", "3.14", "搜索 example.org", "C++ & DNS"] {
            let destination = try BrowserOmnibox.resolveAddressBarInput(input)
            XCTAssertTrue(destination.isSearch, input)
            XCTAssertEqual(URLComponents(url: destination.url, resolvingAgainstBaseURL: false)?.queryItems,
                           [URLQueryItem(name: "q", value: input)])
        }
        for input in ["example.org:0", "example.org:65536", "localhost:/", "localhost:bad",
                      "example.onion/page", "file:///tmp/a", "https://user:pass@example.org"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(input), input)
        }
    }

    func testLocalPathInputIsNeverUsedAsSearchText() throws {
        let provider = try BrowserSearchProvider(name: "Fixture", template: "https://search.invalid/?q={query}")
        for path in ["/Users/Example/Downloads/receipt.pdf", "  ~/Documents/draft with spaces  ", "./notes", "../notes",
                     "'/Volumes/Example Disk/file name'", #"\\server\share\sample.txt"#, #""C:\work\sample.txt""#] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveAddressBarInput(path, provider: provider), path)
            for mode in PrivacyRouteMode.allCases {
                XCTAssertThrowsError(try PrivacyRouteWebTarget.resolveAddressInput(path, mode: mode, provider: provider), path)
            }
        }
        for input in ["what is /usr/bin", #"\sqrt symbol"#, "images/photos", "目录 / 文档"] {
            let target = try BrowserOmnibox.resolveAddressBarInput(input, provider: provider)
            XCTAssertTrue(target.isSearch, input)
            XCTAssertEqual(URLComponents(url: target.url, resolvingAgainstBaseURL: false)?.queryItems,
                           [URLQueryItem(name: "q", value: input)])
        }
        let web = try BrowserOmnibox.resolveAddressBarInput("//example.org/path", provider: provider)
        XCTAssertFalse(web.isSearch)
        XCTAssertEqual(web.url.absoluteString, "https://example.org/path")
    }

    func testExplicitSearchModifiersRemainLiteralQueries() throws {
        let provider = try BrowserSearchProvider(name: "Offline Fixture", template: "https://example.org/search?lang=zh&term={query}")
        for query in ["site:example.org browser", "SITE:example.org", "filetype:pdf browser guide",
                      "intitle:\"下载 指南\"", "inurl:docs browser", "site:example.org 中文 &other=1#part+%"] {
            let target = try BrowserOmnibox.resolveOmnibox(query, provider: provider)
            let parts = try XCTUnwrap(URLComponents(url: target, resolvingAgainstBaseURL: false))
            XCTAssertEqual(parts.host, "example.org", query)
            XCTAssertEqual(parts.path, "/search", query)
            XCTAssertEqual(parts.queryItems, [URLQueryItem(name: "lang", value: "zh"), URLQueryItem(name: "term", value: query)], query)
            XCTAssertNil(parts.fragment, query)
        }
    }

    func testSearchModifierRecognitionCannotAuthorizeURLSchemes() throws {
        for value in ["javascript:alert(1)", "data:text/html,test", "file:///tmp/file", "ynxwallet://connect",
                      "unknown:value", "site://example.org", "filetype://example.org", "intitle://example.org",
                      "inurl://example.org", "https://example.org/has space"] {
            XCTAssertThrowsError(try BrowserOmnibox.resolveOmnibox(value), value)
        }
        let page = "https://example.org/search?q=site:browser"
        XCTAssertEqual(try BrowserOmnibox.resolveOmnibox(page).absoluteString, page)
    }

    private func stored(_ template: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["name": "Explicit Custom", "template": template])
    }

    func testDecodedPreferencesCannotBypassProviderValidation() throws {
        for template in [
            "http://example.org/?q={query}",
            "javascript:alert(1)",
            "https://user:password@example.org/?q={query}",
            "https://example.org/?q={query}#fragment",
            "https://example.org/?q=fixed",
            "https://example.org/?q=fixed&%71={query}"
        ] {
            XCTAssertThrowsError(try JSONDecoder().decode(BrowserSearchProvider.self, from: stored(template)), template)
        }
    }

    func testDecodedQueryNamesCannotMakeTheSearchTermAmbiguous() throws {
        for template in [
            "https://example.org/?q=fixed&q={query}",
            "https://example.org/?%71={query}&q=fixed",
            "https://example.org/?q={query}&lang=en&%6cang=zh",
            "https://example.org/?={query}"
        ] {
            XCTAssertThrowsError(try BrowserSearchProvider(name: "Custom", template: template), template)
            XCTAssertThrowsError(try JSONDecoder().decode(BrowserSearchProvider.self, from: stored(template)), template)
        }
    }

    func testLegacyPreferenceFormatPreservesExplicitCustomSelection() throws {
        let template = "https://example.org/search?lang=zh&term={query}"
        let restored = try JSONDecoder().decode(BrowserSearchProvider.self, from: stored(template))
        let savedAgain = try JSONEncoder().encode(restored)
        XCTAssertEqual(try JSONDecoder().decode(BrowserSearchProvider.self, from: savedAgain), restored)
        XCTAssertEqual(restored.name, "Explicit Custom")
        XCTAssertEqual(restored.template, template)
        let terms = "中文 + &term=other#fragment%25"
        let url = try BrowserOmnibox.resolveOmnibox(terms, provider: restored)
        let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(parts.host, "example.org")
        XCTAssertEqual(parts.queryItems, [URLQueryItem(name: "lang", value: "zh"), URLQueryItem(name: "term", value: terms)])
        XCTAssertNil(parts.fragment)
        // A single encoded name is valid; only a decoded collision is rejected.
        let encodedTemplate = "https://example.org/search?lang=zh&%74erm={query}"
        let encodedProvider = try JSONDecoder().decode(BrowserSearchProvider.self, from: stored(encodedTemplate))
        XCTAssertEqual(encodedProvider.template, encodedTemplate)
        XCTAssertEqual(URLComponents(url: try encodedProvider.searchURL(terms), resolvingAgainstBaseURL: false)?.queryItems,
                       parts.queryItems)
    }

    func testPersistedDefaultRetainsDuckDuckGoAndLiteralQueryValue() throws {
        let restored = try JSONDecoder().decode(BrowserSearchProvider.self, from: JSONEncoder().encode(BrowserSearchProvider.duckDuckGo))
        XCTAssertEqual(restored, .duckDuckGo)
        let terms = "example.org/?q=other&redirect=https://other.example/"
        let url = try BrowserOmnibox.resolveOmnibox(terms, provider: restored)
        let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(parts.host, "duckduckgo.com")
        XCTAssertEqual(parts.queryItems, [URLQueryItem(name: "q", value: terms)])
    }

    func testEncodedStaticTokenCannotAuthorizeInterpolationElsewhere() throws {
        for template in [
            "https://example.org/{query}?q=%7Bquery%7D",
            "https://example.org/?name=prefix{query}&q=%7Bquery%7D",
            "https://example.org/?{query}=static&q=%7Bquery%7D",
        ] {
            XCTAssertThrowsError(try BrowserSearchProvider(name: "Custom", template: template), template)
            XCTAssertThrowsError(try JSONDecoder().decode(BrowserSearchProvider.self, from: stored(template)), template)
        }
    }
}
