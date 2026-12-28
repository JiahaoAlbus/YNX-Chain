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
        public ForegroundSample? Background;
        public bool ControlsOnly => Background.HasValue;
    }

    bool CheckYnxSearch(bool ready)
    {
        var run = new DocsRun();
        if (!ready) NotTested("ynxSearchLocal", "RestoredReferenceUnavailable");
        else if (independentAfterModeFailure && !BrowserForeground())
        {
            // Only after the two unsubmitted tabs were positively retired.
            // No focus request, keyboard input, pointer event or retry here.
            NotTested("ynxSearchKeyboardFocus", "BrowserKeyboardForegroundUnavailable");
            run.Background = new ForegroundSample(GetForegroundWindow());
            ready = SameSearchBackground(run.Background);
            if (!ready) NotTested("ynxSearchLocal", "UnresolvedSearchWindowBoundary");
        }
        if (ready && Step("ynxSearchLocal", 28, () => SearchLocalIndex(run)))
            Step("ynxSearchReference", 37, () => OpenIndexedDocument(run));
        else NotTested("ynxSearchReference", "LocalResultsNotVerified");
        if (run.Tab.Length != 0)
            return Step("ynxSearchRetire", 12, () => RetireDocsTab(run));
        NotTested("ynxSearchRetire", "NoOwnedSearchTab");
        return false;
    }

    bool SameSearchBackground(ForegroundSample? background) => background is { } seen &&
        ForegroundKind(GetForegroundWindow()) == "external" && seen.StillForeground();

    // No desktop traversal. Check the installed main window's own dispatcher
    // before each action, including when a different app has keyboard focus.
    bool DocsDispatcher(IntPtr dialog)
    {
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        if (thread == 0 || app == null || pid != app.Id || IsIconic(main) ||
            !Matches(app, Path.Combine(target, "YNXBrowser.exe")) || !Owns(main, app.Id, MainTitle) ||
            IsWindowEnabled(main) != (dialog == IntPtr.Zero)) return false;
        bool unexpected = false;
        return EnumThreadWindows(thread, (hwnd, _) =>
        {
            if (hwnd != main && hwnd != dialog && IsWindowVisible(hwnd)) unexpected = true;
            return true;
        }, IntPtr.Zero) && !unexpected && !expired && watch.ElapsedMilliseconds < phaseEnd;
    }

    void CheckSearchMain(ForegroundSample? background)
    {
        Require(DocsDispatcher(IntPtr.Zero) && GetLastActivePopup(main) == main &&
            (BrowserForeground() || SameSearchBackground(background)), "SearchMainWindowChanged");
    }

    A DocsPeer(string id, ControlType type, string label)
    {
        var peer = Field(id); // verified ancestor chain, excluding renderer content
        Require(GuideControl(peer, type, id, label) && peer.Current.FrameworkId == "WPF" &&
            peer.Current.IsKeyboardFocusable, "DocsPeerUnavailable_" + id);
        return peer;
    }

    bool DocsTabPair(DocsRun run)
    {
        var tabs = Descendants(Field("TabStrip"), ControlType.ListItem);
        return tabs.Length == 2 && tabs.All(t => t.Current.ProcessId == app!.Id) &&
            tabs[0].Current.AutomationId == run.Original && tabs[1].Current.AutomationId == run.Tab &&
            run.Tab != run.Original && SelectedModeTab() == run.Tab;
    }

    void InvokeDocsButton(DocsRun run, string id, string label, string draft)
    {
        var button = DocsPeer(id, ControlType.Button, label);
        var invoke = Pattern<InvokePattern>(button, InvokePattern.Pattern);
        Require(LocalModeState(OrdinaryMode, run.Tab, 2, draft) && Selected("Engine") == "Bing" &&
            DocsRecords(run, false) && A.Equals(button, Field(id)), "DocsTargetMoved");
        CheckSearchMain(run.Background);
        invoke.Invoke();
    }

    // A separate modal HWND, never an element supplied by a rendered document.
    bool DocsOwner(DocsRun run, A root)
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        var info = root.Current;
        return thread != 0 && pid == app!.Id && ModeWindow(run.Window, thread) &&
            IsWindowEnabled(run.Window) && !IsIconic(run.Window) && DocsDispatcher(run.Window) &&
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
        Require(DocsOwner(run, run.Dialog!) && !expired && watch.ElapsedMilliseconds < phaseEnd,
            "DocsQueryOwnerChanged");
        input.SetValue(text);
        Wait(() => input.Current.Value == text, "DocsInputNotApplied", 1800, 60);
        var go = DocsItem(run, "YnxDocsGo");
        Require(DocsVisible(go, ControlType.Button, "搜索") && DocsOwner(run, run.Dialog!) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "DocsQueryNotReady");
        Pattern<InvokePattern>(go!, InvokePattern.Pattern).Invoke();
    }

    void SearchLocalIndex(DocsRun run)
    {
        Metric("ynxSearchInput", run.ControlsOnly ? "ownedUiaPatterns" : "keyboardFocusAndUia");
        RecordLaunchForeground("ynxSearchBefore");
        run.Original = SelectedModeTab();
        Require(TabCountMatches(1) && LibraryAddress(Address()) && Label("Mode") == OrdinaryMode &&
            Selected("Engine") == "Bing" && OwnWindow(app!, DocsTitle, false) == IntPtr.Zero,
            "DocsRequiresOriginalReference");
        run.History = ReadProfileRows("history.jsonl", 512 * 1024) ?? throw new Rejected("DocsHistoryMissing");
        Require(run.History.Length > 0 && DocsRecords(run, false), "DocsInitialRecordsUnexpected");
        Metric("ynxLocalPhase", "newTab");
        Require(GuideClosed() && DocsPeer("NewTab", ControlType.Button, "新建标签页").Current.AcceleratorKey == "Ctrl+T",
            "DocsTabEntryMissing");
        CheckSearchMain(run.Background);
        NewBlank();
        Wait(() => SelectedModeTab() != run.Original && TabCountMatches(2), "DocsTabNotCreated", 3000, 60);
        run.Tab = SelectedModeTab();
        Require(DocsTabPair(run) && LocalModeState(OrdinaryMode, run.Tab, 2, "") &&
            Field("SearchOnce").Current.AcceleratorKey == "Ctrl+K", "DocsRequiresNewOrdinaryTab");
        // Choose once via its native button. The keyboard checks remain
        // mandatory on the original path. Never retry with a different path.
        var editor = DocsPeer("Address", ControlType.Edit, "网址或搜索内容");
        if (!run.ControlsOnly)
        {
            CheckSearchMain(run.Background);
            Require(BrowserForeground(), "DocsKeyboardForegroundMissing");
            editor.SetFocus();
            Wait(() => BrowserForeground() && editor.Current.HasKeyboardFocus,
                "DocsAddressNotFocused", 2000, 60);
        }
        Metric("ynxLocalPhase", "oneUseSelection");
        InvokeDocsButton(run, "SearchOnce", "仅这一次搜索", "");
        Wait(() => Control("SearchOnceBing") is { Current.IsKeyboardFocusable: true } bing &&
            GuideControl(bing, ControlType.Button, "SearchOnceBing", "仅这一次 · Bing") &&
            (run.ControlsOnly || (BrowserForeground() && bing.Current.HasKeyboardFocus)) &&
            Control("SearchOnceYNXSearch") is { Current.IsOffscreen: false, Current.IsKeyboardFocusable: true },
            "DocsOneUseChoiceMissing", 2600, 60);
        InvokeDocsButton(run, "SearchOnceYNXSearch", "仅这一次 · YNX Search · 本地", "");
        bool Armed() => Control("SearchOnceStatus") is { Current.IsOffscreen: false } hint &&
            Name(hint) == "本次 · YNX Search    默认设置不变" &&
            Control("CancelSearchOnce") is { } cancel &&
            GuideControl(cancel, ControlType.Button, "CancelSearchOnce", "取消本次搜索引擎") &&
            Selected("Engine") == "Bing";
        Wait(() => Armed() && (run.ControlsOnly || (BrowserForeground() && editor.Current.HasKeyboardFocus)),
            "DocsOverrideNotSelected", 2600, 60);
        if (!run.ControlsOnly) Metric("ynxSearchKeyboardFocusObserved", true);
        var value = Pattern<ValuePattern>(editor, ValuePattern.Pattern);
        Require(!value.Current.IsReadOnly && A.Equals(editor, DocsPeer("Address", ControlType.Edit, "网址或搜索内容")) &&
            LocalModeState(OrdinaryMode, run.Tab, 2, "") && Armed(), "DocsDraftContextChanged");
        CheckSearchMain(run.Background);
        value.SetValue("时区");
        Wait(() => LocalModeState(OrdinaryMode, run.Tab, 2, "时区"), "DocsAddressNotApplied", 2000, 60);
        Metric("ynxLocalPhase", "addressInvoke");
        var go = Pattern<InvokePattern>(DocsPeer("Go", ControlType.Button, "打开或搜索"), InvokePattern.Pattern);
        Require(DocsRecords(run, false) && LocalModeState(OrdinaryMode, run.Tab, 2, "时区") && Armed(),
            "DocsOverrideLostBeforeSubmit");
        CheckSearchMain(run.Background);
        go.Invoke();
        Metric("ynxLocalPhase", "awaitOwnedDialog");
        Wait(() => (run.Window = OwnWindow(app!, DocsTitle, false)) != IntPtr.Zero, "DocsDialogNotShown", 4000, 60);
        Wait(() =>
        {
            var root = A.FromHandle(run.Window);
            if (!DocsOwner(run, root)) return false;
            run.Dialog = root;
            return true;
        }, "DocsPeerNotReady", 2400, 60);
        Metric("ynxSearchOwnedModal", true);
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
        Require(DocsTabPair(run) && TabCountMatches(2) &&
            Label("Mode") == OrdinaryMode && !expired && watch.ElapsedMilliseconds < phaseEnd,
            "DocsTabOwnershipChanged");
        var closeTab = TabClose(Field(run.Tab), selected: true);
        var retire = Pattern<InvokePattern>(closeTab, InvokePattern.Pattern);
        Require(A.Equals(closeTab, Field("CloseTab")) && SelectedModeTab() == run.Tab,
            "DocsCloseTabTargetChanged");
        CheckSearchMain(run.Background);
        retire.Invoke();
        Wait(() => TabCountMatches(1) && SelectedModeTab() == run.Original && LibraryAddress(Address()) &&
            Label("Mode") == OrdinaryMode && Selected("Engine") == "Bing" && SnapshotHasIana(soleTab: true),
            "DocsOriginalReferenceNotRestored", 5600, 80);
    }
}
