import Foundation
import CryptoKit
import JavaScriptCore
import Darwin

/// The standard window's explicit local engine. No TCP port, URLSession, Node
/// subprocess, web view, cookies or account. A query never becomes JS source.
struct BrowserDocHit: Codable, Sendable, Equatable {
    let url, title, fetchedAt: String
}
struct BrowserDocResults: Codable, Sendable {
    enum State: String, Codable { case ok, unavailable, invalid }
    let state: State
    let count: Int
    let updatedAt: String?
    let results: [BrowserDocHit]
    static let unavailable = Self(state: .unavailable, count: 0, updatedAt: nil, results: [])
}

actor BrowserEmbeddedSearch {
    static let shared = BrowserEmbeddedSearch()
    private struct Catalog: Decodable { let documents: [BrowserDocHit] }
    private static let cap = 4_194_304
    private var observedProfile = false

    /// No local index in a fresh profile is different from an inaccessible
    /// index. Never interpret a failed read as an empty withdrawal registry.
    static func snapshot(_ support: URL, observed: inout Bool) throws -> String? {
        var dir = Darwin.open(support.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dir >= 0 else { throw CocoaError(.fileReadNoPermission) }
        defer { close(dir) }
        for part in ["YNX Search Local", "4318"] {
            let next = openat(dir,part,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            if next < 0 && errno == ENOENT && !observed { return nil }
            guard next >= 0 else { throw CocoaError(.fileReadNoPermission) }
            close(dir)
            dir = next
            var meta = stat()
            guard fstat(dir, &meta) == 0, meta.st_uid == getuid(), meta.st_mode & 0o022 == 0 else {
                throw CocoaError(.fileReadNoPermission)
            }
        }
        observed = true
        let fd = openat(dir,"index.json",O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw CocoaError(.fileReadNoPermission) }
        defer { close(fd) }
        var before = stat(), after = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_uid == getuid(),
              before.st_mode & 0o022 == 0, before.st_nlink == 1, before.st_size > 0, before.st_size <= cap,
              let data = try FileHandle(fileDescriptor:fd,closeOnDealloc:false).read(upToCount:Int(before.st_size)),
              data.count == before.st_size, fstatat(dir,"index.json",&after,AT_SYMLINK_NOFOLLOW) == 0,
              before.st_dev == after.st_dev, before.st_ino == after.st_ino, before.st_size == after.st_size,
              before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec,
              before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec,
              let db = try JSONSerialization.jsonObject(with:data) as? [String:Any] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // Keep only the projection needed by the metadata engine, even in its
        // isolated JS context. No account data, challenges, audit text or drafts.
        var selected = db.filter { ["version","revision","sources","documents","removedUrls"].contains($0.key) }
        guard let cases = db["cases"] as? [String:[String:Any]],
              let sources = db["sources"] as? [String:[String:Any]],
              let documents = db["documents"] as? [String:[String:Any]] else { throw CocoaError(.fileReadCorruptFile) }
        selected["cases"] = try cases.mapValues { value -> [String:Any] in
            var result = value.filter { ["sourceUrl","status"].contains($0.key) }
            if let audit = value["audit"] {
                guard let rows = audit as? [[String:Any]] else { throw CocoaError(.fileReadCorruptFile) }
                result["audit"] = rows.map { row in row.filter { $0.key == "event" } }
            }
            return result
        }
        selected["sources"] = sources.filter { $0.key.hasPrefix("python-stdlib-") }
        // A metadata-only source with a retained body on any sibling is
        // disabled by SearchStore. Pass a presence flag, never the body.
        selected["documents"] = documents.filter {
            ($0.value["sourceId"] as? String)?.hasPrefix("python-stdlib-") == true
        }.mapValues { item -> [String:Any] in
            if let body = item["text"], !(body is NSNull), body as? String != "" {
                var flag = item.filter { ["sourceId","url"].contains($0.key) }
                flag["text"] = "body-present"
                return flag
            }
            return item.filter { ["id","url","title","sourceId","text","language","dataClass","contentType",
                "contentDigest","indexReceipt","fetchedAt","indexedAt","removed","deleted","disabled",
                "enabled","status","indexingStatus"].contains($0.key) }
        }
        return String(decoding: try JSONSerialization.data(withJSONObject:selected), as: UTF8.self)
    }

    private static func hash(_ s: String) -> String {
        SHA256.hash(data:Data(s.utf8)).map { String(format:"%02x",$0) }.joined()
    }

    static func search(_ query:String, snapshot:String?, now:Date) throws -> BrowserDocResults {
        let library = BrowserLocalSearchData.self
        guard query.utf16.count <= 256 else { return .init(state:.invalid,count:0,updatedAt:nil,results:[]) }
        guard hash(library.engine) == library.engineSHA256, hash(library.catalog) == library.catalogSHA256,
              let js = JSContext() else { throw CocoaError(.fileReadCorruptFile) }
        // No native callbacks are bridged in either direction. JSON strings
        // enter via function arguments and cannot install executable code.
        let program = """
        (function (q, docs, existing, clock) {
        \(library.engine)
        const snapshot = existing === null ? null : JSON.parse(existing);
        if (existing !== null && snapshot === null) throw new Error("invalid index");
        return JSON.stringify(YNXSearchDocs(q, JSON.parse(docs), snapshot, clock));
        })
        """
        var input: Any = NSNull()
        if let snapshot { input = snapshot }
        guard let fn = js.evaluateScript(program), js.exception == nil,
              let result = fn.call(withArguments:[query,library.catalog,input,now.timeIntervalSince1970 * 1_000]),
              js.exception == nil, result.isString, let json = result.toString(), json.utf8.count < 32768
        else { throw CocoaError(.fileReadCorruptFile) }
        let page = try JSONDecoder().decode(BrowserDocResults.self,from:Data(json.utf8))
        let known = try JSONDecoder().decode(Catalog.self,from:Data(library.catalog.utf8)).documents
        guard (0...known.count).contains(page.count), page.results.count <= page.count,
              Set(page.results.map(\.url)).count == page.results.count,
              page.results.allSatisfy({ known.contains($0) && $0.url.hasPrefix("https://docs.python.org/3/library/") })
        else { throw CocoaError(.fileReadCorruptFile) }
        return page
    }

    func lookup(_ query:String, isolated:Bool) -> BrowserDocResults {
        do {
            try Task.checkCancellation()
            var index: String?
            if !isolated {
                guard let directory = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask).first
                else { return .unavailable }
                let key = "ynxSearchLocalProfileObserved"
                observedProfile = observedProfile || UserDefaults.standard.bool(forKey:key)
                defer { if observedProfile { UserDefaults.standard.set(true,forKey:key) } }
                index = try Self.snapshot(directory, observed:&observedProfile)
            }
            try Task.checkCancellation()
            return try Self.search(query,snapshot:index,now:Date())
        } catch { return .unavailable }
    }
}
