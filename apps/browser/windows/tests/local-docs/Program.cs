using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using YNXBrowser.Windows;

internal static class LocalDocsChecks
{
    private const string Prefix = "https://docs.python.org/3/library/";
    // Frozen clock exercises this exact release even after the catalog expires.
    private static readonly DateTimeOffset Now = new(2026, 12, 27, 0, 0, 0, TimeSpan.Zero);

    private static void Require(bool condition, string check)
    {
        if (!condition) throw new InvalidOperationException(check);
    }

    private static void Matches(string query, params string[] modules)
    {
        var page = LocalDocSearch.QueryAt(query, Now);
        Require(page.State == LocalDocState.Ok && page.Count == 11 && page.IsStale, "live catalog");
        Require(page.Results.Select(x => x.Url).SequenceEqual(modules.Select(x => Prefix + x + ".html")),
            "query order for fixed sample: " + query);
    }

    private static void CatalogIdentity()
    {
        using var stream = typeof(LocalDocSearch).Assembly.GetManifestResourceStream(LocalDocSearch.ResourceName)
            ?? throw new InvalidOperationException("Missing embedded catalog");
        var bytes = new byte[checked((int)stream.Length)];
        stream.ReadExactly(bytes);
        var lf = Encoding.UTF8.GetString(bytes).Replace("\r\n", "\n");
        Require(LocalDocSearch.IsReviewedCatalog(Encoding.UTF8.GetBytes(lf)) &&
                LocalDocSearch.IsReviewedCatalog(Encoding.UTF8.GetBytes(lf.Replace("\n", "\r\n"))),
                "both checkout line endings");
        Require(!LocalDocSearch.IsReviewedCatalog(Array.Empty<byte>()) &&
                !LocalDocSearch.IsReviewedCatalog(bytes.AsSpan(1)) &&
                !LocalDocSearch.IsReviewedCatalog(Encoding.UTF8.GetBytes(lf.Replace("IANA", "FAKE"))) &&
                !LocalDocSearch.IsReviewedCatalog(Encoding.UTF8.GetBytes(lf.Replace("docs.python.org", "evil.python.org"))),
                "mutated or incomplete source is not a reviewed catalog");

        using var json = JsonDocument.Parse(bytes);
        var catalog = json.RootElement;
        Require(catalog.GetProperty("rightsHolder").GetString() == LocalDocSearch.RightsHolder &&
                catalog.GetProperty("licenseUrl").GetString() == LocalDocSearch.LicenseUrl, "terms");
        var rows = catalog.GetProperty("documents").EnumerateArray().OrderByDescending(d =>
            d.GetProperty("fetchedAt").GetDateTimeOffset()).ToArray();
        Require(rows.Length == 11, "source count");
        foreach (var general in new[] { "Python 3.15.3 documentation", "文档", "标准库", "python3" })
        {
            var page = LocalDocSearch.QueryAt(general, Now);
            Require(page.Count == rows.Length && page.Results.Count == rows.Length, "general query");
            for (int i = 0; i < rows.Length; i++)
            {
                var hit = page.Results[i];
                Require(hit.Url == rows[i].GetProperty("url").GetString() &&
                        hit.Title == rows[i].GetProperty("title").GetString() &&
                        hit.FetchedAt == rows[i].GetProperty("fetchedAt").GetDateTimeOffset() &&
                        LocalDocSearch.IsCatalogUrlAt(hit.Url, Now), "only original public metadata, newest first");
            }
        }
    }

    private static void BilingualQueries()
    {
        // Expected names and order from portable-doc-search.js with the bundled metadata.
        Matches("zoneinfo", "zoneinfo");
        Matches("时区", "zoneinfo");
        Matches("時區", "zoneinfo");
        Matches("IANA time zone", "zoneinfo");
        Matches("事件循环", "asyncio");
        Matches("asynchronous I/O", "asyncio");
        Matches("read CSV", "csv");
        Matches("十进制", "decimal");
        Matches("拓扑", "graphlib");
        Matches("日誌", "logging");
        Matches("pathlib", "pathlib");
        Matches("ＳＱＬｉｔｅ３", "sqlite3");
        Matches("数据 库", "sqlite3");
        Matches("标准差", "statistics");
        Matches("TOML config", "tomllib");
        Matches("读取 ZIP file", "zipfile");
        Matches("read a ZIP file", "zipfile");
        Matches("时区 sqlite3", "sqlite3", "zoneinfo");
        Matches("路径与压缩", "zipfile", "pathlib");
        Matches("pathlib 压缩", "pathlib", "zipfile");
        Matches("zip zip zip 时区", "zoneinfo", "zipfile");
        Matches("unknown file");
        Matches("日期格式化");
        Matches("ynxnohit94732");
        Matches("🙂");
        Matches(new string('a', LocalDocSearch.MaxQueryLength));
    }

    private static void QueryAndLinkBoundaries()
    {
        foreach (var bad in new string?[] { null, "", "   ", "abc\u0000", "abc\u202e", "abc\ud800",
                                            "\udc00", new string('a', 257) })
        {
            var invalid = LocalDocSearch.QueryAt(bad, Now);
            Require(invalid.State == LocalDocState.Invalid && invalid.Count == 0 && !invalid.IsStale &&
                    invalid.Results.Count == 0 && invalid.UpdatedAt == null, "invalid input");
        }
        var item = LocalDocSearch.QueryAt("时区", Now).Results.Single();
        Require(item.Title == "zoneinfo — IANA time zone support — Python 3.15.3 documentation", "exact visible title");
        foreach (var bad in new string?[] { null, "", item.Url + "#section", item.Url + "?q=unexpected",
                 item.Url.Replace("https://", "http://"), item.Url.Replace("docs.", "docs.other."),
                 item.Url.Replace("org/", "org:443/"), item.Url.Replace("org/", "org@other.invalid/"),
                 Prefix + "../library/zoneinfo.html", Prefix + "unknown.html", LocalDocSearch.LicenseUrl })
            Require(!LocalDocSearch.IsCatalogUrlAt(bad, Now), "only canonical catalog result links may open");
    }

    private static void Lifetime()
    {
        var first = new DateTimeOffset(2026, 12, 12, 7, 10, 45, 4, TimeSpan.Zero);
        var last = new DateTimeOffset(2026, 12, 12, 7, 26, 44, 291, TimeSpan.Zero);
        var link = Prefix + "zoneinfo.html";
        var page = LocalDocSearch.QueryAt("时区", first);
        Require(page.Count == 1 && page.UpdatedAt == first && page.Results.Single().FetchedAt == first,
                "later records are unavailable before their original timestamps");
        Require(!LocalDocSearch.QueryAt("文档", last.AddHours(96).AddTicks(-1)).IsStale &&
                LocalDocSearch.QueryAt("文档", last.AddHours(96)).IsStale, "freshness boundary");
        var expired = LocalDocSearch.QueryAt("时区", first.AddDays(365));
        Require(expired.State == LocalDocState.Ok && expired.Results.Count == 0 && expired.Count == 10 &&
                expired.UpdatedAt == last && expired.IsStale, "one expired row removed");
        Require(LocalDocSearch.IsCatalogUrlAt(link, first.AddDays(365).AddTicks(-1)) &&
                !LocalDocSearch.IsCatalogUrlAt(link, first.AddDays(365)) &&
                !LocalDocSearch.IsCatalogUrlAt(link, first.AddTicks(-1)), "recheck at click time");
        foreach (var instant in new[] { first.AddTicks(-1), last.AddDays(365) })
        {
            var rows = LocalDocSearch.QueryAt("文档", instant);
            Require(rows.State == LocalDocState.Unavailable && rows.Results.Count == 0 &&
                    rows.Count == 0 && rows.UpdatedAt == null, "unavailable is distinct from no matches");
        }
    }

    private static int Main()
    {
        CatalogIdentity();
        BilingualQueries();
        QueryAndLinkBoundaries();
        Lifetime();
        Console.WriteLine("PASS embedded public metadata, bilingual ranking, exact links, input and time boundaries");
        return 0;
    }
}
