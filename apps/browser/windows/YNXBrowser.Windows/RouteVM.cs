using Microsoft.Win32.SafeHandles;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;

namespace YNXBrowser.Windows;

public partial class MainWindow
{
    // Read the OS separately from the running executable. In particular, the
    // installed launcher rejects native Windows 10 ARM64 as well as emulation.
    internal static (Architecture Host, Architecture Process, bool Windows10, bool Windows11) CompanionPlatform =>
        (RuntimeInformation.OSArchitecture, RuntimeInformation.ProcessArchitecture,
         OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041), OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000));

    static Task<(Architecture Host, int Files)> InspectInstalledLauncherAsync(CancellationToken token)
        => Task.Run(() => InstalledRouteVM.Inspect(token), token);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern IntPtr GetForegroundWindow();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern bool IsWindowEnabled(IntPtr window);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    static bool HasOwnedModal(IntPtr owner)
    {
        var window = GetForegroundWindow();
        return window != IntPtr.Zero && window != owner && !IsWindowEnabled(owner) &&
            GetWindowThreadProcessId(window, out uint process) != 0 && process == Environment.ProcessId &&
            GetAncestor(window, 3 /* GA_ROOTOWNER */) == owner && GetForegroundWindow() == window;
    }

    // The companion may be waiting for a choice, validating an image, or
    // running a guest. Its process state never identifies a protected route.
    void SetCompanionStatus(string status)
    {
        if (closedWindow) return;
        CompanionStatus.Text = status;
        CompanionStatus.ToolTip = status + "\n独立窗口单独连接。当前标签仍使用原来的网络。";
        CompanionStatus.Visibility = status.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
    }

    const string VmExitUnknown = "退出未确认 · 从网络菜单复查";

    // Only read this after observing the exact child exit, while its handle
    // is still held. A zero exit also covers cancellation and inspection.
    static string CompanionOutcome(Func<int> readExitCode)
    {
        try { return readExitCode() == 0 ? "" : "独立启动器有操作未完成"; }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException or NotSupportedException)
        { return "独立启动器已关闭 · 结果未知"; }
    }

    // A failed wait does not establish either a bad installation or an exit.
    // Only the existing process is checked. Even a confirmed result consumes
    // this click, so opening a new selector always requires another choice.
    void RecheckCompanionExit()
    {
        if (unconfirmedPicker is not { } pending || !OwnsInput()) return;
        string? status;
        try { status = pending.ExitStatus(); }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException or NotSupportedException)
        { status = null; }
        if (status == null)
        {
            SetCompanionStatus(VmExitUnknown);
            return;
        }
        ReleasePickerObservation();
        SetCompanionStatus(status);
        if (onionOrigin != null) OnionLauncher.IsEnabled = true;
        else if (status.Length == 0) Security.Text = "已确认启动器关闭。需要时请重新选择。";
    }

    // This is an explicit companion launch. Never navigate, copy a tab or
    // switch the native WebView's route, even when the companion is refused.
    async void OpenVmSetup(object sender, RoutedEventArgs e)
    {
        const string caption = "Tor / Nym 独立窗口";
        const string retry = "未启动 · 请从网络菜单重新打开";
        var application = Application.Current;
        // A background UIA request can arrive before WPF reports deactivation.
        // Returning during verification must not turn it into a fresh launch.
        if (application == null || !OwnsInput()) return;
        var window = new WindowInteropHelper(this).Handle;
        if (window == IntPtr.Zero) return;
        bool fromNotice = ReferenceEquals(sender, OnionLauncher);
        if (fromNotice)
        {
            if (vmPickerInUse || onionRequest != null || active == null || active.State.Id != onionOrigin ||
                !all.Contains(active) || openingPrivate != 0 || HoldOrdinaryEntry || FinderIsOpen ||
                OnionNotice.Visibility != Visibility.Visible || !OnionLauncher.IsVisible ||
                !OnionLauncher.IsEnabled || !OwnsInput()) return;
        }
        else if (sender is not System.Windows.Controls.MenuItem) return;
        if (unconfirmedPicker != null)
        {
            RecheckCompanionExit();
            return;
        }
        if (vmPickerInUse)
        {
            MessageBox.Show(this, "正在核对组件或独立窗口已打开。请先完成当前操作。", caption);
            return;
        }
        if (VmHostIssue(CompanionPlatform) != null)
        {
            // The existing in-window guide has no launch action. Preserve
            // the local draft and do not claim focus from another application.
            if (OwnsInput()) ShowVmGuide(sender, e);
            return;
        }
        var intent = new PendingCompanion();
        if (fromNotice)
        {
            onionRequest = intent;
            OnionLauncher.IsEnabled = false;
        }
        else WithdrawOnionNotice();
        ForgetVmCheck();
        vmPickerInUse = true;
        SetCompanionStatus("正在核对独立窗口组件…");
        long generation = lifecycleGeneration;
        string finalStatus = "";
        bool launched = false, exited = false;
        IDisposable? files = null;
        bool Current() => !closedWindow && !clearing && generation == lifecycleGeneration &&
            (!fromNotice || (onionRequest == intent && HasOnionDraft));
        bool Foreground() => IsActive && IsWindowEnabled(window) && GetForegroundWindow() == window;
        // Application deactivation withdraws the pending click. Window
        // deactivation alone also occurs for our own Save/Download dialogs.
        application.Deactivated += intent.Withdraw;
        Closed += intent.Withdraw;
        Activated += intent.OwnerActivated;
        bool attached = true;
        void Detach()
        {
            if (!attached) return;
            attached = false;
            application.Deactivated -= intent.Withdraw;
            Closed -= intent.Withdraw;
            Activated -= intent.OwnerActivated;
        }
        try
        {
            var kit = await Task.Run(InstalledRouteVM.Verify);
            files = kit;
            if (!Current()) return;
            if (HasOwnedModal(window))
            {
                var resumed = intent.WaitForOwner();
                SetCompanionStatus("等待当前对话框关闭…");
                if (!await resumed) { finalStatus = retry; return; }
                if (!Current()) return;
            }
            if (intent.Withdrawn || !Foreground()) { finalStatus = retry; return; }
            var child = kit.Start(() => intent.Take(Current() && Foreground()));
            if (child == null) { finalStatus = retry; return; }
            launched = true;
            try
            {
                Detach();
                // Retain only the existing revocable identity until the process
                // ends. The selector gets neither the address nor a return URI.
                if (fromNotice) HideOnionOffer();
                SetCompanionStatus("独立启动器运行中");
                await child.WaitForExitAsync();
                exited = true;
                finalStatus = CompanionOutcome(() => child.ExitCode);
            }
            finally
            {
                if (exited || closedWindow) child.Dispose();
                else
                {
                    // Keep the original verified files pinned while this exact
                    // launcher could still be running. No PID-based lookup.
                    unconfirmedPicker = (child, kit, () => child.HasExited
                        ? CompanionOutcome(() => child.ExitCode) : null);
                    files = null;
                }
            }
        }
        catch (Exception ex)
        {
            if (launched || !Current()) return;
            SetCompanionStatus("");
            string message = ex switch
            {
                PlatformNotSupportedException => "请选择与本机 Windows 架构一致的 x64 或 ARM64 安装包。",
                Win32Exception native => "Windows 无法打开独立窗口（错误 " + native.NativeErrorCode + "）。请保留系统保护并查看系统提示。",
                UnauthorizedAccessException => "当前账户无法读取已安装组件。请核对本机文件权限，不要改用管理员运行。",
                _ => "独立窗口组件不完整或与当前安装版不匹配。请从开始菜单打开已完整安装的同版浏览器。"
            };
            if (intent.Withdrawn || !Foreground())
                finalStatus = message;
            else
                MessageBox.Show(this, message + "\n当前标签仍使用原来的网络。", caption,
                                MessageBoxButton.OK, MessageBoxImage.Warning);
        }
        finally
        {
            Detach();
            files?.Dispose();
            vmPickerInUse = false;
            bool current = Current();
            if (onionRequest == intent)
            {
                if (current && exited)
                {
                    onionRequest = null;
                    OnionReturn.Visibility = Visibility.Visible;
                }
                else WithdrawOnionNotice();
            }
            // A later submission can show its own notice while this check
            // drains. Enable its button without acting on the new request.
            if (onionOrigin != null) OnionLauncher.IsEnabled = unconfirmedPicker == null;
            if (current) ForgetVmCheck(); // Discard any "in use" notice when the picker exits.
            SetCompanionStatus(unconfirmedPicker != null ? VmExitUnknown : current ? finalStatus : "");
        }
    }
}

// Pins are generated from the separate, same-build VM distribution before
// compiling the browser. No user-selectable executable, adjacent manifest,
// command line, search text, profile, or URL is an input to this launch.
internal sealed class InstalledRouteVM : IDisposable
{
    const string BrowserVersion = "0.4.3-windows-qa49";
    const string Launcher = "0.4.3-windows-vm-qa30";
    const string Exe = "YNXBrowser.VM.exe";
    const string Resource = "YNXBrowser.Windows.RouteVM.Pins.json";
    const int Count = 191;
    const long MaxBytes = 240L << 20;
    readonly List<IDisposable> held = new();
    readonly string directory;
    readonly Dictionary<string, string> pins;
    bool verified;

    InstalledRouteVM(string directory, Dictionary<string, string> pins)
    {
        this.directory = directory;
        this.pins = pins;
    }

    static void Require(bool ok)
    {
        if (!ok) throw new InvalidDataException("VM component mismatch.");
    }

    internal static Dictionary<string, string> ReadPins(Stream stream, string rid)
    {
        Require(stream.Length is > 0 and <= 65536 && stream.Position == 0);
        using var document = JsonDocument.Parse(stream, new JsonDocumentOptions { MaxDepth = 3 });
        var root = document.RootElement;
        Require(root.EnumerateObject().Count() == 3 && root.GetProperty("rid").GetString() == rid &&
                root.GetProperty("launcher").GetString() == Launcher);
        var pins = new Dictionary<string, string>(StringComparer.Ordinal);
        var unique = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in root.GetProperty("files").EnumerateObject())
        {
            string name = entry.Name;
            string hash = entry.Value.GetString() ?? "";
            Require(name.Length is > 0 and <= 190 && (char.IsAsciiLetterOrDigit(name[0]) || name[0] == '_') &&
                    name.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '_') &&
                    !name.EndsWith('.') && !name.Contains("..") && unique.Add(name) &&
                    hash.Length == 64 && hash.All(c => char.IsAsciiHexDigitLower(c)));
            pins.Add(name, hash);
        }
        Require(pins.Count == Count);
        foreach (var required in new[] { Exe, "YNXBrowser.VM.dll", "YNXBrowser.VM.deps.json",
            "YNXBrowser.VM.runtimeconfig.json", "coreclr.dll", "hostfxr.dll", "hostpolicy.dll",
            "supply.json", "README.md", "SUPPLY.md", "LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT" })
            Require(pins.ContainsKey(required));
        return pins;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct FileIdentity
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Modified;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern SafeFileHandle OpenEntry(string name, uint access, FileShare share, IntPtr security,
                                           uint disposition, uint flags, IntPtr template);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileIdentity info);

    SafeFileHandle Hold(string path, bool folder)
    {
        // OPEN_EXISTING, OPEN_REPARSE_POINT. No share-delete on held
        // directories, and no share-write or share-delete on executable data.
        const uint noFollow = 0x00200000, directories = 0x02000000;
        var file = OpenEntry(path, folder ? 0x80u : 0x80000000u, folder ? FileShare.ReadWrite : FileShare.Read,
            IntPtr.Zero, 3, noFollow | (folder ? directories : 0), IntPtr.Zero);
        held.Add(file);
        if (file.IsInvalid || !GetFileInformationByHandle(file, out var info))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        var attributes = (FileAttributes)info.Attributes;
        Require((attributes & (FileAttributes.Offline | FileAttributes.ReparsePoint | FileAttributes.Device)) == 0 &&
                attributes.HasFlag(FileAttributes.Directory) == folder && (folder || info.Links == 1));
        return file;
    }

    void CheckNames()
    {
        int count = 0;
        foreach (var path in Directory.EnumerateFileSystemEntries(directory))
            Require(++count <= Count && pins.ContainsKey(Path.GetFileName(path)));
        Require(count == Count);
    }

    // The status is a point-in-time observation only. Release every file
    // before handing the result to the UI. Start always uses a separate kit.
    internal static (Architecture Host, int Files) Inspect(CancellationToken token)
    {
        using var kit = VerifyCore(token);
        token.ThrowIfCancellationRequested();
        kit.CheckNames();
        return (RuntimeInformation.OSArchitecture, kit.pins.Count);
    }

    internal static InstalledRouteVM Verify() => VerifyCore(CancellationToken.None);

    static InstalledRouteVM VerifyCore(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (MainWindow.VmHostIssue(MainWindow.CompanionPlatform) != null)
            throw new PlatformNotSupportedException();
        string rid = RuntimeInformation.ProcessArchitecture switch
        {
            Architecture.X64 when RuntimeInformation.OSArchitecture == Architecture.X64 => "win-x64",
            Architecture.Arm64 when RuntimeInformation.OSArchitecture == Architecture.Arm64 => "win-arm64",
            _ => throw new PlatformNotSupportedException()
        };
        using var resource = typeof(InstalledRouteVM).Assembly.GetManifestResourceStream(Resource)
                             ?? throw new InvalidDataException();
        var pins = ReadPins(resource, rid);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        Require(local.Length >= 3 && char.IsAsciiLetter(local[0]) && local[1] == ':' && local[2] == '\\' &&
                !local[2..].Contains(':') && new DriveInfo(local[..3]).DriveType == DriveType.Fixed);
        string root = Path.Combine(local, "Programs", "YNXBrowserQA", BrowserVersion + "-" + rid);
        if (!root.Equals(Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory), StringComparison.OrdinalIgnoreCase) ||
            !Path.Combine(root, "YNXBrowser.exe").Equals(Environment.ProcessPath, StringComparison.OrdinalIgnoreCase))
            throw new DirectoryNotFoundException("Expected the installed browser.");
        var kit = new InstalledRouteVM(Path.Combine(root, "RouteVM"), pins);
        try
        {
            var parents = new Stack<DirectoryInfo>();
            for (var parent = new DirectoryInfo(kit.directory); parent != null; parent = parent.Parent)
                parents.Push(parent);
            foreach (var parent in parents)
            {
                if (parent.FullName.Length > local.Length)
                    kit.Hold(parent.FullName, true);
                else
                    Require((parent.Attributes & (FileAttributes.Directory | FileAttributes.Offline | FileAttributes.ReparsePoint))
                            == FileAttributes.Directory);
            }
            kit.CheckNames();
            long total = 0;
            foreach (var file in pins)
            {
                token.ThrowIfCancellationRequested();
                var handle = kit.Hold(Path.Combine(kit.directory, file.Key), false);
                var input = new FileStream(handle, FileAccess.Read);
                kit.held.Add(input);
                total = checked(total + input.Length);
                Require(total <= MaxBytes && Convert.ToHexString(SHA256.HashData(input))
                           .Equals(file.Value, StringComparison.OrdinalIgnoreCase));
            }
            kit.verified = true;
            return kit;
        }
        catch { kit.Dispose(); throw; }
    }

    internal Process? Start(Func<bool> takeForegroundRequest)
    {
        Require(verified);
        verified = false;
        var launch = new ProcessStartInfo(Path.Combine(directory, Exe)) {
            UseShellExecute = false, WorkingDirectory = directory
        };
        launch.ArgumentList.Add("gui");
        var system = Environment.SystemDirectory;
        var windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        launch.Environment.Clear();
        launch.Environment["PATH"] = system;
        launch.Environment["SystemRoot"] = windows;
        launch.Environment["windir"] = windows;
        foreach (var name in new[] { "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE",
                                     "ProgramFiles", "ProgramData", "PUBLIC", "HOMEDRIVE", "HOMEPATH" })
            if (Environment.GetEnvironmentVariable(name) is string value) launch.Environment[name] = value;
        CheckNames();
        // The last synchronous check before creating the fixed, pinned child.
        // Never retry a failed/unknown creation or cancel an existing process.
        if (!takeForegroundRequest()) return null;
        return Process.Start(launch) ?? throw new IOException("No VM launcher process.");
    }

    public void Dispose()
    {
        verified = false;
        for (int i = held.Count - 1; i >= 0; --i) held[i].Dispose();
        held.Clear();
    }
}
