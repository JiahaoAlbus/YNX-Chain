import XCTest
@testable import YNXBrowserCore

final class LatePageMetadataTests: XCTestCase {
    func testLateTitlePreservesVisitTimeCountAndAllEarlierRows() throws {
        let suite = "com.ynx.browser.late-title.tests.\(UUID())"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let original = [
            BrowserVisitRecord(url: "https://example.org/about", title: "example.org", visitedAt: Date(timeIntervalSince1970: 40)),
            BrowserVisitRecord(url: "https://example.org/about", title: "Earlier visit", visitedAt: Date(timeIntervalSince1970: 30)),
            BrowserVisitRecord(url: "https://example.net/", title: "Another site", visitedAt: Date(timeIntervalSince1970: 20))
        ]
        defaults.set(try JSONEncoder().encode(original), forKey: "history")
        let tab = BrowserSessionTab(id: UUID(), url: original[0].url, title: "About us", isPrivate: false)
        XCTAssertTrue(BrowserLocalProfile.refreshLatestVisitTitle(tab, defaults: defaults))
        let values = try JSONDecoder().decode([BrowserVisitRecord].self, from: XCTUnwrap(defaults.data(forKey: "history")))
        XCTAssertEqual(values.count, original.count)
        XCTAssertEqual(values[0].title, "About us")
        XCTAssertEqual(values.map(\.visitedAt), original.map(\.visitedAt))
        XCTAssertEqual(values.dropFirst().map(\.title), original.dropFirst().map(\.title))
        XCTAssertFalse(BrowserLocalProfile.refreshLatestVisitTitle(tab, defaults: defaults))
    }

    func testPrivateStaleAndEmptyTitlesCannotModifyOrCreateHistory() throws {
        let suite = "com.ynx.browser.late-title.tests.\(UUID())"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        var tab = BrowserSessionTab(id: UUID(), url: "https://example.org/", title: "Ready", isPrivate: false)
        XCTAssertFalse(BrowserLocalProfile.refreshLatestVisitTitle(tab, defaults: defaults))
        XCTAssertNil(defaults.object(forKey: "history"))
        BrowserLocalProfile.recordVisit(tab, defaults: defaults, at: Date(timeIntervalSince1970: 5))
        let original = try XCTUnwrap(defaults.data(forKey: "history"))
        for refused in [
            BrowserSessionTab(id: tab.id, url: tab.url, title: "Private title", isPrivate: true),
            BrowserSessionTab(id: tab.id, url: "https://older.example.org/", title: "Late background title", isPrivate: false),
            BrowserSessionTab(id: tab.id, url: tab.url, title: " \t\n", isPrivate: false)
        ] {
            XCTAssertFalse(BrowserLocalProfile.refreshLatestVisitTitle(refused, defaults: defaults))
            XCTAssertEqual(defaults.data(forKey: "history"), original)
        }
        tab.title = "Final title"
        XCTAssertTrue(BrowserLocalProfile.refreshLatestVisitTitle(tab, defaults: defaults))
    }
}
