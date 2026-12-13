import Foundation

// Same JavaScriptCore bridge and pinned bytes used by the address bar.
@main enum EmbeddedSearchProbe {
    static func main() throws {
        let now = Date(timeIntervalSince1970:1_797_120_000) // 2026-12-13 UTC
        func query(_ text: String,_ index: String? = nil) throws -> BrowserDocResults {
            try BrowserEmbeddedSearch.search(text,snapshot:index,now:now)
        }
        for (input,leaf) in [("数据库","sqlite3"), ("SQLite3","sqlite3"), ("time zone","zoneinfo"),
                             ("read a ZIP file","zipfile"), ("异步","asyncio")] {
            let page = try query(input)
            precondition(page.count == 11 && page.state == .ok && page.results.first?.url ==
                "https://docs.python.org/3/library/" + leaf + ".html",leaf)
        }
        let unknown = try query("xyzzy不存在的搜索词zzz & ! ? %")
        precondition(unknown.state == .ok && unknown.results.isEmpty)
        let invalid = try query(String(repeating:"x",count:257))
        precondition(invalid.state == .invalid && invalid.results.isEmpty)
        let damaged = try query("sqlite3","{}")
        precondition(damaged.state == .unavailable && damaged.results.isEmpty)
        let expired = try BrowserEmbeddedSearch.search("sqlite3",snapshot:nil,now:now.addingTimeInterval(366*86400))
        precondition(expired.state == .unavailable)
        let fm = FileManager.default
        let test = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at:test,withIntermediateDirectories:false)
        defer { try? fm.removeItem(at:test) }
        var seen = false
        let missing = try BrowserEmbeddedSearch.snapshot(test,observed:&seen)
        precondition(missing == nil && !seen)
        let folder = test.appendingPathComponent("YNX Search Local/4318")
        try fm.createDirectory(at:folder,withIntermediateDirectories:true)
        let file = folder.appendingPathComponent("index.json")
        let body = #"{"version":4,"revision":1,"cases":{},"sources":{},"documents":{"bad":{"sourceId":"python-stdlib-sqlite3","url":"https://docs.python.org/3/library/sqlite3.html","text":"private-sibling"}},"walletChallenges":{"x":"not-for-js"}}"#
        try Data(body.utf8).write(to:file)
        guard let raw = try BrowserEmbeddedSearch.snapshot(test,observed:&seen) else { fatalError("unexpected fallback") }
        precondition(seen && raw.contains("body-present") && !raw.contains("private-sibling") && !raw.contains("not-for-js"))
        try fm.removeItem(at:folder)
        do {
            _ = try BrowserEmbeddedSearch.snapshot(test,observed:&seen)
            fatalError("deleted index was reseeded")
        } catch {}
        if CommandLine.arguments.count > 1 {
            for (offset, name) in CommandLine.arguments.dropFirst().enumerated() {
                var existing = false
                guard let raw = try BrowserEmbeddedSearch.snapshot(URL(fileURLWithPath:name),observed:&existing) else {
                    fatalError("expected isolated snapshot")
                }
                let actual = try query("数据库",raw)
                precondition(actual.count == (offset == 0 ? 11:10))
                precondition(actual.results.isEmpty == (offset != 0))
            }
        }
        print("PASS Embedded Search language, ranking, no matches, expiry, corruption, tombstones and no fallback")
    }
}
