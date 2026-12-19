using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    bool searchChallenge;

    string Selected(string id)
    {
        var items = Pattern<SelectionPattern>(Field(id), SelectionPattern.Pattern).Current.GetSelection();
        Require(items.Length == 1 && items[0].Current.ProcessId == app!.Id, "SelectionUnavailable_" + id);
        return Name(items[0]);
    }

    void Submit(string value)
    {
        var editor = Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern);
        Require(!editor.Current.IsReadOnly, "AddressNotEditable");
        editor.SetValue(value);
        Wait(() => Address() == value, "AddressInputNotApplied", 2500);
        Click("Go");
    }

    bool IsBing()
    {
        if (!Uri.TryCreate(Address(), UriKind.Absolute, out var uri) || uri.Scheme != "https" ||
            !(uri.IdnHost.Equals("bing.com", StringComparison.OrdinalIgnoreCase) ||
              uri.IdnHost.EndsWith(".bing.com", StringComparison.OrdinalIgnoreCase))) return false;
        return uri.Query.TrimStart('?').Split('&').Any(pair => pair.StartsWith("q=", StringComparison.OrdinalIgnoreCase) &&
            Uri.UnescapeDataString(pair[2..].Replace('+', ' ')).Equals(Query, StringComparison.OrdinalIgnoreCase));
    }

    // Provider processes for an embedded renderer can differ from the WPF
    // process. Accept documents only in the verified application window tree.
    bool Embedded(A element)
    {
        var root = Root();
        bool withinDocument = false;
        A? current = element;
        for (int depth = 0; depth < 96 && current != null; depth++)
        {
            if (A.Equals(current, root)) return withinDocument;
            if (current.Current.ControlType == ControlType.Window) return false;
            withinDocument |= current.Current.ControlType == ControlType.Document;
            current = TreeWalker.RawViewWalker.GetParent(current);
        }
        return false;
    }

    A[] Documents() => Descendants(Root(), ControlType.Document)
        .Where(x => !x.Current.IsOffscreen && Embedded(x)).Take(4).ToArray();

    static string Body(A document)
    {
        if (document.TryGetCurrentPattern(TextPattern.Pattern, out var raw) && raw is TextPattern pattern)
        {
            string text = pattern.DocumentRange.GetText(48000);
            if (!string.IsNullOrWhiteSpace(text)) return text;
        }
        return string.Join(" ", Descendants(document, ControlType.Text).Take(250).Where(x => !x.Current.IsOffscreen).Select(Name));
    }

    static void RejectChallenge(string text)
    {
        if (new[] { "verify you are human", "verify that you are human", "one last step", "unusual traffic",
                    "complete the security check", "enter the characters you see", "access denied",
                    "请完成安全验证", "请输入验证码", "证明你是真人", "人机验证" }
                .Any(marker => text.Contains(marker, StringComparison.OrdinalIgnoreCase)))
            throw new Rejected("SiteVerificationOrRefusal");
    }

    A? Result()
    {
        foreach (var page in Documents())
        {
            try { RejectChallenge(Name(page) + "\n" + Body(page)); }
            catch (Rejected) { searchChallenge = true; throw; }
            foreach (A link in Descendants(page, ControlType.Hyperlink))
            {
                string name = Name(link).Trim().Replace('‑', '-').Replace('–', '-');
                if (!name.StartsWith("IANA-managed Reserved Domains", StringComparison.OrdinalIgnoreCase)) continue;
                if (link.Current.IsEnabled && Embedded(link)) return link;
            }
        }
        return null;
    }

    void Bing()
    {
        Require(Selected("Engine") == "Bing", "BingNotSelected");
        long start = watch.ElapsedMilliseconds;
        Submit(Query);
        Wait(() =>
        {
            if (!IsBing())
            {
                foreach (var document in Documents())
                {
                    try { RejectChallenge(Name(document) + "\n" + Body(document)); }
                    catch (Rejected) { searchChallenge = true; throw; }
                }
                return false;
            }
            return Result() != null;
        }, "RenderedBingResultNotFound", 33000);
        Metric("bingRenderedResultMs", watch.ElapsedMilliseconds - start);
    }

    void ClickResult()
    {
        Require(IsBing(), "BingDocumentChanged");
        var anchor = Result() ?? throw new Rejected("IanaLinkUnavailable");
        if (anchor.Current.IsOffscreen && anchor.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var scroll))
            ((ScrollItemPattern)scroll).ScrollIntoView();
        Require(Embedded(anchor) && !anchor.Current.IsOffscreen && IsBing(), "IanaLinkNotVisible");
        Pattern<InvokePattern>(anchor, InvokePattern.Pattern).Invoke();
        WaitForIana("resultLanding");
    }

    static bool ExactIana(string value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
        uri.IdnHost == "www.iana.org" && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.AbsolutePath.TrimEnd('/') == "/domains/reserved";

    void WaitForIana(string metric)
    {
        long start = watch.ElapsedMilliseconds;
        Wait(() =>
        {
            if (!ExactIana(Address()) || Label("Identity") != "Standard · www.iana.org") return false;
            foreach (A document in Documents())
            {
                string text = Body(document);
                RejectChallenge(Name(document) + "\n" + text);
                if ((Name(document) + "\n" + text).Contains("IANA-managed Reserved Domains", StringComparison.OrdinalIgnoreCase) &&
                    text.Contains("example.org", StringComparison.OrdinalIgnoreCase) &&
                    text.Contains("RFC 2606", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }, "IanaRenderedContentNotObserved", 26000);
        Metric(metric + "RenderedMs", watch.ElapsedMilliseconds - start);
        Wait(() => Label("Security").StartsWith("HTTPS", StringComparison.Ordinal) && SnapshotHasIana(), "IanaNavigationNotCommitted", 10000);
    }

    void ReturnToLocal()
    {
        // Close each tab created by the search stage, including an optional
        // new-window result. This avoids automatically replaying Bing on restart.
        for (int i = 0; i < 4; i++)
        {
            if (Label("Identity") == "Standard · New tab" && Address() == "") return;
            string previous = Address();
            Click("CloseTab");
            Wait(() => Address() != previous || Label("Identity") == "Standard · New tab", "SearchTabDidNotClose", 5000);
            if (Address() == "")
                Wait(() => Label("Identity").StartsWith("Standard · ", StringComparison.Ordinal), "LocalTabNotReady", 6000);
        }
        throw new Rejected("CouldNotRetireSearchTabs");
    }

    void Direct()
    {
        Require(Label("Identity").StartsWith("Standard · ", StringComparison.Ordinal), "NotStandard");
        Submit(Iana);
        WaitForIana("direct");
    }

    void NewBlank()
    {
        Click("NewTab");
        Wait(() => Label("Identity") == "Standard · New tab" && Address() == "" && Selected("Tabs") == "New tab", "NewTabNotReady", 10000);
    }

    void Download()
    {
        MustBeAbsent(download);
        Submit(Csv);
        Confirm(app!, "Download review", "Download from www.iana.org?", download, 6, 20000);
        Wait(() => File.Exists(download) && !File.Exists(download + ".crdownload") && CompletedDownload(),
            "DownloadNotCommitted", 26000);
        Regular(download, false);
        long size = new FileInfo(download).Length;
        Require(size is > 512 and < 1048576, "UnexpectedCsvSize");
        var raw = File.ReadAllBytes(download);
        string[] lines = new UTF8Encoding(false, true).GetString(raw).TrimStart('\ufeff').Replace("\r", "").Split('\n');
        Require(lines.Length >= 50 && lines[0] == "Value,Description,Reference" &&
            new[] { "100,Continue,", "200,OK,", "404,Not Found,", "500,Internal Server Error," }
                .All(prefix => lines.Any(row => row.StartsWith(prefix, StringComparison.Ordinal))),
            "DownloadedContentNotIanaStatusCsv");
        Metric("downloadedBytes", raw.Length);
        Metric("downloadSha256", Convert.ToHexString(SHA256.HashData(raw)).ToLowerInvariant());
    }

    bool CompletedDownload()
    {
        string path = Path.Combine(profile, "downloads.jsonl");
        if (!File.Exists(path)) return false;
        Regular(path, false);
        Require(new FileInfo(path).Length < 128 * 1024, "RecordFileTooLarge");
        var rows = File.ReadAllLines(path);
        if (rows.Length == 0) return false;
        Require(rows.Length == 1, "UnexpectedDownloadRecords");
        using var json = JsonDocument.Parse(rows[0]);
        var row = json.RootElement;
        return !row.GetProperty("Private").GetBoolean() && row.GetProperty("Title").GetString() == CsvName &&
               row.GetProperty("Url").GetString() == Csv;
    }

    void Switch(bool privacy)
    {
        var combo = Field("Tabs");
        var dropdown = Pattern<ExpandCollapsePattern>(combo, ExpandCollapsePattern.Pattern);
        if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) dropdown.Expand();
        try
        {
            A? item = null;
            Wait(() => (item = Descendants(combo, ControlType.ListItem)
                .LastOrDefault(x => x.Current.ProcessId == app!.Id && Name(x) == (privacy ? "InPrivate · Private tab" : "New tab"))) != null,
                "TabOptionNotFound", 4000);
            Root();
            Pattern<SelectionItemPattern>(item!, SelectionItemPattern.Pattern).Select();
        }
        finally { if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Expanded) dropdown.Collapse(); }
        Wait(() => Label("Identity") == (privacy ? "InPrivate · New tab" : "Standard · New tab"),
            "TabSwitchFailed", 4000);
    }

    void PrivateTabs()
    {
        NewBlank();
        Click("NewPrivate");
        Wait(() => Label("Identity") == "InPrivate · New tab" && Address() == "", "InPrivateUnavailable", 12000);
        Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern).SetValue(Draft);
        Wait(() => Address() == Draft, "CouldNotEnterDraft", 2000);
        Switch(false);
        Require(Address() == "", "DraftLeakedToStandard");
        Switch(true);
        Require(Address() == Draft, "DraftLostOnTabSwitch");
        Click("CloseTab");
        Wait(() => Label("Identity") == "Standard · New tab" && Address() == "", "PrivateTabNotClosed", 5000);
    }

    void OnionBlock()
    {
        Require(Label("Identity") == "Standard · New tab" && Address() == "", "NoLocalStandardTab");
        Submit("qa-check.onion");
        Wait(() => Label("Security").Contains("Nothing was sent to a search engine", StringComparison.Ordinal),
                "OnionRejectionMissing", 3000);
        Require(Label("Identity") == "Standard · New tab" && Address() == "qa-check.onion", "UnexpectedOnionNavigation");
    }

    bool SnapshotHasIana()
    {
        string path = Path.Combine(profile, "state.json");
        if (!File.Exists(path)) return false;
        Regular(path, false);
        Require(new FileInfo(path).Length < 512 * 1024, "StateFileTooLarge");
        using var json = JsonDocument.Parse(File.ReadAllBytes(path));
        return json.RootElement.EnumerateArray().Any(tab => !tab.GetProperty("Private").GetBoolean() &&
            ExactIana(tab.GetProperty("Url").GetString()!));
    }

    void VerifyRecords(bool requireIana, bool requireDownload)
    {
        foreach (string name in new[] { "state.json", "history.jsonl", "downloads.jsonl" })
        {
            string path = Path.Combine(profile, name);
            if (!File.Exists(path)) continue;
            Regular(path, false);
            Require(new FileInfo(path).Length < 512 * 1024, "RecordFileTooLarge");
            string raw = File.ReadAllText(path);
            using var file = JsonDocument.Parse(name == "state.json" ? raw : "[" + string.Join(',', File.ReadAllLines(path)) + "]");
            foreach (var row in file.RootElement.EnumerateArray())
            {
                var url = row.GetProperty("Url").GetString()!;
                Require(!row.GetProperty("Private").GetBoolean() && !url.Contains("qa-check.onion", StringComparison.OrdinalIgnoreCase) &&
                        !row.GetRawText().Contains("QA-only private draft", StringComparison.OrdinalIgnoreCase),
                        "UnexpectedPrivateOrBlockedRecord");
                if (name == "state.json")
                    Require(ExactIana(url), "UnexpectedRecoveryDestination");
            }
        }
        if (requireIana) Require(SnapshotHasIana(), "IanaNotSaved");
        if (requireDownload) Require(CompletedDownload() && File.Exists(download), "MissingDownloadOnRestart");
    }

    int Execute()
    {
        int exit = 1;
        try
        {
            if (!Step("freshRunnerAndPayload", 30, Preflight)) return exit = 2;
            if (!Step("installAndVerifyShortcut", 52, Install)) return 1;
            if (!Step("coldStart", 35, () => Launch(false))) return 1;
            Step("ownedLocalWindowCapture", 6, CaptureLocalTab);
            if (Step("bingRenderedResult", 36, Bing))
                Step("bingResultToIana", 39, ClickResult);
            else Metric("bingChallengeOrRefusal", searchChallenge);
            bool retired = Step("retireSearchTabs", 18, ReturnToLocal);
            bool direct = Step("ianaDirectHttps", 38, Direct);
            bool downloadOk = Step("newStandardTab", 12, NewBlank) && Step("downloadCsv", 48, Download);
            if (Step("privateTabSwitchAndClose", 31, PrivateTabs)) Step("onionAddressBoundary", 5, OnionBlock);
            if (!Step("exit", 13, Close)) return 1;
            bool clean = Step("closedProfile", 5, () => VerifyRecords(direct, downloadOk));
            if (clean && retired && direct && Step("restartFromShortcut", 35, () => Launch(true)))
            {
                Step("restoredIanaDocument", 38, () => WaitForIana("restored"));
                Step("restoredRecords", 6, () => VerifyRecords(true, downloadOk));
                Step("exitAfterRestart", 13, Close);
            }
            else failed = true;
            return exit = failed ? 1 : 0;
        }
        catch (Exception ex)
        {
            Metric("unexpectedFailure", Reason(ex));
            return 1;
        }
        finally
        {
            RequestOwnedClose();
            lock (gate)
            {
                if (!expired) Write(exit == 0 ? "PASSED" : exit == 2 ? "REFUSED" : "INCOMPLETE");
            }
        }
    }
}
