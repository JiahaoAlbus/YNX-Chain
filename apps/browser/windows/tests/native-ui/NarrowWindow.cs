using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern uint GetDpiForWindow(IntPtr window);

    bool PrivateBlank(string tab, string draft) =>
        BrowserForeground() && GuideClosed() && LocalModeState(LocalPrivateMode, tab, 2, draft) &&
        !expired && watch.ElapsedMilliseconds < phaseEnd;

    void VerifyNarrowMenu(string tab)
    {
        var button = Field("Mode");
        Require(PrivateBlank(tab, "") && GuideControl(button, ControlType.Button, "Mode", LocalPrivateMode) &&
            button.Current.FrameworkId == "WPF" && button.Current.IsKeyboardFocusable &&
            button.Current.AcceleratorKey == "Ctrl+Shift+M" && ModeWindows().Count == 0 &&
            ModeFocusState() == "main", "NarrowModeShortcutUnavailable");
        Metric("modeShortcutAdvertised", true);
        // Focus is a precondition for an addressed Enter, never proof that
        // Ctrl+Shift+M was pressed. No global modifier state or keyboard input.
        if (!button.Current.HasKeyboardFocus)
        {
            Require(A.Equals(button, Field("Mode")) && BrowserForeground() &&
                ModeFocusState() == "main", "NarrowModeFocusTargetChanged");
            button.SetFocus();
        }
        bool OnButton() => PrivateBlank(tab, "") && ModeWindows().Count == 0 &&
            Selected("Engine") == "Bing" && A.Equals(button, Field("Mode")) &&
            GuideControl(button, ControlType.Button, "Mode", LocalPrivateMode) &&
            button.Current.HasKeyboardFocus && ModeFocusState() == "main";
        Wait(OnButton, "NarrowModeFocusNotVerified", 2400, 60);
        var existing = ModeWindows();
        Require(existing.Count == 0 && OnButton() && GetForegroundWindow() == main &&
            PostMessage(main, 0x0100, new IntPtr(0x0D), new IntPtr(0x001C0001)), "NarrowModeEnterNotDelivered");
        // Never send a release to another keyboard owner or a newly opened menu.
        if (GetForegroundWindow() == main && ModeFocusState() == "main" && button.Current.HasKeyboardFocus &&
            Owns(main, app!.Id, MainTitle) && !expired && watch.ElapsedMilliseconds < phaseEnd &&
            GetForegroundWindow() == main)
            Require(PostMessage(main, 0x0101, new IntPtr(0x0D), new IntPtr(unchecked((int)0xC01C0001))),
                "NarrowModeEnterReleaseNotDelivered");
        var menu = ObserveModePopup(LocalPrivateMode, existing);
        Require(ModeWindows().SetEquals(new[] { menu.Window }) && LocalModeState(LocalPrivateMode, tab, 2, ""),
            "NarrowModePopupOwnerChanged");
        CheckModeWindow(menu);
        var current = InspectMode(menu.Window, LocalPrivateMode) ?? throw new Rejected("NarrowModePopupChanged");
        CheckLauncherEntry(menu, current);
        RequireMenuForeground(menu, current.Items[^1]);
        Metric("modeEnterOpenedOwnedMenu", true);
        EscapeMode(menu);
        // No corrective SetFocus after dismissal. The app itself must do it.
        Wait(OnButton, "NarrowModeEscapeLostFocus", 2700, 60);
        Metric("modeEscapeReturnedToButton", true);
    }

    void VerifyPrivateEngine(string tab)
    {
        const string chosen = "YNX Search";
        SetModeDraft(LocalPrivateMode, tab, 2, Draft);
        var path = Path.Combine(profile, "search-engine.json");
        MustBeAbsent(path);
        var engine = Field("Engine");
        bool OnEngine() => PrivateBlank(tab, Draft) && A.Equals(engine, Field("Engine")) &&
            GuideControl(engine, ControlType.ComboBox, "Engine", "搜索引擎") &&
            engine.Current.FrameworkId == "WPF" && engine.Current.AcceleratorKey == "Ctrl+Shift+E";
        var dropdown = Pattern<ExpandCollapsePattern>(engine, ExpandCollapsePattern.Pattern);
        Require(dropdown.Current.ExpandCollapseState == ExpandCollapseState.Collapsed &&
            Selected("Engine") == "Bing" && ModeWindows().Count == 0 && OnEngine(), "PrivateEngineNotReady");
        dropdown.Expand();
        A? option = null;
        IntPtr popup = IntPtr.Zero;
        Wait(() =>
        {
            var windows = ModeWindows();
            if (windows.Count != 1 || !OnEngine() ||
                dropdown.Current.ExpandCollapseState != ExpandCollapseState.Expanded) return false;
            popup = windows.Single();
            var matches = Descendants(engine, ControlType.ListItem).Where(x => Name(x) == chosen).ToArray();
            if (matches.Length != 1) return false;
            option = matches[0];
            return option.Current.ProcessId == app!.Id && option.Current.FrameworkId == "WPF" &&
                option.Current.IsEnabled && !option.Current.IsOffscreen && !option.Current.BoundingRectangle.IsEmpty;
        }, "PrivateEngineListUnavailable", 3000, 60);
        var pick = Pattern<SelectionItemPattern>(option!, SelectionItemPattern.Pattern);
        Require(!pick.Current.IsSelected && A.Equals(pick.Current.SelectionContainer, engine) &&
            Name(option!) == chosen && Selected("Engine") == "Bing" && ModeWindows().SetEquals(new[] { popup }) &&
            OnEngine(), "PrivateEngineChoiceChanged");
        pick.Select();
        Wait(() => OnEngine() && Selected("Engine") == chosen, "PrivateEngineNotSelected", 2600, 60);
        if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Expanded)
        {
            Require(ModeWindows().SetEquals(new[] { popup }) && OnEngine(), "PrivateEngineLostPopup");
            dropdown.Collapse();
        }
        Wait(() => dropdown.Current.ExpandCollapseState == ExpandCollapseState.Collapsed && ModeWindows().Count == 0 &&
            OnEngine() && Selected("Engine") == chosen, "PrivateEngineDismissalFailed", 2600, 60);
        MustBeAbsent(path);
        Metric("privateLocalEngineKeptDraft", true);
    }

    void CheckNarrowModeAndEngine()
    {
        // Run last so neither a resize nor a private choice changes the earlier
        // installation, restart, search, download or comparison observations.
        var owner = Root();
        string original = SelectedModeTab();
        bool Restored() => TabCountMatches(1) && SelectedModeTab() == original && LibraryAddress(Address()) &&
            Label("Mode") == OrdinaryMode && Selected("Engine") == "Bing" && SnapshotHasIana(soleTab: true);
        Require(Restored() && GuideClosed() && BrowserForeground() && ModeWindows().Count == 0,
            "NarrowOriginalReferenceMissing");
        var visual = Pattern<WindowPattern>(owner, WindowPattern.Pattern);
        var resize = Pattern<TransformPattern>(owner, TransformPattern.Pattern);
        var previous = owner.Current.BoundingRectangle;
        uint dpi = GetDpiForWindow(main);
        bool CanResize() => BrowserForeground() && A.Equals(owner, Root()) && !visual.Current.IsModal &&
            visual.Current.WindowVisualState == WindowVisualState.Normal && resize.Current.CanResize &&
            GetDpiForWindow(main) == dpi && ModeWindows().Count == 0 && !expired && watch.ElapsedMilliseconds < phaseEnd;
        Require(dpi is >= 96 and <= 768 && !previous.IsEmpty && previous.Height > 0 && CanResize(),
            "NarrowWindowCannotResize");
        double scale = dpi / 96.0;
        bool resized = previous.Width > 655 * scale;
        try
        {
            if (resized) resize.Resize(Math.Round(624 * scale), previous.Height);
            Wait(() =>
            {
                if (!CanResize() || !Restored() || owner.Current.BoundingRectangle.Width > 655 * scale) return false;
                var nav = Field("Home").Current.BoundingRectangle;
                var address = DocsPeer("Address", ControlType.Edit, "网址或搜索内容").Current.BoundingRectangle;
                var once = DocsPeer("SearchOnce", ControlType.Button, "仅这一次搜索").Current.BoundingRectangle;
                var go = DocsPeer("Go", ControlType.Button, "打开或搜索").Current.BoundingRectangle;
                var engine = Field("Engine").Current.BoundingRectangle;
                return !nav.IsEmpty && !engine.IsEmpty && address.Top >= nav.Bottom && engine.Right <= once.Left + 1 &&
                    once.Right <= address.Left + 1 && address.Right <= go.Left + 1 && address.Width >= 180 * scale &&
                    owner.Current.BoundingRectangle.Contains(go);
            }, "NarrowEditorGeometryUnavailable", 4000, 80);
            Metric("narrowEditorUsable", true);
            var newPrivate = DocsPeer("NewPrivate", ControlType.Button, "新建本机无痕标签页（普通网络）");
            var open = Pattern<InvokePattern>(newPrivate, InvokePattern.Pattern);
            Require(Restored() && GuideClosed() && CanResize(), "NarrowPrivateEntryChanged");
            open.Invoke();
            Wait(() => SelectedModeTab() != original && PrivateBlank(SelectedModeTab(), ""),
                "NarrowPrivateTabUnavailable", 12000, 80);
            string tab = SelectedModeTab();
            VerifyNarrowMenu(tab);
            VerifyPrivateEngine(tab);
            var close = TabClose(Field(tab), selected: true);
            var retire = Pattern<InvokePattern>(close, InvokePattern.Pattern);
            Require(A.Equals(close, Field("CloseTab")) && Selected("Engine") == "YNX Search" &&
                PrivateBlank(tab, Draft) && ModeWindows().Count == 0, "PrivateEngineTabChanged");
            retire.Invoke();
            Wait(Restored, "PrivateEngineChangedOrdinaryTab", 5000, 80);
            MustBeAbsent(Path.Combine(profile, "search-engine.json"));
            Metric("privateEnginePreservedBing", true);
        }
        finally
        {
            if (resized && CanResize())
                resize.Resize(previous.Width, previous.Height);
        }
        Wait(() => CanResize() && Math.Abs(owner.Current.BoundingRectangle.Width - previous.Width) <= 2 &&
            Math.Abs(owner.Current.BoundingRectangle.Height - previous.Height) <= 2 && Restored(),
            "NarrowWindowNotRestored", 3200, 60);
        Metric("narrowWindowRestored", true);
    }
}
