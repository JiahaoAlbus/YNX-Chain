using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace YNXBrowser.Windows;

internal enum LocalDocState { Ok, Invalid, Unavailable }

internal sealed record LocalDocHit(string Title, string Url, DateTimeOffset FetchedAt);

internal sealed record LocalDocPage(LocalDocState State, int Count, DateTimeOffset? UpdatedAt,
    IReadOnlyList<LocalDocHit> Results, bool IsStale);

// Read-only projection of linux/search/python-docs.json. This build has no user
// index, web provider, query cache or history. Only an explicit click may navigate.
internal static class LocalDocSearch
{
    internal const int MaxQueryLength = 256;
    internal const string RightsHolder = "Python Software Foundation";
    internal const string LicenseUrl = "https://docs.python.org/3/license.html";
    internal const string ResourceName = "YNXBrowser.Windows.Search.python-docs.json";

    private const string Prefix = "https://docs.python.org/3/library/";
    private static readonly TimeSpan Lifetime = TimeSpan.FromDays(365);
    private static readonly TimeSpan StaleAfter = TimeSpan.FromHours(96);

    // The names and synonyms follow portable-doc-search.js. Synonyms contribute
    // only to ranking, never to displayed text or link construction.
    private static readonly Dictionary<string, (string English, string Chinese)> Topics = new(StringComparer.Ordinal)
    {
        ["zoneinfo"] = ("timezone timezones zones tz", "时区 時區 时差 時差"),
        ["asyncio"] = ("async await coroutine coroutines concurrency loop", "异步 異步 非同步 协程 協程 事件循环 事件迴圈"),
        ["csv"] = ("comma separated read write reader writer", "逗号分隔 逗號分隔 表格读写 表格讀寫 写入表格 寫入表格 读取表格 讀取表格"),
        ["decimal"] = ("precision decimals float fixedpoint", "十进制 十進制 定点数 定點數 浮点 浮點 小数 小數 精度"),
        ["graphlib"] = ("graphs topological dependencies", "图结构 圖結構 图论 圖論 图算法 圖算法 拓扑 拓撲"),
        ["logging"] = ("log logs logger", "日志 日誌 记录器 記錄器"),
        ["pathlib"] = ("path directory directories folder folders filename", "路径 路徑 目录 目錄 文件系统 檔案系統 文件夹 資料夾"),
        ["sqlite3"] = ("sql sqlite database db", "数据库 資料庫 数据表 資料表"),
        ["statistics"] = ("stats average mean median variance stdev", "统计 統計 均值 平均数 平均數 平均值 中位数 中位數 标准差 標準差 方差"),
        ["tomllib"] = ("parser config configuration", "配置文件 設定檔 配置解析 設定文件"),
        ["zipfile"] = ("archive unzip zipped compression compress decompress", "压缩 壓縮 解压 解壓 归档 封存")
    };

    private static readonly HashSet<string> Common = new(
        ("a an the to for of with in on or and how do i can is use using from find " +
         "python python3 doc docs documentation library standard stdlib module modules").Split(' '),
        StringComparer.Ordinal);
    private static readonly HashSet<string> Broad = new(
        "file files read reading write writing reader writer".Split(' '), StringComparer.Ordinal);

    private sealed record Entry(string Module, LocalDocHit Hit, string[] Words, string[] Aliases, string[] Phrases);
    private static readonly Lazy<Entry[]?> Catalog = new(ReadCatalog);

    // Pin the exact reviewed source in both possible checkout line endings.
    // Even well-formed alternative JSON or an unrecognized URL is unavailable.
    internal static bool IsReviewedCatalog(ReadOnlySpan<byte> data)
    {
        if (data.Length is not (2504 or 2565)) return false;
        var digest = Convert.ToHexString(SHA256.HashData(data));
        return digest is "65337250511A9A7024AF0543CC7538764CCF837996F7ACBD8D1788119B201EA0"
                      or "C229BACC16AF58C55F48A17A41A5CADCFC3981F4B89A0EFD16C497E6476028C6";
    }

    private static Entry[]? ReadCatalog()
    {
        try
        {
            using var stream = typeof(LocalDocSearch).Assembly.GetManifestResourceStream(ResourceName);
            if (stream is null || stream.Length is not (2504 or 2565)) return null;
            byte[] raw = new byte[(int)stream.Length];
            stream.ReadExactly(raw);
            if (!IsReviewedCatalog(raw)) return null;
            using var json = JsonDocument.Parse(raw);
            var top = json.RootElement;
            var documents = top.GetProperty("documents");
            if (top.GetProperty("rightsHolder").GetString() != RightsHolder ||
                top.GetProperty("licenseUrl").GetString() != LicenseUrl ||
                documents.GetArrayLength() != Topics.Count) return null;

            var entries = new List<Entry>(Topics.Count);
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var doc in documents.EnumerateArray())
            {
                var url = doc.GetProperty("url").GetString();
                var title = doc.GetProperty("title").GetString();
                var module = Topics.Keys.SingleOrDefault(name => url == Prefix + name + ".html");
                if (module is null || !seen.Add(module) || string.IsNullOrWhiteSpace(title) ||
                    !DateTimeOffset.TryParseExact(doc.GetProperty("fetchedAt").GetString(),
                        "yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture,
                        DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var fetchedAt))
                    return null;
                var topic = Topics[module];
                var heading = title.Split(" — Python ", 2, StringSplitOptions.None)[0].ToLowerInvariant();
                entries.Add(new Entry(module, new LocalDocHit(title, url!, fetchedAt), Words(heading).ToArray(),
                    topic.English.Split(' '), topic.Chinese.Split(' ')));
            }
            return entries.ToArray();
        }
        catch (Exception ex) when (ex is IOException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return null;
        }
    }

    private static bool Active(LocalDocHit hit, DateTimeOffset now) =>
        now >= hit.FetchedAt && now - hit.FetchedAt < Lifetime;

    internal static bool IsCatalogUrl(string? url) => IsCatalogUrlAt(url, DateTimeOffset.UtcNow);

    internal static bool IsCatalogUrlAt(string? url, DateTimeOffset now) =>
        url != null && Catalog.Value?.Any(entry => entry.Hit.Url == url && Active(entry.Hit, now)) == true;

    private static IEnumerable<string> Words(string text)
    {
        // ASCII word boundaries match the JS engine even next to Han text.
        text = Regex.Replace(text, @"(?<![a-z0-9_])i[\s/]+o(?![a-z0-9_])", "io");
        foreach (Match match in Regex.Matches(text, "[a-z0-9]+")) yield return match.Value;
    }

    private static bool General(string text)
    {
        text = Regex.Replace(text, @"(?<![a-z0-9_])python\s*3(?:\.15(?:\.3)?)?(?![a-z0-9_])", "python");
        return Regex.IsMatch(text, @"\A(?:(?:python|docs?|documentation|standard|library|stdlib|modules?)(?![a-z0-9_])|标准库|標準庫|文档|文檔|文件說明|模块|模組|\s)+\z");
    }

    private static LocalDocPage Empty(LocalDocState state) => new(state, 0, null, Array.Empty<LocalDocHit>(), false);

    internal static LocalDocPage Query(string? query) => QueryAt(query, DateTimeOffset.UtcNow);

    internal static LocalDocPage QueryAt(string? query, DateTimeOffset now)
    {
        if (string.IsNullOrWhiteSpace(query) || query.Length > MaxQueryLength ||
            query.EnumerateRunes().Any(r => Rune.GetUnicodeCategory(r) is UnicodeCategory.Control or UnicodeCategory.Format))
            return Empty(LocalDocState.Invalid);

        string normalized;
        try { normalized = query.Trim().Normalize(NormalizationForm.FormKC).ToLowerInvariant(); }
        catch (ArgumentException) { return Empty(LocalDocState.Invalid); }

        var catalog = Catalog.Value;
        if (catalog is null) return Empty(LocalDocState.Unavailable);
        var eligible = catalog.Where(e => Active(e.Hit, now)).ToArray();
        if (eligible.Length == 0) return Empty(LocalDocState.Unavailable);

        var terms = Words(normalized).Where(t => !Common.Contains(t) && !t.All(char.IsAsciiDigit))
            .Distinct(StringComparer.Ordinal).ToArray();
        bool all = terms.Length == 0 && General(normalized);
        string compact = Regex.Replace(normalized, @"\s+", "");
        var chinese = catalog.Where(e => e.Phrases.Any(p => compact.Contains(p, StringComparison.Ordinal)))
            .Select(e => e.Module).ToHashSet(StringComparer.Ordinal);
        // Decide intent before filtering. A missing ZIP entry must not turn
        // "read a ZIP file" into a CSV result solely because it mentions files.
        var specific = terms.Where(t => !Broad.Contains(t)).ToArray();
        var keywords = specific.Length > 0 || chinese.Count > 0 ? specific : terms;
        string phrase = " " + string.Join(' ', terms) + " ";

        int Rank(Entry entry)
        {
            if (all) return 1;
            int score = chinese.Contains(entry.Module) ? 20 : 0;
            foreach (var term in keywords)
            {
                if (term == entry.Module) score += 40;
                else if (entry.Words.Contains(term)) score += 10;
                else if (entry.Aliases.Contains(term)) score += 6;
            }
            if (score > 0 && terms.Length > 1 &&
                (" " + string.Join(' ', entry.Words) + " ").Contains(phrase, StringComparison.Ordinal))
                score += 12;
            return score;
        }

        var results = eligible.Select(e => (e.Hit, Score: Rank(e))).Where(p => p.Score > 0)
            .OrderByDescending(p => p.Score).ThenByDescending(p => p.Hit.FetchedAt).Select(p => p.Hit).ToArray();
        var updatedAt = eligible.Max(e => e.Hit.FetchedAt);
        return new(LocalDocState.Ok, eligible.Length, updatedAt, Array.AsReadOnly(results), now - updatedAt >= StaleAfter);
    }
}
