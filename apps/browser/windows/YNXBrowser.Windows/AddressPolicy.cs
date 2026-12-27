using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace YNXBrowser.Windows;

// Only an explicit submission can enter the search path. Popups, redirects
// and existing recovery records must already be ordinary web destinations.
internal sealed record SearchChoice(string Engine, string Template)
{
    internal const string LocalName = "YNX Search";
    internal static readonly string[] Engines = ["Bing", "Google", "Yandex", "DuckDuckGo", LocalName, "Custom"];
    internal static readonly SearchChoice Default = new("Bing", "");
    internal const string Placeholder = "{query}";
    internal string Endpoint => Engine switch
    {
        "Bing" => "https://www.bing.com/search?q={query}",
        "Google" => "https://www.google.com/search?q={query}",
        "Yandex" => "https://yandex.com/search/?text={query}",
        "DuckDuckGo" => "https://duckduckgo.com/?q={query}",
        "Custom" => Template,
        _ => ""
    };

    internal static bool ValidTemplate(string template)
    {
        if (string.IsNullOrEmpty(template) || template.Length > 2048 ||
            !template.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
            template.Any(c => char.IsWhiteSpace(c) || char.IsControl(c) || c == '\\' || c == '#'))
            return false;
        int slot = template.IndexOf(Placeholder, StringComparison.Ordinal);
        if (slot < 0 || slot != template.LastIndexOf(Placeholder, StringComparison.Ordinal))
            return false;
        int first = template.IndexOfAny(['/', '?'], "https://".Length);
        if (first < 0 || slot <= first)
            return false;
        var probe = template.Replace(Placeholder, "check");
        return !probe.Contains('{') && !probe.Contains('}') && AddressPolicy.IsWeb(probe) &&
               Uri.IsWellFormedUriString(probe, UriKind.Absolute);
    }

    // An unrecognized setting never silently sends a query to another engine.
    internal static SearchChoice? Read(string path)
    {
        try
        {
            using var json = JsonDocument.Parse(File.ReadAllText(path));
            var root = json.RootElement;
            if (root.ValueKind != JsonValueKind.Object || root.EnumerateObject().Count() != 2 ||
                !root.TryGetProperty("Engine", out var engine) || !root.TryGetProperty("Template", out var template) ||
                engine.ValueKind != JsonValueKind.String || template.ValueKind != JsonValueKind.String)
                return null;
            var selected = new SearchChoice(engine.GetString()!, template.GetString()!);
            return Engines.Contains(selected.Engine) && (selected.Template == "" || ValidTemplate(selected.Template)) &&
                   (selected.Engine != "Custom" || selected.Template != "") ? selected : null;
        }
        catch (FileNotFoundException) { return Default; }
        catch (DirectoryNotFoundException) { return Default; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
    }

    internal void Write(string path)
    {
        if (!Engines.Contains(Engine) || (Template.Length > 0 && !ValidTemplate(Template)) ||
            (Engine == "Custom" && Template == ""))
            throw new ArgumentException("Invalid search choice.");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temp, JsonSerializer.Serialize(this));
            File.Move(temp, path, true);
        }
        finally { try { File.Delete(temp); } catch { } }
    }
}

internal static class AddressPolicy
{
    internal const string Blank = "about:blank";
    internal const string OnionWarning = "此原生窗口不打开 .onion，也未发送至搜索引擎。请使用独立虚拟机中的 Tor 并等待实际验证；Ctrl+Shift+P 查看说明。";

    internal static bool HasOnion(string text)
    {
        // Do not hand a disguised .onion string to a public search engine,
        // including Unicode dot variants or percent-encoded address input.
        if (text.Length > 32768) return true;
        try
        {
            for (int pass = 0; pass < 5; pass++)
            {
                string normalized = text.Normalize(NormalizationForm.FormKC)
                    .Replace('\u3002', '.').Replace('\uff61', '.');
                if (normalized.Any(c => char.GetUnicodeCategory(c) == UnicodeCategory.Format))
                    normalized = new string(normalized.Where(c => char.GetUnicodeCategory(c) != UnicodeCategory.Format).ToArray());
                if (normalized.Contains(".onion", StringComparison.OrdinalIgnoreCase)) return true;
                string decoded = Uri.UnescapeDataString(normalized);
                if (decoded == normalized) return false;
                text = decoded;
            }
            return true; // Unbounded nested encodings cannot become a public query.
        }
        catch (Exception error) when (error is ArgumentException or UriFormatException) { return true; }
    }

    internal static bool IsWeb(string? value) => TryWeb(value, out _);

    internal static bool TryWeb(string? value, out Uri page)
    {
        page = null!;
        if (string.IsNullOrWhiteSpace(value) || value.Length > 32768 || value.Contains('\\') ||
            value.Any(char.IsControl) || !Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp) ||
            uri.Host.Length == 0 || uri.UserInfo.Length != 0 || uri.HostNameType == UriHostNameType.Unknown)
            return false;
        try
        {
            string ascii = uri.IdnHost;
            if (HasOnion(ascii) || (uri.Host != ascii && HasOnion(uri.Host))) return false;
        }
        catch (UriFormatException) { return false; }
        page = uri;
        return true;
    }

    internal static bool CanOpen(string value) => value == Blank || IsWeb(value);

    internal static bool TryResolve(string text, SearchChoice? selected, out string target, out string problem)
    {
        // Callers that can only navigate must never turn a local query into a URL.
        return TryInput(text, selected, out target, out var local, out problem) && local == null;
    }

    internal static bool TryInput(string text, SearchChoice? selected, out string target, out string? local, out string problem)
    {
        target = "";
        local = null;
        problem = "Enter a valid HTTP or HTTPS address or a search phrase.";
        string value = text.Trim();
        if (value.Length == 0 || value.Length > 8192 || value.Any(char.IsControl)) return false;
        if (HasOnion(value)) { problem = OnionWarning; return false; }

        bool absolute = value.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                        value.StartsWith("http://", StringComparison.OrdinalIgnoreCase);
        string candidate = absolute ? value : "https://" + value;
        if (TryWeb(candidate, out var page) &&
            (absolute || page.HostNameType is UriHostNameType.IPv4 or UriHostNameType.IPv6 ||
             page.IsLoopback || page.IdnHost.Contains('.')))
        {
            target = page.AbsoluteUri;
            return true;
        }
        // Never turn an unsupported scheme, credential-bearing URL, or a
        // malformed URL into a query (including a bare host with a bad port).
        if (absolute || value.Contains("://") || value.Contains('\\') ||
            (!value.Contains(' ') && value.Contains('@')) ||
            (Uri.CheckSchemeName(value.Split(':')[0]) && value.Contains(':') && !value.Contains(' ')))
            return false;
        // The common address, scheme, credential and onion rules above have priority.
        // No synthetic URI can reach WebView2, history or tab restoration.
        if (selected?.Engine == SearchChoice.LocalName)
        {
            local = value;
            return true;
        }
        if (selected is null || !SearchChoice.ValidTemplate(selected.Endpoint))
        {
            problem = "Choose a search engine or correct the HTTPS search template. No query was sent.";
            return false;
        }
        var resolved = selected.Endpoint.Replace(SearchChoice.Placeholder, Uri.EscapeDataString(value));
        if (!IsWeb(resolved)) return false;
        target = resolved;
        return true;
    }
}
