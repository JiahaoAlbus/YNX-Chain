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
    const string ModeDraft = "QA49 本地菜单草稿";
    sealed record UnsentEscape(string Original, string? Ordinary, string? Private, ForegroundSample Foreground);
    UnsentEscape? unsentEscape;
    ForegroundSample? blockedBeforeFirstKey;

    [StructLayout(LayoutKind.Sequential)]
    struct ModeThreadInfo
    {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rectangle CaretRect;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern IntPtr WindowFromPhysicalPoint(LinkPoint point);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("dwmapi.dll", ExactSpelling = true)]
    static extern int DwmGetWindowAttribute(IntPtr window, uint attribute, out uint value, uint bytes);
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
        Require(EnumThreadWindows(thread, (window, _) =>
        {
            if (ModeWindow(window, thread)) windows.Add(window);
            return true;
        }, IntPtr.Zero), "ModeWindowEnumerationFailed");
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

    enum ModeIntent { KeyboardOrVm, DraftTab, ReadOnlyGuide }

    ModePopup OpenMode(string mode, ModeIntent intent = ModeIntent.KeyboardOrVm)
    {
        // Field lookup and UIA pattern discovery may outlive the foreground
        // sample taken by FocusModeButton. Only the owned read-only guide can
        // open from a background browser. Never try to regain a lost focus.
        bool guarded = intent != ModeIntent.ReadOnlyGuide;
        if (guarded) vmFocusUnresolved = true;
        Require(Label("Mode") == mode, "ModeButtonLabelMismatch");
        var existing = ModeWindows();
        var button = Field("Mode");
        var invoke = Pattern<InvokePattern>(button, InvokePattern.Pattern);
        Require(A.Equals(button, Field("Mode")) && GuideControl(button, ControlType.Button, "Mode", mode) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "ModeButtonChangedBeforeOpen");
        if (guarded)
        {
            Require(BrowserForeground() && (intent == ModeIntent.DraftTab ||
                (intent == ModeIntent.KeyboardOrVm && button.Current.IsKeyboardFocusable &&
                 button.Current.HasKeyboardFocus && ModeFocusState() == "main")) &&
                !expired && watch.ElapsedMilliseconds < phaseEnd && GetForegroundWindow() == main,
                "ModeFocusChangedBeforeOpen");
        }
        invoke.Invoke();
        // Keep the guard set until the command's own last-moment popup check.
        return ObserveModePopup(mode, existing);
    }

    ModePopup ObserveModePopup(string mode, HashSet<IntPtr> existing)
    {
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

    void CheckGuideHost(string tab, bool menuOpen, IntPtr modePopup = default) =>
        CheckLocalHost(OrdinaryMode, tab, 1, "", menuOpen, modePopup);

    void CheckLocalHost(string mode, string tab, int count, string draft, bool menuOpen = false, IntPtr modePopup = default)
    {
        vmFocusUnresolved = true;
        var root = Root();
        var browser = app!;
        string caption = mode switch
        {
            OrdinaryMode => "新标签页",
            LocalPrivateMode => "无痕 · 新标签页",
            _ => throw new Rejected("UnexpectedLocalMode")
        };
        Require(root.Current.ControlType == ControlType.Window && root.Current.NativeWindowHandle == main.ToInt64() &&
            root.Current.IsEnabled && !root.Current.IsOffscreen && Matches(browser, Path.Combine(target, "YNXBrowser.exe")) &&
            LocalModeState(mode, tab, count, draft) && Selected("Engine") == "Bing" &&
            Selected("Tabs") == caption, "ModeHostTabChanged");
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
        var popup = OpenMode(OrdinaryMode, ModeIntent.ReadOnlyGuide);
        CaptureModeMenu(popup, original);
        CheckModeWindow(popup);
        var verified = InspectMode(popup.Window, OrdinaryMode) ?? throw new Rejected("VmGuidePopupChanged");
        // Read the visible instructions even if keyboard ownership never
        // returns. This does not authorize invoking the launcher.
        CheckLauncherEntry(popup, verified);
        Metric("modeVmLauncherDescriptionVerified", true);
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

    void CheckLauncherEntry(ModePopup popup, ModePopup current)
    {
        var item = current.Items[^1];
        Require(current.Window == popup.Window && A.Equals(item, popup.Items[^1]) &&
            GuideControl(item, ControlType.MenuItem, "ModeVmSetup", "打开 Tor / Nym 独立窗口…"),
            "ModeCommandUnavailable");
        string help = item.Current.HelpText ?? "";
        Require(help.Contains(VmMediaChoice, StringComparison.Ordinal) &&
            help.Contains("需 Linux 离线包与已核验的 QEMU 和固件", StringComparison.Ordinal) &&
            help.Contains("当前标签的网络与内容保持不变", StringComparison.Ordinal), "VmMenuGuideMismatch");
    }

    void InvokeMode(ModePopup popup, string command)
    {
        Require(command == "ModeVmSetup", "UnexpectedLauncherCommand");
        CheckModeWindow(popup);
        var item = popup.Items[^1];
        Require(item.Current.ProcessId == app!.Id && item.Current.AutomationId == command &&
            !item.Current.IsOffscreen && item.Current.IsEnabled, "ModeCommandUnavailable");
        var invoke = Pattern<InvokePattern>(item, InvokePattern.Pattern);
        // Pattern lookup may outlive the original menu. Recheck the blank
        // tab, sole popup, ordered items and exact peer before invoking it.
        CheckGuideHost(initialModeTab ?? throw new Rejected("ModeStartupTabUnknown"),
            menuOpen: true, modePopup: popup.Window);
        Require(GuideClosed() && NoOnionActions() && NoOnionReturnActions(), "VmSetupHostChanged");
        CheckModeWindow(popup);
        var current = InspectMode(popup.Window, OrdinaryMode) ?? throw new Rejected("VmSetupPopupChanged");
        CheckLauncherEntry(popup, current);
        RequireMenuForeground(popup, item);
        invoke.Invoke();
        Wait(() => !IsWindowVisible(popup.Window), "ModeMenuStayedOpen", 3000, 60);
    }

    void RequireMenuForeground(ModePopup popup, A? launcher = null)
    {
        vmFocusUnresolved = true;
        CheckModeWindow(popup);
        if (launcher != null)
        {
            // UIA can invoke an obscured item. Check this WPF popup's actual
            // hit surface, without clicking the screen or querying a foreign peer.
            var rect = launcher.Current.BoundingRectangle;
            Require(ModePoint(rect.X, rect.Y, rect.Width, rect.Height, out var point) &&
                WindowFromPhysicalPoint(point) == popup.Window && launcher.Current.BoundingRectangle == rect &&
                WindowFromPhysicalPoint(point) == popup.Window, "VmMenuCommandObscured");
        }
        var foreground = GetForegroundWindow();
        Require((foreground == main || foreground == popup.Window) && IsWindowEnabled(main) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd && GetForegroundWindow() == foreground,
            "VmSetupForegroundChanged");
        vmFocusUnresolved = false;
    }

    void EscapeMode(ModePopup popup)
    {
        // Deliver VK_ESCAPE only to this specific app thread's focused HWND.
        // No SendKeys or desktop input if focus is unknown or another window.
        vmFocusUnresolved = true;
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        bool Focused()
        {
            IntPtr fg = GetForegroundWindow();
            return thread != 0 && pid == app!.Id && (fg == main || fg == popup.Window) &&
                Owns(main, app.Id, MainTitle) && IsWindowEnabled(main) && !IsIconic(main) &&
                GetGUIThreadInfo(thread, ref info) && info.Active == fg &&
                (info.Focus == main || info.Focus == popup.Window) &&
                GetWindowThreadProcessId(info.Focus, out uint owner) == thread && owner == pid &&
                GetForegroundWindow() == fg && !expired && watch.ElapsedMilliseconds < phaseEnd;
        }
        Wait(Focused, "ModeFocusUnavailable", 2500, 50);
        IntPtr targetWindow = info.Focus;
        RequireMenuForeground(popup);
        vmFocusUnresolved = true;
        Require(Focused() && info.Focus == targetWindow &&
            PostMessage(info.Focus, 0x0100, new IntPtr(0x1B), new IntPtr(0x00010001)), "ModeEscapeNotDelivered");
        // The keydown may already have destroyed the popup. Never send keyup to a replacement.
        if (Focused() && info.Focus == targetWindow)
            Require(PostMessage(targetWindow, 0x0101, new IntPtr(0x1B), new IntPtr(unchecked((int)0xC0010001))),
                "ModeEscapeReleaseNotDelivered");
        Wait(() => !IsWindowVisible(popup.Window), "ModeEscapeDidNotDismiss", 3000, 60);
        vmFocusUnresolved = false;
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

    // For a failed input prerequisite, distinguish the hosting environment
    // from our own control state. Never return a window name, PID or raw
    // class, and never feed these observations into the permission check.
    string ExternalForegroundCategory(IntPtr window)
    {
        if (GetForegroundWindow() != window || ForegroundKind(window) != "external") return "changed";
        var cls = new StringBuilder(128);
        if (GetClassName(window, cls, cls.Capacity) == 0 ||
            GetWindowThreadProcessId(window, out uint pid) == 0 || pid == 0) return "unknown";
        bool shell = GetWindowThreadProcessId(GetShellWindow(), out uint shellPid) != 0 && shellPid == pid;
        string role = cls.ToString() switch
        {
            "#32770" => "dialog",
            "ConsoleWindowClass" or "CASCADIA_HOSTING_WINDOW_CLASS" => "terminal",
            "Progman" or "WorkerW" when shell => "shellSurface",
            "Shell_TrayWnd" or "Shell_SecondaryTrayWnd" when shell => "taskbar",
            "CabinetWClass" or "ExploreWClass" => "fileManager",
            "ApplicationFrameWindow" or "Windows.UI.Core.CoreWindow" => "appFrame",
            var name when name.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal) => "chromiumSurface",
            var name when name.StartsWith("HwndWrapper[", StringComparison.Ordinal) => "wpfSurface",
            var name when name.StartsWith("WindowsForms10.", StringComparison.Ordinal) => "formsSurface",
            _ when shell => "otherShellWindow",
            _ => "other"
        };
        return GetForegroundWindow() == window ? role : "changed";
    }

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

    // A WPF provider can retain a focus flag in a background window.
    // Inspect only the already verified browser dispatcher. This state
    // cannot authorize activation, keyboard input or any UIA action.
    string BlockedQueue(int process)
    {
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        if (thread == 0 || pid != process || !GetGUIThreadInfo(thread, ref info)) return "unknown";
        if (!QuietThread(info)) return "captureOrMenu";
        if (info.Active != main) return "inactive";
        if (info.Focus == IntPtr.Zero) return "noFocus";
        if (info.Focus == main) return "main";
        return IsChild(main, info.Focus) ? "browserChild" : "otherTarget";
    }

    // On an already failed focus prerequisite, sample only our own two
    // threads. UOI_IO distinguishes a non-input desktop from an input desktop
    // with another foreground window. Neither result authorizes interaction.
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll", ExactSpelling = true)]
    static extern uint GetCurrentThreadId();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern IntPtr GetThreadDesktop(uint thread);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern bool GetUserObjectInformationW(IntPtr desktop, int index, out int value, uint length, IntPtr needed);

    static string DesktopSample(bool? probe, bool? browser) => (probe, browser) switch
    {
        (true, true) => "bothInput",
        (false, false) => "bothNonInput",
        (null, _) or (_, null) => "unknown",
        _ => "inconsistent"
    };

    string BlockedInputDesktop(int process)
    {
        static bool? Input(uint thread)
        {
            // Borrowed handle. No desktop name, session enumeration or switch.
            IntPtr desktop = GetThreadDesktop(thread);
            const int UOI_IO = 6;
            return desktop != IntPtr.Zero &&
                GetUserObjectInformationW(desktop, UOI_IO, out int active, sizeof(int), IntPtr.Zero)
                ? active != 0 : null;
        }
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        if (thread == 0 || pid != process) return "unknown";
        string state = DesktopSample(Input(GetCurrentThreadId()), Input(thread));
        return GetWindowThreadProcessId(main, out uint owner) == thread && owner == pid ? state : "unknown";
    }

    static bool ModePoint(double x, double y, double width, double height, out LinkPoint point)
    {
        point = default;
        double cx = Math.Floor(x + width / 2), cy = Math.Floor(y + height / 2);
        if (width < 1 || height < 1 || !double.IsFinite(cx) || !double.IsFinite(cy) ||
            cx < int.MinValue || cx > int.MaxValue || cy < int.MinValue || cy > int.MaxValue) return false;
        point = new LinkPoint { X = (int)cx, Y = (int)cy };
        return true;
    }

    // The point is in UIA physical screen coordinates, including negative
    // monitor origins. A hit is an observation, never evidence of focus.
    enum ModeHit { NotSampled, Changed, NoTarget, BrowserMain, BrowserChild, BrowserWindow,
        ProbeWindow, Console, PreInstallForeground, OtherForeground, OtherWindow }
    ModeHit beforeCapture, afterCapture, afterGuide, afterFileCheck, afterMenuGuide, blockedHit;

    ModeHit ClassifyHit(LinkPoint point, IntPtr hit)
    {
        var active = GetForegroundWindow();
        var console = GetConsoleWindow();
        if (hit == IntPtr.Zero) return WindowFromPhysicalPoint(point) == hit ? ModeHit.NoTarget : ModeHit.Changed;
        uint thread = GetWindowThreadProcessId(hit, out uint pid);
        if (thread == 0 || pid == 0 || app == null) return ModeHit.Changed;
        ModeHit sample = hit == main ? ModeHit.BrowserMain :
            IsChild(main, hit) ? ModeHit.BrowserChild :
            pid == app.Id ? ModeHit.BrowserWindow :
            pid == Environment.ProcessId ? ModeHit.ProbeWindow :
            console != IntPtr.Zero && (console == hit || IsChild(console, hit)) ? ModeHit.Console :
            active == IntPtr.Zero || (hit != active && !IsChild(active, hit)) ? ModeHit.OtherWindow :
            beforeInstall.StillForeground(active) ? ModeHit.PreInstallForeground : ModeHit.OtherForeground;
        return GetForegroundWindow() == active && WindowFromPhysicalPoint(point) == hit &&
            GetWindowThreadProcessId(hit, out uint same) == thread && same == pid ? sample : ModeHit.Changed;
    }

    // No polling or foreign UIA access. Keep only categories from the original
    // blank tab, and publish them only on an unsent first keyboard request.
    ModeHit SampleModeButton()
    {
        try
        {
            if (expired || watch.ElapsedMilliseconds >= phaseEnd || app == null || !Owns(main, app.Id, MainTitle) ||
                Control("Mode") is not { } button || !GuideControl(button, ControlType.Button, "Mode", OrdinaryMode))
                return ModeHit.NotSampled;
            var bounds = button.Current.BoundingRectangle;
            if (!ModePoint(bounds.X, bounds.Y, bounds.Width, bounds.Height, out var point)) return ModeHit.NotSampled;
            var sample = ClassifyHit(point, WindowFromPhysicalPoint(point));
            return button.Current.BoundingRectangle == bounds && Owns(main, app.Id, MainTitle) ?
                sample : ModeHit.Changed;
        }
        catch (Exception error) when (error is Rejected or ElementNotAvailableException or
            ElementNotEnabledException or InvalidOperationException or COMException or IOException or
            System.ComponentModel.Win32Exception or UnauthorizedAccessException or DllNotFoundException or
            EntryPointNotFoundException or BadImageFormatException)
        {
            return ModeHit.NotSampled;
        }
    }

    string BlockedButtonCenter(LinkPoint point, out ModeHit owner)
    {
        var hit = WindowFromPhysicalPoint(point);
        owner = ClassifyHit(point, hit);
        if (hit == IntPtr.Zero) return "noTarget";
        if (hit == main) return "browserMain";
        return IsChild(main, hit) ? "browserChild" : "otherWindow";
    }

    static string BlockedButtonState(bool focused, bool sameButton, bool clearSurface) =>
        !sameButton || !clearSurface ? "surfaceChanged" : focused ? "focusConflict" : "readyWithoutFocus";

    static bool SameIdleSource(string initial, string current, bool sameOwner) =>
        sameOwner && BackgroundPermitted(initial) && current == initial;

    static void CheckBlockedButtonState()
    {
        foreach (string source in new[] { "desktop", "desktopShell", "probeConsole" })
            Require(SameIdleSource(source, source, true) && !SameIdleSource(source, source, false) &&
                !SameIdleSource("external", source, true) && !SameIdleSource("noForeground", source, true) &&
                !SameIdleSource("main", source, true) && !SameIdleSource(source, "foregroundChanged", true) &&
                !SameIdleSource(source, source == "desktop" ? "desktopShell" : "desktop", true),
                "ModeIdleOwnerChanged");
        foreach (bool focused in new[] { true, false })
            Require(BlockedButtonState(focused, false, true) == "surfaceChanged" &&
                BlockedButtonState(focused, true, false) == "surfaceChanged" &&
                BlockedButtonState(focused, true, true) == (focused ? "focusConflict" : "readyWithoutFocus"),
                "ModeSurfaceClassification");
        Require(DesktopSample(true, true) == "bothInput" && DesktopSample(false, false) == "bothNonInput" &&
            DesktopSample(false, true) == "inconsistent" && DesktopSample(true, false) == "inconsistent" &&
            DesktopSample(null, true) == "unknown" && DesktopSample(false, null) == "unknown",
            "ModeDesktopClassification");
        Require(ModePoint(-1200, 300, 100, 30, out var point) && point.X == -1150 && point.Y == 315 &&
            !ModePoint(0, double.NaN, 100, 30, out _) && !ModePoint(int.MaxValue, 0, 100, 30, out _) &&
            !ModePoint(0, 0, 0, 30, out _), "ModePointClassification");
    }

    // One read-only sample AFTER an unsent keyboard request failed. Check
    // the owned surface separately from foreground ownership. Never focus,
    // invoke, poll or expose the draft, button text or an external identity.
    string BlockedModeTarget(ForegroundSample external, string mode, string tab, int count, string draft)
    {
        (string Queue, string Presentation, string Center, bool UiaFocus, string Desktop)? snapshot = null;
        ModeHit hit = ModeHit.NotSampled;
        string Observe()
        {
            if (app is not { } browser || !Owns(main, browser.Id, MainTitle) ||
                !Matches(browser, Path.Combine(target, "YNXBrowser.exe"))) return "ownerLost";
            if (!IsWindowVisible(main) || IsIconic(main) || !IsWindowEnabled(main)) return "inactiveSurface";
            if (GetLastActivePopup(main) != main || ModeWindows().Count != 0 || !GuideClosed())
                return "popupOrGuide";
            if (!LocalModeState(mode, tab, count, draft)) return "localStateChanged";
            var button = Control("Mode");
            if (button == null) return "missing";
            var current = button.Current;
            if (current.ProcessId != browser.Id || current.ControlType != ControlType.Button ||
                current.AutomationId != "Mode" || current.Name != mode) return "wrongControl";
            if (!current.IsEnabled) return "disabled";
            if (!current.IsKeyboardFocusable) return "notFocusable";
            var bounds = current.BoundingRectangle;
            if (current.IsOffscreen || bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0)
                return "notVisible";
            bool focused = current.HasKeyboardFocus;
            if (!Current()) return "sampleChanged";
            string queue = BlockedQueue(browser.Id);
            string desktop = BlockedInputDesktop(browser.Id);
            const uint cloaked = 14; // DWMWA_CLOAKED on our own top-level window only.
            string presentation = DwmGetWindowAttribute(main, cloaked, out uint value, sizeof(uint)) != 0 ?
                "unknown" : value == 0 ? "notCloaked" : "cloaked";
            string center = "notMeasured";
            if (presentation == "notCloaked" && Root().Current.BoundingRectangle.Contains(bounds) &&
                ModePoint(bounds.X, bounds.Y, bounds.Width, bounds.Height, out var point) && Current())
                center = BlockedButtonCenter(point, out hit);
            // Validate the same target even if UIA reported focus. A replaced
            // control or a new popup must not be called a focus conflict.
            bool same = A.Equals(button, Control("Mode")) && GuideControl(button, ControlType.Button, "Mode", mode) &&
                button.Current.IsKeyboardFocusable && button.Current.BoundingRectangle == bounds &&
                button.Current.HasKeyboardFocus == focused;
            bool clear = ModeWindows().Count == 0 && GetLastActivePopup(main) == main && GuideClosed() &&
                Owns(main, browser.Id, MainTitle) && IsWindowEnabled(main) && !IsIconic(main);
            if (same && clear) snapshot = (queue, presentation, center, focused, desktop);
            return BlockedButtonState(focused, same, clear);
        }

        bool Current() => !expired && watch.ElapsedMilliseconds < phaseEnd && external.StillForeground();
        try
        {
            if (!Current()) return "sampleChanged";
            string sample = Observe();
            if (!Current()) return "sampleChanged";
            if (snapshot is { } detail)
            {
                Metric("modeBlockedInputDesktop", detail.Desktop);
                Metric("modeBlockedBrowserQueue", detail.Queue);
                Metric("modeBlockedPresentation", detail.Presentation);
                blockedHit = hit;
                Metric("modeBlockedButtonCenter", detail.Center);
                Metric("modeBlockedButtonUiaFocus", detail.UiaFocus);
            }
            return sample;
        }
        catch (Exception error) when (error is Rejected or ElementNotAvailableException or
            ElementNotEnabledException or InvalidOperationException or COMException or IOException or
            System.ComponentModel.Win32Exception or UnauthorizedAccessException or DllNotFoundException or
            EntryPointNotFoundException or BadImageFormatException)
        {
            return "unavailable";
        }
    }

    // Read once, only after a failed focus gate. A foreground HWND owned by
    // this browser can be a second WPF surface. Never inspect a foreign UIA
    // element or use this observation to authorize a key, activation or retry.
    string FailedModeFocusSurface()
    {
        try
        {
            if (expired || watch.ElapsedMilliseconds >= phaseEnd || app is not { } browser ||
                browser.HasExited || !Owns(main, browser.Id, MainTitle)) return "unknown";
            uint thread = GetWindowThreadProcessId(main, out uint owner);
            var front = GetForegroundWindow();
            if (thread == 0 || owner != browser.Id || front == IntPtr.Zero ||
                GetWindowThreadProcessId(front, out uint frontOwner) != thread || frontOwner != owner)
                return "unconfirmed";
            var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
            if (!GetGUIThreadInfo(thread, ref info) || info.Active != front) return "unconfirmed";
            string target = info.Focus == IntPtr.Zero ? "none" :
                info.Focus == main ? "main" :
                IsChild(main, info.Focus) ? "child" :
                ModeWindow(info.Focus, thread) && DraftPopupKind(info.Focus) == "modeMenu" ? "modeMenu" : "unknown";
            var after = new ModeThreadInfo { Size = info.Size };
            return !expired && watch.ElapsedMilliseconds < phaseEnd && GetForegroundWindow() == front &&
                GetGUIThreadInfo(thread, ref after) && after.Active == front && after.Focus == info.Focus &&
                Owns(main, browser.Id, MainTitle) && GetForegroundWindow() == front ? target : "changed";
        }
        catch (Exception error) when (error is Rejected or ElementNotAvailableException or
            ElementNotEnabledException or InvalidOperationException or COMException or IOException or
            System.ComponentModel.Win32Exception or UnauthorizedAccessException or ArgumentException or
            NotSupportedException or TimeoutException or DllNotFoundException or EntryPointNotFoundException)
        {
            return "unknown";
        }
    }

    // The job log may be available without result.json. Emit only fixed
    // categories, not UI strings, window identifiers, event arguments or errors.
    static string ModeTimeoutSummary(string key, IReadOnlyDictionary<string, object> samples, string surface)
    {
        string phase = key switch
        {
            "modeDraftEntry" => "beforeDraft",
            "modePrivateBeforeEscape" => "privateBefore",
            "modePrivateAfterEscape" => "privateAfter",
            "modeStandardBeforeEscape" => "standardBefore",
            "modeStandardAfterEscape" => "standardAfter",
            _ => "unknown"
        };
        object? Read(string suffix) => samples.TryGetValue(key + suffix, out var value) ? value : null;
        static string Owner(object? sample) => sample switch
        {
            "external" => "external", "browserWindow" => "ownedWindow", "main" => "main",
            "captureOrMenu" => "captureOrMenu", "noKeyboardFocus" => "noFocus",
            "otherFocus" => "otherFocus", "foregroundChanged" => "changed", _ => "unknown"
        };
        string request = Read("ImmediateFocus") switch
        {
            true => "reportedFocus", false => "reportedNoFocus",
            _ => Read("RequestedAtMs") is long ? "attempted" : "notSent"
        };
        string focus = surface is "sameExternal" or "main" or "child" or "modeMenu" or
            "none" or "changed" or "unconfirmed" ? surface : "unknown";
        string popup = focus == "modeMenu" ? "modeMenu" :
            Read("Guard") is "visibleWpfPopup" ? "visible" : "unconfirmed";
        // The provider may report a focused control while Win32 still
        // reports another owner. Never equate those two observations.
        string peer = Read("EditorFocus") switch
        {
            "address" => "address", "home" => "home", "neither" => "neitherEditor",
            _ when focus == "sameExternal" && samples.TryGetValue("modeBlockedButtonUiaFocus", out var value)
                && value is bool held => held ? "buttonReported" : "buttonNotReported",
            _ => "unknown"
        };
        return $"phase={phase} first={Owner(Read("Initial"))} last={Owner(Read("Last"))} " +
            $"setFocus={request} popup={popup} sampledTarget={focus} uia={peer}";
    }

    void ReportModeTimeout(string key, bool sameExternal)
    {
        string surface = sameExternal ? "sameExternal" : FailedModeFocusSurface();
        string summary;
        lock (gate)
        {
            if (expired) return;
            summary = ModeTimeoutSummary(key, metrics, surface);
            metrics["modeFocusFailure"] = summary;
        }
        try
        {
            Console.WriteLine("modeFocusFailure " + summary);
            if (sameExternal && key == "modeDraftEntry")
            {
                string hits = $"beforeCapture={beforeCapture} afterCapture={afterCapture} afterGuide={afterGuide} " +
                    $"afterFileCheck={afterFileCheck} afterMenuGuide={afterMenuGuide} blocked={blockedHit}";
                Metric("modeButtonHits", hits);
                Console.WriteLine("modeButtonHits " + hits);
            }
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException)
        { /* The original failure and its result.json observation remain authoritative. */ }
    }

    void FocusModeButton(string key, string mode, string tab, int count, string draft, bool prerequisite,
        bool foregroundOnly = false)
    {
        // UIA Invoke alone does not first focus the placement button as a
        // normal click would. Keep focus on a stable WPF element, not a tab
        // about to be retired. No desktop activation or global input.
        vmFocusUnresolved = true;
        bool requested = false;
        long start = watch.ElapsedMilliseconds;
        IntPtr waitingWindow = GetForegroundWindow();
        var waitingOwner = new ForegroundSample(waitingWindow);
        string initial = ModeFocusState();
        Metric(key + "Initial", initial);
        if (initial == "external") Metric(key + "ExternalCategory", ExternalForegroundCategory(waitingWindow));
        static bool Unowned(string value) => value is "unknown" or "external" or "sharedConsole" or
            "unverifiedConsole" or "probeWindow" or "browserWindow";
        // The additional read-only picker never requests a focus transfer
        // from any background state, including an idle host desktop.
        // An idle host is eligible only while its ORIGINAL identity stays
        // stable. Losing browser focus is never permission to take it back.
        bool waitForOwner = foregroundOnly || !SameIdleSource(initial, initial, waitingOwner.StillForeground());
        // Only a stable external window before any focus request can leave
        // the original tab eligible for independent readback, or the two
        // known draft tabs eligible for independent retirement.
        bool sameExternal = initial == "external" && waitingWindow != IntPtr.Zero &&
            waitingOwner.StillForeground() && ForegroundKind(waitingWindow) == "external";
        int observations = 0;
        bool LocalTargetReady()
        {
            if (ModeWindows().Count != 0)
            {
                Metric(key + "Guard", "visibleWpfPopup");
                return false;
            }
            if (!LocalModeState(mode, tab, count, draft))
            {
                Metric(key + "Guard", "tabOrDraftChanged");
                return false;
            }
            return true;
        }
        bool VerifyFocused(A button)
        {
            var current = button.Current;
            if (!current.HasKeyboardFocus || !current.IsKeyboardFocusable ||
                !GuideControl(button, ControlType.Button, "Mode", mode) ||
                ModeFocusState() != "main" || expired || watch.ElapsedMilliseconds >= phaseEnd)
                return false;
            Metric(key + "Guard", "verified");
            Metric(key + "VerifiedMs", watch.ElapsedMilliseconds - start);
            return true;
        }
        bool CheckKeyboardFocus()
        {
            string state = ModeFocusState();
            Metric(key + "Last", state);
            sameExternal = sameExternal && state == "external" && waitingOwner.StillForeground();
            if (!waitForOwner && !SameIdleSource(initial, state, waitingOwner.StillForeground()))
                waitForOwner = true;
            observations++;
            if (Unowned(state))
            {
                waitForOwner = true;
                Metric(key + "Guard", "unownedForeground");
                return false;
            }
            // After observing any unrelated foreground only Windows itself
            // may return it to this browser, within the same finite deadline.
            Metric(key + "Guard", "waitingForBrowser");
            if (waitForOwner && state is not ("main" or "noKeyboardFocus")) return false;
            if (state is not ("main" or "noKeyboardFocus") && !BackgroundPermitted(state)) return false;
            Metric(key + "Guard", "checkingLocalTab");
            if (!LocalTargetReady()) return false;
            var button = Field("Mode");
            var peer = button.Current;
            Metric(key + "Guard", "checkingButton");
            if (peer.ProcessId != app!.Id || peer.ControlType != ControlType.Button ||
                peer.IsOffscreen || !peer.IsEnabled || !peer.IsKeyboardFocusable || peer.Name != mode ||
                peer.BoundingRectangle.IsEmpty || peer.BoundingRectangle.Width <= 0 || peer.BoundingRectangle.Height <= 0)
                return false;
            if (peer.HasKeyboardFocus && VerifyFocused(button)) return true;
            Metric(key + "Guard", requested ? "awaitingKeyboardFocus" : "checkingFocusTarget");
            bool SameSource()
            {
                if (state is "main" or "noKeyboardFocus") return ModeFocusState() == state;
                // An idle host does not prove that this WPF button is exposed.
                // Check its screen point without inspecting any foreign UIA tree.
                var b = peer.BoundingRectangle;
                if (!waitForOwner && SameIdleSource(initial, state, waitingOwner.StillForeground()) &&
                    ModePoint(b.X, b.Y, b.Width, b.Height, out var point) &&
                    A.Equals(button, Field("Mode")) && button.Current.BoundingRectangle == b &&
                    ClassifyHit(point, WindowFromPhysicalPoint(point)) == ModeHit.BrowserMain &&
                    ModeFocusState() == state && waitingOwner.StillForeground()) return true;
                waitForOwner = true;
                return false;
            }
            if (!requested && !expired && watch.ElapsedMilliseconds < phaseEnd &&
                Matches(app!, Path.Combine(target, "YNXBrowser.exe")) && SameSource())
            {
                requested = true;
                Metric(key + "Requested", true);
                Metric(key + "Source", state);
                Require(SameSource() && !expired && watch.ElapsedMilliseconds < phaseEnd,
                    "VmForegroundChangedBeforeFocus");
                long sent = watch.ElapsedMilliseconds;
                Metric(key + "RequestedAtMs", sent - start);
                button.SetFocus();
                Metric(key + "SetFocusMs", watch.ElapsedMilliseconds - sent);
                // Observe the actual target while this invocation is current.
                // Recheck the same peer and full local state before any key.
                bool focused = button.Current.HasKeyboardFocus;
                Metric(key + "ImmediateFocus", focused);
                if (focused && ModeFocusState() == "main" && LocalTargetReady() &&
                    A.Equals(button, Field("Mode")) && VerifyFocused(button)) return true;
                if (!focused && ModeFocusState() == "main")
                    Metric(key + "EditorFocus", Field("Address").Current.HasKeyboardFocus ? "address" :
                        Field("HomeSearch").Current.HasKeyboardFocus ? "home" : "neither");
            }
            return false;
        }
        try
        {
            Wait(CheckKeyboardFocus, prerequisite ? "VmBrowserFocusMissing" : "ModeButtonFocusMissing",
                prerequisite ? 3800 : 2200, 60);
        }
        catch (Rejected ex) when (!prerequisite && ex.Message == "ModeButtonFocusMissing" && !requested &&
            ((key == "modeDraftEntry" && mode == OrdinaryMode && tab == initialModeTab && count == 1 && draft == "") ||
             (key == "modePrivateBeforeEscape" && mode == LocalPrivateMode && count == 3 && draft == Draft)) &&
            sameExternal && observations >= 2 && !expired && watch.ElapsedMilliseconds < phaseEnd &&
            waitingOwner.StillForeground() && ForegroundKind(waitingWindow) == "external")
        {
            blockedBeforeFirstKey = waitingOwner;
            Metric("modeFirstKeyboardRequest", "notSentExternalForeground");
            Metric("modeFirstKeyboardObservations", observations);
            RecordLaunchForeground("modeBlocked");
            Metric("modeBlockedLocalTarget", BlockedModeTarget(waitingOwner, mode, tab, count, draft));
            ReportModeTimeout(key, sameExternal: true);
            throw;
        }
        catch (Rejected ex) when (!prerequisite && (ex.Message == "ModeButtonFocusMissing" ||
            ex.Message.StartsWith("ModeButtonFocusMissing_", StringComparison.Ordinal)))
        {
            ReportModeTimeout(key, sameExternal: false);
            throw;
        }
        vmFocusUnresolved = false;
    }

    void SetModeDraft(string mode, string tab, int count, string draft)
    {
        CheckLocalHost(mode, tab, count, "");
        var address = Field("Address");
        var value = Pattern<ValuePattern>(address, ValuePattern.Pattern);
        Require(GuideClosed() && GuideControl(address, ControlType.Edit, "Address", "网址或搜索内容") &&
            !value.Current.IsReadOnly && value.Current.Value == "" && SelectedModeTab() == tab &&
            !expired && watch.ElapsedMilliseconds < phaseEnd && BrowserForeground(), "ModeDraftEditorChanged");
        value.SetValue(draft);
        Wait(() => LocalModeState(mode, tab, count, draft), "ModeLocalDraftMissing", 3000);
        vmFocusUnresolved = false;
    }

    void CheckModeEscape(string mode, string tab, int count, string draft)
    {
        CheckLocalHost(mode, tab, count, draft);
        string key = mode == OrdinaryMode ? "modeStandard" : "modePrivate";
        FocusModeButton(key + "BeforeEscape", mode, tab, count, draft, prerequisite: false);
        var shown = OpenMode(mode);
        EscapeMode(shown);
        Wait(() => LocalModeState(mode, tab, count, draft), "ModeEscapeChangedTabModeOrDraft", 3000);
        FocusModeButton(key + "AfterEscape", mode, tab, count, draft, prerequisite: false);
        Metric(mode == OrdinaryMode ? "modeStandardEscapePreservedDraft" : "modePrivateEscapePreservedDraft", true);
        ConfirmDraftEditors(mode, tab, count, draft, shown.Window);
    }

    // Called only after the visibility gate has already failed. The result
    // is diagnostic only. Never invoke, dismiss, wait for or read text from
    // an unexpected window, including a transient keyboard tooltip.
    string DraftPopupKind(IntPtr window)
    {
        var browser = app;
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        if (browser == null || thread == 0 || pid != browser.Id) return "ownerChanged";
        bool StillOurs() => !expired && watch.ElapsedMilliseconds < phaseEnd && app == browser &&
            Owns(main, browser.Id, MainTitle) && ModeWindow(window, thread);
        if (!IsWindowVisible(window)) return "noLongerVisible";
        if (!StillOurs()) return "unconfirmed";
        try
        {
            var root = A.FromHandle(window);
            if (root.Current.ProcessId != browser.Id) return "ownerChanged";
            if (!IsWindowVisible(window)) return "noLongerVisible";
            if (!StillOurs()) return "unconfirmed";
            // Remain on this one popup surface. Do not enumerate application
            // descendants or page content. Unknown templates stay unknown.
            var peer = root.FindFirst(TreeScope.Element | TreeScope.Children,
                new AndCondition(new PropertyCondition(A.ProcessIdProperty, browser.Id),
                    new PropertyCondition(A.FrameworkIdProperty, "WPF"),
                    new PropertyCondition(A.IsOffscreenProperty, false),
                    new OrCondition(new PropertyCondition(A.ControlTypeProperty, ControlType.ToolTip),
                        new PropertyCondition(A.ControlTypeProperty, ControlType.Menu),
                        new PropertyCondition(A.ControlTypeProperty, ControlType.List))));
            string kind = "otherWpf";
            if (peer != null)
            {
                if (!IsWindowVisible(window)) return "noLongerVisible";
                if (!StillOurs()) return "unconfirmed";
                if (peer.Current.ProcessId != browser.Id) return "ownerChanged";
                var type = peer.Current.ControlType;
                if (type == ControlType.ToolTip) kind = "toolTip";
                else if (type == ControlType.Menu)
                    kind = peer.Current.AutomationId == "ModeMenu" ? "modeMenu" : "otherMenu";
                else if (type == ControlType.List) kind = "list";
            }
            if (!IsWindowVisible(window)) return "noLongerVisible";
            return StillOurs() ? kind : "unconfirmed";
        }
        catch (Exception ex) when (ex is ElementNotAvailableException or ElementNotEnabledException or
            InvalidOperationException or ArgumentException or NotSupportedException or COMException or
            UnauthorizedAccessException or TimeoutException)
        {
            // A disappearing control or an unavailable UIA provider cannot
            // turn the prior visible window into a successful observation.
            return IsWindowVisible(window) ? "unconfirmed" : "noLongerVisible";
        }
    }

    bool DraftSurfaceClear(string key, string phase, IntPtr dismissed)
    {
        if (!GuideClosed())
        {
            Metric(key + "PopupPhase", phase);
            Metric(key + "PopupKind", "dockedGuide");
            return false;
        }
        var visible = ModeWindows();
        if (visible.Count == 0) return true;
        Metric(key + "PopupPhase", phase);
        // Same handle is not proof of the same UI. WPF can reuse a popup.
        Metric(key + "PopupHandleMatched", visible.Contains(dismissed));
        Metric(key + "PopupKind", visible.Count == 1 ? DraftPopupKind(visible.Single()) : "multiple");
        return false;
    }

    // Field validates the owner and the full path up to the browser window
    // before requesting any text. Cache only this element, not the desktop,
    // another window, a WebView or even the rest of this window. In contrast
    // to .Current (a new provider call for each property), the value and its
    // read-only state now come from the same UIA refresh for each editor.
    static CacheRequest DraftEditorCache()
    {
        var request = new CacheRequest { TreeScope = TreeScope.Element };
        foreach (var property in new[] {
            A.ProcessIdProperty, A.AutomationIdProperty, A.ControlTypeProperty, A.FrameworkIdProperty,
            A.NameProperty, A.IsEnabledProperty, A.IsOffscreenProperty, A.BoundingRectangleProperty,
            A.IsKeyboardFocusableProperty, ValuePattern.IsReadOnlyProperty, ValuePattern.ValueProperty })
            request.Add(property);
        request.Add(ValuePattern.Pattern);
        return request;
    }

    string DraftEditorState(A editor, A sample, string id, string label, string draft)
    {
        var peer = sample.Cached;
        if (peer.ProcessId != app!.Id || peer.AutomationId != id || !A.Equals(editor, sample)) return "identity";
        if (peer.ControlType != ControlType.Edit) return "type";
        if (peer.FrameworkId != "WPF") return "framework";
        if (peer.Name != label) return "label";
        if (!peer.IsEnabled) return "disabled";
        if (!peer.IsKeyboardFocusable) return "notFocusable";
        if (peer.IsOffscreen) return "offscreen";
        var rect = peer.BoundingRectangle;
        if (rect.IsEmpty || !(rect.Width > 0 && rect.Height > 0)) return "bounds";
        if (!sample.TryGetCachedPattern(ValuePattern.Pattern, out var pattern) || pattern is not ValuePattern)
            return "noPattern";
        // Never let an unsupported property masquerade as a default false.
        if (sample.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty, true) is not bool locked)
            return "noReadOnly";
        if (locked) return "readOnly";
        if (sample.GetCachedPropertyValue(ValuePattern.ValueProperty, true) is not string value)
            return "noValue";
        if (value != draft) return "valueChanged";
        if (!A.Equals(editor, Field(id))) return "replaced";
        return "verified";
    }

    // Never refocus, change a value, replay Esc or retry a failed observation.
    // A snapshot is not a transaction across two WPF controls. Bracket both
    // reads with the same active tab, keyboard target and host checks and
    // confirm both live values again. Only fixed categories leave the method.
    void ConfirmDraftEditors(string mode, string tab, int count, string draft, IntPtr dismissed)
    {
        vmFocusUnresolved = true;
        string key = mode == OrdinaryMode ? "modeOrdinary" : "modePrivate";
        Metric(key + "EditorGuard", "entry");
        Require(BrowserForeground() && ModeFocusState() == "main" && DraftSurfaceClear(key, "entry", dismissed) &&
            ((mode == LocalPrivateMode && count == 3 && draft == Draft) ||
             (mode == OrdinaryMode && count == 2 && draft == ModeDraft)),
            "DraftEditorBoundaryChanged");
        void Guard(bool ok, string stage)
        {
            if (ok) return;
            Metric(key + "EditorGuard", stage);
            throw new Rejected("DraftEditorsNotRestored");
        }
        var button = Field("Mode");
        Guard(GuideControl(button, ControlType.Button, "Mode", mode) && button.Current.HasKeyboardFocus,
            "entryFocus");
        Guard(LocalModeState(mode, tab, count, draft), "entryTab");
        var address = Field("Address");
        var home = Field("HomeSearch");
        Guard(!A.Equals(address, home) && !expired && watch.ElapsedMilliseconds < phaseEnd &&
            ModeFocusState() == "main" && BrowserForeground(), "beforeRead");
        var request = DraftEditorCache();
        var addressSample = address.GetUpdatedCache(request);
        var homeSample = home.GetUpdatedCache(request);
        var a = DraftEditorState(address, addressSample, "Address", "网址或搜索内容", draft);
        Metric(key + "AddressState", a);
        var h = DraftEditorState(home, homeSample, "HomeSearch", "主页网址或搜索内容", draft);
        Metric(key + "HomeState", h);
        Guard(a == "verified" && h == "verified", "editors");
        Guard(LocalModeState(mode, tab, count, draft), "returnTab");
        Guard(Selected("Engine") == "Bing", "engine");
        Guard(DraftSurfaceClear(key, "afterEditors", dismissed), "popup");
        Guard(A.Equals(button, Field("Mode")) && button.Current.HasKeyboardFocus, "returnFocus");
        Guard(!expired && watch.ElapsedMilliseconds < phaseEnd, "deadline");
        Guard(ModeFocusState() == "main" && BrowserForeground(), "foreground");
        Metric(key + "EditorGuard", "verified");
        vmFocusUnresolved = false;
        Metric(mode == OrdinaryMode ? "modeOrdinaryEditorsRestored" : "modePrivateEditorsReady", true);
    }

    // Only these two native commands create empty local tabs. Their element
    // patterns do not send a key, but both actions precede draft entry:
    // the main window or its verified popup must still own the foreground.
    string NewModeTab(bool privacy, string previous, string draft)
    {
        string mode = privacy ? LocalPrivateMode : OrdinaryMode;
        string command = privacy ? "ModeNewPrivate" : "ModeNewStandard";
        string label = privacy ? "新建无痕标签页" : "新建普通标签页";
        int count = privacy ? 3 : 2;
        CheckLocalHost(OrdinaryMode, previous, count - 1, draft);
        Require(GuideClosed() && GuideControl(Field("Mode"), ControlType.Button, "Mode", OrdinaryMode) &&
            Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern)
                .Current.ExpandCollapseState == ExpandCollapseState.Collapsed, "ModeTabButtonUnavailable");
        var popup = OpenMode(OrdinaryMode, ModeIntent.DraftTab);
        var item = popup.Items.Single(x => x.Current.AutomationId == command);
        var invoke = Pattern<InvokePattern>(item, InvokePattern.Pattern);
        CheckLocalHost(OrdinaryMode, previous, count - 1, draft, menuOpen: true, modePopup: popup.Window);
        CheckModeWindow(popup);
        var same = InspectMode(popup.Window, OrdinaryMode) ?? throw new Rejected("ModeTabPopupChanged");
        Require(A.Equals(item, same.Items.Single(x => x.Current.AutomationId == command)) &&
            GuideControl(item, ControlType.MenuItem, command, label) && SelectedModeTab() == previous &&
            IsWindowEnabled(main) && !expired && watch.ElapsedMilliseconds < phaseEnd, "ModeTabCommandChanged");
        RequireMenuForeground(popup);
        invoke.Invoke();
        Wait(() => !IsWindowVisible(popup.Window), "ModeMenuStayedOpen", 3000, 60);
        string tab = "";
        Wait(() => TabCountMatches(count) && (tab = SelectedModeTab()) != previous &&
            LocalModeState(mode, tab, count, ""), "ModeNewTabStateMismatch", 12000);
        Require(tab != initialModeTab, "ModeTabReusedOriginal");
        CheckLocalHost(mode, tab, count, "");
        Metric(privacy ? "modePrivateTabInvoked" : "modeStandardTabInvoked", true);
        vmFocusUnresolved = false;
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

    bool BrowserForeground() => app != null && GetForegroundWindow() == main && Owns(main, app.Id, MainTitle) &&
        Matches(app, Path.Combine(target, "YNXBrowser.exe")) && IsWindowEnabled(main) && !IsIconic(main) &&
        GetLastActivePopup(main) == main && GetForegroundWindow() == main;

    void RetireUnsentModeTabs()
    {
        var plan = unsentEscape ?? throw new Rejected("ModeRecoveryNotProven");
        unsentEscape = null; // Consume before any interaction. No retry after an uncertain close.
        Require(vmFocusUnresolved && blockedBeforeFirstKey is { } sampled && plan.Foreground.Equals(sampled) &&
            plan.Original == initialModeTab, "ModeRecoveryIdentityChanged");
        blockedBeforeFirstKey = null;
        // Same HWND alone is insufficient: another GUI thread may have
        // acquired a reused handle while the failure was being reported.
        bool SameForeground() => BrowserForeground() || (plan.Foreground.StillForeground() &&
            ForegroundKind(GetForegroundWindow()) == "external" && plan.Foreground.StillForeground());
        void CheckBoundary()
        {
            RequireEmptyVmProfile();
            Require(GuideClosed() && !expired && watch.ElapsedMilliseconds < phaseEnd &&
                SameForeground(), "ModeRecoveryWindowChanged");
            Require(ReadProfileRows("state.json", 512 * 1024) is null or { Length: 0 },
                "ModeRecoveryUnexpectedSession");
            foreach (string name in new[] { "history.jsonl", "downloads.jsonl", BookmarkLog })
                MustBeAbsent(Path.Combine(profile, name));
        }
        void CloseSelected(string mode, string draft, string[] ids, string expectedDraft)
        {
            CheckLocalHost(mode, ids[^1], ids.Length, draft);
            CheckBoundary();
            var tabs = Descendants(Field("TabStrip"), ControlType.ListItem);
            Require(tabs.All(t => t.Current.ProcessId == app!.Id) &&
                tabs.Select(t => t.Current.AutomationId).SequenceEqual(ids), "ModeRecoveryTabsChanged");
            var close = TabClose(tabs[^1], selected: true);
            var action = Pattern<InvokePattern>(close, InvokePattern.Pattern);
            Require(A.Equals(close, Field("CloseTab")) && A.Equals(tabs[^1], Field(ids[^1])) &&
                LocalModeState(mode, ids[^1], ids.Length, draft) && ModeWindows().Count == 0 &&
                IsWindowEnabled(main) && close.Current.IsEnabled && !close.Current.IsOffscreen &&
                close.Current.AutomationId == "CloseTab" && !expired && watch.ElapsedMilliseconds < phaseEnd &&
                SameForeground(),
                "ModeRecoveryCloseChanged");
            action.Invoke();
            Wait(() => LocalModeState(OrdinaryMode, ids[^2], ids.Length - 1, expectedDraft) &&
                Control(ids[^1]) == null, "ModeRecoveryCloseNotObserved", 3000, 60);
        }
        if (plan is { Ordinary: null, Private: null })
        {
            // No tab creation, edits, clicks or keys were attempted after
            // the read-only guide. This branch can only observe the original.
            CheckBoundary();
            Metric("modeDraftBlockedBeforeEntry", true);
        }
        else if (plan is { Ordinary: { } ordinary, Private: { } privacy })
        {
            Require(plan.Original != ordinary && plan.Original != privacy && ordinary != privacy,
                "ModeRecoveryIdentityChanged");
            CloseSelected(LocalPrivateMode, Draft, new[] { plan.Original, ordinary, privacy }, ModeDraft);
            CloseSelected(OrdinaryMode, ModeDraft, new[] { plan.Original, ordinary }, "");
        }
        else throw new Rejected("ModeRecoveryIdentityChanged");
        ConfirmVmSetupIsolation();
        CheckLocalHost(OrdinaryMode, plan.Original, 1, "");
        CheckBoundary();
        vmFocusUnresolved = false;
        Metric("modeUnsentKeysOriginalTabRestored", true);
    }

    void VerifyModeMenu()
    {
        const string localDraft = ModeDraft;
        string original = SelectedModeTab();
        Require(LocalModeState(OrdinaryMode, original, 1, ""), "ModeRequiresSingleEmptyTab");
        Require(original == initialModeTab, "ModeStartupTabChanged");
        Metric("modeVmGuideForegroundBefore", ForegroundKind(GetForegroundWindow()));
        Metric("modeVmGuideFocusInitial", ModeFocusState());
        ShowModeGuide(original);
        afterMenuGuide = SampleModeButton();
        Wait(() => LocalModeState(OrdinaryMode, original, 1, ""), "ModeGuideChangedLocalTab", 3000);
        // Returning to a usable button and routing a key are distinct checks.
        // Never use SetFocus merely to invoke a native menu item.
        Metric("modeVmGuideReturnInitial", ModeFocusState());
        CheckGuideHost(original, menuOpen: false);
        Require(GuideClosed() && GuideControl(Field("Mode"), ControlType.Button, "Mode", OrdinaryMode) &&
            Field("Mode").Current.IsKeyboardFocusable, "ModeGuideReturnUnavailable");
        Metric("modeVmGuideReturnOwnedButton", true);
        Metric("modeVmGuideReturnKeyboardObserved", ModeFocusState() == "main" && Field("Mode").Current.HasKeyboardFocus);
        Metric("modeVmGuideReadOnly", true);
        vmFocusUnresolved = false;

        // Never enter draft text while another program owns the desktop.
        // If the launch is still in the background, use the existing bounded
        // focus gate before opening even the first temporary tab.
        if (!BrowserForeground())
        {
            try { FocusModeButton("modeDraftEntry", OrdinaryMode, original, 1, "", prerequisite: false); }
            catch (Rejected) when (vmFocusUnresolved && blockedBeforeFirstKey is { } blocked)
            {
                unsentEscape = new UnsentEscape(original, null, null, blocked);
                throw;
            }
        }
        string standard = NewModeTab(false, original, "");
        try
        {
            SetModeDraft(OrdinaryMode, standard, 2, localDraft);
            string privacy = NewModeTab(true, standard, localDraft);
            try
            {
                SetModeDraft(LocalPrivateMode, privacy, 3, Draft);
                // Both keyboard checks remain mandatory. Execute on the current
                // private tab first, then on the restored ordinary tab.
                CheckModeEscape(LocalPrivateMode, privacy, 3, Draft);
            }
            catch (Rejected) when (vmFocusUnresolved && blockedBeforeFirstKey is { } blocked)
            {
                unsentEscape = new UnsentEscape(original, standard, privacy, blocked);
                throw;
            }
            finally
            {
                if (!vmFocusUnresolved && SelectedModeTab() == privacy) Click("CloseTab");
            }
            Wait(() => LocalModeState(OrdinaryMode, standard, 2, localDraft),
                "ModePrivateCloseLostStandardDraft", 5000);
            CheckModeEscape(OrdinaryMode, standard, 2, localDraft);
        }
        finally
        {
            if (!vmFocusUnresolved && SelectedModeTab() == standard) Click("CloseTab");
        }
        Wait(() => LocalModeState(OrdinaryMode, original, 1, ""), "ModeOriginalTabNotRestored", 5000);
        Metric("modeMenuCreatedDistinctLocalTabs", true);
    }
}
