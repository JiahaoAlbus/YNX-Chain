using System.Diagnostics;
using System.Text;
using System.Text.Json;
using YNXDeveloper;

internal static class WindowsDraftBridgeTests
{
    internal static async Task RunReadContentionAsync()
    {
        var fixture = new FixtureDrafts { FailWithSharingViolation = true };
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), drafts: fixture);
        var frames = new[] { JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "draft-manifest" }), JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "draft-read", name = "a.json" }),
            JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "draft-commit", target = "a.json", record = Guid.NewGuid().ToString("D"), content = "", expected = Array.Empty<object>() }) };
        using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Join("\n", frames) + "\n")); using var output = new MemoryStream();
        await broker.RunAsync(input, output, CancellationToken.None);
        var replies = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line => JsonDocument.Parse(line)).ToArray();
        try { if (replies.Length != 3 || replies[0].RootElement.GetProperty("code").GetString() != "PROJECT_DRAFT_BUSY" || replies[1].RootElement.GetProperty("code").GetString() != "PROJECT_DRAFT_BUSY" || replies[2].RootElement.GetProperty("code").GetString() != "PROJECT_WRITE_UNKNOWN") throw new IOException("Draft read contention was conflated with a dispatched write."); }
        finally { foreach (var reply in replies) reply.Dispose(); }
        Console.WriteLine("Draft read contention remains retryable and dispatched writes remain unknown.");
    }
    internal static async Task RunIdentifiedFileAsync(string node, string channel)
    {
        var first = Guid.NewGuid().ToString("D"); var next = Guid.NewGuid().ToString("D"); var original = Encoding.UTF8.GetBytes("original");
        string Digest(byte[] value) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(value)).ToLowerInvariant();
        var writes = 0; var releases = 0; var closed = 0;
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => throw new IOException(), (_, _) => throw new IOException(),
            readIdentified: path => path == "main.cpp" ? new WindowsProjectFiles.IdentifiedSnapshot(original, Digest(original), first) : throw new IOException(),
            saveIdentified: (path, expected, token, bytes) => { if (path != "main.cpp" || expected != Digest(original) || token != first) throw new IOException(); writes++; return new WindowsProjectFiles.IdentifiedSave(Digest(bytes), next); },
            releaseIdentified: token => { if (token != next) throw new IOException(); releases++; }, closeIdentified: () => closed++);
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));(async()=>{const r=await c.readIdentified('main.cpp');if(r.content.toString()!=='original')throw Error('original changed');const s=await c.saveIdentified('main.cpp',r.sha256,r.lease,Buffer.from('edited'));await c.releaseIdentified(s.lease);c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        options.ArgumentList.Add(channel);
        using var child = Process.Start(options) ?? throw new IOException("Identified file fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try {
            await broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || writes != 1 || releases != 1 || closed != 1) throw new IOException("Original file identity bridge did not preserve its lifecycle: " + error);
            Console.WriteLine("Native broker and Node carried the original file identity through one save and release.");
        } finally { if (!child.HasExited) child.Kill(); }
    }
    internal static async Task RunSaveBackupAsync(string node, string channel)
    {
        var content = Encoding.UTF8.GetBytes("original retained backup"); var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(content)).ToLowerInvariant(); var reads = 0;
        var id = new string('a', 32); var unavailableId = new string('c', 32); var records = new[] {
            new WindowsProjectFiles.PendingSave(id, "missing.cpp", digest, new string('b', 64), null, "missing"),
            new WindowsProjectFiles.PendingSave(unavailableId, "busy.cpp", digest, new string('b', 64), null, "unavailable") };
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => records, (_, _) => throw new IOException(), (_, _) => throw new IOException(), readBackup: record => { if (record != unavailableId) throw new IOException(); reads++; return new WindowsProjectFiles.Snapshot(content, digest); });
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));(async()=>{const rows=await c.pending();if(rows.length!==2||rows[0].State!=='missing'||rows[1].State!=='unavailable'||rows.some(r=>r.CurrentSha256!==null))throw Error('unresolved records changed');const b=await c.saveBackup(rows[1].Id,rows[1].OriginalSha256);if(b.toString()!=='original retained backup')throw Error('backup changed');c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        options.ArgumentList.Add(channel);
        using var child = Process.Start(options) ?? throw new IOException("Save backup fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try {
            await broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || reads != 1) throw new IOException("Original save backup was not read exactly once: " + error);
            Console.WriteLine("Native project broker and Node read the retained unavailable-target save backup once.");
        } finally { if (!child.HasExited) child.Kill(); }
    }
    internal static async Task RunLargeReadAsync(string node, string channel)
    {
        var original = new byte[16 * 1024 * 1024]; Array.Fill(original, (byte)'a');
        var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(original)).ToLowerInvariant(); var reads = 0;
        var broker = new WindowsProjectFileBroker(_ => { reads++; return new WindowsProjectFiles.Snapshot(original, digest); }, _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException());
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));(async()=>{const r=await c.read('large.cpp');if(r.content.length!==16*1024*1024||r.content.some(x=>x!==97)||r.sha256!==process.argv[2])throw Error('original large read changed');c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        options.ArgumentList.Add(channel); options.ArgumentList.Add(digest);
        using var child = Process.Start(options) ?? throw new IOException("Large project read fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try {
            await broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || reads != 1) throw new IOException("Large original project read failed or repeated: " + error);
            Console.WriteLine("Native project broker delivered the maximum original file through the Node channel once.");
        } finally { if (!child.HasExited) child.Kill(); }
    }
    internal static async Task RunAsync(string node, string channel, string store)
    {
        var fixture = new FixtureDrafts();
        var broker = new WindowsProjectFileBroker(_ => throw new FileNotFoundException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), drafts: fixture);
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{WindowsBrokeredDraftStore}=require(process.argv[2]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'C:\\\\project',YNX_LOCAL_PROFILE:'C:\\\\profile',THEIA_CONFIG_DIR:'C:\\\\profile',YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc'};(async()=>{try{await c.read('missing');throw Error('missing file accepted')}catch(e){if(e.code!=='PROJECT_NOT_FOUND')throw e}const uri='untitled:one';await new WindowsBrokeredDraftStore(c,env).upsert({uri,text:'first 一',baseHash:null});let s=await new WindowsBrokeredDraftStore(c,env).list();if(s.status!=='ready'||s.entries[0].text!=='first 一')throw Error('original draft not reopened');const stale={generation:s.generation,entry:s.entries[0]};await new WindowsBrokeredDraftStore(c,env).upsert({uri,text:'second',baseHash:null});try{await new WindowsBrokeredDraftStore(c,env).remove(uri,stale);throw Error('stale removal accepted')}catch(e){if(e.code!=='RECOVERY_STALE')throw e}s=await new WindowsBrokeredDraftStore(c,env).list();if(s.status!=='ready'||s.entries[0].text!=='second')throw Error('new draft lost');await new WindowsBrokeredDraftStore(c,env).remove(uri,{generation:s.generation,entry:s.entries[0]});s=await new WindowsBrokeredDraftStore(c,env).list();if(s.status!=='ready'||s.entries.length)throw Error('draft removal not recorded');c.close();})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        options.ArgumentList.Add(channel); options.ArgumentList.Add(store);
        using var child = Process.Start(options) ?? throw new IOException("Draft bridge fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try
        {
            await broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token);
            var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || fixture.Commits != 3) throw new IOException("Node and native original-draft contracts disagree: " + error);
            Console.WriteLine("Native project broker and Node restored the same original draft snapshots.");
        }
        finally { if (!child.HasExited) child.Kill(); }
        var unknown = new FixtureDrafts { FailAfterCommit = true };
        var uncertainBroker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), drafts: unknown);
        var uncertainOptions = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        uncertainOptions.ArgumentList.Add("-e"); uncertainOptions.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{WindowsBrokeredDraftStore}=require(process.argv[2]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'C:\\\\project',YNX_LOCAL_PROFILE:'C:\\\\profile',THEIA_CONFIG_DIR:'C:\\\\profile',YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc'};(async()=>{const s=new WindowsBrokeredDraftStore(c,env);try{await s.upsert({uri:'untitled:one',text:'retain',baseHash:null});throw Error('unknown write accepted')}catch(e){if(e.code!=='PROJECT_WRITE_UNKNOWN')throw e}const state=await s.list();if(state.status!=='unavailable')throw Error('unknown write replayed');c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        uncertainOptions.ArgumentList.Add(channel); uncertainOptions.ArgumentList.Add(store);
        using var uncertainChild = Process.Start(uncertainOptions) ?? throw new IOException("Unknown draft fixture did not start.");
        using var uncertainDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try
        {
            await uncertainBroker.RunAsync(uncertainChild.StandardOutput.BaseStream, uncertainChild.StandardInput.BaseStream, uncertainDeadline.Token);
            await uncertainChild.WaitForExitAsync(uncertainDeadline.Token);
            var error = await uncertainChild.StandardError.ReadToEndAsync(uncertainDeadline.Token);
            if (uncertainChild.ExitCode != 0 || unknown.Commits != 1 || unknown.List().Length != 1) throw new IOException("Unknown draft outcome was replayed or lost: " + error);
            Console.WriteLine("Native draft commit with unknown acknowledgement retained the original result without replay.");
        }
        finally { if (!uncertainChild.HasExited) uncertainChild.Kill(); }
    }
    internal static async Task RunLargeDraftAsync(string node, string channel, string store)
    {
        var fixture = new FixtureDrafts();
        var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), drafts: fixture);
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createProjectFileClient}=require(process.argv[1]),{WindowsBrokeredDraftStore}=require(process.argv[2]);const c=createProjectFileClient(Duplex.from({readable:process.stdin,writable:process.stdout}));const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'C:\\\\project',YNX_LOCAL_PROFILE:'C:\\\\profile',THEIA_CONFIG_DIR:'C:\\\\profile',YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc'};(async()=>{const text='🧪'.repeat(524288),uri='untitled:large';await new WindowsBrokeredDraftStore(c,env).upsert({uri,text,baseHash:null});const state=await new WindowsBrokeredDraftStore(c,env).list();if(state.status!=='ready'||state.generation!==1||state.entries.length!==1||state.entries[0].uri!==uri||state.entries[0].text!==text)throw Error('original large Unicode draft changed');c.close()})().catch(e=>{process.stderr.write(String(e.stack||e));c.close();process.exitCode=1});");
        options.ArgumentList.Add(channel); options.ArgumentList.Add(store);
        using var child = Process.Start(options) ?? throw new IOException("Large draft fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try {
            await broker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || fixture.Commits != 1) throw new IOException("Large original draft did not reopen exactly once: " + error);
            Console.WriteLine("Native project broker reopened the maximum Unicode draft through the Node store.");
        } finally { if (!child.HasExited) child.Kill(); }
    }
    sealed class FixtureDrafts : IWindowsDraftFiles
    {
        readonly Dictionary<string, byte[]> snapshots = new(StringComparer.Ordinal); internal int Commits; internal bool FailAfterCommit, FailWithSharingViolation;
        const string Workspace = "C:\\project";
        public string[] List() => snapshots.Keys.OrderBy(name => name, StringComparer.Ordinal).ToArray();
        public object Manifest() => FailWithSharingViolation ? throw new System.ComponentModel.Win32Exception(32) : new { records = List().Select(name => new { name, sha256 = WindowsDraftSnapshot.Hash(snapshots[name]) }).ToArray() };
        public byte[] Read(string name) => FailWithSharingViolation ? throw new System.ComponentModel.Win32Exception(32) : snapshots.TryGetValue(name, out var value) ? value : throw new IOException();
        public object Check(string uri, bool target) { if (!uri.StartsWith("untitled:", StringComparison.Ordinal)) throw new IOException(); return new { valid = true }; }
        public object Baseline(string uri, string text) { _ = Check(uri, true); return new { hash = (string?)null, exists = false }; }
        public object Commit(string target, string request, byte[] bytes, JsonElement expected)
        {
            if (FailWithSharingViolation) throw new System.ComponentModel.Win32Exception(32);
            if (!Guid.TryParseExact(request, "D", out _) || expected.GetArrayLength() != snapshots.Count) throw new IOException();
            foreach (var row in expected.EnumerateArray()) { var name = row.GetProperty("name").GetString()!; if (!snapshots.TryGetValue(name, out var value) || row.GetProperty("sha256").GetString() != WindowsDraftSnapshot.Hash(value)) throw new IOException(); }
            var generation = WindowsDraftSnapshot.Validate(bytes, Workspace, uri => { _ = Check(uri, false); });
            if (generation != Commits + 1 || target != (generation % 2 == 1 ? "a.json" : "b.json")) throw new IOException();
            snapshots[target] = bytes.ToArray(); Commits++; if (FailAfterCommit) throw new IOException("Original result is unknown."); return new { saved = true, generation, sha256 = WindowsDraftSnapshot.Hash(bytes) };
        }
    }
}
