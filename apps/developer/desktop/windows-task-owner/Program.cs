using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using YNXDeveloper;

// This process is started by the desktop host outside its backend Job. It
// accepts only its original OS-user pipe capability and producer-pinned input.
if (!OperatingSystem.IsWindows()) return 1;
var profile = Environment.GetEnvironmentVariable("YNX_CPP_OWNER_PROFILE") ?? "";
var workspace = Environment.GetEnvironmentVariable("YNX_CPP_OWNER_WORKSPACE") ?? "";
var project = Environment.GetEnvironmentVariable("YNX_CPP_OWNER_PROJECT") ?? "";
var name = Environment.GetEnvironmentVariable("YNX_CPP_OWNER_PIPE") ?? "";
var capability = Environment.GetEnvironmentVariable("YNX_CPP_OWNER_CAPABILITY") ?? "";
Environment.SetEnvironmentVariable("YNX_CPP_OWNER_CAPABILITY", null);
WindowsTaskJournal? journal = null;
try
{
    journal = WindowsTaskJournal.OpenExisting(profile, workspace, project); using var lease = journal.AcquireOwnerLease(); var channel = journal.ReadChannel();
    var supplied = Convert.FromHexString(capability); var expected = Convert.FromHexString(channel.Capability);
    try { if (name != channel.Name || !CryptographicOperations.FixedTimeEquals(supplied, expected)) throw new IOException("Original owner channel changed."); }
    finally { CryptographicOperations.ZeroMemory(supplied); CryptographicOperations.ZeroMemory(expected); }
    using var inputs = OwnerInputs.Open(AppContext.BaseDirectory);
    await using var pipe = WindowsTaskPipe.Restore(name, capability);
    // Recovery remains available, but this owner must not admit a new task
    // while its staged ConPTY binary lacks pre-execution isolation evidence.
    var owner = WindowsTaskSupervisor.WithWorker(journal, workspace, request => WindowsIsolatedTaskWorker.Start(project, request, inputs.CreateWorker(profile)), allowNewTasks: false);
    await new WindowsTaskSupervisorServer(pipe, owner).RunAsync(CancellationToken.None);
    return 0;
}
catch (Exception error) { try { journal?.RecordOwnerFailure(error.Message); } catch { } return 1; } // Never print capabilities or manufacture a completion.

sealed class OwnerInputs : IDisposable
{
    readonly List<FileStream> locks;
    readonly string node, worker, pty;
    OwnerInputs(List<FileStream> locks, string node, string worker, string pty) { this.locks = locks; this.node = node; this.worker = worker; this.pty = pty; }
    public void Dispose() { foreach (var file in locks) file.Dispose(); }
    static bool Digest(string? value) => value?.Length == 64 && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    static string Hash(Stream stream) { stream.Position = 0; return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(); }
    static FileStream OpenFile(string file, long limit, List<FileStream> locks)
    {
        WindowsTaskPathPolicy.RequireCanonical(file, false); var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length > limit) { stream.Dispose(); throw new IOException("Original owner input exceeds its limit."); }
        locks.Add(stream); return stream;
    }
    public static OwnerInputs Open(string runtime)
    {
        WindowsTaskPathPolicy.RequireCanonical(runtime, true); var locks = new List<FileStream>();
        try
        {
            using var receiptDocument = JsonDocument.Parse(OpenFile(Path.Combine(runtime, "task-owner.json"), 65536, locks)); var receipt = receiptDocument.RootElement;
            if (receipt.GetProperty("schemaVersion").GetInt32() != 1 || receipt.GetProperty("architecture").GetString() != "win32-x64") throw new IOException("Original owner receipt is invalid.");
            var node = Path.Combine(runtime, "node.exe"); var nodeHash = receipt.GetProperty("nodeSha256").GetString();
            var nodeStream = OpenFile(node, 128 * 1024 * 1024, locks);
            if (!Digest(nodeHash) || Hash(nodeStream) != nodeHash) throw new IOException("Original owner Node input changed.");
            nodeStream.Position = 0; using (var reader = new BinaryReader(nodeStream, System.Text.Encoding.UTF8, true))
            {
                if (nodeStream.Length < 64 || reader.ReadUInt16() != 0x5a4d) throw new IOException("Original owner Node input is not a Windows executable.");
                nodeStream.Position = 0x3c; var pe = reader.ReadInt32(); if (pe < 64 || pe > nodeStream.Length - 6) throw new IOException("Original owner Node header is invalid.");
                nodeStream.Position = pe; if (reader.ReadUInt32() != 0x00004550 || reader.ReadUInt16() != 0x8664) throw new IOException("Original owner Node input is not Windows x64.");
            }
            using var nodeReceiptDocument = JsonDocument.Parse(OpenFile(Path.Combine(runtime, "node-runtime.json"), 65536, locks)); var nodeReceipt = nodeReceiptDocument.RootElement;
            var version = receipt.GetProperty("nodeVersion").GetString();
            if (nodeReceipt.GetProperty("schemaVersion").GetInt32() != 1 || nodeReceipt.GetProperty("architecture").GetString() != "win32-x64" || nodeReceipt.GetProperty("sha256").GetString() != nodeHash || nodeReceipt.GetProperty("nodeVersion").GetString() != version || version == null || !version.StartsWith("v26.", StringComparison.Ordinal)) throw new IOException("Original owner Node receipt changed.");
            var manifest = OpenFile(Path.Combine(runtime, "task-runtime.manifest.json"), 1024 * 1024, locks); var manifestHash = receipt.GetProperty("runtimeManifestSha256").GetString();
            if (!Digest(manifestHash) || Hash(manifest) != manifestHash) throw new IOException("Original owner runtime manifest changed.");
            manifest.Position = 0; using var manifestDocument = JsonDocument.Parse(manifest); var manifestRoot = manifestDocument.RootElement;
            if (manifestRoot.GetProperty("schemaVersion").GetInt32() != 1) throw new IOException("Original owner runtime manifest is invalid.");
            var taskRuntime = Path.Combine(runtime, "task-runtime"); WindowsTaskPathPolicy.RequireCanonical(taskRuntime, true);
            var declared = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in manifestRoot.GetProperty("files").EnumerateArray())
            {
                var relative = item.GetProperty("path").GetString() ?? ""; var hash = item.GetProperty("sha256").GetString(); var size = item.GetProperty("size").GetInt64();
                if (relative.Length == 0 || relative.Contains('\\') || relative.StartsWith('/') || relative.Split('/').Any(part => part.Length == 0 || part == "." || part == "..") || !declared.Add(relative) || !Digest(hash) || size < 0 || size > 128 * 1024 * 1024) throw new IOException("Original owner runtime file declaration is invalid.");
                var file = Path.Combine(taskRuntime, relative.Replace('/', Path.DirectorySeparatorChar)); WindowsTaskPathPolicy.RequireWithin(file, taskRuntime);
                var stream = OpenFile(file, 128 * 1024 * 1024, locks); if (stream.Length != size || Hash(stream) != hash) throw new IOException("Original owner runtime file changed.");
                if (declared.Count > 4096) throw new IOException("Original owner runtime contains too many files.");
            }
            var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase); var pending = new Stack<string>(); var entries = 0; pending.Push(taskRuntime);
            while (pending.Count > 0)
            {
                foreach (var entry in Directory.EnumerateFileSystemEntries(pending.Pop()))
                {
                    var attributes = File.GetAttributes(entry); if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Original owner runtime contains a link.");
                    if ((attributes & FileAttributes.Directory) != 0) pending.Push(entry); else actual.Add(Path.GetRelativePath(taskRuntime, entry).Replace('\\', '/'));
                    if (++entries > 4096) throw new IOException("Original owner runtime contains too many entries.");
                }
            }
            if (!actual.SetEquals(declared)) throw new IOException("Original owner runtime inventory changed.");
            var worker = Path.Combine(taskRuntime, "lib", "backend", "cpp-conpty-worker.cjs"); var pty = Path.Combine(taskRuntime, "lib", "node-pty-js", "index.js");
            if (!declared.Contains("lib/backend/cpp-conpty-worker.cjs") || !declared.Contains("lib/node-pty-js/index.js")) throw new IOException("Original owner runtime closure is incomplete.");
            return new OwnerInputs(locks, node, worker, pty);
        }
        catch { foreach (var stream in locks) stream.Dispose(); throw; }
    }
    public ProcessStartInfo CreateWorker(string profile)
    {
        var result = new ProcessStartInfo(node) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = profile, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        result.ArgumentList.Add(worker); result.Environment.Clear();
        foreach (var key in new[] { "SystemRoot", "WINDIR", "LOCALAPPDATA", "TEMP", "TMP" }) { var value = Environment.GetEnvironmentVariable(key); if (!string.IsNullOrEmpty(value)) result.Environment[key] = value; }
        result.Environment["YNX_CPP_PTY_ENTRY"] = pty; return result;
    }
}
