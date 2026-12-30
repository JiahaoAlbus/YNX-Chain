using Microsoft.Win32.SafeHandles;
using System;
using System.Collections.Generic;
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
    const string VmCaption = "YNX Browser VM · Windows QA26";
    const string VmRelease = "81.38.1.1";
    const string VmMediaChoice = VmRelease + " 可用原 .deb 或 .tar，二选一。";
    const string VmDeb = "ynx-browser-vm-qa_81.38.1.1-1_all.deb";
    const string VmTar = "YNX-Browser-Linux-Offline-81.38.1.1.tar";
    const string VmArchiveCaption = "选择 " + VmRelease + " 原始离线包（不要解压）";
    const string VmVerifyCaption = "仅核验 " + VmRelease + " 原始离线包（不要解压）";
    enum VmInteraction { ExitVersion, ImportPicker, VerifyPicker }

    static string FileCaption(VmInteraction path) => path switch
    {
        VmInteraction.ImportPicker => VmArchiveCaption,
        VmInteraction.VerifyPicker => VmVerifyCaption,
        _ => throw new Rejected("UnexpectedVmDialog")
    };
    const uint ClickTaskButton = 0x0400 + 102, ClickTaskRadio = 0x0400 + 110;
    // QA26 keeps the original catalog indices even on the filtered first page.
    const int VmCurrentRadio = 1018, VmContinue = 200, VmVerifyOnly = 203, VmExit = 2;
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

    // Keep terminal identities separate from the browser restart guard.
    // A process object can remain enumerable after its confirmed exit.
    readonly Dictionary<int, long> vmExits = new();

    Process? SingleVmCandidate()
    {
        var candidates = Process.GetProcessesByName(VmProcessName);
        Process? transfer = null;
        try
        {
            var unresolved = candidates.Where(p => !vmExits.TryGetValue(p.Id, out long creation) ||
                !IsObservedExit(p, p.Id, creation, "vmPriorProcessProbe")).ToArray();
            Require(unresolved.Length <= 1, "AmbiguousVmLaunch");
            return transfer = unresolved.SingleOrDefault();
        }
        finally
        {
            foreach (var item in candidates)
                if (!ReferenceEquals(item, transfer)) item.Dispose();
        }
    }

    bool VmIdle()
    {
        using var candidate = SingleVmCandidate();
        return candidate == null;
    }

    void VerifyVmProcess(Process child, long created)
    {
        Root();
        var browser = app!;
        using var only = SingleVmCandidate();
        Require(only?.Id == child.Id && child.Id != browser.Id && Matches(browser, Path.Combine(target, "YNXBrowser.exe")) &&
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
                if (VmWindowClass(window, "#32770") && GetWindowTextLength(window) == VmCaption.Length &&
                    Owns(window, child.Id, VmCaption)) { found = window; count++; }
                return true;
            }, IntPtr.Zero);
        Require(count <= 1, "AmbiguousVmPicker");
        return found;
    }

    static bool VmPickerReady(Process child, IntPtr window, bool selected)
    {
        if (!Owns(window, child.Id, VmCaption)) return false;
        var cls = new StringBuilder(128);
        if (GetClassName(window, cls, cls.Capacity) == 0 || cls.ToString() != "#32770") return false;
        var dialog = A.FromHandle(window);
        if (dialog.Current.ProcessId != child.Id || dialog.Current.NativeWindowHandle != window.ToInt64() ||
            dialog.Current.ControlType != ControlType.Window || Name(dialog) != VmCaption ||
            !dialog.Current.IsEnabled || dialog.Current.IsOffscreen) return false;
        // Inspect only the verified launcher's release page. The later
        // shell file chooser remains entirely out of the UIA text traversal.
        bool Visible(A item) => item.Current.ProcessId == child.Id && !item.Current.IsOffscreen && item.Current.IsEnabled;
        var choices = Descendants(dialog, ControlType.RadioButton).Where(Visible).ToArray();
        if (choices.Length != 1 || Name(choices[0]).Replace(" ", "") != VmRelease + "·需要导入") return false;
        if (!Descendants(dialog, ControlType.Text).Any(item => item.Current.ProcessId == child.Id &&
            !item.Current.IsOffscreen && Name(item).Contains(VmMediaChoice, StringComparison.Ordinal))) return false;
        if (!choices[0].TryGetCurrentPattern(SelectionItemPattern.Pattern, out var state) ||
            state is not SelectionItemPattern radio || radio.Current.IsSelected != selected) return false;
        var buttons = Descendants(dialog, ControlType.Button).Where(Visible)
            .Select(item => Name(item).Replace("&", "").Trim()).ToArray();
        return new[] { "继续", "仅核验原包…", "所有版本…", "退出" }.All(label => buttons.Count(s => s == label) == 1);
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
        Require(VmIdle(), "VmProcessNotRetired");
        RequireEmptyVmProfile();
    }

    static bool VmFocused(Process child, IntPtr window, uint thread)
    {
        var info = new ModeThreadInfo { Size = (uint)Marshal.SizeOf<ModeThreadInfo>() };
        return thread != 0 && GetWindowThreadProcessId(window, out uint pid) == thread && pid == child.Id &&
            GetForegroundWindow() == window && GetGUIThreadInfo(thread, ref info) && info.Active == window &&
            (info.Focus == window || IsChild(window, info.Focus)) &&
            GetWindowThreadProcessId(info.Focus, out uint focusPid) != 0 && focusPid == pid;
    }

    void PostVmPickerAction(Process child, long created, IntPtr window, uint thread,
        VmInteraction path, bool radio, string failure)
    {
        // No open-file, import consent or TCG action can be sent by this probe.
        var (message, id, next) = (path, radio) switch
        {
            (VmInteraction.ExitVersion, false) => (ClickTaskButton, VmExit, false),
            (VmInteraction.ImportPicker or VmInteraction.VerifyPicker, true) => (ClickTaskRadio, VmCurrentRadio, false),
            (VmInteraction.ImportPicker, false) => (ClickTaskButton, VmContinue, true),
            (VmInteraction.VerifyPicker, false) => (ClickTaskButton, VmVerifyOnly, true),
            _ => throw new Rejected("UnexpectedVmAction")
        };
        RequireEmptyVmProfile();
        VerifyVmProcess(child, created);
        Require(VmPicker(child) == window && VmPickerReady(child, window, selected: next) &&
            VmFocused(child, window, thread) && !expired && watch.ElapsedMilliseconds < phaseEnd &&
            WaitForSingleObject(child.SafeHandle, 0) == 258 && Owns(window, child.Id, VmCaption) &&
            PostMessage(window, message, new IntPtr(id), IntPtr.Zero), failure);
    }

    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr window);

    static bool VmWindowClass(IntPtr window, string expected)
    {
        var name = new StringBuilder(64);
        return GetClassName(window, name, name.Capacity) != 0 && name.ToString() == expected;
    }

    // IFileDialog.Show(0) does not use the browser as its HWND owner. Limit
    // discovery to the launcher's original STA. Never inspect shell UIA items,
    // fields, file names, the current directory or pixels of the file chooser.
    static IntPtr ArchiveDialog(Process child, uint thread, VmInteraction path)
    {
        string caption = FileCaption(path);
        if (child.HasExited) throw new Rejected("VmExitedBeforeArchiveCancel");
        IntPtr found = IntPtr.Zero;
        int count = 0;
        EnumThreadWindows(thread, (window, _) =>
        {
            if (IsWindowVisible(window) && GetWindowThreadProcessId(window, out uint pid) == thread &&
                pid == child.Id && VmWindowClass(window, "#32770"))
            {
                found = window;
                count++;
            }
            return true;
        }, IntPtr.Zero);
        Require(count <= 1, "AmbiguousVmArchiveDialog");
        return count == 1 && GetWindowTextLength(found) == caption.Length &&
            Owns(found, child.Id, caption) ? found : IntPtr.Zero;
    }

    static bool VmArchiveReady(Process child, IntPtr window, uint thread)
    {
        if (!VmFocused(child, window, thread) || !IsWindowEnabled(window)) return false;
        var owner = GetWindow(window, 4); // GW_OWNER
        if (owner != IntPtr.Zero && (GetWindowThreadProcessId(owner, out uint ownerPid) == 0 || ownerPid != child.Id))
            return false;
        var cancel = GetDlgItem(window, 2); // IDCANCEL only. Do not inspect the Open control.
        return cancel != IntPtr.Zero && IsChild(window, cancel) && IsWindowVisible(cancel) && IsWindowEnabled(cancel) &&
            GetWindowThreadProcessId(cancel, out uint pid) == thread && pid == child.Id && VmWindowClass(cancel, "Button");
    }

    bool VmCompanionStatus(bool running)
    {
        // Resolve only the installed browser's native status. A collapsed WPF
        // TextBlock may be omitted from the automation tree altogether.
        var status = Control("CompanionStatus");
        if (status == null) return !running;
        if (status.Current.ControlType != ControlType.Text) return false;
        return running ? !status.Current.IsOffscreen && Name(status) == "独立启动器运行中" :
            status.Current.IsOffscreen && Name(status).Length == 0;
    }

    IntPtr OpenVmArchivePicker(Process child, long created, IntPtr picker, uint thread, string original,
        VmInteraction path, out bool runningAtPicker)
    {
        bool verify = path == VmInteraction.VerifyPicker;
        string key = verify ? "vmVerify" : "vmArchive";
        Metric(key + "Phase", "selectRelease");
        PostVmPickerAction(child, created, picker, thread, path, true, "VmRadioNotDelivered");
        Wait(() => VmPicker(child) == picker && VmPickerReady(child, picker, selected: true) &&
            VmFocused(child, picker, thread), "VmReleaseSelectionNotObserved", 3200, 80);
        Metric(key + "SelectedRelease", VmRelease);
        Require(LocalModeState(OrdinaryMode, original, 1, "") && Selected("Engine") == "Bing",
            "VmSelectionChangedOriginalTab");
        // The status is a display assertion, never a substitute for ownership.
        // Report a mismatch after the verified child has been cancelled.
        runningAtPicker = VmCompanionStatus(running: true);
        Metric(key + "StatusRunningAtSelection", runningAtPicker);
        Metric(key + "Phase", verify ? "readOnlyPicker" : "continueToArchive");
        long continued = watch.ElapsedMilliseconds;
        PostVmPickerAction(child, created, picker, thread, path, false,
            verify ? "VmVerifyNotDelivered" : "VmContinueNotDelivered");
        IntPtr dialog = IntPtr.Zero;
        Wait(() =>
        {
            var candidate = ArchiveDialog(child, thread, path);
            if (dialog == IntPtr.Zero) dialog = candidate;
            Require(dialog == candidate, "VmArchiveDialogChanged");
            return dialog != IntPtr.Zero && VmArchiveReady(child, dialog, thread);
        }, "VmArchiveDialogNotVerified", 13000, 100);
        Metric(verify ? "vmVerifyToArchiveMs" : "vmContinueToArchiveMs", watch.ElapsedMilliseconds - continued);
        Require(LocalModeState(OrdinaryMode, original, 1, "") && Selected("Engine") == "Bing",
            "VmArchiveChangedOriginalTab");
        Metric(key + "DialogOwned", true);
        return dialog;
    }

    void VerifyVmSetupCancel() => VerifyVmDialog(VmInteraction.ExitVersion);
    void VerifyVmArchiveCancel() => VerifyVmDialog(VmInteraction.ImportPicker);
    void VerifyVmReadOnlyCancel() => VerifyVmDialog(VmInteraction.VerifyPicker);

    // Launch through the actual choice on an empty ordinary tab. No address
    // may be sent to the separate program, pasted, or submitted as a search.
    void VerifyOnionReturn()
    {
        const string key = "vmOnion";
        Metric(key + "Phase", "prerequisites");
        ConfirmVmSetupIsolation();
        string original = SelectedModeTab();
        string draft = new string('a', 55) + "d.onion";
        Require(original == initialModeTab && Selected("Engine") == "Bing" && NoOnionActions() &&
            NoOnionReturnActions() && VmCompanionStatus(running: false) && BrowserForeground(),
            "OnionInitialTabChanged");
        CheckInstalledVmEntry();
        SetModeDraft(OrdinaryMode, original, 1, draft);
        vmFocusUnresolved = true;
        Require(BrowserForeground() && NoOnionActions() && NoOnionReturnActions() &&
            LocalModeState(OrdinaryMode, original, 1, draft) && watch.ElapsedMilliseconds < phaseEnd && !expired,
            "OnionGoNotOwned");
        Click("Go");
        Wait(() => Control("OnionLauncher") is { } button && GuideControl(button, ControlType.Button,
            "OnionLauncher", "打开 Tor 和 Nym 独立启动器") && NoOnionReturnActions() &&
            Control("OnionNoticeText") is { Current.IsOffscreen: false } note &&
            !Name(note).Contains(draft, StringComparison.Ordinal), "OnionLaunchChoiceMissing", 3000, 55);
        RequireEmptyVmProfile();
        Require(VmIdle() && VmCompanionStatus(running: false) && LocalModeState(OrdinaryMode, original, 1, draft) &&
            Selected("Engine") == "Bing" && ModeWindows().Count == 0 && BrowserForeground() &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "OnionLaunchNotOwned");
        Metric(key + "Phase", "invokeInstalledPrompt");
        long started = watch.ElapsedMilliseconds;
        GetSystemTimeAsFileTime(out long before);
        Click("OnionLauncher");
        ObserveVmDialog(VmInteraction.ExitVersion, key, key, original, draft, started, before);
    }

    bool NoOnionReturnActions() => Control("OnionReturnText") is not { Current.IsOffscreen: false } &&
        Control("OnionResume") is not { Current.IsOffscreen: false } &&
        Control("OnionReturnDismiss") is not { Current.IsOffscreen: false };

    void ResumeOnionEditing(string original, string draft)
    {
        bool Unchanged() => LocalModeState(OrdinaryMode, original, 1, draft) && Selected("Engine") == "Bing" &&
            ModeWindows().Count == 0 && NoOnionActions() && VmCompanionStatus(running: false);
        Wait(() => BrowserForeground() && Unchanged() &&
            Control("OnionReturnText") is { Current.IsOffscreen: false } status &&
            Name(status) == "独立启动器已关闭。地址未传送，当前网络未改变。" &&
            Control("OnionResume") is { } resume &&
            GuideControl(resume, ControlType.Button, "OnionResume", "继续编辑原输入") &&
            Control("OnionReturnDismiss") is { } close &&
            GuideControl(close, ControlType.Button, "OnionReturnDismiss", "关闭返回提示"),
            "OnionReturnNotOffered", 5200, 75);
        Metric("vmOnionStatusClearedAfterExit", true);
        Require(VmIdle() && Unchanged() && !expired && watch.ElapsedMilliseconds < phaseEnd &&
            BrowserForeground(), "OnionResumeNotOwned");
        Click("OnionResume");
        // The collapsing notice can cause a layout pass. Observe the actual
        // editor after that transition, without sending any further input.
        Wait(() => Unchanged() && NoOnionReturnActions() && BrowserForeground() &&
            Field("Address").Current.HasKeyboardFocus, "OnionEditorDidNotResume", 3500, 55);
        Metric("vmOnionDraftAndFocusRestored", true);
        var field = Field("Address");
        var home = Field("HomeSearch");
        Require(!A.Equals(field, home) && BrowserForeground() && ModeFocusState() == "main",
            "OnionClearHostChanged");
        // Read each WPF peer as one cached sample. Resolving its properties
        // one at a time used to report only OnionClearNotOwned. Keep the
        // identity and final live checks on both sides of the snapshots.
        var cache = DraftEditorCache();
        var addressState = DraftEditorState(field, field.GetUpdatedCache(cache), "Address", "网址或搜索内容", draft);
        var homeState = DraftEditorState(home, home.GetUpdatedCache(cache), "HomeSearch", "主页网址或搜索内容", draft);
        Metric("vmOnionAddressState", addressState);
        Metric("vmOnionHomeState", homeState);
        Require(addressState == "verified", "OnionClearAddress_" + addressState);
        Require(homeState == "verified", "OnionClearHome_" + homeState);
        Require(LocalModeState(OrdinaryMode, original, 1, draft), "OnionClearTabChanged");
        Require(Selected("Engine") == "Bing", "OnionClearEngineChanged");
        Require(NoOnionActions() && NoOnionReturnActions(), "OnionClearNoticeVisible");
        Require(VmCompanionStatus(running: false), "OnionClearStatusVisible");
        Require(DraftSurfaceClear("vmOnionClear", "beforeSet", IntPtr.Zero), "OnionClearPopup");
        Require(A.Equals(field, Field("Address")) && A.Equals(home, Field("HomeSearch")),
            "OnionClearEditorReplaced");
        var edit = Pattern<ValuePattern>(field, ValuePattern.Pattern);
        Require(!edit.Current.IsReadOnly && edit.Current.Value == draft, "OnionClearDraftChanged");
        Require(field.Current.HasKeyboardFocus && ModeFocusState() == "main", "OnionClearFocusChanged");
        Require(!expired && watch.ElapsedMilliseconds < phaseEnd, "OnionClearDeadline");
        Require(BrowserForeground(), "OnionClearForegroundChanged");
        edit.SetValue("");
        ConfirmVmSetupIsolation();
        Require(NoOnionReturnActions() && NoOnionActions() && Selected("Engine") == "Bing" &&
            BrowserForeground(), "OnionHomeNotRestored");
        Metric("vmOnionEmptyTabRestored", true);
        vmFocusUnresolved = false;
    }

    void VerifyVmDialog(VmInteraction path)
    {
        bool archive = path != VmInteraction.ExitVersion;
        string key = path switch
        {
            VmInteraction.ExitVersion => "vmPicker",
            VmInteraction.ImportPicker => "vmArchive",
            VmInteraction.VerifyPicker => "vmVerify",
            _ => throw new Rejected("UnexpectedVmDialog")
        };
        string launch = archive ? key : "vmSetup";
        string phase = launch + "Phase";
        Metric(phase, "prerequisites");
        ConfirmVmSetupIsolation();
        string original = SelectedModeTab();
        Require(original == initialModeTab && Selected("Engine") == "Bing", "VmSetupNotOriginalTab");
        CheckInstalledVmEntry();
        if (archive)
            Wait(() => VmCompanionStatus(running: false), "VmPriorStatusNotCleared", 3000, 80);
        Metric(phase, "focusBrowser");
        FocusModeButton(launch + "Focus", OrdinaryMode, original, 1, "", prerequisite: true,
            foregroundOnly: path == VmInteraction.VerifyPicker);
        vmFocusUnresolved = true;
        Require(GetForegroundWindow() == main && IsWindowEnabled(main) && ModeFocusState() == "main",
            "VmBrowserFocusChanged");
        var popup = OpenMode(OrdinaryMode);
        Require(Name(popup.Items[^1]) == "打开 Tor / Nym 独立窗口…" && VmIdle() &&
            (GetForegroundWindow() == main || GetForegroundWindow() == popup.Window) &&
            !expired && watch.ElapsedMilliseconds < phaseEnd, "VmSetupCommandChanged");
        Metric(phase, "invokeInstalledMenu");
        long started = watch.ElapsedMilliseconds;
        GetSystemTimeAsFileTime(out long before);
        // No direct launcher call, synthetic command line or retry.
        InvokeMode(popup, "ModeVmSetup");
        ObserveVmDialog(path, key, launch, original, "", started, before);
    }

    void ObserveVmDialog(VmInteraction path, string key, string launch, string original, string draft,
        long started, long before)
    {
        string phase = launch + "Phase";
        bool archive = path != VmInteraction.ExitVersion;
        bool onion = draft.Length != 0;
        Require(!onion || (!archive && launch == "vmOnion" && key == launch), "UnexpectedOnionDialog");
        Metric(phase, "identifyChild");
        Process? observed = null;
        Wait(() => (observed = SingleVmCandidate()) != null, "VmChildMissing", 7500, 80);
        using var child = observed!;
        var handle = child.SafeHandle;
        Require(GetProcessTimes(handle, out long created, out _, out _, out _) &&
            before > 0 && created >= before, "VmChildNotFresh");
        VerifyVmProcess(child, created);
        Metric(archive || onion ? key + "DirectChildFromInstalledRouteVM" : "vmDirectChildFromInstalledRouteVM", true);

        Metric(phase, "verifyPicker");
        IntPtr window = IntPtr.Zero;
        uint thread = 0;
        Wait(() =>
        {
            var candidate = VmPicker(child);
            if (window == IntPtr.Zero && candidate != IntPtr.Zero)
            {
                window = candidate;
                thread = GetWindowThreadProcessId(window, out _);
            }
            Require(window == candidate, "VmPickerReplaced");
            return window != IntPtr.Zero && VmPickerReady(child, window, selected: false) &&
                VmFocused(child, window, thread);
        }, "VmVersionPickerNotVerified", 18000, 120);
        Metric(launch + "ToPickerMs", watch.ElapsedMilliseconds - started);
        Metric(key + "ReleaseNeedingImport", VmRelease);
        Metric(key + "InitiallyUnselected", true);
        Metric(key + "MediaChoice", true);
        CheckInstalledVmEntry();
        RequireEmptyVmProfile();
        Require(LocalModeState(OrdinaryMode, original, 1, draft) && Selected("Engine") == "Bing",
            "VmSetupChangedOriginalTab");
        if (onion)
        {
            Wait(() => VmCompanionStatus(running: true) && NoOnionActions() && NoOnionReturnActions() &&
                LocalModeState(OrdinaryMode, original, 1, draft) && VmFocused(child, window, thread),
                "OnionPickerStatusMissing", 2700, 65);
            Metric(key + "StatusRunningAtSelection", true);
        }
        bool runningAtPicker = false;
        if (archive) window = OpenVmArchivePicker(child, created, window, thread, original, path, out runningAtPicker);
        Metric(phase, "cancel");
        long cancel = watch.ElapsedMilliseconds;
        if (!archive)
        {
            PostVmPickerAction(child, created, window, thread, path, false, "VmPickerCancelNotDelivered");
        }
        else
        {
            RequireEmptyVmProfile();
            VerifyVmProcess(child, created);
            // Same WM_CLOSE as the independent installed picker test. No
            // selection, file access, keystrokes or synthetic approval.
            Require(ArchiveDialog(child, thread, path) == window && VmArchiveReady(child, window, thread) &&
                !expired && watch.ElapsedMilliseconds < phaseEnd && WaitForSingleObject(handle, 0) == 258 &&
                Owns(window, child.Id, FileCaption(path)) && PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero),
                "VmArchiveCancelNotDelivered");
            Metric(key + "ClosePosted", true);
        }
        Metric(phase, "confirmExit");
        Wait(() => child.WaitForExit(0), "VmPickerExitNotObserved", 10000, 80);
        Require(WaitForSingleObject(handle, 0) == 0 &&
            GetProcessTimes(handle, out long same, out long ended, out _, out _) &&
            same == created && ended >= created && child.ExitCode == 0 &&
            !Owns(window, child.Id, archive ? FileCaption(path) : VmCaption), "VmPickerExitNotConfirmed");
        vmExits[child.Id] = created;
        Metric(key + "CancelToExitMs", watch.ElapsedMilliseconds - cancel);
        Metric(key + "ExitCode", child.ExitCode);
        RequireEmptyVmProfile();
        Metric(key + "NoMediaDirectoryCreated", true);
        Metric(launch + "ForegroundAfter", ForegroundKind(GetForegroundWindow()));
        if (onion)
        {
            Metric(phase, "resumeDraft");
            ResumeOnionEditing(original, draft);
            Metric(phase, "cancelledAndResumed");
            return;
        }
        FocusModeButton(launch + "Return", OrdinaryMode, original, 1, "", prerequisite: true,
            foregroundOnly: path == VmInteraction.VerifyPicker);
        Wait(() => LocalModeState(OrdinaryMode, original, 1, "") && Selected("Engine") == "Bing" &&
            ModeWindows().Count == 0 && GetForegroundWindow() == main && IsWindowEnabled(main),
            "VmPickerDidNotReturnToOriginalTab", 3800, 60);
        if (archive)
        {
            Wait(() => VmCompanionStatus(running: false), "VmArchiveStatusNotCleared", 3000, 80);
            Metric(key + "StatusClearedAfterExit", true);
            // A fresh interaction proves that the original browser still
            // responds. Dismiss the menu without launching another process.
            Metric(phase, "checkBrowser");
            EscapeMode(OpenMode(OrdinaryMode));
            ConfirmVmSetupIsolation();
            Require(Selected("Engine") == "Bing", "VmArchiveChangedEngine");
            Metric(key + "OriginalMenuUsable", true);
            Require(runningAtPicker, "VmArchiveRunningStatusMissing");
        }
        Metric(key + "PreservedTabAddressAndMode", true);
        Metric(phase, "cancelledAndExited");
    }
}
