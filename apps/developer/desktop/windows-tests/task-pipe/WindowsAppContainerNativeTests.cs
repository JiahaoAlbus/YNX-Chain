using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.Versioning;
using System.Text;
using YNXDeveloper;

// Windows-only: create a suspended test child, inspect its actual token, and
// terminate it without running user code. This cannot be substituted by a
// cross-platform or source-text test.
internal static class WindowsAppContainerNativeTests
{
    internal static async Task IsolatedWorkerAsync(string node)
    {
        if (!OperatingSystem.IsWindows()) return;
        var id = Guid.NewGuid(); var request = Guid.NewGuid(); var sandboxId = WindowsTaskSandboxIdentity.For(id.ToString("D"), request.ToString("D")); var name = "YNX.Developer.Project." + Guid.Parse(sandboxId).ToString("N");
        var identity = new WindowsAppContainer(sandboxId); var createdProfile = identity.CreatedProfile; identity.Dispose();
        try
        {
            var options = new System.Diagnostics.ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Environment.SystemDirectory };
            options.Environment.Clear(); foreach (var key in new[] { "SystemRoot", "WINDIR", "TEMP", "TMP" }) { var value = Environment.GetEnvironmentVariable(key); if (!string.IsNullOrEmpty(value)) options.Environment[key] = value; }
            options.ArgumentList.Add("-e"); options.ArgumentList.Add("const cp=require('node:child_process');const t=cp.spawn(process.execPath,['-e','setTimeout(()=>process.exit(0),10000)'],{stdio:'ignore'});t.on('spawn',()=>console.log(t.pid));process.stdin.once('data',()=>{t.kill();process.exit(0)});setTimeout(()=>{t.kill();process.exit(2)},15000).unref();");
            using var worker = WindowsIsolatedTaskWorker.Start(id.ToString("D"), request.ToString("D"), options);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var line = await worker.StandardOutput.ReadLineAsync(deadline.Token);
            if (!int.TryParse(line, out var target) || target <= 1) throw new IOException("Isolated worker did not report its original target.");
            worker.VerifyTarget(target);
            await worker.StandardInput.WriteLineAsync("stop"); await worker.StandardInput.FlushAsync(); await worker.WaitForExitAsync().WaitAsync(deadline.Token);
            Console.WriteLine("Windows isolated worker and its original child share the task AppContainer.");
        }
        finally { if (createdProfile) DeleteAppContainerProfile(name); }
    }
    internal static async Task BrokerHandlesAsync(string node)
    {
        if (!OperatingSystem.IsWindows()) return;
        var id = Guid.NewGuid(); var name = "YNX.Developer.Project." + id.ToString("N");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        await using var pipes = await WindowsBrokerPipes.CreateAsync(deadline.Token);
        var container = new WindowsAppContainer(id.ToString("D")); var createdProfile = container.CreatedProfile; GCHandle pin = default;
        try
        {
            var handles = pipes.InheritedHandles; container.BindBrokerHandles(handles);
            var table = WindowsInheritedDescriptors.Build(handles.Select(handle => handle.DangerousGetHandle()).ToArray(), IntPtr.Size); pin = GCHandle.Alloc(table, GCHandleType.Pinned);
            var startup = new StartupInfoEx { Startup = new StartupInfo { cb = (uint)Marshal.SizeOf<StartupInfoEx>(), Flags = 0x100,
                Reserved2Size = checked((ushort)table.Length), Reserved2 = pin.AddrOfPinnedObject(), StdInput = handles[0].DangerousGetHandle(), StdOutput = handles[1].DangerousGetHandle(), StdError = handles[2].DangerousGetHandle() }, Attributes = container.Attributes };
            var script = "const n=require('node:net'),fs=require('node:fs');for(const fd of [9,10,11]){const s=fs.fstatSync(fd);if(!s.isFIFO()&&!s.isSocket())process.exit(4)}let k=0;for(const [fd,c] of [[9,'P'],[10,'T'],[11,'U']]){const s=new n.Socket({fd,readable:true,writable:true});s.on('data',x=>{if(x.toString()!==c.toLowerCase())process.exit(5);if(++k===3)process.exit(0)});s.write(c)}";
            var command = new StringBuilder(string.Join(" ", new[] { node, "-e", script }.Select(WindowsJobProcess.QuoteArgument)));
            if (!CreateProcessW(node, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, IntPtr.Zero, Environment.SystemDirectory, ref startup, out var process)) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                container.VerifySuspendedProcess(process.Process); pipes.CloseChildCopies();
                var previousSuspendCount = ResumeThread(process.Thread); if (previousSuspendCount == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error()); if (previousSuspendCount != 1) throw new IOException("Test child suspension changed.");
                var first = new byte[1]; var second = new byte[1]; var third = new byte[1];
                await pipes.ProjectHost.ReadExactlyAsync(first, deadline.Token); await pipes.TaskHost.ReadExactlyAsync(second, deadline.Token); await pipes.UiHost.ReadExactlyAsync(third, deadline.Token);
                if (first[0] != (byte)'P' || second[0] != (byte)'T' || third[0] != (byte)'U') throw new IOException("Inherited broker descriptors were crossed.");
                await pipes.ProjectHost.WriteAsync(new byte[] { (byte)'p' }, deadline.Token); await pipes.TaskHost.WriteAsync(new byte[] { (byte)'t' }, deadline.Token); await pipes.UiHost.WriteAsync(new byte[] { (byte)'u' }, deadline.Token);
                if (WaitForSingleObject(process.Process, 10000) != 0 || !GetExitCodeProcess(process.Process, out var code) || code != 0) throw new IOException("AppContainer broker child failed.");
                Console.WriteLine("Windows AppContainer inherited the scoped project and task channels.");
            }
            finally { TerminateProcess(process.Process, 1); CloseHandle(process.Thread); CloseHandle(process.Process); }
        }
        finally { if (pin.IsAllocated) pin.Free(); container.Dispose(); if (createdProfile) DeleteAppContainerProfile(name); }
    }
    internal static async Task SandboxAccessAsync(string node)
    {
        if (!OperatingSystem.IsWindows()) return;
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("Test user unavailable.");
        WindowsLocalProject.CreatePrivateDirectory(WindowsTaskPathPolicy.LocalProjectsRoot, user, true);
        var profile = Path.Combine(WindowsTaskPathPolicy.LocalProjectsRoot, "sandbox-access-test-" + Guid.NewGuid().ToString("N"));
        WindowsLocalProject.CreatePrivateDirectory(profile, user, false);
        var id = Guid.NewGuid(); var container = new WindowsAppContainer(id.ToString("D")); var createdProfile = container.CreatedProfile; GCHandle pin = default;
        try
        {
            var resources = WindowsSandboxResources.Open(profile, id.ToString("D"), container);
            File.WriteAllText(Path.Combine(resources.Runtime, "read.txt"), "runtime");
            File.WriteAllText(Path.Combine(profile, "private.txt"), "private");
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            await using var pipes = await WindowsBrokerPipes.CreateAsync(deadline.Token);
            var handles = pipes.InheritedHandles; container.BindBrokerHandles(handles);
            var table = WindowsInheritedDescriptors.Build(handles.Select(handle => handle.DangerousGetHandle()).ToArray(), IntPtr.Size); pin = GCHandle.Alloc(table, GCHandleType.Pinned);
            var startup = new StartupInfoEx { Startup = new StartupInfo { cb = (uint)Marshal.SizeOf<StartupInfoEx>(), Flags = 0x100,
                Reserved2Size = checked((ushort)table.Length), Reserved2 = pin.AddrOfPinnedObject(), StdInput = handles[0].DangerousGetHandle(), StdOutput = handles[1].DangerousGetHandle(), StdError = handles[2].DangerousGetHandle() }, Attributes = container.Attributes };
            var paths = Convert.ToBase64String(Encoding.UTF8.GetBytes(System.Text.Json.JsonSerializer.Serialize(new[] { resources.Runtime, resources.State, profile })));
            var script = "const fs=require('node:fs'),p=require('node:path');const [r,s,h]=JSON.parse(Buffer.from(process.argv[1],'base64').toString());let ok=fs.readFileSync(p.join(r,'read.txt'),'utf8')==='runtime';fs.writeFileSync(p.join(s,'write.txt'),'state');ok&&=fs.readFileSync(p.join(s,'write.txt'),'utf8')==='state';for(const f of [()=>fs.writeFileSync(p.join(r,'denied.txt'),'x'),()=>fs.readFileSync(p.join(h,'private.txt'))]){try{f();ok=false}catch(e){if(!['EACCES','EPERM'].includes(e.code))throw e}}fs.writeSync(9,ok?'Y':'N');process.exit(ok?0:1)";
            var command = new StringBuilder(string.Join(" ", new[] { node, "-e", script, paths }.Select(WindowsJobProcess.QuoteArgument)));
            if (!CreateProcessW(node, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, IntPtr.Zero, Environment.SystemDirectory, ref startup, out var process)) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                container.VerifySuspendedProcess(process.Process); pipes.CloseChildCopies();
                if (ResumeThread(process.Thread) != 1) throw new IOException("Sandbox test child suspension changed.");
                var reply = new byte[1]; await pipes.ProjectHost.ReadExactlyAsync(reply, deadline.Token);
                if (reply[0] != (byte)'Y' || WaitForSingleObject(process.Process, 10000) != 0 || !GetExitCodeProcess(process.Process, out var code) || code != 0) throw new IOException("AppContainer sandbox access test failed.");
                Console.WriteLine("Windows AppContainer can read its runtime and write only its sandbox state.");
            }
            finally { TerminateProcess(process.Process, 1); CloseHandle(process.Thread); CloseHandle(process.Process); }
        }
        finally
        {
            if (pin.IsAllocated) pin.Free(); container.Dispose();
            Directory.Delete(profile, true);
            if (createdProfile) DeleteAppContainerProfile("YNX.Developer.Project." + id.ToString("N"));
        }
    }
    internal static void Run()
    {
        if (!OperatingSystem.IsWindows()) return;
        SandboxResources();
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
    [SupportedOSPlatform("windows")]
    static void SandboxResources()
    {
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("Test user unavailable.");
        WindowsLocalProject.CreatePrivateDirectory(WindowsTaskPathPolicy.LocalProjectsRoot, user, true);
        var profile = Path.Combine(WindowsTaskPathPolicy.LocalProjectsRoot, "sandbox-test-" + Guid.NewGuid().ToString("N"));
        WindowsLocalProject.CreatePrivateDirectory(profile, user, false);
        var id = Guid.NewGuid().ToString("D"); var otherId = Guid.NewGuid().ToString("D");
        using var container = new WindowsAppContainer(id); using var other = new WindowsAppContainer(otherId);
        try
        {
            var resources = WindowsSandboxResources.Open(profile, id, container);
            var reopened = WindowsSandboxResources.Open(profile, id, container);
            if (resources != reopened) throw new IOException("Original sandbox paths changed.");
            try { WindowsSandboxResources.Open(profile, otherId, other); throw new Exception("Another package accepted the original sandbox."); } catch (IOException) { }
            var acl = new DirectoryInfo(resources.State).GetAccessControl();
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.WorldSid, null), FileSystemRights.Read, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            new DirectoryInfo(resources.State).SetAccessControl(acl);
            try { WindowsSandboxResources.Open(profile, id, container); throw new Exception("Changed sandbox ACL was accepted."); } catch (IOException) { }
            Console.WriteLine("Windows sandbox retains package-specific ACLs and rejects a changed binding.");
        }
        finally
        {
            Directory.Delete(profile, true);
            if (container.CreatedProfile) DeleteAppContainerProfile("YNX.Developer.Project." + Guid.Parse(id).ToString("N"));
            if (other.CreatedProfile) DeleteAppContainerProfile("YNX.Developer.Project." + Guid.Parse(otherId).ToString("N"));
        }
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo { public uint cb; public string? Reserved, Desktop, Title; public uint X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags; public ushort ShowWindow, Reserved2Size; public IntPtr Reserved2, StdInput, StdOutput, StdError; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateProcessW(string executable, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles, uint flags, IntPtr environment, string workingDirectory, ref StartupInfoEx startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern int DeleteAppContainerProfile(string name);
}
