using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

namespace YNXBrowser.VM;

[SupportedOSPlatform("windows10.0.19041")]
internal static class GuestProcess
{
    [StructLayout(LayoutKind.Sequential)]
    struct Startup
    {
        public uint Size;
        public nint Reserved, Desktop, Title;
        public uint X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public ushort Show, ReservedSize;
        public nint ReservedData, Input, Output, Error, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Child
    {
        public nint Process, Thread;
        public uint Id, Tid;
    }

    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(nint handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(nint attr, int count, int flags, ref nuint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(nint attr, uint flags, nuint key, nint buffer, nuint length, nint previous, nint size);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, nint attributes, uint mode, uint flags, nint template);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern bool CreateProcessW(string path, StringBuilder line, nint pa, nint ta, bool inherit, uint flags,
                                      nint environment, string cwd, ref Startup startup, out Child info);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(SafeProcessHandle child, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(SafeProcessHandle child, out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(nint handle);

    static void Check(bool ok)
    {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    // Use an exact handle allowlist. The only input is one anonymous pipe.
    // No guest reply is parsed, no address is bound and no user stdin is
    // passed through. The child keeps the exclusive session handle alive.
    static SafeProcessHandle Start(string app, string[] args, SortedDictionary<string, string> environment,
                                   Session session, FileStream gate, AnonymousPipeServerStream pulse)
    {
        using var output = CreateFileW("NUL", 0x40000000, 3, 0, 3, 0, 0);
        Check(!output.IsInvalid);
        using var errors = File.OpenHandle(Path.Combine(session.Scratch, "qemu.stderr"), FileMode.CreateNew,
                                           FileAccess.Write, FileShare.Read);
        var line = new StringBuilder(Qemu.Line(app, args));
        nint[] handles = [pulse.ClientSafePipeHandle.DangerousGetHandle(), output.DangerousGetHandle(),
                          errors.DangerousGetHandle(), gate.SafeFileHandle.DangerousGetHandle()];
        nuint size = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref size);
        Check(size > 0);
        nint attributes = Marshal.AllocHGlobal(checked((nint)size));
        nint slots = 0, block = 0;
        bool initialized = false;
        try
        {
            foreach (var h in handles) Check(SetHandleInformation(h, 1, 1));
            int length = handles.Length * IntPtr.Size;
            slots = Marshal.AllocHGlobal(length);
            Marshal.Copy(handles, 0, slots, handles.Length);
            Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size));
            initialized = true;
            Check(UpdateProcThreadAttribute(attributes, 0, 0x20002, slots, (nuint)length, 0, 0));
            var startup = new Startup {
                Size = (uint)Marshal.SizeOf<Startup>(), Flags = 0x100, Attributes = attributes,
                Input = handles[0], Output = handles[1], Error = handles[2]
            };
            Guest.Require(startup.Size == 112, "Unknown Windows process startup ABI.");
            var env = string.Join('\0', environment.Select(kv => kv.Key + "=" + kv.Value)) + "\0\0";
            block = Marshal.StringToHGlobalUni(env);
            // CREATE_NO_WINDOW, EXTENDED_STARTUPINFO_PRESENT, CREATE_UNICODE_ENVIRONMENT.
            // SDL owns the only GUI. No attached console can replace stdio.
            session.Begin();
            if (!CreateProcessW(app, line, 0, 0, true, 0x08080400, block, session.Scratch,
                                ref startup, out var child))
            {
                int error = Marshal.GetLastWin32Error();
                session.NotStarted(error);
                throw new Win32Exception(error);
            }
            CloseHandle(child.Thread);
            return new SafeProcessHandle(child.Process, true);
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(slots);
            Marshal.FreeHGlobal(block);
            GC.KeepAlive(gate);
            GC.KeepAlive(pulse);
        }
    }

    internal static uint Run(string app, string[] args, SortedDictionary<string, string> environment,
                             Session session, FileStream gate, WindowsPath path)
    {
        int cancel = 0;
        void Offline(object? _, ConsoleCancelEventArgs e)
        {
            e.Cancel = true;
            Interlocked.Exchange(ref cancel, 1);
        }
        Console.CancelKeyPress += Offline;
        try
        {
            using var channel = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable, 4096);
            using var child = Start(app, args, environment, session, gate, channel);
            try { return Observe(child, channel, path, () => Volatile.Read(ref cancel) != 0); }
            catch
            {
                // No new pulses while waiting. Never unlock live profiles
                // merely because a host-side observer or console failed.
                _ = WaitForSingleObject(child, uint.MaxValue);
                throw;
            }
        }
        finally { Console.CancelKeyPress -= Offline; }
    }

    static uint Observe(SafeProcessHandle child, AnonymousPipeServerStream channel,
                        WindowsPath path, Func<bool> cancelled)
    {
        channel.DisposeLocalCopyOfClientHandle();
        var pulse = new HostPulse();
        Task drain = Task.CompletedTask;
        long next = 0, lastRevision = -1;
        bool suspended = false;
        while (true)
        {
            uint wait = WaitForSingleObject(child, 50);
            if (wait == 0) break;
            Check(wait == 258);
            if (suspended) continue;
            bool stop = cancelled();
            if (!stop && Environment.TickCount64 < next && WindowsPath.Revision == lastRevision) continue;
            try
            {
                var sample = path.Read();
                if (stop) sample = sample with { Online = false };
                lastRevision = sample.Revision;
                next = Environment.TickCount64 + HostPulse.Interval;
                var frame = pulse.Next(sample, !drain.IsCompleted);
                if (frame != null)
                {
                    drain.GetAwaiter().GetResult();
                    channel.Write(frame);
                    // QEMU's reader blocks on a synchronous ReadFile.
                    // Never peek through a duplicate of its handle. A
                    // stopped reader must not accumulate stale pulses.
                    drain = Task.Run(channel.WaitForPipeDrain);
                }
                suspended = stop;
            }
            catch (Exception e) when (e is IOException or Win32Exception or InvalidOperationException
                                          or InvalidDataException or NotSupportedException)
            {
                suspended = true;
            }
            if (suspended)
                Console.Error.WriteLine("HostPulse 已停止。请在虚拟机中按 Ctrl+Alt+0，选择关闭虚拟机。");
        }
        Check(GetExitCodeProcess(child, out var code));
        // A guest may have closed stdin before the final frame drained.
        // Never terminate it or replace its profile on a pipe failure.
        return code;
    }
}
