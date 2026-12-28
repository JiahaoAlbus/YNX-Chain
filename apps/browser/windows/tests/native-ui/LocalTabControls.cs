using System;
using System.IO;
using System.Linq;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    // A visible window or a familiar class name is not sufficient. Compare the
    // window, UI thread and process in memory against both original samples.
    bool SameTabBackground() => beforeInstall.Equals(beforeLaunch) && beforeInstall.StillForeground() &&
        ForegroundKind(GetForegroundWindow()) == "external" && beforeLaunch.StillForeground();

    // No typing, focus request, active-window change, web navigation, or
    // invocation of a page element. Only fixed WPF buttons and strip items.
    void VerifyOwnedPrivateTabControls()
    {
        var owner = Root();
        void Boundary()
        {
            Require(!expired && watch.ElapsedMilliseconds < phaseEnd && SameTabBackground() &&
                A.Equals(owner, Root()) && DocsDispatcher(IntPtr.Zero) && GuideClosed() &&
                GetLastActivePopup(main) == main && SameTabBackground(), "OwnedTabsWindowChanged");
        }
        Boundary();
        var records = new DocsRun
        {
            Original = SelectedModeTab(),
            History = ReadProfileRows("history.jsonl", 512 * 1024) ?? throw new Rejected("OwnedTabsMissingHistory")
        };
        void RecordsUnchanged()
        {
            Require(records.History.Length > 0 && DocsRecords(records, false) && VmIdle(),
                "OwnedTabsRecordsChanged");
            RequireEmptyVmProfile();
            MustBeAbsent(Path.Combine(profile, "search-engine.json"));
        }
        bool Reference() => TabCountMatches(1) && SelectedModeTab() == records.Original &&
            Label("Mode") == OrdinaryMode && LibraryAddress(Address()) &&
            Label("Identity") == "普通网络 · www.iana.org" && Selected("Engine") == "Bing" &&
            Control("Stop") is not { Current.IsOffscreen: false };
        bool Choice(string? name) => name == null
            ? Control("CancelSearchOnce") is not { Current.IsOffscreen: false } &&
              Control("SearchOnceStatus") is not { Current.IsOffscreen: false }
            : Control("SearchOnceStatus") is { Current.IsOffscreen: false } hint &&
              Name(hint) == "本次 · " + name + "    默认设置不变" &&
              Control("CancelSearchOnce") is { } cancel &&
              GuideControl(cancel, ControlType.Button, "CancelSearchOnce", "取消本次搜索引擎");
        string ordinary = "", privacy = "";
        bool Local(bool privateTab, int count)
        {
            string id = privateTab ? privacy : ordinary;
            return LocalModeState(privateTab ? LocalPrivateMode : OrdinaryMode, id, count, "") &&
                Selected("Engine") == "Bing" && Selected("Tabs") == (privateTab ? "无痕 · 新标签页" : "新标签页") &&
                Control("Stop") is not { Current.IsOffscreen: false };
        }
        void Strip(params string[] ids)
        {
            var rows = Descendants(Field("TabStrip"), ControlType.ListItem);
            Require(rows.Length == ids.Length && rows.All(t => t.Current.ProcessId == app!.Id &&
                t.Current.FrameworkId == "WPF") && ids.Distinct().Count() == ids.Length &&
                rows.Select(t => t.Current.AutomationId).SequenceEqual(ids), "OwnedTabsIdentityChanged");
        }
        void Editors()
        {
            var request = DraftEditorCache();
            void Check(string id, string name)
            {
                var peer = Field(id);
                Require(DraftEditorState(peer, peer.GetUpdatedCache(request), id, name, "") == "verified",
                    "OwnedTabsEmptyEditorUnavailable");
            }
            Check("Address", "网址或搜索内容");
            Check("HomeSearch", "主页网址或搜索内容");
        }
        void Button(string id, string name, Func<bool> current)
        {
            Boundary();
            var peer = DocsPeer(id, ControlType.Button, name);
            var invoke = Pattern<InvokePattern>(peer, InvokePattern.Pattern);
            Require(current() && A.Equals(peer, Field(id)), "OwnedTabsButtonChanged");
            Boundary();
            invoke.Invoke();
        }
        void AwaitState(Func<bool> state, string failure, int limit = 2700) =>
            Wait(() => { Boundary(); return state(); }, failure, limit, 80);
        void Choose(bool privateTab, int count, string id, string label, string choice)
        {
            Button("SearchOnce", "仅这一次搜索", () => Local(privateTab, count) && Choice(null));
            AwaitState(() => Control(id) is { Current.IsOffscreen: false } option &&
                GuideControl(option, ControlType.Button, id, label), "OwnedTabsChoicesUnavailable");
            Button(id, label, () => Local(privateTab, count));
            AwaitState(() => Local(privateTab, count) && Choice(choice), "OwnedTabsChoiceNotArmed");
        }
        void Select(bool toPrivate)
        {
            Boundary();
            Strip(records.Original, ordinary, privacy);
            var targetTab = Field(toPrivate ? privacy : ordinary);
            var select = Pattern<SelectionItemPattern>(targetTab, SelectionItemPattern.Pattern);
            Require(!select.Current.IsSelected && A.Equals(select.Current.SelectionContainer, Field("TabStrip")) &&
                GuideControl(targetTab, ControlType.ListItem, toPrivate ? privacy : ordinary,
                    toPrivate ? "无痕 · 新标签页" : "新标签页") &&
                Local(!toPrivate, 3) && Choice(toPrivate ? "Google" : "YNX Search"), "OwnedTabsSwitchChanged");
            Boundary();
            select.Select();
            AwaitState(() => Local(toPrivate, 3) && Choice(toPrivate ? "YNX Search" : "Google"),
                "OwnedTabsSelectionNotIsolated");
            Editors();
        }
        void CloseSelected(bool privateTab)
        {
            Boundary();
            if (privateTab) Strip(records.Original, ordinary, privacy);
            else Strip(records.Original, ordinary);
            string id = privateTab ? privacy : ordinary;
            var close = TabClose(Field(id), selected: true);
            var action = Pattern<InvokePattern>(close, InvokePattern.Pattern);
            Require(Local(privateTab, privateTab ? 3 : 2) && Choice(privateTab ? "YNX Search" : null) &&
                A.Equals(close, Field("CloseTab")), "OwnedTabsCloseChanged");
            Boundary();
            action.Invoke();
            AwaitState(() => Control(id) == null && (privateTab ? Local(false, 2) && Choice("Google") : Reference()),
                "OwnedTabsCloseNotObserved", 4200);
        }

        RecordsUnchanged();
        Strip(records.Original);
        Button("NewTab", "新建标签页", () => Reference() && Choice(null));
        AwaitState(() => TabCountMatches(2) && (ordinary = SelectedModeTab()) != records.Original &&
            Local(false, 2) && Choice(null), "OwnedTabsStandardUnavailable");
        Strip(records.Original, ordinary);
        Editors();
        Choose(false, 2, "SearchOnceGoogle", "仅这一次 · Google", "Google");
        Button("NewPrivate", "新建本机无痕标签页（普通网络）", () => Local(false, 2) && Choice("Google"));
        AwaitState(() => TabCountMatches(3) && (privacy = SelectedModeTab()) != ordinary &&
            Local(true, 3) && Choice(null), "OwnedTabsPrivateUnavailable", 12000);
        Strip(records.Original, ordinary, privacy);
        Editors();
        Metric("ownedPrivateEmptyEditors", true);
        Choose(true, 3, "SearchOnceYNXSearch", "仅这一次 · YNX Search · 本地", "YNX Search");
        Select(false);
        Select(true);
        Metric("ownedPrivateChoicesIsolated", true);
        CloseSelected(true);
        Editors();
        Metric("ownedPrivateClosedToStandard", true);
        Button("CancelSearchOnce", "取消本次搜索引擎", () => Local(false, 2) && Choice("Google"));
        AwaitState(() => Local(false, 2) && Choice(null), "OwnedTabsChoiceNotCancelled");
        CloseSelected(false);
        Strip(records.Original);
        RecordsUnchanged();
        Require(Reference() && Choice(null), "OwnedTabsOriginalNotRestored");
        Boundary();
        Metric("ownedTabsOriginalAndHistoryPreserved", true);
    }
}
