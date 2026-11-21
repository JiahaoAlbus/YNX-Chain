using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using YNXDeveloper;

// Windows-only: create a suspended test child, inspect its actual token, and
// terminate it without running user code. This cannot be substituted by a
// cross-platform or source-text test.
internal static class WindowsAppContainerNativeTests
{
    internal static void Run()
    {
        if (!OperatingSystem.IsWindows()) return;
        var id = Guid.NewGuid(); var name = "YNX.Developer.Project." + id.ToString("N");
        var container = new WindowsAppContainer(id.ToString("D")); var createdProfile = container.CreatedProfile;
        try
        {
            var startup = new StartupInfoEx { Startup = new StartupInfo { cb = (uint)Marshal.SizeOf<StartupInfoEx>() }, Attributes = container.Attributes };
            var executable = Path.Combine(Environment.SystemDirectory, "cmd.exe"); var command = new StringBuilder("\"" + executable + "\" /c exit 0");
            if (!CreateProcessW(executable, command, IntPtr.Zero, IntPtr.Zero, false, 0x08080404, IntPtr.Zero, Environment.SystemDirectory, ref startup, out var process)) throw new Win32Exception(Marshal.GetLastWin32Error());
            try { container.VerifySuspendedProcess(process.Process); }
            finally
            {
                try
                {
                    if (!TerminateProcess(process.Process, 1)) throw new Win32Exception(Marshal.GetLastWin32Error());
                    if (WaitForSingleObject(process.Process, 5000) != 0) throw new IOException("Suspended test process did not terminate.");
                }
                finally { CloseHandle(process.Thread); CloseHandle(process.Process); }
            }
            Console.WriteLine("Windows suspended process has the original project AppContainer token.");
        }
        finally { container.Dispose(); if (createdProfile) DeleteAppContainerProfile(name); }
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo { public uint cb; public string? Reserved, Desktop, Title; public uint X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags; public ushort ShowWindow, Reserved2Size; public IntPtr Reserved2, StdInput, StdOutput, StdError; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateProcessW(string executable, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles, uint flags, IntPtr environment, string workingDirectory, ref StartupInfoEx startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern int DeleteAppContainerProfile(string name);
}
