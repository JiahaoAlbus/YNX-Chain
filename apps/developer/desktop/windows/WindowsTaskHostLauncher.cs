using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// Launch the producer-pinned original-task owner from the desktop host, never
// as a descendant of the workbench Job. No arbitrary executable, command line,
// PID, inherited handle, or blanket Job breakaway is accepted here.
[SupportedOSPlatform("windows")]
internal sealed class WindowsTaskHostLauncher : IDisposable
{
    const uint CreateSuspended = 0x00000004, CreateNoWindow = 0x08000000, CreateUnicodeEnvironment = 0x00000400;
    readonly KernelHandle process;
    public uint ProcessId { get; }
    WindowsTaskHostLauncher(KernelHandle process, uint processId) { this.process = process; ProcessId = processId; }
    public void Dispose() => process.Dispose(); // Closing this handle does not kill or re-dispatch the original owner.

    internal static void CheckStartPrerequisites()
    {
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out var parentInJob)) throw new Win32Exception(Marshal.GetLastWin32Error());
        if (parentInJob) throw new IOException("The desktop host is inside a Job; an independent task owner cannot be safely started.");
        using var input = OpenVerifiedInput(out _);
    }
    static FileStream OpenVerifiedInput(out string executable)
    {
        var runtime = Path.Combine(AppContext.BaseDirectory, "Resources", "runtime");
        executable = Path.Combine(runtime, "ynx-cpp-task-host.exe"); var receipt = Path.Combine(runtime, "task-owner.json");
        LocalWorkbenchPayload.RequireCanonical(executable, false); LocalWorkbenchPayload.RequireCanonical(receipt, false);
        using var metadata = new FileStream(receipt, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (metadata.Length > 16384) throw new IOException("Original owner receipt exceeds its limit.");
        using var document = JsonDocument.Parse(metadata); var item = document.RootElement;
        var digest = item.GetProperty("sha256").GetString();
        if (item.GetProperty("schemaVersion").GetInt32() != 1 || item.GetProperty("architecture").GetString() != "win32-x64" || digest == null || digest.Length != 64 || !digest.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f')) throw new IOException("Original owner receipt is invalid.");
        var input = new FileStream(executable, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            if (Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant() != digest) throw new IOException("Original owner executable changed.");
            input.Position = 0; using var reader = new BinaryReader(input, Encoding.UTF8, true);
            if (input.Length < 64 || reader.ReadUInt16() != 0x5a4d) throw new IOException("Original owner is not a Windows executable.");
            input.Position = 0x3c; var pe = reader.ReadInt32();
            if (pe < 64 || pe > input.Length - 6) throw new IOException("Original owner executable header is invalid.");
            input.Position = pe;
            if (reader.ReadUInt32() != 0x00004550 || reader.ReadUInt16() != 0x8664) throw new IOException("Original owner is not Windows x64.");
            return input;
        }
        catch { input.Dispose(); throw; }
    }

    public static WindowsTaskHostLauncher Start(string profile, string workspace, string project, string pipeName, string capability)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (!WindowsTaskPipe.ValidEndpoint(pipeName, capability)) throw new ArgumentException("Invalid original owner capability.");
        var original = WindowsTaskJournal.OpenExisting(profile, workspace, project).ReadChannel(); // Missing or damaged state is never recreated.
        var supplied = Convert.FromHexString(capability); var expected = Convert.FromHexString(original.Capability);
        try { if (original.Name != pipeName || !CryptographicOperations.FixedTimeEquals(supplied, expected)) throw new IOException("Original owner channel changed."); }
        finally { CryptographicOperations.ZeroMemory(supplied); CryptographicOperations.ZeroMemory(expected); }
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out var parentInJob)) throw new Win32Exception(Marshal.GetLastWin32Error());
        if (parentInJob) throw new IOException("The desktop host is inside a Job; an independent task owner cannot be safely started.");

        using var executableLock = OpenVerifiedInput(out var executable);

        var variables = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in new[] { "SystemRoot", "WINDIR", "LOCALAPPDATA", "TEMP", "TMP" })
        {
            var value = Environment.GetEnvironmentVariable(name); if (!string.IsNullOrEmpty(value)) variables[name] = value;
        }
        if (!variables.ContainsKey("SystemRoot")) throw new IOException("Windows system environment is unavailable.");
        variables["YNX_CPP_OWNER_PROFILE"] = profile; variables["YNX_CPP_OWNER_WORKSPACE"] = workspace; variables["YNX_CPP_OWNER_PROJECT"] = project;
        variables["YNX_CPP_OWNER_PIPE"] = pipeName; variables["YNX_CPP_OWNER_CAPABILITY"] = capability;
        var blockText = string.Join("\0", variables.Select(pair => {
            if (pair.Key.Contains('=') || pair.Key.Contains('\0') || pair.Value.Contains('\0')) throw new ArgumentException("Invalid owner environment.");
            return pair.Key + "=" + pair.Value;
        })) + "\0\0";
        if (blockText.Length > 32767) throw new ArgumentException("Original owner environment exceeds its limit.");

        KernelHandle? child = null, thread = null; IntPtr block = IntPtr.Zero; bool created = false, resumed = false, transferred = false;
        try
        {
            block = Marshal.StringToHGlobalUni(blockText); var startup = new StartupInfo { cb = (uint)Marshal.SizeOf<StartupInfo>() };
            var command = new StringBuilder(WindowsJobProcess.QuoteArgument(executable));
            if (!CreateProcessW(executable, command, IntPtr.Zero, IntPtr.Zero, false, CreateSuspended | CreateNoWindow | CreateUnicodeEnvironment, block, profile, ref startup, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            created = true; child = new KernelHandle(info.hProcess); thread = new KernelHandle(info.hThread);
            if (!IsProcessInJob(child.DangerousGetHandle(), IntPtr.Zero, out var childInJob)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (childInJob) throw new IOException("The original task owner was unexpectedly placed in a Job.");
            var previousSuspendCount = ResumeThread(thread);
            if (previousSuspendCount == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (previousSuspendCount == 0) { resumed = true; throw new IOException("Original owner suspension changed; its outcome is unknown."); }
            if (previousSuspendCount != 1) throw new IOException("Original owner remains suspended; startup was not confirmed.");
            resumed = true; var result = new WindowsTaskHostLauncher(child, info.dwProcessId); transferred = true; return result;
        }
        finally
        {
            if (block != IntPtr.Zero) Marshal.FreeHGlobal(block); thread?.Dispose();
            if (!transferred) { if (created && !resumed && child != null && !child.IsInvalid) TerminateProcess(child, 1); child?.Dispose(); }
        }
    }

    sealed class KernelHandle : SafeHandleZeroOrMinusOneIsInvalid
    {
        internal KernelHandle(IntPtr value) : base(true) { SetHandle(value); }
        protected override bool ReleaseHandle() => CloseHandle(handle);
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo { public uint cb; public string? lpReserved, lpDesktop, lpTitle; public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public ushort wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, [MarshalAs(UnmanagedType.Bool)] out bool result);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(KernelHandle thread);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool TerminateProcess(KernelHandle process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CloseHandle(IntPtr handle);
}
