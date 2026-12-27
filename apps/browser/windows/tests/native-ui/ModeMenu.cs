using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const string OrdinaryMode = "普通网络", LocalPrivateMode = "无痕 · 普通网络";
    static readonly string[] ModeCommands = { "ModeDetails", "ModeNewStandard", "ModeNewPrivate", "ModeVmGuide", "ModeVmSetup" };
    sealed record ModePopup(IntPtr Window, A[] Items);
    // Leave this set on an unresolved focus handoff. The outer stage
    // records the failure but must not continue interacting with the UI.
    bool vmFocusUnresolved;

    [StructLayout(LayoutKind.Sequential)]
    struct ModeThreadInfo
    {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rectangle CaretRect;
    }

    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref ModeThreadInfo info);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref LinkPoint point);
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList([Out] uint[] processes, uint capacity);

    // WPF hosts ContextMenu in a separate HwndSource. Never walk the desktop
    // UIA tree or search renderer descendants for controls with matching names.
    bool ModeWindow(IntPtr window, uint thread)
    {
        if (expired || app == null || window == main || !IsWindowVisible(window) ||
            GetWindowThreadProcessId(window, out uint pid) != thread || thread == 0 || pid != app.Id)
            return false;
        IntPtr owner = GetWindow(window, 4); // GW_OWNER. WPF can use an unowned popup.
        if (owner != IntPtr.Zero && owner != main) return false;
        var cls = new StringBuilder(256);
        return GetClassName(window, cls, cls.Capacity) > 0 &&
            cls.ToString().StartsWith("HwndWrapper[", StringComparison.Ordinal);
    }

    HashSet<IntPtr> ModeWindows()
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Require(thread != 0 && pid == app!.Id, "ModeOwnerLost");
        var windows = new HashSet<IntPtr>();
        EnumThreadWindows(thread, (window, _) =>
        {
            if (ModeWindow(window, thread)) windows.Add(window);
            return true;
        }, IntPtr.Zero);
        return windows;
    }

    ModePopup? InspectMode(IntPtr window, string mode)
    {
        var root = A.FromHandle(window);
        if (root.Current.ProcessId != app!.Id) return null;
        var menus = root.FindAll(TreeScope.Subtree, new PropertyCondition(A.AutomationIdProperty, "ModeMenu"))
            .Cast<A>().ToArray();
        if (menus.Length == 0) return null;
        Require(menus.Length == 1 && menus[0].Current.ProcessId == app.Id &&
            menus[0].Current.ControlType == ControlType.Menu, "ModePopupIdentityMismatch");
        var menu = menus[0];
        var items = Descendants(menu, ControlType.MenuItem);
        if (menu.Current.IsOffscreen || items.Length != ModeCommands.Length ||
            !items.Select(item => item.Current.AutomationId).SequenceEqual(ModeCommands) ||
            Name(items[0]) != mode) return null;
        foreach (var item in items)
        {
            var peer = item.Current;
            if (peer.ProcessId != app.Id || peer.IsOffscreen || !peer.IsEnabled ||
                peer.BoundingRectangle.IsEmpty || peer.BoundingRectangle.Width <= 0 ||
                peer.BoundingRectangle.Height <= 0 || string.IsNullOrWhiteSpace(peer.Name)) return null;
            _ = Pattern<InvokePattern>(item, InvokePattern.Pattern);
        }
        return new ModePopup(window, items);
    }

    ModePopup OpenMode(string mode)
    {
        Require(Label("Mode") == mode, "ModeButtonLabelMismatch");
        var existing = ModeWindows();
        Click("Mode");
        ModePopup? found = null;
        Wait(() =>
        {
            var matches = ModeWindows().Except(existing).Select(h => InspectMode(h, mode))
                .Where(menu => menu != null).ToArray();
            Require(matches.Length <= 1, "ModePopupAmbiguous");
            found = matches.SingleOrDefault();
            return found != null;
        }, "ModePopupOrOrderedCommandsUnavailable", 4000, 60);
        return found!;
    }

    void CheckModeWindow(ModePopup popup)
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Require(pid == app!.Id && ModeWindow(popup.Window, thread), "ModePopupNoLongerOwned");
    }

    // Two fixed read-only guide commands use UIA patterns, not keyboard or
    // pointer input. Do not move focus merely to expand an owned menu. No
    // launcher, tab change or dialog acknowledgement uses this permission.
    bool GuideControl(A item, ControlType type, string id, string label)
    {
        var peer = item.Current;
        return peer.ProcessId == app!.Id && peer.AutomationId == id && peer.Name == label &&
            peer.ControlType == type && peer.IsEnabled && !peer.IsOffscreen &&
            !peer.BoundingRectangle.IsEmpty && peer.BoundingRectangle.Width > 0 && peer.BoundingRectangle.Height > 0;
    }

    void CheckGuideHost(string tab, bool menuOpen, IntPtr modePopup = default)
    {
        vmFocusUnresolved = true;
        var root = Root();
        var browser = app!;
        Require(root.Current.ControlType == ControlType.Window && root.Current.NativeWindowHandle == main.ToInt64() &&
            root.Current.IsEnabled && !root.Current.IsOffscreen && Matches(browser, Path.Combine(target, "YNXBrowser.exe")) &&
            LocalModeState(OrdinaryMode, tab, 1, "") && Selected("Engine") == "Bing" &&
            Selected("Tabs") == "新标签页", "VmGuideOriginChanged");
        Require(VmIdle() && VmCompanionStatus(running: false), "VmGuideCompanionActive");
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Require(thread != 0 && pid == browser.Id, "VmGuideHostThreadChanged");
        // Only a single WPF menu popup on this dispatcher is admissible.
        // In particular an owned #32770 or a second dialog must not be active.
        int others = 0;
        IntPtr popup = IntPtr.Zero;
        Require(EnumThreadWindows(thread, (window, _) =>
        {
            if (window != main && IsWindowVisible(window))
            {
                others++;
                if (ModeWindow(window, thread)) popup = window;
            }
            return true;
        }, IntPtr.Zero), "VmGuideWindowEnumerationFailed");
        var active = GetLastActivePopup(main);
        Require((others == 0 || (menuOpen && others == 1 && popup != IntPtr.Zero)) &&
            (modePopup == IntPtr.Zero || modePopup == popup) &&
            (active == main || (active != IntPtr.Zero && (active == popup || !IsWindowVisible(active)))) &&
            IsWindowEnabled(main) && !IsIconic(main) && Owns(main, browser.Id, MainTitle) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "VmGuideHostBlocked");
    }

    void ShowModeGuide(string original)
    {
        CheckGuideHost(original, menuOpen: false);
        Require(GuideClosed(), "VmGuideAlreadyVisible");
        Require(GuideControl(Field("Mode"), ControlType.Button, "Mode", OrdinaryMode) &&
            Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern)
                .Current.ExpandCollapseState == ExpandCollapseState.Collapsed, "VmGuideModeButtonUnavailable");
        var popup = OpenMode(OrdinaryMode);
        CaptureModeMenu(popup, original);
        CheckModeWindow(popup);
        var verified = InspectMode(popup.Window, OrdinaryMode) ?? throw new Rejected("VmGuidePopupChanged");
        var entry = verified.Items.Single(x => x.Current.AutomationId == "ModeVmGuide");
        Require(GuideControl(entry, ControlType.MenuItem, "ModeVmGuide", "Tor / Nym 虚拟机说明…"),
            "VmGuideModeItemUnavailable");
        var action = Pattern<InvokePattern>(entry, InvokePattern.Pattern);
        CheckGuideHost(original, menuOpen: true, modePopup: popup.Window);
        Metric("modeVmGuideOwnedMenu", true);
        action.Invoke();
        Wait(() => !IsWindowVisible(popup.Window), "ModeMenuStayedOpen", 3000, 60);
        CheckVmGuidePanel("modeVmGuide", original);
        vmFocusUnresolved = false;
    }

    void InvokeMode(ModePopup popup, string command)
    {
        CheckModeWindow(popup);
        var item = popup.Items.Single(x => x.Current.AutomationId == command);
        Require(item.Current.ProcessId == app!.Id && !item.Current.IsOffscreen && item.Current.IsEnabled,
            "ModeCommandUnavailable");
        var invoke = Pattern<InvokePattern>(item, InvokePattern.Pattern);
        RequireMenuForeground(popup);
        invoke.Invoke();
        Wait(() => !IsWindowVisible(popup.Window), "ModeMenuStayedOpen", 3000, 60);
    }

    void RequireMenuForeground(ModePopup popup)
    {
        vmFocusUnresolved = true;
        CheckModeWindow(popup);
        var foreground = GetForegroundWindow();
        Require((foreground == main || foreground == popup.Window) && IsWindowEnabled(main) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "VmSetupForegroundChanged");
        vmFocusUnresolved = false;
    }

    void EscapeMode(ModePopup popup)
    {
        // Deliver VK_ESCAPE only to this specific app thread's focused HWND.
        // No SendKeys or desktop input if focus is unknown or another window.
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Wait(() => thread != 0 && pid == app!.Id && GetGUIThreadInfo(thread, ref info) &&
            (info.Focus == main || info.Focus == popup.Window) &&
            (info.Active == main || info.Active == popup.Window), "ModeFocusUnavailable", 2500, 50);
        RequireMenuForeground(popup);
        Require(GetWindowThreadProcessId(info.Focus, out uint owner) == thread && owner == pid &&
            PostMessage(info.Focus, 0x0100, new IntPtr(0x1B), new IntPtr(0x00010001)), "ModeEscapeNotDelivered");
        // The keydown may already have destroyed the popup. Never send keyup to a replacement.
        if (GetWindowThreadProcessId(info.Focus, out uint same) == thread && same == pid)
            PostMessage(info.Focus, 0x0101, new IntPtr(0x1B), new IntPtr(unchecked((int)0xC0010001)));
        Wait(() => !IsWindowVisible(popup.Window), "ModeEscapeDidNotDismiss", 3000, 60);
    }

    string SelectedModeTab()
    {
        var selected = Pattern<SelectionPattern>(Field("TabStrip"), SelectionPattern.Pattern).Current.GetSelection();
        Require(selected.Length == 1 && selected[0].Current.ProcessId == app!.Id &&
            selected[0].Current.AutomationId.StartsWith("Tab_", StringComparison.Ordinal), "ModeTabIdentityUnavailable");
        return selected[0].Current.AutomationId;
    }

    bool LocalModeState(string mode, string tab, int count, string draft)
    {
        string identity = mode == OrdinaryMode ? "普通网络 · 新标签页" : "本机无痕（普通网络） · 新标签页";
        return Label("Identity") == identity && Label("Mode") == mode && TabCountMatches(count) &&
            SelectedModeTab() == tab && Address() == draft && !Field("HomeSearch").Current.IsOffscreen &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == draft;
    }

    // No window titles, PID lists, command lines, handles or screenshots in
    // diagnostics. Explorer, the taskbar and another console are not desktops.
    string ForegroundKind(IntPtr window)
    {
        if (window == IntPtr.Zero) return "noForeground";
        if (window == main && app != null && Owns(main, app.Id, MainTitle)) return "browserMain";
        if (window == GetDesktopWindow()) return "desktop";
        if (window == GetShellWindow()) return "desktopShell";
        if (window == GetConsoleWindow())
        {
            var attached = new uint[1];
            uint count = GetConsoleProcessList(attached, 1);
            if (count == 1 && attached[0] == Environment.ProcessId) return "probeConsole";
            return count > 1 ? "sharedConsole" : "unverifiedConsole";
        }
        if (GetWindowThreadProcessId(window, out uint pid) == 0 || pid == 0) return "unknown";
        if (app != null && pid == app.Id) return "browserWindow";
        return pid == Environment.ProcessId ? "probeWindow" : "external";
    }

    static bool QuietThread(ModeThreadInfo info) =>
        info.MenuOwner == IntPtr.Zero && info.Capture == IntPtr.Zero && info.MoveSize == IntPtr.Zero &&
        (info.Flags & 0x1E) == 0; // GUITHREADINFO: no move/size, menu, system menu or popup menu

    static bool IdleForeground(IntPtr window)
    {
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        return IsWindowVisible(window) && IsWindowEnabled(window) && !IsIconic(window) &&
            GetWindow(window, 4) == IntPtr.Zero && GetLastActivePopup(window) == window &&
            GetGUIThreadInfo(0, ref info) && info.Active == window && QuietThread(info) &&
            (info.Focus == IntPtr.Zero || info.Focus == window || IsChild(window, info.Focus)) &&
            GetForegroundWindow() == window;
    }

    static bool BackgroundPermitted(string kind) => kind is "desktop" or "desktopShell" or "probeConsole";

    // Only the disposable, hosted UIA process can reach this path. A tracked
    // application window, even from our own PID, may be a modal dialog.
    string ModeFocusState()
    {
        var foreground = GetForegroundWindow();
        string kind = ForegroundKind(foreground);
        bool background = BackgroundPermitted(kind);
        if (kind != "browserMain" && !background) return kind;
        if (app == null || !Owns(main, app.Id, MainTitle)) return "ownerLost";
        if (!IsWindowEnabled(main)) return "disabled";
        if (IsIconic(main)) return "minimized";
        if (background && (GetLastActivePopup(main) != main || !IdleForeground(foreground))) return "notIdle";
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        if (thread == 0 || pid != app.Id || !GetGUIThreadInfo(thread, ref info)) return "threadUnknown";
        if (info.Active != main && !(background && info.Active == IntPtr.Zero)) return "inactive";
        if (!QuietThread(info)) return "captureOrMenu";
        if (info.Focus != IntPtr.Zero && info.Focus != main) return "otherFocus";
        if (GetForegroundWindow() != foreground) return "foregroundChanged";
        if (background) return kind;
        return info.Focus == main ? "main" : "noKeyboardFocus";
    }

    void FocusModeButton(string key, string mode, string tab, int count, string draft, bool prerequisite)
    {
        // UIA Invoke alone does not first focus the placement button as a
        // normal click would. Keep focus on a stable WPF element, not a tab
        // about to be retired. No desktop activation or global input.
        vmFocusUnresolved = true;
        bool requested = false;
        long start = watch.ElapsedMilliseconds;
        string initial = ModeFocusState();
        Metric(key + "Initial", initial);
        static bool Unowned(string value) => value is "unknown" or "external" or "sharedConsole" or
            "unverifiedConsole" or "probeWindow" or "browserWindow";
        bool waitForOwner = Unowned(initial);
        Wait(() =>
        {
            string state = ModeFocusState();
            Metric(key + "Last", state);
            if (Unowned(state))
            {
                waitForOwner = true;
                return false;
            }
            // After observing any unrelated foreground only Windows itself
            // may return it to this browser, within the same finite deadline.
            if (waitForOwner && state is not ("main" or "noKeyboardFocus")) return false;
            if (state is not ("main" or "noKeyboardFocus") && !BackgroundPermitted(state)) return false;
            if (ModeWindows().Count != 0 || !LocalModeState(mode, tab, count, draft)) return false;
            var button = Field("Mode");
            var peer = button.Current;
            if (peer.ProcessId != app!.Id || peer.ControlType != ControlType.Button ||
                peer.IsOffscreen || !peer.IsEnabled || !peer.IsKeyboardFocusable || peer.Name != mode ||
                peer.BoundingRectangle.IsEmpty || peer.BoundingRectangle.Width <= 0 || peer.BoundingRectangle.Height <= 0)
                return false;
            if (peer.HasKeyboardFocus && ModeFocusState() == "main")
            {
                Metric(key + "VerifiedMs", watch.ElapsedMilliseconds - start);
                return true;
            }
            if (!requested && !expired && watch.ElapsedMilliseconds < phaseEnd &&
                Matches(app!, Path.Combine(target, "YNXBrowser.exe")) && ModeFocusState() == state)
            {
                requested = true;
                Metric(key + "Requested", true);
                Metric(key + "Source", state);
                Require(ModeFocusState() == state && !expired && watch.ElapsedMilliseconds < phaseEnd,
                    "VmForegroundChangedBeforeFocus");
                button.SetFocus();
            }
            return false;
        }, prerequisite ? "VmBrowserFocusMissing" : "ModeButtonFocusMissing", prerequisite ? 3800 : 2200, 60);
        vmFocusUnresolved = false;
    }

    void CheckModeEscape(string mode, string tab, int count, string draft)
    {
        Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern).SetValue(draft);
        Wait(() => LocalModeState(mode, tab, count, draft), "ModeLocalDraftMissing", 3000);
        string key = mode == OrdinaryMode ? "modeStandard" : "modePrivate";
        FocusModeButton(key + "BeforeEscape", mode, tab, count, draft, prerequisite: false);
        EscapeMode(OpenMode(mode));
        Wait(() => LocalModeState(mode, tab, count, draft), "ModeEscapeChangedTabModeOrDraft", 3000);
        FocusModeButton(key + "AfterEscape", mode, tab, count, draft, prerequisite: false);
        Metric(mode == OrdinaryMode ? "modeStandardEscapePreservedDraft" : "modePrivateEscapePreservedDraft", true);
    }

    string NewModeTab(string command, string mode, string previous, int count)
    {
        InvokeMode(OpenMode(OrdinaryMode), command);
        string tab = "";
        Wait(() => TabCountMatches(count) && (tab = SelectedModeTab()) != previous &&
            LocalModeState(mode, tab, count, ""), "ModeNewTabStateMismatch", 12000);
        return tab;
    }

    static bool ModeClient(IntPtr window, out Rectangle rectangle)
    {
        rectangle = Rectangle.Empty;
        LinkPoint origin = default;
        if (!GetClientRect(window, out var client) || !ClientToScreen(window, ref origin) ||
            client.Width is <= 0 or > 5000 || client.Height is <= 0 or > 3500) return false;
        rectangle = new Rectangle(origin.X, origin.Y, client.Width, client.Height);
        return true;
    }

    static bool ModePrint(IntPtr window, Bitmap bitmap, uint flags)
    {
        using var graphics = Graphics.FromImage(bitmap);
        var dc = graphics.GetHdc();
        try { return PrintWindow(window, dc, flags); }
        finally { graphics.ReleaseHdc(dc); }
    }

    static bool ModeInk(Bitmap image, int top, int bottom)
    {
        // Ignore border/shadow pixels. A transparent popup can yield a
        // successful PrintWindow call but no actual item text or icons.
        var colors = new HashSet<int>();
        for (int y = Math.Max(top + 3, 3); y < Math.Min(bottom - 3, image.Height - 3); y += 2)
            for (int x = 12; x < image.Width - 12; x += 2)
                if (colors.Add(image.GetPixel(x, y).ToArgb()) && colors.Count >= 8) return true;
        return false;
    }

    void CaptureModeMenu(ModePopup popup, string original)
    {
        // On the fresh hosted runner only. No network content, draft or
        // private tab exists yet. Never fall back to copying the desktop.
        CheckModeWindow(popup);
        Require(LocalModeState(OrdinaryMode, original, 1, ""), "ModeCaptureNotLocal");
        try
        {
            if (ModeClient(main, out var parent) && ModeClient(popup.Window, out var menu) &&
                parent.Width > 350 && parent.Height > 200 && menu.Width >= 200 && menu.Height >= 80 &&
                menu.Width <= 1600 && menu.Height <= 1500 && menu.IntersectsWith(parent))
            {
                foreach (uint flags in new uint[] { 3, 1 }) // PW_CLIENTONLY with/without PW_RENDERFULLCONTENT
                {
                    using var frame = new Bitmap(parent.Width, parent.Height, PixelFormat.Format24bppRgb);
                    using var choices = new Bitmap(menu.Width, menu.Height, PixelFormat.Format24bppRgb);
                    CheckModeWindow(popup);
                    if (!ModePrint(main, frame, flags) || !ModeInk(frame, 0, 200)) continue;
                    CheckModeWindow(popup);
                    if (!ModePrint(popup.Window, choices, flags)) continue;
                    CheckModeWindow(popup);
                    if (!ModeClient(main, out var after) || after != parent ||
                        !ModeClient(popup.Window, out var now) || now != menu) continue;
                    if (!popup.Items.All(item =>
                    {
                        var rect = item.Current.BoundingRectangle;
                        return !rect.IsEmpty && ModeInk(choices, (int)rect.Top - menu.Top, (int)rect.Bottom - menu.Top);
                    })) continue;
                    Require(LocalModeState(OrdinaryMode, original, 1, ""), "ModeCaptureContextChanged");
                    CheckModeWindow(popup);
                    // Preserve each client at its real position. Outside the
                    // two clients the result stays transparent.
                    var extent = Rectangle.Union(parent, menu);
                    using var image = new Bitmap(extent.Width, extent.Height, PixelFormat.Format32bppArgb);
                    using (var graphics = Graphics.FromImage(image))
                    {
                        graphics.DrawImageUnscaled(frame, parent.Left - extent.Left, parent.Top - extent.Top);
                        graphics.DrawImageUnscaled(choices, menu.Left - extent.Left, menu.Top - extent.Top);
                    }
                    var file = Path.Combine(output, "mode-menu.png");
                    using (var dest = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        image.Save(dest, ImageFormat.Png);
                    Metric("modeMenuCapture", "ownedClientAndPopup");
                    return;
                }
            }
            Metric("modeMenuCapture", "unavailableOrBlank");
        }
        catch (ExternalException error)
        {
            // An unavailable GDI snapshot proves nothing. The popup still
            // has to pass every live UIA interaction and ownership check.
            Metric("modeMenuCapture", Reason(error));
        }
    }

    string? initialModeTab;

    void ConfirmModeIsolation()
    {
        string expected = initialModeTab ?? throw new Rejected("ModeInitialTabUnknown");
        Wait(() => LocalModeState(OrdinaryMode, expected, 1, "") && ModeWindows().Count == 0,
            "ModeLocalStateNotRestored", 4000);
    }

    void VerifyModeMenu()
    {
        const string localDraft = "QA22 本地菜单草稿";
        string original = SelectedModeTab();
        Require(LocalModeState(OrdinaryMode, original, 1, ""), "ModeRequiresSingleEmptyTab");
        initialModeTab = original;
        Metric("modeVmGuideForegroundBefore", ForegroundKind(GetForegroundWindow()));
        Metric("modeVmGuideFocusInitial", ModeFocusState());
        ShowModeGuide(original);
        Wait(() => LocalModeState(OrdinaryMode, original, 1, ""), "ModeGuideChangedLocalTab", 3000);
        FocusModeButton("modeVmGuideReturn", OrdinaryMode, original, 1, "", prerequisite: false);
        Metric("modeVmGuideReadOnly", true);

        string standard = NewModeTab("ModeNewStandard", OrdinaryMode, original, 2);
        try
        {
            CheckModeEscape(OrdinaryMode, standard, 2, localDraft);
            string privacy = NewModeTab("ModeNewPrivate", LocalPrivateMode, standard, 3);
            Require(privacy != original, "ModePrivateTabReusedOriginal");
            try { CheckModeEscape(LocalPrivateMode, privacy, 3, Draft); }
            finally
            {
                if (!vmFocusUnresolved && SelectedModeTab() == privacy) Click("CloseTab");
            }
            Wait(() => LocalModeState(OrdinaryMode, standard, 2, localDraft),
                "ModePrivateCloseLostStandardDraft", 5000);
        }
        finally
        {
            if (!vmFocusUnresolved && SelectedModeTab() == standard) Click("CloseTab");
        }
        Wait(() => LocalModeState(OrdinaryMode, original, 1, ""), "ModeOriginalTabNotRestored", 5000);
        Metric("modeMenuCreatedDistinctLocalTabs", true);
    }
}
