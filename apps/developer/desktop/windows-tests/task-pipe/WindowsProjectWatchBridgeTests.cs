using System.Diagnostics;
using YNXDeveloper;

internal static class WindowsProjectWatchBridgeTests
{
    sealed class Lease : IDisposable { internal bool Released; public void Dispose() { Released = true; } }
    internal static async Task RunAncestorRenameAsync(string node, string channel)
    {
        var root = Directory.CreateTempSubdirectory("ynx-watch-ancestor-"); var lease = new Lease();
        Directory.CreateDirectory(Path.Combine(root.FullName, "src", "nested"));
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), watchFactory: () => {
                var journal = new WindowsProjectChangeJournal(root.FullName, lease, path => { if (string.IsNullOrEmpty(path) || path.Split('/').Any(part => part is "" or "." or "..")) throw new IOException("Outside fixture."); }); started.TrySetResult(); return journal;
            });
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{FileSystemProviderServer}=require(process.argv[2]),{projectProvider}=require(process.argv[3]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const disk={capabilities:2,toFilePath:u=>decodeURIComponent(u.toString().slice(8)).replaceAll('/',String.fromCharCode(92)),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};let refresh,stopped,ancestor=false;const poll=c.watchPoll.bind(c);c.watchPoll=async()=>{const batch=await poll();if(batch.overflow)throw Error('unexpected monitor overflow');ancestor||=batch.changes.some(x=>x.path==='src'&&x.type===2);return batch};const event=new Promise(r=>refresh=r),closed=new Promise(r=>stopped=r),stop=c.watchStop.bind(c);c.watchStop=async()=>{await stop();stopped()};const server=new FileSystemProviderServer();server.provider=projectProvider(disk,c,'C:'+String.fromCharCode(92)+'project',undefined,{intervalMs:10});server.setClient({notifyDidChangeFile(){},notifyFileWatchError:()=>{if(ancestor)refresh()}});server.init();(async()=>{await server.watch(1,'file:///C:/project/src/nested',{recursive:true,excludes:[]});await Promise.race([event,new Promise((_,r)=>setTimeout(()=>r(Error('ancestor refresh not received')),5000))]);await server.unwatch(1);await closed;server.dispose();c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1})");
        options.ArgumentList.Add(channel); var folder = Path.GetDirectoryName(channel)!;
        options.ArgumentList.Add(Path.GetFullPath(Path.Combine(folder, "..", "..", "theia", "node_modules", "@theia", "filesystem", "lib", "common", "remote-file-system-provider.js")));
        options.ArgumentList.Add(Path.Combine(folder, "windows-project-file-provider.cjs"));
        using var child = Process.Start(options) ?? throw new IOException("Project ancestor watch bridge did not start."); using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try {
            var running = broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await started.Task.WaitAsync(deadline.Token); Directory.Move(Path.Combine(root.FullName, "src"), Path.Combine(root.FullName, "moved"));
            await running; await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || !lease.Released) throw new IOException("Original ancestor watch bridge failed: " + error);
            Console.WriteLine("Native ancestor rename requested a refresh through the original Theia watcher.");
        } finally { if (!child.HasExited) child.Kill(); root.Delete(true); }
    }
    internal static async Task RunAsync(string node, string channel)
    {
        var root = Directory.CreateTempSubdirectory("ynx-watch-bridge-"); var lease = new Lease();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), watchFactory: () => {
                var journal = new WindowsProjectChangeJournal(root.FullName, lease, path => { if (path != "fixture.txt") throw new IOException("Outside fixture."); }); started.TrySetResult(); return journal;
            });
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{FileSystemProviderServer}=require(process.argv[2]),{projectProvider}=require(process.argv[3]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const disk={capabilities:2,toFilePath:u=>decodeURIComponent(u.toString().slice(8)).replaceAll('/',String.fromCharCode(92)),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};let changed,stopped;const event=new Promise(r=>changed=r),closed=new Promise(r=>stopped=r),stop=c.watchStop.bind(c);c.watchStop=async()=>{await stop();stopped()};const server=new FileSystemProviderServer();server.provider=projectProvider(disk,c,'C:'+String.fromCharCode(92)+'project',undefined,{intervalMs:10});server.setClient({notifyDidChangeFile:e=>{if(e.changes.some(v=>v.resource.endsWith('/fixture.txt')&&(v.type===0||v.type===1)))changed()},notifyFileWatchError:()=>{throw Error('monitor failed')}});server.init();(async()=>{await server.watch(1,'file:///C:/project',{recursive:true,excludes:[]});await Promise.race([event,new Promise((_,r)=>setTimeout(()=>r(Error('original change not received')),5000))]);await server.unwatch(1);await closed;server.dispose();c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1})");
        options.ArgumentList.Add(channel);
        var folder = Path.GetDirectoryName(channel)!;
        options.ArgumentList.Add(Path.GetFullPath(Path.Combine(folder, "..", "..", "theia", "node_modules", "@theia", "filesystem", "lib", "common", "remote-file-system-provider.js")));
        options.ArgumentList.Add(Path.Combine(folder, "windows-project-file-provider.cjs"));
        using var child = Process.Start(options) ?? throw new IOException("Project watch bridge did not start."); using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try {
            var running = broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await started.Task.WaitAsync(deadline.Token); await File.WriteAllTextAsync(Path.Combine(root.FullName, "fixture.txt"), "original", deadline.Token);
            await running; await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || !lease.Released) throw new IOException("Original project watch bridge failed: " + error);
            Console.WriteLine("Native project monitor delivered a real filesystem event through Node and the actual Theia server.");
        } finally { if (!child.HasExited) child.Kill(); root.Delete(true); }
    }
    internal static async Task RunFailureRecoveryAsync(string node, string channel)
    {
        var root = Directory.CreateTempSubdirectory("ynx-watch-recovery-"); var firstLease = new Lease(); var secondLease = new Lease(); var starts = 0;
        var first = new TaskCompletionSource<WindowsProjectChangeJournal>(TaskCreationOptions.RunContinuationsAsynchronously);
        var second = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), watchFactory: () => {
                var number = Interlocked.Increment(ref starts);
                if (number > 2 || number == 2 && !firstLease.Released) throw new IOException("Original failed monitor was not stopped before replacement.");
                var journal = new WindowsProjectChangeJournal(root.FullName, number == 1 ? firstLease : secondLease, path => { if (path != "fixture.txt") throw new IOException("Outside fixture."); });
                if (number == 1) first.TrySetResult(journal); else second.TrySetResult(); return journal;
            });
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{FileSystemProviderServer}=require(process.argv[2]),{projectProvider}=require(process.argv[3]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const disk={capabilities:2,toFilePath:u=>decodeURIComponent(u.toString().slice(8)).replaceAll('/',String.fromCharCode(92)),onDidChangeCapabilities:()=>({dispose(){}}),onDidChangeFile:()=>({dispose(){}}),onFileWatchError:()=>({dispose(){}})};let changed,stopped,errors=0,stops=0;const event=new Promise(r=>changed=r),closed=new Promise(r=>stopped=r),stop=c.watchStop.bind(c);c.watchStop=async()=>{await stop();if(++stops===2)stopped()};const server=new FileSystemProviderServer();server.provider=projectProvider(disk,c,'C:'+String.fromCharCode(92)+'project',undefined,{intervalMs:10,retryMs:10});server.setClient({notifyDidChangeFile:e=>{if(e.changes.some(v=>v.resource.endsWith('/fixture.txt')&&(v.type===0||v.type===1)))changed()},notifyFileWatchError:()=>errors++});server.init();(async()=>{await server.watch(1,'file:///C:/project',{recursive:true,excludes:[]});await Promise.race([event,new Promise((_,r)=>setTimeout(()=>r(Error('recovered monitor did not deliver original change')),5000))]);if(!errors)throw Error('monitor failure was not reported');await server.unwatch(1);await closed;server.dispose();c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1})");
        options.ArgumentList.Add(channel); var folder = Path.GetDirectoryName(channel)!;
        options.ArgumentList.Add(Path.GetFullPath(Path.Combine(folder, "..", "..", "theia", "node_modules", "@theia", "filesystem", "lib", "common", "remote-file-system-provider.js")));
        options.ArgumentList.Add(Path.Combine(folder, "windows-project-file-provider.cjs"));
        using var child = Process.Start(options) ?? throw new IOException("Project watch recovery bridge did not start."); using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try {
            var running = broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            var failed = await first.Task.WaitAsync(deadline.Token); failed.Fail(); await second.Task.WaitAsync(deadline.Token);
            await File.WriteAllTextAsync(Path.Combine(root.FullName, "fixture.txt"), "recovered", deadline.Token);
            await running; await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || starts != 2 || !firstLease.Released || !secondLease.Released) throw new IOException("Original project watch recovery bridge failed: " + error);
            Console.WriteLine("Native failed monitor was stopped and a fresh monitor delivered changes to the original Theia watcher.");
        } finally { if (!child.HasExited) child.Kill(); root.Delete(true); }
    }
}
