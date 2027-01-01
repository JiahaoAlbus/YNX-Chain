#if YNX_DESKTOP_OBSERVATION
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

static class DesktopObservation
{
    [MTAThread]
    public static int Main(string[] args) =>
        args is ["--check-order"] ? MenuObservation.CheckOrder() : Probe.ObserveDesktop(args);
}

sealed partial class Probe
{
    // Read a verified original ZIP directly. Nothing is installed or unpacked.
    // Refuse redirected ancestors before opening any local file.
    static void LocalItem(string path, bool folder)
    {
        Require(path.Length > 3 && char.IsAsciiLetter(path[0]) && path[1] == ':' &&
            path[2] == Path.DirectorySeparatorChar && !path.Contains(Path.AltDirectorySeparatorChar) &&
            new DriveInfo(path[..3]).DriveType == DriveType.Fixed && !path[3..].Contains(':'),
            "FixedLocalPathRequired");
        var current = path[..3];
        var parts = path[3..].Split(Path.DirectorySeparatorChar);
        for (int i = 0; i < parts.Length; i++)
        {
            Require(parts[i].Length > 0 && parts[i] is not "." and not "..", "AmbiguousPath");
            current = Path.Combine(current, parts[i]);
            Regular(current, folder || i < parts.Length - 1);
        }
    }

    void CheckDesktopInstall(string zip, string sha)
    {
        LocalItem(zip, false);
        LocalItem(target, true);
        LocalItem(shortcut, false);
        using var stream = File.OpenRead(zip);
        Require(stream.Length is > 0 and < 1073741824 &&
            Convert.ToHexString(SHA256.HashData(stream)).Equals(sha, StringComparison.OrdinalIgnoreCase),
            "ArchiveDigestMismatch");
        stream.Position = 0;
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        var setup = new HashSet<string>(new[] { ".exe", ".dll", ".deps.json", ".runtimeconfig.json" }
            .Select(ext => "Install-YNXBrowserQA" + ext), StringComparer.Ordinal);
        Require(archive.Entries.Count is > 4 and < 2004, "UnexpectedArchiveSize");
        long left = 1073741824;
        foreach (var entry in archive.Entries)
        {
            var name = entry.FullName;
            Require(name.Length < 200 && name.Split('/').All(p => p.Length > 0 && !p.StartsWith('.') &&
                !p.EndsWith('.') && p.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.')) &&
                entry.Length >= 0 && entry.Length <= left, "InvalidArchiveEntry");
            left -= entry.Length;
            if (setup.Remove(name)) continue;
            using var file = entry.Open();
            Require(manifest.TryAdd(name, Convert.ToHexString(SHA256.HashData(file))), "DuplicateArchiveEntry");
        }
        Require(setup.Count == 0 && manifest.ContainsKey("YNXBrowser.exe") &&
            manifest.ContainsKey("YNXBrowser.dll") && manifest.ContainsKey("WebView2Loader.dll"),
            "IncompleteNativeArchive");
        VerifyPayload(target, false);
        VerifyVmBundle();
        Require(File.ReadAllBytes(Path.Combine(target, "YNXBrowser.dll")).AsSpan()
            .IndexOf(Encoding.Unicode.GetBytes(MainTitle)) >= 0, "WrongApplicationIdentity");
        VerifyShortcut();
        Require(metrics["shortcutShowCommand"] is "normal", "UnexpectedShortcutShowCommand");
    }

    static Foreground Front(IntPtr window)
    {
        var active = GetForegroundWindow();
        return active == IntPtr.Zero ? Foreground.Unknown :
            active == window ? Foreground.Browser : Foreground.Other;
    }

    static bool Hits(A element, IntPtr window)
    {
        var bounds = element.Current.BoundingRectangle;
        return ModePoint(bounds.X, bounds.Y, bounds.Width, bounds.Height, out var point) &&
            WindowFromPhysicalPoint(point) == window && element.Current.BoundingRectangle == bounds;
    }

    // Match fixed chrome without asking for edit values, documents or page names.
    Seen DesktopSurface(ref string? tab)
    {
        if (Control("Identity") is not { } identity ||
            identity.FindFirst(TreeScope.Element, new PropertyCondition(A.NameProperty, "普通网络 · 新标签页")) == null ||
            Control("HomeSearch") is not { } home || home.Current.IsOffscreen ||
            home.Current.ControlType != ControlType.Edit || !TabCountMatches(1) || !GuideClosed() ||
            !NoOnionActions() || !NoOnionReturnActions() ||
            Control("Mode") is not { } button || !GuideControl(button, ControlType.Button, "Mode", OrdinaryMode))
        {
            Require(tab == null, "LocalHomeChanged");
            return Seen.Waiting;
        }
        var selected = SelectedModeTab();
        tab ??= selected;
        Require(tab == selected && button.Current.IsKeyboardFocusable, "LocalTabOrButtonChanged");
        Require(BlockedInputDesktop(app!.Id) == "bothInput", "InputDesktopUnverified");
        var windows = ModeWindows();
        var active = GetForegroundWindow();
        if (active != main && !windows.Contains(active)) return Seen.Other;
        if (windows.Count != 0)
        {
            if (windows.Count != 1 || InspectMode(windows.Single(), OrdinaryMode) is not { } popup)
                return Seen.Waiting;
            CheckModeWindow(popup);
            Require(GuideControl(popup.Items[^2], ControlType.MenuItem, "ModeVmGuide", "Tor / Nym 虚拟机说明…"),
                "ModeGuideEntryChanged");
            CheckLauncherEntry(popup, popup);
            if (!Hits(popup.Items[^1], popup.Window)) return Seen.Waiting;
            CheckModeWindow(popup);
            active = GetForegroundWindow();
            return active == main || active == popup.Window ? Seen.Popup : Seen.Other;
        }
        if (!BrowserForeground())
            return GetForegroundWindow() == main ? Seen.LocalFocusPending : Seen.Other;
        if (!Hits(button, main)) return GetForegroundWindow() == main ? Seen.Covered : Seen.Other;
        bool focused = button.Current.HasKeyboardFocus;
        if (ModeFocusState() != "main" || !BrowserForeground() || ModeWindows().Count != 0)
            return GetForegroundWindow() == main ? Seen.LocalFocusPending : Seen.Other;
        if (focused != button.Current.HasKeyboardFocus) return Seen.Waiting;
        return focused ? Seen.Button : Seen.Home;
    }

    void ObserveFirstWindow(MenuObservation trace, int session)
    {
        _ = SnapshotBrowser(afterShortcut: false);
        GetSystemTimeAsFileTime(out long earliest);
        Console.Error.WriteLine("请从开始菜单打开 " + Path.GetFileNameWithoutExtension(shortcut) +
            "。停在空白普通标签页，移开鼠标。请等首次窗口记录提示后再操作。");
        Console.Error.WriteLine("只在浏览器处于前台时依次按 Ctrl+Shift+M、Enter、Esc。各步等候对应提示，勿输入其他内容。");
        long end = watch.ElapsedMilliseconds + 60000;
        while (watch.ElapsedMilliseconds < end && (app = SnapshotBrowser(afterShortcut: true)) == null)
            Thread.Sleep(160);
        var browser = app ?? throw new Rejected("NoNewBrowserObserved");
        var path = Path.Combine(target, "YNXBrowser.exe");
        Require(browser.SessionId == session && Matches(browser, path) &&
            GetProcessTimes(browser.SafeHandle, out var started, out _, out _, out _) &&
            started >= earliest && WaitForSingleObject(browser.SafeHandle, 0) == 258 &&
            Hash(path).Equals(manifest["YNXBrowser.exe"], StringComparison.OrdinalIgnoreCase),
            "BrowserIdentityMismatch");
        while (watch.ElapsedMilliseconds < end && (main = OwnWindow(browser, MainTitle, false)) == IntPtr.Zero)
            Thread.Sleep(120);
        Require(main != IntPtr.Zero, "MainWindowNotObserved");
        trace.WindowShown(Front(main));
        Console.Error.WriteLine("已记录首次窗口前台状态。若浏览器不在前台，请自行从任务栏选中本次打开的浏览器。");
        string? tab = null;
        end = watch.ElapsedMilliseconds + 75000;
        while (watch.ElapsedMilliseconds < end && !trace.Complete)
        {
            Require(Matches(browser, path) && Owns(main, browser.Id, MainTitle), "OriginalWindowLost");
            var previous = trace.Phase;
            Seen sample;
            try { sample = DesktopSurface(ref tab); }
            catch (ElementNotAvailableException) { sample = Seen.Waiting; }
            if (watch.ElapsedMilliseconds >= end) break;
            trace.Observe(sample);
            if (trace.Phase != previous)
            {
                switch (trace.Phase)
                {
                    case Phase.Button: Console.Error.WriteLine("普通新标签已就绪。请按 Ctrl+Shift+M。"); break;
                    case Phase.Popup: Console.Error.WriteLine("网络按钮已聚焦。请按 Enter。"); break;
                    case Phase.Return: Console.Error.WriteLine("已看到独立窗口入口。请按 Esc。"); break;
                }
            }
            if (!trace.Complete) Thread.Sleep(140);
        }
    }

    internal static int ObserveDesktop(string[] args)
    {
        var trace = new MenuObservation();
        string architecture = "unknown";
        string? checkedArchive = null;
        int Report(int code, string reason)
        {
            Console.WriteLine(JsonSerializer.Serialize(new {
                schema = "ynx-operator-menu-v1", version = Version, architecture, probeRevision = ProbeRevision,
                checkedArchive, firstVisibleForeground = trace.First.ToString(), homeSeen = trace.HomeSeen,
                observedReadyForeground = trace.ForegroundSeen, stage = trace.Phase.ToString(), reason,
                operatorReport = trace.Operator, unattendedSuite = "NOT_RUN"
            }));
            return code;
        }
        try
        {
            using var self = Process.GetCurrentProcess();
            int session = self.SessionId;
            Require(OperatingSystem.IsWindows() && session != 0 && Environment.UserInteractive &&
                !Console.IsInputRedirected && !Console.IsErrorRedirected &&
                Env("GITHUB_ACTIONS") == "" && Env("CI") == "" && Env("YNX_WINDOWS_QA_DISPOSABLE") == "",
                "LocalInteractiveDesktopRequired");
            using var id = WindowsIdentity.GetCurrent();
            Require(!new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator), "StandardAccountRequired");
            Require(args.Length == 3 && args[0] == "--observe-start-menu" &&
                args[2].Length == 64 && args[2].All(char.IsAsciiHexDigit), "ExpectedOriginalZipAndTrustedSha256");
            Require(RuntimeInformation.OSArchitecture == RuntimeInformation.ProcessArchitecture,
                "NativeDesktopRuntimeRequired");
            architecture = RuntimeInformation.OSArchitecture switch {
                Architecture.X64 => "win-x64", Architecture.Arm64 => "win-arm64", _ => throw new Rejected("UnsupportedArchitecture")
            };
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string menu = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string install = Path.Combine(local, "Programs", "YNXBrowserQA", Version + "-" + architecture);
            var probe = new Probe(install, "", 180) { rid = architecture, target = install,
                shortcut = Path.Combine(menu, SetupTitle.Replace(" · ", " ") + " (" + architecture + ").lnk") };
            Task worker = Task.Run(() =>
            {
                try
                {
                    LocalItem(local, true);
                    MustBeAbsent(Path.Combine(local, "YNXBrowser"));
                    Require(NoInstances("Install-YNXBrowserQA"), "SetupStillRunning");
                    probe.CheckDesktopInstall(args[1], args[2]);
                    checkedArchive = args[2].ToLowerInvariant();
                    MustBeAbsent(Path.Combine(local, "YNXBrowser"));
                    probe.ObserveFirstWindow(trace, session);
                }
                finally { probe.app?.Dispose(); } // Drop our handle only. Never close a window.
            });
            if (!worker.Wait(TimeSpan.FromSeconds(180))) return Report(1, "ObserverDeadline");
            bool observed = trace.Phase == Phase.Observed;
            if (!trace.ForegroundSeen || Console.KeyAvailable)
                return Report(1, observed ? "UnexpectedPendingInput" : trace.Outcome);
            Console.Error.WriteLine(observed
                ? "已观察到网络按钮重新获得焦点。若本人从开始菜单启动并依次使用这三个按键，请回本终端确认。"
                : "本次未完整观察到菜单与回焦。请停止操作。可回本终端说明是否曾主动选中浏览器，原结果将保留。");
            Console.Error.WriteLine("40 秒内输入 1 表示曾亲自选中浏览器，输入 2 表示没有主动切换。不确定请直接回车。");
            var answer = Task.Run(Console.ReadLine);
            if (!answer.Wait(TimeSpan.FromSeconds(40)))
                return Report(1, observed ? "OperatorTimeout" : trace.Outcome);
            trace.Confirm(answer.Result);
            return Report(trace.Confirmed ? 0 : 1, observed && !trace.Confirmed ? "OperatorNotConfirmed" : trace.Outcome);
        }
        catch (AggregateException failure) { return Report(2, Reason(failure.GetBaseException())); }
        catch (Exception failure) { return Report(2, Reason(failure)); }
    }
}
#endif
