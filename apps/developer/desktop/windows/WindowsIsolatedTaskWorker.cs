using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// A separately supervised worker outside the workbench Job. It receives only
// three standard pipes and is resumed only after its AppContainer token is
// checked. The original owner retains its process handle and journal.
[SupportedOSPlatform("windows")]
internal sealed class WindowsIsolatedTaskWorker : IWindowsTaskWorker
{
    readonly WindowsAppContainer container; readonly SafeFileHandle process;
    readonly AnonymousPipeServerStream input, output, error; readonly Task exited;
    public StreamWriter StandardInput { get; }
    public StreamReader StandardOutput { get; }
    public StreamReader StandardError { get; }
    WindowsIsolatedTaskWorker(WindowsAppContainer container, SafeFileHandle process, AnonymousPipeServerStream input, AnonymousPipeServerStream output, AnonymousPipeServerStream error)
    {
        this.container = container; this.process = process; this.input = input; this.output = output; this.error = error;
        StandardInput = new StreamWriter(input, new UTF8Encoding(false), 4096, false); StandardOutput = new StreamReader(output, Encoding.UTF8, false, 4096, true); StandardError = new StreamReader(error, Encoding.UTF8, false, 4096, true);
        exited = Task.Run(() => { if (WaitForSingleObject(process, 0xffffffff) != 0) throw new Win32Exception(Marshal.GetLastWin32Error()); });
    }
    internal static IWindowsTaskWorker Start(string projectId, string requestId, ProcessStartInfo options)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (options.UseShellExecute || !options.RedirectStandardInput || !options.RedirectStandardOutput || !options.RedirectStandardError || !Path.IsPathFullyQualified(options.FileName) || !Path.IsPathFullyQualified(options.WorkingDirectory)) throw new IOException("Original isolated worker input is invalid.");
        WindowsTaskPathPolicy.RequireCanonical(options.FileName, false); WindowsTaskPathPolicy.RequireCanonical(options.WorkingDirectory, true);
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out var parentJob)) throw new Win32Exception(Marshal.GetLastWin32Error());
        if (parentJob) throw new IOException("The original task owner is inside a Job.");
        WindowsAppContainer? container = null; AnonymousPipeServerStream? input = null, output = null, error = null; SafeFileHandle? process = null, thread = null; IntPtr block = IntPtr.Zero; bool transferred = false;
        try
        {
            container = new WindowsAppContainer(WindowsTaskSandboxIdentity.For(projectId, requestId));
            input = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable);
            output = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
            error = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
            using var childInput = Borrow(input); using var childOutput = Borrow(output); using var childError = Borrow(error);
            var handles = new[] { childInput, childOutput, childError }; container.BindWorkerHandles(handles);
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var environment = string.Join("\0", options.Environment.OrderBy(pair => pair.Key, StringComparer.OrdinalIgnoreCase).Select(pair => {
                if (pair.Key.Length == 0 || pair.Key.Contains('=') || pair.Key.Contains('\0') || pair.Value == null || pair.Value.Contains('\0') || !names.Add(pair.Key)) throw new ArgumentException("Invalid isolated worker environment.");
                return pair.Key + "=" + pair.Value;
            })) + "\0\0";
            if (environment.Length > 32767) throw new ArgumentException("Isolated worker environment exceeds its limit.");
            block = Marshal.StringToHGlobalUni(environment);
            var command = new StringBuilder(string.Join(" ", new[] { options.FileName }.Concat(options.ArgumentList).Select(Quote)));
            if (command.Length >= 32767) throw new ArgumentException("Isolated worker command exceeds its limit.");
            var startup = new StartupInfoEx { Startup = new StartupInfo { cb = (uint)Marshal.SizeOf<StartupInfoEx>(), Flags = 0x100,
                StdInput = childInput.DangerousGetHandle(), StdOutput = childOutput.DangerousGetHandle(), StdError = childError.DangerousGetHandle() }, Attributes = container.Attributes };
            if (!CreateProcessW(options.FileName, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, block, options.WorkingDirectory, ref startup, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            process = new SafeFileHandle(info.Process, true); thread = new SafeFileHandle(info.Thread, true);
            container.VerifySuspendedProcess(process.DangerousGetHandle());
            if (!IsProcessInJob(process.DangerousGetHandle(), IntPtr.Zero, out var childJob)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (childJob) throw new IOException("Original isolated worker was unexpectedly placed in a Job.");
            input.DisposeLocalCopyOfClientHandle(); output.DisposeLocalCopyOfClientHandle(); error.DisposeLocalCopyOfClientHandle();
            var previousSuspendCount = ResumeThread(thread);
            if (previousSuspendCount == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (previousSuspendCount != 1) throw new IOException("Original isolated worker suspension changed.");
            var worker = new WindowsIsolatedTaskWorker(container, process, input, output, error); transferred = true; return worker;
        }
        finally
        {
            if (block != IntPtr.Zero) Marshal.FreeHGlobal(block); thread?.Dispose();
            if (!transferred) { if (process != null && !process.IsInvalid) TerminateProcess(process, 1); process?.Dispose(); input?.Dispose(); output?.Dispose(); error?.Dispose(); container?.Dispose(); }
        }
    }
    static SafeFileHandle Borrow(AnonymousPipeServerStream pipe) => new(new IntPtr(long.Parse(pipe.GetClientHandleAsString(), System.Globalization.CultureInfo.InvariantCulture)), false);
    static string Quote(string value)
    {
        if (value.Contains('\0')) throw new ArgumentException("Invalid isolated worker argument.");
        var result = new StringBuilder("\""); var slashes = 0;
        foreach (var character in value) { if (character == '\\') { slashes++; continue; } if (character == '"') { result.Append('\\', slashes * 2 + 1).Append('"'); slashes = 0; continue; } result.Append('\\', slashes).Append(character); slashes = 0; }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    public void VerifyTarget(int pid)
    {
        if (pid <= 1) throw new IOException("Original task target is invalid.");
        using var target = OpenProcess(0x1000, false, (uint)pid);
        if (target.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        container.VerifySuspendedProcess(target.DangerousGetHandle());
    }
    public Task WaitForExitAsync() => exited;
    public void Dispose() { StandardInput.Dispose(); StandardOutput.Dispose(); StandardError.Dispose(); input.Dispose(); output.Dispose(); error.Dispose(); process.Dispose(); container.Dispose(); }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo { public uint cb; public string? Reserved, Desktop, Title; public uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags; public ushort Show, ReservedSize; public IntPtr Reserved2, StdInput, StdOutput, StdError; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, [MarshalAs(UnmanagedType.Bool)] out bool result);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateProcessW(string executable, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(SafeFileHandle thread);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool TerminateProcess(SafeFileHandle process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(SafeFileHandle process, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern SafeFileHandle OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint pid);
}
