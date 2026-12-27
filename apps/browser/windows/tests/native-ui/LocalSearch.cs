using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const string DocsTitle = "YNX Search · 本地文档";
    const string DocsEntry = "zoneinfo — IANA time zone support — Python 3.15.3 documentation";
    const string DocsUrl = "https://docs.python.org/3/library/zoneinfo.html";

    sealed class DocsRun
    {
        public string Original = "", Tab = "";
        public JsonElement[] History = [];
        public IntPtr Window;
        public A? Dialog;
    }

    void CheckYnxSearch(bool ready)
    {
        var run = new DocsRun();
        if (!ready) NotTested("ynxSearchLocal", "RestoredReferenceUnavailable");
        if (ready && Step("ynxSearchLocal", 28, () => SearchLocalIndex(run)))
            Step("ynxSearchReference", 37, () => OpenIndexedDocument(run));
        else NotTested("ynxSearchReference", "LocalResultsNotVerified");
        if (run.Tab.Length != 0)
            Step("ynxSearchRetire", 12, () => RetireDocsTab(run));
        else NotTested("ynxSearchRetire", "NoOwnedSearchTab");
    }

    // A separate modal HWND, never an element supplied by a rendered document.
    bool DocsOwner(DocsRun run, A root)
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        var info = root.Current;
        return thread != 0 && pid == app!.Id && ModeWindow(run.Window, thread) &&
            GetWindow(run.Window, 4) == main && Owns(run.Window, app.Id, DocsTitle) &&
            info.ProcessId == app.Id && info.NativeWindowHandle == run.Window.ToInt64() &&
            info.FrameworkId == "WPF" && info.ControlType == ControlType.Window &&
            info.AutomationId == "YnxDocsWindow" && info.Name == DocsTitle && info.IsEnabled && !info.IsOffscreen &&
            root.TryGetCurrentPattern(WindowPattern.Pattern, out var modal) && modal is WindowPattern pattern && pattern.Current.IsModal;
    }

    A? DocsItem(DocsRun run, string id)
    {
        var root = run.Dialog!;
        var matches = root.FindAll(TreeScope.Descendants, new PropertyCondition(A.AutomationIdProperty, id));
        if (matches.Count == 0) return null;
        var item = matches[0];
        Require(matches.Count == 1 && item.Current.ProcessId == app!.Id && item.Current.FrameworkId == "WPF",
            "UnexpectedDocsControl_" + id);
        var node = item;
        for (int depth = 0; depth < 32 && node != null; depth++)
        {
            if (A.Equals(node, root)) return item;
            Require(node.Current.ControlType != ControlType.Document && node.Current.ControlType != ControlType.Window &&
                node.Current.AutomationId != "WebContent", "UnexpectedDocsParent");
            node = TreeWalker.RawViewWalker.GetParent(node);
        }
        throw new Rejected("DetachedDocsControl");
    }

    static bool DocsVisible(A? item, ControlType type, string name) =>
        item is { Current.IsOffscreen: false, Current.IsEnabled: true } && item.Current.ControlType == type &&
        Name(item) == name && item.Current.BoundingRectangle is { Width: > 0, Height: > 0 };

    bool DocsResults(DocsRun run, string query, bool hit)
    {
        Require(DocsOwner(run, run.Dialog!), "DocsWindowChanged");
        var input = DocsItem(run, "YnxDocsQuery");
        if (!DocsVisible(input, ControlType.Edit, "搜索本地文档") ||
            Pattern<ValuePattern>(input!, ValuePattern.Pattern).Current.Value != query ||
            !DocsVisible(DocsItem(run, "YnxDocsGo"), ControlType.Button, "搜索") ||
            !DocsVisible(DocsItem(run, "YnxDocsClose"), ControlType.Button, "关闭") ||
            !DocsVisible(DocsItem(run, "YnxDocsSummary"), ControlType.Text,
                hit ? "本地文档 · 找到 1 条" : "本地文档 · 没有匹配结果")) return false;
        var title = DocsItem(run, "YnxDocsTitle0");
        var url = DocsItem(run, "YnxDocsUrl0");
        var open = DocsItem(run, "YnxDocsOpen0");
        if (DocsItem(run, "YnxDocsOpen1") != null) return false;
        if (!hit) return title == null && url == null && open == null;
        return DocsVisible(title, ControlType.Text, DocsEntry) && DocsVisible(url, ControlType.Text, DocsUrl) &&
               DocsVisible(open, ControlType.Button, "打开第 1 条结果");
    }

    static bool DocsRecordMatches(JsonElement row, string tab, string url) =>
        !row.GetProperty("Private").GetBoolean() && TabToken(row.GetProperty("Id").GetGuid()) == tab &&
        row.GetProperty("Url").GetString() == url;

    bool DocsRecords(DocsRun run, bool visited)
    {
        var history = ReadProfileRows("history.jsonl", 512 * 1024);
        var state = ReadProfileRows("state.json", 512 * 1024);
        int added = visited ? 1 : 0;
        return history != null && history.Length == run.History.Length + added &&
            run.History.Select(x => x.GetRawText()).SequenceEqual(history.Take(run.History.Length).Select(x => x.GetRawText())) &&
            state != null && state.Length == 1 + added && state.Any(row =>
                TabToken(row.GetProperty("Id").GetGuid()) == run.Original && !row.GetProperty("Private").GetBoolean() &&
                LibraryAddress(row.GetProperty("Url").GetString()!)) &&
            (!visited || (DocsRecordMatches(history[^1], run.Tab, DocsUrl) &&
                          state.Any(row => DocsRecordMatches(row, run.Tab, DocsUrl))));
    }

    void VerifyLocalResult(DocsRun run, string text, bool hit, string metric)
    {
        Wait(() => DocsResults(run, text, hit), "MissingDocsResult_" + metric, 3500, 60);
        // The owner is disabled by ShowDialog. Read only its selection and identity.
        Require(SelectedModeTab() == run.Tab && Label("Mode") == OrdinaryMode && Selected("Engine") == "Bing" &&
            Label("Identity") == "普通网络 · 新标签页" && Control("Stop") is not { Current.IsOffscreen: false } &&
            DocsRecords(run, false), "LocalQueryChangedTabEngineOrRecords");
        Metric(metric, true);
    }

    void SearchAgain(DocsRun run, string text)
    {
        Require(DocsOwner(run, run.Dialog!), "DocsOwnerLost");
        var field = DocsItem(run, "YnxDocsQuery");
        Require(DocsVisible(field, ControlType.Edit, "搜索本地文档"), "DocsQueryFieldMissing");
        var input = Pattern<ValuePattern>(field!, ValuePattern.Pattern);
        Require(!input.Current.IsReadOnly, "DocsSearchNotEditable");
        input.SetValue(text);
        Wait(() => input.Current.Value == text, "DocsInputNotApplied", 1800, 60);
        var go = DocsItem(run, "YnxDocsGo");
        Require(DocsVisible(go, ControlType.Button, "搜索") && DocsOwner(run, run.Dialog!) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "DocsQueryNotReady");
        Pattern<InvokePattern>(go!, InvokePattern.Pattern).Invoke();
    }

    void SearchLocalIndex(DocsRun run)
    {
        run.Original = SelectedModeTab();
        Require(TabCountMatches(1) && LibraryAddress(Address()) && Label("Mode") == OrdinaryMode &&
            Selected("Engine") == "Bing" && OwnWindow(app!, DocsTitle, false) == IntPtr.Zero,
            "DocsRequiresOriginalReference");
        run.History = ReadProfileRows("history.jsonl", 512 * 1024) ?? throw new Rejected("DocsHistoryMissing");
        Require(run.History.Length > 0 && DocsRecords(run, false), "DocsInitialRecordsUnexpected");
        Metric("ynxLocalPhase", "newTab");
        NewBlank();
        Wait(() => SelectedModeTab() != run.Original && TabCountMatches(2), "DocsTabNotCreated", 3000, 60);
        run.Tab = SelectedModeTab();
        Require(run.Tab != run.Original && LocalModeState(OrdinaryMode, run.Tab, 2, "") &&
            Field("SearchOnce").Current.AcceleratorKey == "Ctrl+K", "DocsRequiresNewOrdinaryTab");
        // Use the owned Ctrl+K button's UIA action. Never send global keys.
        var editor = Field("Address");
        editor.SetFocus();
        Wait(() => editor.Current.HasKeyboardFocus, "DocsAddressNotFocused", 2000, 60);
        Metric("ynxLocalPhase", "oneUseSelection");
        Click("SearchOnce");
        Wait(() => Control("SearchOnceBing") is { Current.HasKeyboardFocus: true } &&
            Control("SearchOnceYNXSearch") is { Current.IsOffscreen: false, Current.IsKeyboardFocusable: true },
            "DocsOneUseChoiceMissing", 2600, 60);
        Click("SearchOnceYNXSearch");
        bool Armed() => Control("SearchOnceStatus") is { Current.IsOffscreen: false } hint &&
            Name(hint).StartsWith("本次 · YNX Search", StringComparison.Ordinal) &&
            Control("CancelSearchOnce") is { Current.IsOffscreen: false } && Selected("Engine") == "Bing";
        Wait(() => Armed() && editor.Current.HasKeyboardFocus, "DocsOverrideNotSelected", 2600, 60);
        Pattern<ValuePattern>(editor, ValuePattern.Pattern).SetValue("时区");
        Wait(() => LocalModeState(OrdinaryMode, run.Tab, 2, "时区"), "DocsAddressNotApplied", 2000, 60);
        Require(Armed() && !expired && watch.ElapsedMilliseconds < phaseEnd, "DocsOverrideLostBeforeSubmit");
        Metric("ynxLocalPhase", "addressInvoke");
        Click("Go");
        Metric("ynxLocalPhase", "awaitOwnedDialog");
        Wait(() => (run.Window = OwnWindow(app!, DocsTitle, false)) != IntPtr.Zero, "DocsDialogNotShown", 4000, 60);
        Wait(() =>
        {
            var root = A.FromHandle(run.Window);
            if (!DocsOwner(run, root)) return false;
            run.Dialog = root;
            return true;
        }, "DocsPeerNotReady", 2400, 60);
        Metric("ynxLocalPhase", "firstResult");
        VerifyLocalResult(run, "时区", true, "ynxChineseLocalHit");
        Metric("ynxLocalPhase", "clientCapture");
        try { CaptureDocs(run); }
        catch (System.Runtime.InteropServices.ExternalException error)
            when (error is not System.Runtime.InteropServices.COMException)
        {
            // Missing GDI support cannot substitute for (or waive) UIA checks.
            Metric("ynxSearchCapture", Reason(error));
        }
        Metric("ynxLocalPhase", "emptyResult");
        SearchAgain(run, "ynxnohit94732");
        VerifyLocalResult(run, "ynxnohit94732", false, "ynxEmptyLocalResult");
        Metric("ynxLocalPhase", "finalResult");
        SearchAgain(run, "zoneinfo");
        VerifyLocalResult(run, "zoneinfo", true, "ynxEnglishLocalHit");
        Metric("ynxLocalPhase", "verified");
    }

    void CaptureDocs(DocsRun run)
    {
        // Only the client area of the owned, native, single-result dialog.
        // No desktop fallback and no parent window, profile data or WebView.
        bool Safe()
        {
            if (!DocsResults(run, "时区", true)) return false;
            var root = run.Dialog!;
            var fields = Descendants(root, ControlType.Edit);
            return fields.Length == 1 && A.Equals(fields[0], DocsItem(run, "YnxDocsQuery")) &&
                Descendants(root, ControlType.Document).Length == 0 &&
                Descendants(root, ControlType.Window).Length == 0 &&
                DocsItem(run, "YnxDocsTitle1") == null && DocsItem(run, "YnxDocsUrl1") == null &&
                SelectedModeTab() == run.Tab && Label("Mode") == OrdinaryMode &&
                !expired && watch.ElapsedMilliseconds < phaseEnd;
        }
        foreach (uint flags in new uint[] { 3, 1 })
        {
            if (!ModeClient(run.Window, out var bounds) || bounds.Width < 360 || bounds.Height < 220) break;
            using var image = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
            Require(Safe(), "DocsCaptureNotLocal");
            if (!ModePrint(run.Window, image, flags)) continue;
            bool Rendered(string id)
            {
                var area = (DocsItem(run, id) ?? throw new Rejected("DocsCaptureItemLost")).Current.BoundingRectangle;
                return !area.IsEmpty && ModeInk(image, (int)area.Top - bounds.Top, (int)area.Bottom - bounds.Top);
            }
            if (!Rendered("YnxDocsTitle0") || !Rendered("YnxDocsUrl0")) continue;
            Require(Safe() && ModeClient(run.Window, out var after) && after == bounds, "DocsCaptureContextChanged");
            using var dest = new FileStream(Path.Combine(output, "local-search.png"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None);
            image.Save(dest, ImageFormat.Png);
            Metric("ynxSearchCapture", "ownedLocalResult");
            return;
        }
        Metric("ynxSearchCapture", "unavailableOrBlank");
    }

    void OpenIndexedDocument(DocsRun run)
    {
        Require(DocsResults(run, "zoneinfo", true) && SelectedModeTab() == run.Tab &&
            Label("Mode") == OrdinaryMode && Selected("Engine") == "Bing" && DocsRecords(run, false),
            "DocsSelectionChanged");
        var open = DocsItem(run, "YnxDocsOpen0");
        Require(DocsVisible(open, ControlType.Button, "打开第 1 条结果") &&
            DocsVisible(DocsItem(run, "YnxDocsUrl0"), ControlType.Text, DocsUrl) &&
            DocsOwner(run, run.Dialog!) && !expired && watch.ElapsedMilliseconds < phaseEnd,
            "DocsTargetChanged");
        var action = Pattern<InvokePattern>(open!, InvokePattern.Pattern);
        long started = watch.ElapsedMilliseconds;
        // One invocation only. A late/missing acknowledgement is never a
        // reason to retry the click or visit the expected address directly.
        Metric("ynxReferencePhase", "invoke");
        action.Invoke();
        Metric("ynxReferencePhase", "awaitDialogClose");
        Metric("ynxOpenActionReturned", true);
        Wait(() => !IsWindow(run.Window), "DocsDialogStillOpen", 4200, 60);
        Wait(() => SelectedModeTab() == run.Tab && TabCountMatches(2) && Label("Mode") == OrdinaryMode &&
            Selected("Engine") == "Bing" && Control("CancelSearchOnce") is not { Current.IsOffscreen: false } &&
            Control("SearchOnceStatus") is not { Current.IsOffscreen: false },
            "DocsDidNotConsumeOneUseChoice", 3200, 60);
        Metric("ynxDefaultBingPreserved", true);
        Metric("ynxReferencePhase", "awaitHttpsAndContent");
        Wait(() =>
        {
            Require(SelectedModeTab() == run.Tab && Label("Mode") == OrdinaryMode, "DocsLandingTabChanged");
            var status = Label("Security");
            if (status.Contains("HTTP 403") || status.Contains("HTTP 429")) throw new Rejected("DocsSiteRefused");
            if (status.Contains("（HTTP ")) throw new Rejected("DocsHttpError");
            if (status.StartsWith("证书验证失败")) throw new Rejected("DocsCertificateError");
            if (status.StartsWith("无法连接") || status.StartsWith("网络已断开") ||
                status.StartsWith("连接超时") || status.StartsWith("无法解析") || status.StartsWith("连接已重置"))
                throw new Rejected("DocsConnectionFailed");
            if (status.StartsWith("加载已") || status.StartsWith("已停止") || status.StartsWith("导航未完成"))
                throw new Rejected("DocsNavigationIncomplete");
            if (Address() != DocsUrl || Label("Identity") != "普通网络 · docs.python.org") return false;
            Metric("ynxTargetAddressObserved", true);
            foreach (var document in Documents())
            {
                var text = Body(document);
                RejectChallenge(Name(document) + "\n" + text);
                if (!text.Contains("zoneinfo", StringComparison.OrdinalIgnoreCase) ||
                    !text.Contains("ZoneInfoNotFoundError", StringComparison.Ordinal) ||
                    !text.Contains("TZPATH", StringComparison.Ordinal)) continue;
                Metric("ynxReferenceContentObserved", true);
                if (status.StartsWith("HTTPS", StringComparison.Ordinal)) return true;
            }
            return false;
        }, "DocsHttpsOrRenderedContentNotObserved", 25500);
        Metric("ynxClickToRenderedMs", watch.ElapsedMilliseconds - started);
        Metric("ynxReferencePhase", "awaitSingleVisit");
        Wait(() => DocsRecords(run, true), "DocsSingleVisitNotCommitted", 4500, 80);
        Require(SelectedModeTab() == run.Tab && Address() == DocsUrl && Label("Mode") == OrdinaryMode &&
            Selected("Engine") == "Bing", "DocsReferenceNotRetained");
        Metric("ynxSingleVisitCommitted", true);
        Metric("ynxReferencePhase", "verified");
    }

    void RetireDocsTab(DocsRun run)
    {
        if (IsWindow(run.Window))
        {
            Require(run.Dialog != null && DocsOwner(run, run.Dialog), "DocsCannotVerifyModalForClose");
            var close = DocsItem(run, "YnxDocsClose");
            Require(DocsVisible(close, ControlType.Button, "关闭") && DocsOwner(run, run.Dialog!) &&
                !expired && watch.ElapsedMilliseconds < phaseEnd, "DocsCloseControlUnavailable");
            Pattern<InvokePattern>(close!, InvokePattern.Pattern).Invoke();
            Wait(() => !IsWindow(run.Window), "DocsCloseNotAcknowledged", 3300, 60);
        }
        Require(run.Tab != run.Original && TabCountMatches(2) && SelectedModeTab() == run.Tab &&
            Label("Mode") == OrdinaryMode && !expired && watch.ElapsedMilliseconds < phaseEnd,
            "DocsTabOwnershipChanged");
        Click("CloseTab");
        Wait(() => TabCountMatches(1) && SelectedModeTab() == run.Original && LibraryAddress(Address()) &&
            Label("Mode") == OrdinaryMode && Selected("Engine") == "Bing" && SnapshotHasIana(soleTab: true),
            "DocsOriginalReferenceNotRestored", 5600, 80);
    }
}
