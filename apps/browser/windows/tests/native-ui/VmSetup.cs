using Microsoft.Win32.SafeHandles;
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const string VmProcessName = "YNXBrowser.VM";
    const string VmExecutable = "RouteVM/YNXBrowser.VM.exe";
    const string VmLibrary = "RouteVM/YNXBrowser.VM.dll";
    const string VmCaption = "YNX Browser VM · Windows QA13";
    const string VmRelease = "81.30.1.1";
    static readonly string[] VmEntryFiles = { VmExecutable, VmLibrary,
        "RouteVM/YNXBrowser.VM.deps.json", "RouteVM/YNXBrowser.VM.runtimeconfig.json" };

    void VerifyVmBundle()
    {
        // VerifyPayload already hashed the full bundle against the exact
        // installer manifest. Neither another installation nor a ZIP is used.
        Require(VmEntryFiles.All(manifest.ContainsKey), "MissingBundledVmLauncher");
        using var image = File.OpenRead(Path.Combine(bundle, VmExecutable));
        using var pe = new PEReader(image);
        var machine = pe.PEHeaders.CoffHeader.Machine;
        Require((rid == "win-arm64" && machine == Machine.Arm64) || (rid == "win-x64" && machine == Machine.Amd64),
            "WrongBundledVmArchitecture");
        var library = File.ReadAllBytes(Path.Combine(bundle, VmLibrary));
        Require(library.AsSpan().IndexOf(Encoding.Unicode.GetBytes(VmCaption)) >= 0, "WrongVmPickerIdentity");
        Metric("bundledVmExeSha256", manifest[VmExecutable]);
        Metric("bundledVmDllSha256", manifest[VmLibrary]);
        Metric("bundledVmRid", rid);
    }

    void CheckInstalledVmEntry()
    {
        Regular(target, true);
        Regular(Path.Combine(target, "RouteVM"), true);
        foreach (var entry in VmEntryFiles)
        {
            var path = Path.Combine(target, entry);
            Regular(path, false);
            Require(Hash(path).Equals(manifest[entry], StringComparison.OrdinalIgnoreCase), "InstalledVmEntryChanged");
        }
    }

    // TaskDialogIndirect has no WPF owner HWND. Verify the direct creator PID
    // via Tool Help, with both process handles pinned across the snapshot.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct VmProcessEntry
    {
        public uint Size, Usage, Pid;
        public UIntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string? Name;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint process);
    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32FirstW(SafeFileHandle snapshot, ref VmProcessEntry entry);
    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32NextW(SafeFileHandle snapshot, ref VmProcessEntry entry);
    [DllImport("kernel32.dll")]
    static extern void GetSystemTimeAsFileTime(out long time);

    static bool DirectVmChild(Process browser, Process child)
    {
        var parentHandle = browser.SafeHandle;
        var childHandle = child.SafeHandle;
        using var snapshot = CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS
        Require(!snapshot.IsInvalid, "VmParentSnapshotUnavailable");
        var entry = new VmProcessEntry { Size = (uint)Marshal.SizeOf<VmProcessEntry>() };
        Require(Process32FirstW(snapshot, ref entry), "VmParentSnapshotUnreadable");
        do
        {
            if (entry.Pid == child.Id)
                return entry.Parent == browser.Id && string.Equals(entry.Name, VmProcessName + ".exe",
                    StringComparison.OrdinalIgnoreCase) && WaitForSingleObject(parentHandle, 0) == 258 &&
                    WaitForSingleObject(childHandle, 0) == 258;
        } while (Process32NextW(snapshot, ref entry));
        return false;
    }

    static Process? SingleVmCandidate()
    {
        var candidates = Process.GetProcessesByName(VmProcessName);
        if (candidates.Length <= 1) return candidates.SingleOrDefault();
        foreach (var item in candidates) item.Dispose();
        throw new Rejected("AmbiguousVmLaunch");
    }

    void VerifyVmProcess(Process child, long created)
    {
        Root();
        var browser = app!;
        Require(child.Id != browser.Id && Matches(browser, Path.Combine(target, "YNXBrowser.exe")) &&
            Matches(child, Path.Combine(target, "RouteVM", VmProcessName + ".exe")) &&
            GetProcessTimes(child.SafeHandle, out long same, out _, out _, out _) && same == created &&
            DirectVmChild(browser, child), "VmChildOwnershipMismatch");
    }

    static IntPtr VmPicker(Process child)
    {
        if (child.HasExited) throw new Rejected("VmExitedBeforeCancel");
        child.Refresh();
        IntPtr found = IntPtr.Zero;
        int count = 0;
        foreach (ProcessThread thread in child.Threads)
            EnumThreadWindows((uint)thread.Id, (window, _) =>
            {
                if (Owns(window, child.Id, VmCaption)) { found = window; count++; }
                return true;
            }, IntPtr.Zero);
        Require(count <= 1, "AmbiguousVmPicker");
        return found;
    }

    static bool VmPickerReady(Process child, IntPtr window)
    {
        if (!Owns(window, child.Id, VmCaption)) return false;
        var cls = new StringBuilder(128);
        if (GetClassName(window, cls, cls.Capacity) == 0 || cls.ToString() != "#32770") return false;
        var dialog = A.FromHandle(window);
        if (dialog.Current.ProcessId != child.Id || dialog.Current.NativeWindowHandle != window.ToInt64() ||
            dialog.Current.ControlType != ControlType.Window || Name(dialog) != VmCaption ||
            !dialog.Current.IsEnabled || dialog.Current.IsOffscreen) return false;
        // Only this first page has the default, not-yet-imported release and
        // the three specific actions. Error dialogs can share the caption.
        bool Visible(A item) => item.Current.ProcessId == child.Id && !item.Current.IsOffscreen && item.Current.IsEnabled;
        var choices = Descendants(dialog, ControlType.RadioButton).Where(Visible).ToArray();
        if (choices.Length != 1 || Name(choices[0]).Replace(" ", "") != VmRelease + "·需要导入") return false;
        var buttons = Descendants(dialog, ControlType.Button).Where(Visible)
            .Select(item => Name(item).Replace("&", "").Trim()).ToArray();
        return new[] { "继续", "所有版本…", "退出" }.All(label => buttons.Count(s => s == label) == 1);
    }

    static void RequireEmptyVmProfile()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        Require(Path.IsPathFullyQualified(local), "VmLocalFolderUnavailable");
        MustBeAbsent(Path.Combine(local, "YNXBrowserVM"));
    }

    void ConfirmVmSetupIsolation()
    {
        ConfirmModeIsolation();
        Require(NoInstances(VmProcessName), "VmProcessNotRetired");
        RequireEmptyVmProfile();
    }

    void VerifyVmSetupCancel()
    {
        Metric("vmSetupPhase", "prerequisites");
        ConfirmVmSetupIsolation();
        string original = SelectedModeTab();
        Require(original == initialModeTab && Selected("Engine") == "Bing", "VmSetupNotOriginalTab");
        CheckInstalledVmEntry();
        var popup = OpenMode(OrdinaryMode);
        Require(Name(popup.Items[^1]) == "打开 Tor / Nym 独立窗口…" && NoInstances(VmProcessName) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "VmSetupCommandChanged");
        Metric("vmSetupPhase", "invokeInstalledMenu");
        long started = watch.ElapsedMilliseconds;
        GetSystemTimeAsFileTime(out long before);
        // No direct launcher call, synthetic command line or retry.
        InvokeMode(popup, "ModeVmSetup");
        Metric("vmSetupPhase", "identifyChild");
        Process? observed = null;
        Wait(() => (observed = SingleVmCandidate()) != null, "VmChildMissing", 7500, 80);
        using var child = observed!;
        var handle = child.SafeHandle;
        Require(GetProcessTimes(handle, out long created, out _, out _, out _) &&
            before > 0 && created >= before, "VmChildNotFresh");
        VerifyVmProcess(child, created);
        Metric("vmDirectChildFromInstalledRouteVM", true);

        Metric("vmSetupPhase", "verifyPicker");
        IntPtr window = IntPtr.Zero;
        Wait(() =>
        {
            var candidate = VmPicker(child);
            if (window == IntPtr.Zero) window = candidate;
            Require(window == candidate, "VmPickerReplaced");
            return window != IntPtr.Zero && VmPickerReady(child, window);
        }, "VmVersionPickerNotVerified", 18000, 120);
        Metric("vmSetupToPickerMs", watch.ElapsedMilliseconds - started);
        Metric("vmPickerReleaseNeedingImport", VmRelease);
        CheckInstalledVmEntry();
        RequireEmptyVmProfile();
        Require(LocalModeState(OrdinaryMode, original, 1, "") && Selected("Engine") == "Bing",
            "VmSetupChangedOriginalTab");
        VerifyVmProcess(child, created);
        Require(VmPicker(child) == window && VmPickerReady(child, window), "VmPickerIdentityChanged");
        Metric("vmSetupPhase", "cancel");
        long cancel = watch.ElapsedMilliseconds;
        // Same operation as vm/tests/installed.py's initial picker exit.
        // Never select a release, enter a file chooser, or send Continue.
        const uint ClickTaskButton = 0x0400 + 102;
        Require(!expired && cancel < phaseEnd && WaitForSingleObject(handle, 0) == 258 &&
            Owns(window, child.Id, VmCaption) && PostMessage(window, ClickTaskButton, new IntPtr(2), IntPtr.Zero),
            "VmPickerCancelNotDelivered");
        Metric("vmSetupPhase", "confirmExit");
        Wait(() => child.WaitForExit(0), "VmPickerExitNotObserved", 10000, 80);
        Require(WaitForSingleObject(handle, 0) == 0 &&
            GetProcessTimes(handle, out long same, out long ended, out _, out _) &&
            same == created && ended >= created && child.ExitCode == 0 &&
            !Owns(window, child.Id, VmCaption), "VmPickerExitNotConfirmed");
        Metric("vmPickerCancelToExitMs", watch.ElapsedMilliseconds - cancel);
        Metric("vmPickerExitCode", child.ExitCode);
        RequireEmptyVmProfile();
        Metric("vmPickerNoMediaDirectoryCreated", true);
        Wait(() => LocalModeState(OrdinaryMode, original, 1, "") && Selected("Engine") == "Bing" &&
            ModeWindows().Count == 0, "VmPickerDidNotReturnToOriginalTab", 3000, 60);
        Metric("vmPickerPreservedTabAddressAndMode", true);
        Metric("vmSetupPhase", "cancelledAndExited");
    }
}
