using Microsoft.Win32.SafeHandles;
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    delegate bool EnumWindow(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread, EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder buffer, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder buffer, int count);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rectangle bounds);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr destination, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
    [DllImport("shell32.dll", PreserveSig = false)]
    static extern void SHGetKnownFolderPath(in Guid folder, uint flags, IntPtr token, [MarshalAs(UnmanagedType.LPWStr)] out string path);

    static string DownloadsFolder()
    {
        Guid id = new("374DE290-123F-4565-9164-39C4925E467B");
        SHGetKnownFolderPath(in id, 0, IntPtr.Zero, out var folder);
        Require(!string.IsNullOrEmpty(folder) && Path.IsPathFullyQualified(folder) && !folder.StartsWith(@"\\"),
                "DownloadsFolderUnavailable");
        return folder;
    }

    static bool Owns(IntPtr window, int pid, string title)
    {
        if (window == IntPtr.Zero || !IsWindowVisible(window)) return false;
        if (GetWindowThreadProcessId(window, out uint actual) == 0 || actual != pid) return false;
        var text = new StringBuilder(200);
        return GetWindowText(window, text, text.Capacity) == title.Length && text.ToString() == title;
    }

    static bool Matches(Process p, string expected)
    {
        if (p.HasExited) return false;
        var path = new StringBuilder(2048);
        int size = path.Capacity;
        return QueryFullProcessImageName(p.Handle, 0, path, ref size) &&
               string.Equals(path.ToString(), expected, StringComparison.OrdinalIgnoreCase);
    }

    static IntPtr OwnWindow(Process p, string title, bool dialog)
    {
        if (p.HasExited) throw new Rejected("OwnedProcessExited");
        p.Refresh();
        IntPtr found = IntPtr.Zero;
        foreach (ProcessThread thread in p.Threads)
        {
            EnumThreadWindows((uint)thread.Id, (hwnd, _) =>
            {
                if (!Owns(hwnd, p.Id, title)) return true;
                var cls = new StringBuilder(128);
                GetClassName(hwnd, cls, cls.Capacity);
                if (dialog != (cls.ToString() == "#32770")) return true;
                found = hwnd;
                return false;
            }, IntPtr.Zero);
            if (found != IntPtr.Zero) break;
        }
        return found;
    }

    void RequestOwnedClose()
    {
        CloseComparisonWindow();
        if (app != null && Owns(main, app.Id, MainTitle))
            PostMessage(main, 0x0010, IntPtr.Zero, IntPtr.Zero);
        if (installerPid > 0 && Owns(setupWindow, installerPid, SetupTitle))
            PostMessage(setupWindow, 0x0010, IntPtr.Zero, IntPtr.Zero);
    }

    static T Pattern<T>(A element, AutomationPattern pattern) where T : class
    {
        Require(element.TryGetCurrentPattern(pattern, out object instance) && instance is T, "MissingPattern_" + typeof(T).Name);
        return (T)instance;
    }

    static A[] Descendants(A root, ControlType type) => root
        .FindAll(TreeScope.Descendants, new PropertyCondition(A.ControlTypeProperty, type)).Cast<A>().ToArray();

    static string Name(A element) => element.Current.Name ?? "";

    A Root()
    {
        Require(!expired && app != null && !app.HasExited && Owns(main, app.Id, MainTitle), "OwnedApplicationWindowUnavailable");
        var root = A.FromHandle(main);
        Require(root.Current.ProcessId == app!.Id && Name(root) == MainTitle && root.Current.AutomationId == "YNXBrowserMain",
                "WrongApplicationWindow");
        return root;
    }

    A? Control(string id)
    {
        var root = Root();
        var element = root.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(A.AutomationIdProperty, id), new PropertyCondition(A.ProcessIdProperty, app!.Id)));
        if (element == null) return null;
        // Reject any look-alike control inside rendered page content.
        var parent = element;
        for (int i = 0; i < 32 && parent != null; i++)
        {
            if (A.Equals(parent, root)) return element;
            Require(parent.Current.ControlType != ControlType.Document && parent.Current.AutomationId != "WebContent", "UnexpectedPageControl");
            parent = TreeWalker.RawViewWalker.GetParent(parent);
        }
        throw new Rejected("DetachedControl");
    }

    A Field(string id) => Control(id) ?? throw new Rejected("MissingControl_" + id);
    string Label(string id) => Name(Field(id));
    string Address() => Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern).Current.Value;

    void Click(string id)
    {
        var button = Field(id);
        Require(button.Current.ControlType == ControlType.Button && button.Current.IsEnabled && !button.Current.IsOffscreen,
                "UnavailableButton_" + id);
        Pattern<InvokePattern>(button, InvokePattern.Pattern).Invoke();
    }

    void Confirm(Process p, string title, string expected, string destination, int buttonId, int maxWait)
    {
        IntPtr dialog = IntPtr.Zero;
        Wait(() => (dialog = OwnWindow(p, title, true)) != IntPtr.Zero, "DialogNotShown_" + buttonId, maxWait);
        if (title == SetupTitle) setupWindow = dialog;
        A root = A.FromHandle(dialog);
        Require(root.Current.ProcessId == p.Id && Name(root) == title, "WrongDialogOwner");
        var text = string.Join("\n", Descendants(root, ControlType.Text).Where(x => x.Current.ProcessId == p.Id).Select(Name));
        Require(text.Contains(expected, StringComparison.Ordinal) &&
                text.Split('\n').Any(line => line.Trim().Equals(destination, StringComparison.OrdinalIgnoreCase)),
                "UnexpectedDialogTextOrDestination");
        if (title == SetupTitle && buttonId == 6)
        {
            Require(text.Contains(VmMediaChoice, StringComparison.Ordinal) &&
                text.Contains(VmDeb, StringComparison.Ordinal) && text.Contains(VmTar, StringComparison.Ordinal) &&
                text.Contains("另备并核验 QEMU 和固件", StringComparison.Ordinal) &&
                text.Contains("不要解压。仅导入来宾数据，不执行 Debian 安装脚本", StringComparison.Ordinal) &&
                text.Contains("81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本只接受对应的原 .tar", StringComparison.Ordinal), "SetupMediaNoticeMissing");
            Metric("setupVmMediaChoice", true);
        }
        // A Win32 message box may expose its single acknowledgement as
        // IDCANCEL instead of IDOK. Allow that case only for the verified
        // completion notice with exactly one enabled acknowledgement.
        bool ack = buttonId == 1 && title == SetupTitle && expected == "Installed for the current user.";
        static string Normalized(A x) => Name(x).Replace("&","").Trim().ToUpperInvariant();
        var choices = Descendants(root, ControlType.Button).Where(x =>
            x.Current.ProcessId == p.Id && x.Current.IsEnabled && !x.Current.IsOffscreen).ToList();
        Metric("dialog_" + title + "_" + buttonId, choices.Count);
        var handle = GetDlgItem(dialog, buttonId);
        A choice;
        if (handle != IntPtr.Zero)
            choice = A.FromHandle(handle);
        else
        {
            var matches = choices.Where(x => ack ? Normalized(x) is "OK" or "确定"
                                                  : buttonId == 6 && Normalized(x) is "YES" or "是").ToList();
            Require(matches.Count == 1 && (!ack || choices.Count(x => x.Current.AutomationId != "Close") == 1),
                    "MissingDialogButton_" + buttonId);
            choice = matches.Single();
            handle = new IntPtr(choice.Current.NativeWindowHandle);
        }
        Require(choice.Current.ControlType == ControlType.Button && choice.Current.ProcessId == p.Id && choice.Current.IsEnabled &&
                !choice.Current.IsOffscreen && !expired && Owns(dialog, p.Id, title), "WrongDialogButton");
        Pattern<InvokePattern>(choice, InvokePattern.Pattern).Invoke();
        Wait(() => !Owns(dialog, p.Id, title) || (handle != IntPtr.Zero && !IsWindowVisible(handle)),
             "DialogDidNotClose", 12000);
    }

    bool GuideClosed() => (Control("VmHelpPanel") is not { } panel || panel.Current.IsOffscreen) &&
        (Control("VmHelpClose") is not { } close || close.Current.IsOffscreen);

    void CheckVmGuidePanel(string key, string original)
    {
        const string title = "Tor / Nym 独立虚拟机说明";
        const string closeLabel = "关闭独立虚拟机说明";
        const string steps = "独立虚拟机使用步骤";
        Metric(key + "Presentation", "dockedReadOnly");
        Wait(() => Control("VmHelpPanel") is { } panel && GuideControl(panel, ControlType.Group, "VmHelpPanel", title) &&
            Control("VmHelpClose") is { } close && GuideControl(close, ControlType.Button, "VmHelpClose", closeLabel),
            "VmGuidePanelUnavailable", 3000, 60);
        CheckGuideHost(original, menuOpen: false);
        var root = Field("VmHelpPanel");
        // Field checks the installed main HWND and rejects a rendered page ancestor.
        // Require each actionable peer to be the unique descendant of this same group.
        A Part(A parent, string id, ControlType type)
        {
            var matches = parent.FindAll(TreeScope.Descendants, new PropertyCondition(A.AutomationIdProperty, id));
            var part = Field(id);
            Require(matches.Count == 1 && A.Equals(matches[0], part) && part.Current.ControlType == type &&
                part.Current.ProcessId == app!.Id && part.Current.IsEnabled && !part.Current.IsOffscreen,
                "VmGuidePartMismatch_" + id);
            return part;
        }
        var heading = Part(root, "VmHelpTitle", ControlType.Text);
        var reader = Part(root, "VmHelpScroll", ControlType.Pane);
        var body = Part(reader, "VmHelpText", ControlType.Text);
        var button = Part(root, "VmHelpClose", ControlType.Button);
        bool owned = GuideControl(root, ControlType.Group, "VmHelpPanel", title) && Name(heading) == title &&
            GuideControl(reader, ControlType.Pane, "VmHelpScroll", steps) && reader.Current.IsKeyboardFocusable &&
            GuideControl(button, ControlType.Button, "VmHelpClose", closeLabel) && button.Current.IsKeyboardFocusable;
        Metric(key + "OwnedByMain", owned);
        Metric(key + "ForegroundOpen", ForegroundKind(GetForegroundWindow()));
        Require(owned, "VmGuideNotOwnedByBrowser");
        var page = Field("HomeSearch").Current.BoundingRectangle;
        var area = root.Current.BoundingRectangle;
        Require(!page.IsEmpty && page.Width > 0 && page.Height > 0 &&
            (page.Right <= area.Left || page.Bottom <= area.Top), "VmGuideOverlapsPage");
        string text = Name(body).Replace("\r\n", "\n", StringComparison.Ordinal).Trim();
        const string x64Zip = "YNX-Browser-VM-0.4.3-windows-vm-qa30-win-x64.zip";
        const string arm64Zip = "YNX-Browser-VM-0.4.3-windows-vm-qa30-win-arm64.zip";
        // Preflight resolves rid from the system, even if a process runs under emulation.
        var (local, recommended, other, alternate) = rid switch
        {
            "win-x64" => ("x64", x64Zip, "ARM64", arm64Zip),
            "win-arm64" => ("ARM64", arm64Zip, "x64", x64Zip),
            _ => throw new Rejected("UnsupportedArchitecture")
        };
        const string included = "本版包含启动器。请在网络菜单选择“打开 Tor / Nym 独立窗口…”。\n" +
                                VmMediaChoice + "已有 Linux 安装包可直接选用，无需再找另一份。\n\n" +
                                "无需另下启动器。以下为可选独立 ZIP 的核对信息。\n\n";
        Require(text.StartsWith(included + $"本机 Windows {local}，请选择\n{recommended}\n以下仅供 {other} 系统使用，不能混用\n{alternate}\n",
            StringComparison.Ordinal), "VmGuideWrongSystemArchive");
        Require(text.Contains("VM-QA30", StringComparison.Ordinal) &&
            text.Contains("YNXBrowser.VM.exe · 0.4.3-windows-vm-qa30", StringComparison.Ordinal) &&
            text.Contains("新系统明确选择 " + VmRelease, StringComparison.Ordinal) &&
            text.Contains("首次导入任选一份，不要解压", StringComparison.Ordinal) &&
            text.Contains(VmDeb + "\n或原离线包\n" + VmTar, StringComparison.Ordinal) &&
            text.Contains("只读取原包并核验来宾数据，不执行 Debian 安装脚本", StringComparison.Ordinal) &&
            text.Contains("81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本首次导入只接受对应的原 .tar", StringComparison.Ordinal) &&
            text.Contains("已有 81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1、81.32.1.1、81.31.1.1、81.30.1.1、81.29.1.1、81.28.1.1、81.27.1.1、81.25.1.1、81.24.1.1、81.23.1.1、81.21.1.1 或 81.20.1.1", StringComparison.Ordinal) &&
            text.Contains("明确选择复用，不必重导入或自动升级", StringComparison.Ordinal) &&
            text.Contains("另备并核验 QEMU 和固件", StringComparison.Ordinal) &&
            text.Contains("TCG 软件模拟较慢，明确同意后再启动", StringComparison.Ordinal),
            "VmGuideGuestOrPrerequisitesMissing");
        Require(text.Contains("不会启动虚拟机", StringComparison.Ordinal) &&
            text.Contains("不会传送网址、搜索词或个人资料", StringComparison.Ordinal) &&
            text.Contains("SHA-256", StringComparison.Ordinal) &&
            text.Contains("不能单独证明发布者身份", StringComparison.Ordinal) &&
            text.Contains("不要运行其他目录的同名程序", StringComparison.Ordinal) &&
            text.Contains("遇到系统拒绝时停止", StringComparison.Ordinal) &&
            text.Contains("Ctrl+Alt+2 选择 Tor、Ctrl+Alt+3 选择 Nym", StringComparison.Ordinal) &&
            text.Contains("等待来宾实际验证", StringComparison.Ordinal) &&
            text.Contains("原生无痕仍使用普通网络", StringComparison.Ordinal) &&
            text.Contains("Ctrl+Alt+0 返回选择页，点“关闭虚拟机”，再点“关闭”", StringComparison.Ordinal), "VmGuideIdentityOrBoundaryMissing");
        var scroll = Pattern<ScrollPattern>(reader, ScrollPattern.Pattern);
        bool overflow = scroll.Current.VerticallyScrollable;
        Require(!scroll.Current.HorizontallyScrollable, "VmGuideTextClipped");
        if (overflow)
        {
            void MoveTo(double percent)
            {
                Require(A.Equals(root, Field("VmHelpPanel")) && A.Equals(reader, Part(root, "VmHelpScroll", ControlType.Pane)) &&
                    IsWindowEnabled(main) && !expired && watch.ElapsedMilliseconds < phaseEnd, "VmGuideReaderChanged");
                scroll.SetScrollPercent(ScrollPattern.NoScroll, percent);
                Wait(() => Math.Abs(scroll.Current.VerticalScrollPercent - percent) < 0.5, "VmGuideScrollFailed", 1400, 60);
            }
            MoveTo(100);
            MoveTo(0);
        }
        else Require(body.Current.BoundingRectangle.Height <= reader.Current.BoundingRectangle.Height + 1,
            "VmGuideNotScrollable");
        Metric(key + "Reading", overflow ? "endAndBack" : "fitsInViewport");
        Metric(key + "MediaChoice", true);
        var dismiss = Pattern<InvokePattern>(button, InvokePattern.Pattern);
        CheckGuideHost(original, menuOpen: false);
        Require(A.Equals(root, Field("VmHelpPanel")) && A.Equals(button, Part(root, "VmHelpClose", ControlType.Button)) &&
            GuideControl(button, ControlType.Button, "VmHelpClose", closeLabel) && IsWindowEnabled(main) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "VmGuideCloseChanged");
        dismiss.Invoke();
        Wait(GuideClosed, "VmGuidePanelStayedOpen", 2200, 60);
        CheckGuideHost(original, menuOpen: false);
        Metric(key + "ForegroundAfter", ForegroundKind(GetForegroundWindow()));
        Metric(key + "PanelClosed", true);
        Metric("nativeVmGuideRecommendedRid", rid);
        Metric("nativeVmGuideGuest", VmRelease);
        Metric("nativeVmGuideQemuSeparate", true);
    }

    void Install()
    {
        RecordLaunchForeground("beforeInstaller");
        string file = Path.Combine(bundle, "Install-YNXBrowserQA.exe");
        using var setup = Process.Start(new ProcessStartInfo(file) { WorkingDirectory = bundle, UseShellExecute = false })
            ?? throw new Rejected("SetupLaunchFailed");
        installerPid = setup.Id;
        Require(Matches(setup, file), "SetupPathMismatch");
        Confirm(setup, SetupTitle, "Install this unsigned Windows QA build for the current user?", target, 6, 15000);
        Confirm(setup, SetupTitle, "Installed for the current user.", target, 1, 25000);
        Wait(() => setup.HasExited, "SetupDidNotExit", 6000);
        Require(setup.ExitCode == 0, "SetupReportedFailure");
        installerPid = 0;
        setupWindow = IntPtr.Zero;
        RecordLaunchForeground("afterInstaller");
        VerifyPayload(target, false);
        VerifyShortcut();
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink { }
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr item);
        void SetIDList(IntPtr item);
        void GetDescription(IntPtr buffer, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder buffer, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
        void GetHotkey(out ushort key);
        void SetHotkey(ushort key);
        void GetShowCmd(out int command);
    }

    void VerifyShortcut()
    {
        Regular(shortcut, false);
        var link = new ShellLink();
        try
        {
            ((IPersistFile)link).Load(shortcut, 0);
            var shell = (IShellLinkW)link;
            var path = new StringBuilder(4096);
            var working = new StringBuilder(4096);
            var arguments = new StringBuilder(4096);
            shell.GetPath(path, path.Capacity, IntPtr.Zero, 4);
            shell.GetWorkingDirectory(working, working.Capacity);
            shell.GetArguments(arguments, arguments.Capacity);
            shell.GetShowCmd(out int show);
            Metric("shortcutShowCommand", show switch { 1 => "normal", 3 => "maximized", 2 or 7 => "minimized", _ => "other" });
            // Match the desktop observer. Hidden, minimized and non-activating
            // shortcuts are not an equivalent cold launch or restart.
            Require(show == 1, "UnexpectedShortcutShowCommand");
            Require(path.ToString().Equals(Path.Combine(target, "YNXBrowser.exe"), StringComparison.OrdinalIgnoreCase) &&
                working.ToString().Equals(target, StringComparison.OrdinalIgnoreCase) && arguments.Length == 0, "UnsafeShortcut");
        }
        finally { Marshal.FinalReleaseComObject(link); }
    }

    // A name list may still contain the just-closed process while an OS/UIA
    // reference exists. Only retire the exact identity whose own handle we
    // saw signal a normal exit. Reused PIDs remain in the candidate set.
    int closedPid;
    long closedCreation;

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(SafeProcessHandle process, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(SafeProcessHandle process, out long creation, out long exit, out long kernel, out long user);

    static bool NoInstances(string name)
    {
        var list = Process.GetProcessesByName(name);
        try { return list.Length == 0; }
        finally { foreach (var item in list) item.Dispose(); }
    }

    bool IsObservedExit(Process candidate) =>
        IsObservedExit(candidate, closedPid, closedCreation, "priorProcessProbe");

    bool IsObservedExit(Process candidate, int expectedPid, long expectedCreation, string metric)
    {
        if (expectedPid == 0 || expectedCreation == 0 || candidate.Id != expectedPid) return false;
        using var handle = OpenProcess(0x00100000 | 0x1000, false, candidate.Id); // SYNCHRONIZE | QUERY_LIMITED_INFORMATION
        if (handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            // ERROR_INVALID_PARAMETER on the already validated old PID means
            // the process object disappeared between enumeration and open.
            Metric(metric, error == 87 ? "goneAfterSnapshot" : "cannotQuery");
            Require(error == 87, "PriorProcessStateUnknown");
            return true;
        }
        Require(GetProcessTimes(handle, out long started, out long ended, out _, out _),
                "PriorProcessTimesUnavailable");
        if (started != expectedCreation)
        {
            Metric(metric, "pidReusedNotRetired");
            return false;
        }
        uint signal = WaitForSingleObject(handle, 0);
        Metric(metric, signal == 0 && ended > 0 ? "sameExitedInstance" :
               signal == 258 ? "stillRunning" : "unknown");
        Require(signal == 0 && ended > 0, "PriorProcessNotProvenExited");
        return true;
    }

    Process? SnapshotBrowser(bool afterShortcut)
    {
        var list = Process.GetProcessesByName("YNXBrowser");
        Process? transfer = null;
        try
        {
            string prefix = (closedPid == 0 ? "first" : "restart") + (afterShortcut ? "After" : "Before");
            Metric(prefix + "NameMatches", list.Length);
            var candidates = list.Where(p => !IsObservedExit(p)).ToArray();
            Metric(prefix + "RetiredEntries", list.Length - candidates.Length);
            Metric(prefix + "UnresolvedOrLive", candidates.Length);
            if (!afterShortcut)
                Require(candidates.Length == 0, "ConflictingProcess");
            Require(candidates.Length <= 1, "MultipleLaunchCandidates");
            if (afterShortcut && candidates.Length == 1) transfer = candidates[0];
            return transfer;
        }
        finally
        {
            foreach (var item in list)
                if (!ReferenceEquals(item, transfer)) item.Dispose();
        }
    }

    // Compare observations in memory only. Never store handles, process
    // identifiers or titles in the evidence or target an external window.
    readonly struct ForegroundSample
    {
        readonly IntPtr window;
        readonly uint thread, process;

        public ForegroundSample(IntPtr handle)
        {
            window = handle;
            thread = GetWindowThreadProcessId(handle, out uint pid);
            process = pid;
        }

        public bool StillForeground(IntPtr expectedWindow) => expectedWindow == window && StillForeground();

        public bool StillForeground() =>
            window != IntPtr.Zero && thread != 0 && process != 0 && GetForegroundWindow() == window &&
            GetWindowThreadProcessId(window, out uint pid) == thread && pid == process && GetForegroundWindow() == window;
    }

    ForegroundSample beforeInstall, beforeLaunch;

    void RecordLaunchForeground(string point)
    {
        // Attribute this observation to ONE HWND/thread/process tuple. A
        // switch back to the old owner during sampling is not continuity.
        var window = GetForegroundWindow();
        var sample = new ForegroundSample(window);
        string kind = ForegroundKind(window);
        string category = kind == "external" ? ExternalForegroundCategory(window) : "unknown";
        if (window != IntPtr.Zero && (!sample.StillForeground() || category == "changed"))
        {
            sample = default;
            kind = "unknown";
        }
        Metric(point + "Foreground", kind);
        if (point == "beforeInstaller") beforeInstall = sample;
        if (point is "coldBeforeShortcut" or "restartBeforeShortcut") beforeLaunch = sample;
        if (kind != "external") return;
        Metric(point + "ExternalCategory", category);
        if (point != "beforeInstaller") Metric(point + "SameAsBeforeInstall", sample.Equals(beforeInstall));
        if (app == null || main == IntPtr.Zero || !Owns(main, app.Id, MainTitle)) return;
        Metric(point + "SameAsBeforeShortcut", sample.Equals(beforeLaunch));
        Metric(point + "BrowserSurface", IsIconic(main) ? "minimized" : !IsWindowEnabled(main) ? "disabled" :
            GetLastActivePopup(main) != main ? "popup" : "visible");
    }

    void Launch(bool restart)
    {
        _ = SnapshotBrowser(afterShortcut: false);
        string expected = Path.Combine(target, "YNXBrowser.exe");
        Require(Hash(expected).Equals(manifest["YNXBrowser.exe"], StringComparison.OrdinalIgnoreCase), "InstalledExecutableChanged");
        VerifyShortcut();
        RecordLaunchForeground(restart ? "restartBeforeShortcut" : "coldBeforeShortcut");
        var timestamp = DateTime.UtcNow;
        var start = watch.ElapsedMilliseconds;
        var launched = Process.Start(new ProcessStartInfo(shortcut) { UseShellExecute = true, WorkingDirectory = target });
        if (launched == null)
        {
            Wait(() =>
            {
                launched = SnapshotBrowser(afterShortcut: true);
                return launched != null;
            }, "ShortcutDidNotStartProcess", 12000);
        }
        try
        {
            Require(launched!.StartTime.ToUniversalTime() >= timestamp.AddSeconds(-1) &&
                    Matches(launched, expected), "WrongLaunchedProcess");
        }
        catch { launched?.Dispose(); throw; }
        app = launched;
        Wait(() => (main = OwnWindow(app, MainTitle, false)) != IntPtr.Zero, "BrowserWindowMissing", 20000);
        Metric(restart ? "restartWindowMs" : "firstWindowMs", watch.ElapsedMilliseconds - start);
        RecordLaunchForeground(restart ? "restartWindow" : "coldWindow");
        Wait(() => Control("Address") != null && Control("Identity") is { } identity && Name(identity).StartsWith("普通网络 · ", StringComparison.Ordinal),
            "BrowserUiNotReady", 18000);
        Metric(restart ? "restartUiReadyMs" : "firstUiReadyMs", watch.ElapsedMilliseconds - start);
        RecordLaunchForeground(restart ? "restartUiReady" : "coldUiReady");
        if (!restart)
        {
            Require(Label("Identity") == "普通网络 · 新标签页" && Address() == "", "InitialStateMismatch");
            MustBeAbsent(Path.Combine(profile, "state.json"));
            // Record the first editor before ColdEntry writes a draft. A
            // successful UIA SetValue cannot establish foreground ownership.
            string initialEditor = "notForeground";
            if (app is { } owner && GetForegroundWindow() == main && Owns(main, owner.Id, MainTitle))
            {
                var editor = Field("Address").Current;
                Require(editor.ProcessId == owner.Id, "UnexpectedFirstEditorOwner");
                initialEditor = GetForegroundWindow() != main ? "changed" :
                    editor.HasKeyboardFocus ? "address" : "notAddress";
            }
            Metric("coldInitialEditor", initialEditor);
            firstLaunch = start;
        }
        else restartLaunch = start;
    }

    long firstLaunch, restartLaunch;

    void ColdEntry()
    {
        // Exercise the native field itself. An early label is insufficient.
        var value = Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern);
        Require(!value.Current.IsReadOnly, "ColdAddressUnavailable");
        long before = watch.ElapsedMilliseconds;
        value.SetValue(Query);
        long returned = watch.ElapsedMilliseconds;
        Wait(() => Address() == Query, "ColdDraftNotAccepted", 2500, 30);
        long checkedAt = watch.ElapsedMilliseconds;
        Metric("firstInputSetValueMs", returned - before);
        Metric("firstInputRecheckMs", checkedAt - returned);
        Metric("firstInputAcceptedMs", checkedAt - firstLaunch);
        Metric("firstInputRoundTripMs", checkedAt - before);
        string entryStatus = Label("Security");
        Metric("draftObservedWhileStarting", entryStatus.StartsWith("正在启动网页组件", StringComparison.Ordinal) ||
            entryStatus == "正在准备网页标签页…");
        bool preparing = false;
        Wait(() =>
        {
            string status = Label("Security");
            if (!preparing && status == "正在准备网页标签页…")
            {
                preparing = true;
                Metric("firstControllerPhaseObservedMs", watch.ElapsedMilliseconds - firstLaunch);
            }
            return status == "就绪";
        }, "ColdWebView2NotReady", 24000, 50);
        Metric("controllerPhaseObserved", preparing);
        Metric("firstEngineReadyObservedMs", watch.ElapsedMilliseconds - firstLaunch);
        Require(Address() == Query && Label("Identity") == "普通网络 · 新标签页", "ColdDraftLost");
        MustBeAbsent(Path.Combine(profile, "state.json"));
        MustBeAbsent(Path.Combine(profile, "history.jsonl"));
        value.SetValue("");
        Wait(() => Address() == "", "ColdDraftNotReset", 2500, 30);
    }

    void Close()
    {
        var p = app ?? throw new Rejected("MissingApp");
        Root();
        var handle = p.SafeHandle;
        Require(GetProcessTimes(handle, out long created, out _, out _, out _) &&
                created > 0 && WaitForSingleObject(handle, 0) == 258, "LiveIdentityUnknown");
        Require(PostMessage(main, 0x0010, IntPtr.Zero, IntPtr.Zero), "CloseNotDelivered");
        Wait(() => p.WaitForExit(0), "BrowserDidNotExit", 10000);
        Require(p.ExitCode == 0, "BrowserExitFailure");
        Require(WaitForSingleObject(handle, 0) == 0, "BrowserExitNotSignaled");
        Require(GetProcessTimes(handle, out long same, out long ended, out _, out _) &&
                same == created && ended > 0, "ExitIdentityUnknown");
        Metric(closedPid == 0 ? "firstExitVerified" : "restartExitVerified", true);
        closedPid = p.Id;
        closedCreation = created;
        main = IntPtr.Zero;
        app = null;
        p.Dispose();
    }

    void CaptureLocalTab()
    {
        beforeCapture = SampleModeButton();
        CaptureLocalTab("local-tab.png");
        afterCapture = SampleModeButton();
    }

    void CaptureNewTab()
    {
        string original = initialModeTab ?? throw new Rejected("ModeStartupTabUnknown");
        Require(!vmFocusUnresolved && GuideClosed() && NoOnionActions() && NoOnionReturnActions(),
            "PreviewHostNotRestored");
        CheckGuideHost(original, menuOpen: false);
        RequireEmptyVmProfile();
        Metric("modeStartupTabRestoredBeforePreview", true);

        // Invoke can return before WPF processes a click. A blank caption,
        // identity and address are identical before and after both actions.
        string? observed = null;
        bool FreshBlank(int count, string? retired = null)
        {
            if (!TabCountMatches(count)) return false;
            var strip = Field("TabStrip");
            var tabs = Pattern<SelectionPattern>(strip, SelectionPattern.Pattern).Current.GetSelection();
            if (tabs.Length != 1 || tabs[0].Current.ProcessId != app!.Id) return false;
            string id = tabs[0].Current.AutomationId;
            if (!id.StartsWith("Tab_", StringComparison.Ordinal) || id.Length <= 4 ||
                id == original || id == retired || !LocalModeState(OrdinaryMode, id, count, "")) return false;
            observed = id;
            return true;
        }

        NewBlank(() => FreshBlank(2));
        string preview = observed ?? throw new Rejected("PreviewSelectionUnknown");
        VerifyTabStripControls(original, preview);
        CaptureLocalTab("new-tab.png");
        Require(LocalModeState(OrdinaryMode, preview, 1, ""), "PreviewSelectionChanged");
        observed = null;
        Click("CloseTab");
        Wait(() => FreshBlank(1, preview), "PreviewTabDidNotRetire", 4000);
        CheckGuideHost(observed ?? throw new Rejected("PreviewReplacementUnknown"), menuOpen: false);
        Require(GuideClosed() && NoOnionActions() && NoOnionReturnActions(), "PreviewUnexpectedPanel");
        vmFocusUnresolved = false;
        Metric("previewRetiredToFreshBlank", true);
    }

    void CaptureLocalTab(string filename)
    {
        Root();
        Require(Label("Identity") == "普通网络 · 新标签页" && Address() == "" &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == "" &&
            !Field("HomeSearch").Current.IsOffscreen, "CaptureRestrictedToLocalTab");
        Require(GetClientRect(main, out var bounds) && bounds.Width > 350 && bounds.Height > 200 &&
                bounds.Width <= 5000 && bounds.Height <= 3500, "InvalidClientArea");
        using var image = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(image))
        {
            var hdc = graphics.GetHdc();
            try { Require(PrintWindow(main, hdc, 1), "WindowCaptureUnavailable"); }
            finally { graphics.ReleaseHdc(hdc); }
        }
        Root();
        Require(Label("Identity") == "普通网络 · 新标签页" && Address() == "" &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == "", "CaptureContextChanged");
        var samples = new System.Collections.Generic.HashSet<int>();
        for (int y = 0; y < Math.Min(image.Height, 200); y += 3)
            for (int x = 0; x < image.Width; x += 3)
                samples.Add(image.GetPixel(x, y).ToArgb());
        Require(samples.Count >= 8, "WindowCaptureBlank");
        image.Save(Path.Combine(output, filename), ImageFormat.Png);
    }
}
