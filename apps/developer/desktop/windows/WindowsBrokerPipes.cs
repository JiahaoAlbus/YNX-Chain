using System;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// Host-controlled duplex pipes. Only duplicated client handles are inherited;
// names and owner credentials never enter the child command line/environment.
[SupportedOSPlatform("windows")]
internal sealed class WindowsBrokerPipes : IAsyncDisposable
{
    readonly Pair project, task, ui; readonly SafeFileHandle[] standard; readonly CancellationTokenSource shutdown = new();
    Task? projectRun, taskRun;
    WindowsHttpMux? uiTransport;
    WindowsBrokerPipes(Pair project, Pair task, Pair ui, SafeFileHandle[] standard) { this.project = project; this.task = task; this.ui = ui; this.standard = standard; }
    internal SafeFileHandle ProjectChild => project.Child;
    internal SafeFileHandle TaskChild => task.Child;
    internal Stream ProjectHost => project.Host;
    internal Stream TaskHost => task.Host;
    internal Stream UiHost => ui.Host;
    internal SafeFileHandle[] InheritedHandles => new[] { standard[0], standard[1], standard[2], ProjectChild, TaskChild, ui.Child };
    internal bool UiAttached => uiTransport != null;
    internal WindowsHttpMux CreateUiTransport() => uiTransport == null ? uiTransport = new WindowsHttpMux(ui.Host) : throw new InvalidOperationException("Local HTTP transport already exists.");
    internal static async Task<WindowsBrokerPipes> CreateAsync(CancellationToken cancellationToken)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        var project = await Pair.CreateAsync(cancellationToken).ConfigureAwait(false);
        Pair? task = null, ui = null; var standard = new SafeFileHandle[3];
        try
        {
            task = await Pair.CreateAsync(cancellationToken).ConfigureAwait(false);
            ui = await Pair.CreateAsync(cancellationToken).ConfigureAwait(false);
            for (var i = 0; i < standard.Length; i++)
            {
                var security = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Inherit = true };
                standard[i] = CreateFileW("NUL", i == 0 ? 0x80000000u : 0x40000080u, 3, ref security, 3, 0, IntPtr.Zero);
                if (standard[i].IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            return new WindowsBrokerPipes(project, task, ui, standard);
        }
        catch { foreach (var handle in standard) handle?.Dispose(); if (ui != null) await ui.DisposeAsync(); if (task != null) await task.DisposeAsync(); await project.DisposeAsync(); throw; }
    }
    internal void Start(WindowsProjectFileBroker files, WindowsTaskRelay tasks)
    {
        if (projectRun != null || taskRun != null) throw new InvalidOperationException("Broker channels were already started.");
        projectRun = files.RunAsync(project.Host, project.Host, shutdown.Token);
        taskRun = tasks.RunAsync(task.Host, task.Host, shutdown.Token);
    }
    // Call only after CreateProcess has copied the explicitly listed handles.
    internal void CloseChildCopies() { project.Child.Dispose(); task.Child.Dispose(); ui.Child.Dispose(); foreach (var handle in standard) handle.Dispose(); }
    public async ValueTask DisposeAsync()
    {
        shutdown.Cancel(); CloseChildCopies(); if (uiTransport != null) await uiTransport.DisposeAsync(); await project.DisposeAsync(); await task.DisposeAsync(); await ui.DisposeAsync();
        foreach (var running in new[] { projectRun, taskRun }) if (running != null) try { await running.ConfigureAwait(false); } catch (Exception error) when (error is OperationCanceledException or IOException or ObjectDisposedException) { }
        shutdown.Dispose();
    }
    sealed class Pair : IAsyncDisposable
    {
        public NamedPipeServerStream Host { get; }
        public SafeFileHandle Child { get; }
        Pair(NamedPipeServerStream host, SafeFileHandle child) { Host = host; Child = child; }
        public static async Task<Pair> CreateAsync(CancellationToken cancellationToken)
        {
            var name = "ynx-broker-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            var host = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            SafeFileHandle? inherited = null;
            try
            {
                var waiting = host.WaitForConnectionAsync(cancellationToken);
                using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await client.ConnectAsync(cancellationToken).ConfigureAwait(false); await waiting.ConfigureAwait(false);
                if (!DuplicateHandle(GetCurrentProcess(), client.SafePipeHandle, GetCurrentProcess(), out inherited, 0, true, 2)) throw new Win32Exception(Marshal.GetLastWin32Error());
                var result = new Pair(host, inherited); inherited = null; return result;
            }
            catch { inherited?.Dispose(); host.Dispose(); throw; }
        }
        public async ValueTask DisposeAsync() { Child.Dispose(); await Host.DisposeAsync(); }
    }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string name, uint access, uint share, ref SecurityAttributes security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool DuplicateHandle(IntPtr sourceProcess, SafePipeHandle source, IntPtr targetProcess, out SafeFileHandle target, uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint options);
}
