using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// Append-only original-operation journal. OpenExisting never creates a missing
// store: a missing or damaged record is UNKNOWN, not permission to dispatch.
internal interface IWindowsTaskJournal
{
    void Prepare(string request);
    void Claim(string request, int ownerPid);
    void RecordTarget(string request, int targetPid);
    WindowsTaskTranscript BeginTranscript(string request);
    void SealTranscript(string request, string digest);
    WindowsTaskTranscript.Capture? ReadTranscript(string request);
    void Finish(string request, uint exitCode);
    string? ActiveRequest();
    uint? UnreviewedExit(string request);
    IReadOnlyDictionary<string, uint> Unreviewed();
    string? FirstFailure(string request);
    void BeginRetirement(string request);
    bool RetirementPending(string request);
    void MarkControlUncertain(string request);
    bool ControlUncertain(string request);
    void BeginControl(string request, string control, string receipt);
    void ObserveControl(string request, string control, string receipt);
    string? PendingControl(string request);
    void Acknowledge(string request);
    void RecordFailure(string request, string message);
    void AbandonPrepared(string request);
}

internal sealed class WindowsTaskJournal : IWindowsTaskJournal
{
    const int Limit = 16 * 1024 * 1024;
    const string Zero = "0000000000000000000000000000000000000000000000000000000000000000";
    readonly string root, file, workspace, project;
    readonly SecurityIdentifier owner;
    WindowsTaskJournal(string directory, string workspace, string project, SecurityIdentifier owner)
    { root = directory; file = Path.Combine(directory, "journal.jsonl"); this.workspace = workspace; this.project = project; this.owner = owner; }

    [SupportedOSPlatform("windows")]
    public static WindowsTaskJournal CreateNew(string profile, string workspace, string project)
    {
        var result = Binding(profile, workspace, project);
        var security = new DirectorySecurity(); security.SetOwner(result.owner); security.SetAccessRuleProtection(true, false);
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(result.owner, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        var descriptor = security.GetSecurityDescriptorBinaryForm(); var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
        try
        {
            var attributes = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = pinned.AddrOfPinnedObject(), Inherit = false };
            if (!CreateDirectoryW(result.root, ref attributes)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Original task directory could not be exclusively created.");
        }
        finally { pinned.Free(); }
        result.CheckRoot();
        using var stream = new FileStream(result.file, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.WriteThrough);
        result.CheckFile(stream); result.Append(stream, new Record(1, project, workspace, "", "binding", null, null, Zero));
        return result;
    }

    [SupportedOSPlatform("windows")]
    public static WindowsTaskJournal OpenExisting(string profile, string workspace, string project)
    {
        var result = Binding(profile, workspace, project); using var stream = result.Open(); result.Replay(stream); return result;
    }

    [SupportedOSPlatform("windows")]
    static WindowsTaskJournal Binding(string profile, string workspace, string project)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("Windows original task storage requires Windows.");
        if (!Guid.TryParseExact(project, "D", out var parsed) || parsed.ToString("D") != project) throw new ArgumentException("Invalid original project identity.");
        WindowsTaskPathPolicy.RequireCanonical(profile, true); WindowsTaskPathPolicy.RequireCanonical(workspace, true); var profileRoot = WindowsTaskPathPolicy.ProfileRoot(profile);
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var result = new WindowsTaskJournal(Path.Combine(profile, "ynx-cpp-task-intent-windows-v1"), workspace, project, user);
        // A private child is insufficient if another identity can replace it
        // through a writable parent. Do not silently rewrite existing ACLs.
        for (var directory = profile;; directory = Path.GetDirectoryName(directory) ?? throw new IOException("Original task profile ancestry changed."))
        {
            result.CheckSecurity(new DirectoryInfo(directory).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner), true);
            if (Same(directory, profileRoot)) break;
        }
        var bindingFile = Path.Combine(profile, "ynx-local-project.json"); WindowsTaskPathPolicy.RequireCanonical(bindingFile, false);
        using var stream = new FileStream(bindingFile, FileMode.Open, FileAccess.Read, FileShare.Read);
        result.CheckFile(stream);
        if (stream.Length > 16384) throw new IOException("Original project binding exceeds its limit.");
        using var document = JsonDocument.Parse(stream); var binding = document.RootElement;
        if (binding.GetProperty("schemaVersion").GetInt32() != 1 || binding.GetProperty("projectId").GetString() != project || !Same(binding.GetProperty("profile").GetString(), profile) || !Same(binding.GetProperty("workspace").GetString(), workspace)) throw new IOException("Original project binding changed.");
        return result;
    }
    static bool Same(string? first, string second) => string.Equals(first, second, StringComparison.OrdinalIgnoreCase);

    [SupportedOSPlatform("windows")]
    void CheckRoot()
    {
        WindowsTaskPathPolicy.RequireCanonical(root, true);
        var security = new DirectoryInfo(root).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner);
        CheckSecurity(security, true);
    }
    [SupportedOSPlatform("windows")]
    void CheckSecurity(FileSystemSecurity security, bool requireProtected)
    {
        if (!owner.Equals(security.GetOwner(typeof(SecurityIdentifier))) || (requireProtected && !security.AreAccessRulesProtected)) throw new IOException("Original task storage is not private to its owner.");
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null); bool ownerAllowed = false;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            if (!owner.Equals(rule.IdentityReference) && !system.Equals(rule.IdentityReference)) throw new IOException("Original task storage grants another identity access.");
            if (owner.Equals(rule.IdentityReference) && (rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl) ownerAllowed = true;
        }
        if (!ownerAllowed) throw new IOException("Original task owner does not retain full access.");
    }
    [SupportedOSPlatform("windows")]
    void CheckFile(FileStream stream)
    {
        if (!GetFileInformationByHandle(stream.SafeFileHandle, out var info) || info.NumberOfLinks != 1 || (info.FileAttributes & 0x400) != 0) throw new IOException("Original task journal file identity is unsafe.");
        CheckSecurity(stream.GetAccessControl(), false);
    }
    [SupportedOSPlatform("windows")]
    FileStream Open()
    {
        CheckRoot(); WindowsTaskPathPolicy.RequireCanonical(file, false);
        var stream = new FileStream(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.WriteThrough);
        try { CheckFile(stream); return stream; } catch { stream.Dispose(); throw; }
    }

    internal sealed record Record(int Version, string Project, string Workspace, string Request, string Kind, int? Pid, uint? ExitCode, string Previous, string? Message = null);
    internal sealed class State { public string? Active; public bool Claimed, Target; public readonly HashSet<string> Seen = new(), Retiring = new(), UncertainControls = new(), SeenControls = new(); public readonly Dictionary<string, uint> Unreviewed = new(); public readonly Dictionary<string, string> Failures = new(), Transcripts = new(), SealedTranscripts = new(), PendingControls = new(); public string Last = Zero; }
    static string Hash(string line) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
    static bool Request(string value) => Guid.TryParseExact(value, "D", out var parsed) && parsed.ToString("D") == value;
    static bool ControlRecord(string? value) => value is { Length: 73 } && value[36] == ':' && Request(value[..36]) && Request(value[37..]);
    internal static State Decode(byte[] bytes, string project, string workspace)
    {
        if (bytes.Length == 0 || bytes.Length > Limit || bytes[^1] != (byte)'\n') throw new IOException("Original task journal is incomplete.");
        var text = new UTF8Encoding(false, true).GetString(bytes); var lines = text.Split('\n'); var state = new State();
        for (var index = 0; index < lines.Length - 1; index++)
        {
            var line = lines[index]; if (line.Length == 0 || Encoding.UTF8.GetByteCount(line) > 16384) throw new IOException("Original task journal record is invalid.");
            var record = JsonSerializer.Deserialize<Record>(line) ?? throw new IOException("Original task journal record is invalid.");
            if (record.Version != 1 || record.Project != project || !Same(record.Workspace, workspace) || record.Previous != state.Last) throw new IOException("Original task journal binding or chain changed.");
            if (record.Kind != "failure" && record.Kind != "transcript" && record.Kind != "transcript-sealed" && record.Kind != "control-begin" && record.Kind != "control-observed" && record.Message != null) throw new IOException("Original task journal record has unexpected failure data.");
            if (index == 0) { if (record.Kind != "binding" || record.Request != "" || record.Pid != null || record.ExitCode != null) throw new IOException("Original task journal binding is invalid."); }
            else if (!Request(record.Request)) throw new IOException("Original task request identity is invalid.");
            else if (record.Kind == "prepare" && state.Active == null && state.Seen.Add(record.Request) && record.Pid == null && record.ExitCode == null) { state.Active = record.Request; state.Claimed = false; state.Target = false; }
            else if (record.Kind == "claim" && state.Active == record.Request && !state.Claimed && record.Pid > 1 && record.ExitCode == null) state.Claimed = true;
            else if (record.Kind == "transcript" && state.Active == record.Request && state.Claimed && record.Pid == null && record.ExitCode == null && ValidFileIdentity(record.Message) && state.Transcripts.TryAdd(record.Request, record.Message!)) { }
            else if (record.Kind == "abandon" && state.Active == record.Request && !state.Claimed && record.Pid == null && record.ExitCode == null) state.Active = null;
            else if (record.Kind == "target" && state.Active == record.Request && state.Claimed && !state.Target && record.Pid > 1 && record.ExitCode == null) state.Target = true;
            else if (record.Kind == "finish" && state.Active == record.Request && state.Claimed && state.Target && record.Pid == null && record.ExitCode != null) { state.Unreviewed.Add(record.Request, record.ExitCode.Value); state.Active = null; state.Claimed = false; state.Target = false; }
            else if (record.Kind == "transcript-sealed" && record.Pid == null && record.ExitCode == null && state.Unreviewed.ContainsKey(record.Request) && state.Transcripts.ContainsKey(record.Request) && ValidDigest(record.Message) && state.SealedTranscripts.TryAdd(record.Request, record.Message!)) { }
            else if (record.Kind == "retire" && record.Pid == null && record.ExitCode == null && state.Unreviewed.ContainsKey(record.Request) && state.Retiring.Add(record.Request)) { }
            else if (record.Kind == "control-uncertain" && record.Pid == null && record.ExitCode == null && (state.Active == record.Request || state.Unreviewed.ContainsKey(record.Request)) && state.UncertainControls.Add(record.Request)) { }
            else if (record.Kind == "control-begin" && record.Pid == null && record.ExitCode == null && state.Active == record.Request && state.Claimed && ControlRecord(record.Message) && !state.UncertainControls.Contains(record.Request) && !state.PendingControls.ContainsKey(record.Request) && state.SeenControls.Add(record.Request + ":" + record.Message![..36])) { state.PendingControls.Add(record.Request, record.Message!); }
            else if (record.Kind == "control-observed" && record.Pid == null && record.ExitCode == null && ControlRecord(record.Message) && !state.UncertainControls.Contains(record.Request) && state.PendingControls.TryGetValue(record.Request, out var pending) && pending == record.Message && (state.Active == record.Request || state.Unreviewed.ContainsKey(record.Request))) { state.PendingControls.Remove(record.Request); }
            else if (record.Kind == "ack" && record.Pid == null && record.ExitCode == null && !state.UncertainControls.Contains(record.Request) && !state.PendingControls.ContainsKey(record.Request) && state.Unreviewed.Remove(record.Request)) { state.Retiring.Remove(record.Request); }
            else if (record.Kind == "failure" && state.Seen.Contains(record.Request) && record.Pid == null && record.ExitCode == null && record.Message != null && record.Message.Length <= 2048 && state.Failures.TryAdd(record.Request, record.Message)) { }
            else throw new IOException("Original task journal transition is invalid.");
            state.Last = Hash(line);
        }
        return state;
    }
    State Replay(FileStream stream)
    {
        if (stream.Length > Limit) throw new IOException("Original task journal exceeds its limit.");
        stream.Position = 0; var bytes = new byte[checked((int)stream.Length)]; stream.ReadExactly(bytes); return Decode(bytes, project, workspace);
    }
    void Append(FileStream stream, Record record)
    {
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(record) + "\n");
        if (stream.Length + bytes.Length > Limit) throw new IOException("Original task journal exceeds its limit; existing records were retained.");
        stream.Position = stream.Length; stream.Write(bytes); stream.Flush(true);
    }
    static bool ValidFileIdentity(string? value) => value is { Length: 25 } && value[8] == ':' && value.Where((_, index) => index != 8).All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    static bool ValidDigest(string? value) => value is { Length: 64 } && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    static string FileIdentity(FileStream stream)
    {
        if (!GetFileInformationByHandle(stream.SafeFileHandle, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return info.VolumeSerialNumber.ToString("x8") + ":" + (((ulong)info.FileIndexHigh << 32) | info.FileIndexLow).ToString("x16");
    }
    void AppendValidated(FileStream stream, Record record)
    {
        stream.Position = 0; var previous = new byte[checked((int)stream.Length)]; stream.ReadExactly(previous);
        var next = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(record) + "\n"); var combined = new byte[previous.Length + next.Length]; Buffer.BlockCopy(previous, 0, combined, 0, previous.Length); Buffer.BlockCopy(next, 0, combined, previous.Length, next.Length); Decode(combined, project, workspace);
        Append(stream, record);
    }
    [SupportedOSPlatform("windows")]
    void Transition(string request, string kind, int? pid = null, uint? code = null, string? message = null)
    {
        if (!Request(request)) throw new ArgumentException("Invalid original task request.");
        using var stream = Open(); var state = Replay(stream); if (kind == "failure" && state.Failures.ContainsKey(request) || kind == "control-uncertain" && state.UncertainControls.Contains(request)) return; var record = new Record(1, project, workspace, request, kind, pid, code, state.Last, message);
        // Validate the transition against the exact bytes before writing them.
        AppendValidated(stream, record);
    }
    [SupportedOSPlatform("windows")]
    public void Prepare(string request) => Transition(request, "prepare");
    [SupportedOSPlatform("windows")]
    public void Claim(string request, int ownerPid) => Transition(request, "claim", ownerPid);
    [SupportedOSPlatform("windows")]
    public void RecordTarget(string request, int targetPid) => Transition(request, "target", targetPid);
    [SupportedOSPlatform("windows")]
    public WindowsTaskTranscript BeginTranscript(string request)
    {
        if (!Request(request)) throw new ArgumentException("Invalid original task request.");
        using var ledger = Open(); var state = Replay(ledger);
        if (state.Active != request || !state.Claimed || state.Transcripts.ContainsKey(request)) throw new IOException("Original task transcript admission is unavailable.");
        var path = Path.Combine(root, "output-" + request + ".jsonl");
        var file = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read, 4096, FileOptions.WriteThrough);
        try {
            CheckFile(file); var identity = FileIdentity(file); var transcript = new WindowsTaskTranscript(file, project, workspace, request);
            AppendValidated(ledger, new Record(1, project, workspace, request, "transcript", null, null, state.Last, identity));
            return transcript;
        } catch { file.Dispose(); throw; }
    }
    [SupportedOSPlatform("windows")]
    public WindowsTaskTranscript.Capture? ReadTranscript(string request)
    {
        if (!Request(request)) throw new ArgumentException("Invalid original task request.");
        using var ledger = Open(); var state = Replay(ledger);
        if (state.Active != request && !state.Unreviewed.ContainsKey(request)) throw new IOException("Original task transcript is unavailable.");
        if (!state.Transcripts.TryGetValue(request, out var identity)) return null;
        var path = Path.Combine(root, "output-" + request + ".jsonl");
        try {
            // The original owner may still have the append handle open. Windows
            // requires a reader to share that handle's existing write access.
            const uint GenericRead = 0x80000000, ShareRead = 1, ShareWrite = 2, OpenExisting = 3, OpenReparsePoint = 0x00200000;
            var handle = CreateFileW(path, GenericRead, ShareRead | ShareWrite, IntPtr.Zero, OpenExisting, OpenReparsePoint, IntPtr.Zero);
            if (handle.IsInvalid) { var code = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(code); }
            FileStream stream; try { stream = new FileStream(handle, FileAccess.Read); } catch { handle.Dispose(); throw; }
            using (stream) {
            CheckFile(stream); if (FileIdentity(stream) != identity) throw new IOException("Original task transcript file identity changed.");
            var capture = WindowsTaskTranscript.Read(stream, project, workspace, request);
            if (state.SealedTranscripts.TryGetValue(request, out var seal) && (!capture.Complete || capture.Digest != seal)) throw new IOException("Original task transcript seal changed.");
            return capture with { Sealed = state.SealedTranscripts.ContainsKey(request) };
            }
        } catch (Exception error) when (error is Win32Exception or UnauthorizedAccessException) { throw new IOException("Original task transcript cannot be verified; its data was retained.", error); }
    }
    [SupportedOSPlatform("windows")]
    public void SealTranscript(string request, string digest) => Transition(request, "transcript-sealed", message: digest);
    [SupportedOSPlatform("windows")]
    public void Finish(string request, uint exitCode) => Transition(request, "finish", null, exitCode);
    [SupportedOSPlatform("windows")]
    public string? ActiveRequest() { using var stream = Open(); return Replay(stream).Active; }
    [SupportedOSPlatform("windows")]
    public uint? UnreviewedExit(string request) { using var stream = Open(); return Replay(stream).Unreviewed.TryGetValue(request, out var code) ? code : null; }
    [SupportedOSPlatform("windows")]
    public IReadOnlyDictionary<string, uint> Unreviewed() { using var stream = Open(); return new Dictionary<string, uint>(Replay(stream).Unreviewed); }
    [SupportedOSPlatform("windows")]
    public string? FirstFailure(string request) { using var stream = Open(); return Replay(stream).Failures.TryGetValue(request, out var failure) ? failure : null; }
    [SupportedOSPlatform("windows")]
    public void BeginRetirement(string request) => Transition(request, "retire");
    [SupportedOSPlatform("windows")]
    public bool RetirementPending(string request) { using var stream = Open(); return Replay(stream).Retiring.Contains(request); }
    [SupportedOSPlatform("windows")]
    public void MarkControlUncertain(string request) => Transition(request, "control-uncertain");
    [SupportedOSPlatform("windows")]
    public bool ControlUncertain(string request) { using var stream = Open(); return Replay(stream).UncertainControls.Contains(request); }
    [SupportedOSPlatform("windows")]
    public void BeginControl(string request, string control, string receipt) => Transition(request, "control-begin", message: control + ":" + receipt);
    [SupportedOSPlatform("windows")]
    public void ObserveControl(string request, string control, string receipt) => Transition(request, "control-observed", message: control + ":" + receipt);
    [SupportedOSPlatform("windows")]
    public string? PendingControl(string request) { using var stream = Open(); return Replay(stream).PendingControls.TryGetValue(request, out var pending) ? pending[..36] : null; }
    [SupportedOSPlatform("windows")]
    public void Acknowledge(string request) => Transition(request, "ack");
    [SupportedOSPlatform("windows")]
    public void RecordFailure(string request, string message) => Transition(request, "failure", null, null, message.Length > 2048 ? message[..2048] : message);
    [SupportedOSPlatform("windows")]
    public void AbandonPrepared(string request) => Transition(request, "abandon");

    internal sealed record Channel(int Version, string Project, string Workspace, string Name, string Capability);
    [SupportedOSPlatform("windows")]
    public void PublishChannel(string name, string capability)
    {
        if (!WindowsTaskPipe.ValidEndpoint(name, capability)) throw new ArgumentException("Invalid original task channel.");
        using var ledger = Open(); Replay(ledger); var path = Path.Combine(root, "channel.json");
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new Channel(1, project, workspace, name, capability)));
        try
        {
            using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.WriteThrough);
            CheckFile(stream); stream.Write(bytes); stream.Flush(true);
        }
        catch (IOException) when (File.Exists(path))
        {
            // Do not replace a prior channel, even after an interrupted write.
            var current = ReadChannelLocked();
            if (current.Name != name || current.Capability != capability) throw new IOException("Original task channel already belongs to another owner.");
        }
    }
    [SupportedOSPlatform("windows")]
    public Channel ReadChannel() { using var ledger = Open(); Replay(ledger); return ReadChannelLocked(); }
    [SupportedOSPlatform("windows")]
    public FileStream AcquireOwnerLease()
    {
        using var ledger = Open(); Replay(ledger); var path = Path.Combine(root, "owner.lock");
        if (File.Exists(path)) WindowsTaskPathPolicy.RequireCanonical(path, false);
        var lease = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.WriteThrough);
        try { CheckFile(lease); return lease; } catch { lease.Dispose(); throw; }
    }
    [SupportedOSPlatform("windows")]
    public void RecordOwnerFailure(string message)
    {
        using var ledger = Open(); Replay(ledger); var path = Path.Combine(root, "owner-first-failure.json");
        var value = message.Length > 2048 ? message[..2048] : message;
        try
        {
            using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.WriteThrough);
            CheckFile(stream); var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { version = 1, project, workspace, message = value })); stream.Write(bytes); stream.Flush(true);
        }
        catch (IOException) when (File.Exists(path)) { /* Preserve the original first failure. */ }
    }
    [SupportedOSPlatform("windows")]
    Channel ReadChannelLocked()
    {
        var path = Path.Combine(root, "channel.json"); WindowsTaskPathPolicy.RequireCanonical(path, false);
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); CheckFile(stream);
        if (stream.Length > 16384) throw new IOException("Original task channel exceeds its limit.");
        var channel = JsonSerializer.Deserialize<Channel>(stream) ?? throw new IOException("Original task channel is invalid.");
        if (channel.Version != 1 || channel.Project != project || !Same(channel.Workspace, workspace) || !WindowsTaskPipe.ValidEndpoint(channel.Name, channel.Capability)) throw new IOException("Original task channel binding changed.");
        return channel;
    }

    [StructLayout(LayoutKind.Sequential)] struct FileInformation { public uint FileAttributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, VolumeSerialNumber, FileSizeHigh, FileSizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow; }
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateDirectoryW(string directory, ref SecurityAttributes attributes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
}
