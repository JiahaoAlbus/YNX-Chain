using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// Trusted-host access to existing project files. The caller cannot choose a
// filesystem root. Handles deny rename/delete while each operation is active;
// reparse points and hard-linked writes fail closed. Save preserves a durable
// private backup before modifying the original file.
internal sealed class WindowsProjectFiles
{
    const uint GenericRead = 0x80000000, GenericWrite = 0x40000000, ReadAttributes = 0x80;
    const uint ShareRead = 1, ShareWrite = 2, ShareDelete = 4, OpenExisting = 3, BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    const int MaximumBytes = 16 * 1024 * 1024;
    readonly WindowsLocalProject project;
    readonly WindowsFileLeases<IdentifiedFile> identifiedFiles = new(1024);
    internal WindowsLocalProject Project => project;
    [SupportedOSPlatform("windows")]
    internal string ProjectId => project.ProjectId;
    internal sealed record Snapshot(byte[] Content, string Sha256);
    internal sealed record IdentifiedSnapshot(byte[] Content, string Sha256, string Lease);
    internal sealed record IdentifiedSave(string Sha256, string Lease);
    internal sealed record FileStat(bool Directory, long Size, long Ctime, long Mtime);
    internal sealed record DirectoryEntry(string Name, FileStat Stat);
    internal sealed record PendingSave(string Id, string Path, string OriginalSha256, string ReplacementSha256, string? CurrentSha256, string State);
    sealed record SaveRecord(int Version, string ProjectId, string Path, string OriginalSha256, string ReplacementSha256, string Backup);
    [SupportedOSPlatform("windows")]
    internal WindowsProjectFiles(WindowsLocalProject project)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        this.project = project;
    }
    [SupportedOSPlatform("windows")]
    internal Snapshot ReadExisting(string relative)
    {
        using var file = Open(relative, false); return SnapshotOf(file.Stream);
    }
    [SupportedOSPlatform("windows")]
    internal IdentifiedSnapshot ReadIdentified(string relative)
    {
        using var original = Open(relative, false);
        var snapshot = SnapshotOf(original.Stream);
        var handle = CreateFileW(original.Path, ReadAttributes, ShareRead | ShareWrite | ShareDelete, IntPtr.Zero, OpenExisting, OpenReparsePoint, IntPtr.Zero);
        if (handle.IsInvalid) { var error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
        try
        {
            var identity = IdentityOf(original.Stream.SafeFileHandle);
            if (IdentityOf(handle) != identity) throw new IOException("Project file changed while acquiring its identity.");
            var lease = new IdentifiedFile(relative, snapshot.Sha256, handle, identity);
            var token = identifiedFiles.Add(lease); handle = null!;
            return new IdentifiedSnapshot(snapshot.Content, snapshot.Sha256, token);
        }
        finally { handle?.Dispose(); }
    }
    [SupportedOSPlatform("windows")]
    internal IdentifiedSave SaveIdentified(string relative, string expectedSha256, string token, byte[] content)
    {
        using var lease = identifiedFiles.Take(token);
        if (!string.Equals(relative, lease.Path, StringComparison.OrdinalIgnoreCase) || expectedSha256 != lease.Sha256)
            throw new WindowsProjectConflictException("The original project file version changed.");
        var sha = SaveExistingCore(relative, expectedSha256, content, null, lease);
        // Transfer ownership only after the confirmed write. A lost receipt
        // leaves the consumed token unusable and the result unresolved.
        var next = lease.Transfer(sha); string nextToken;
        try { nextToken = identifiedFiles.Add(next); }
        catch { next.Dispose(); throw; }
        return new IdentifiedSave(sha, nextToken);
    }
    internal void ReleaseIdentified(string token) => identifiedFiles.Take(token).Dispose();
    internal void CloseIdentified() => identifiedFiles.Dispose();
    [SupportedOSPlatform("windows")]
    internal FileStat Stat(string relative)
    {
        if (relative == "") { using var root = LockAncestors(project.Workspace); using var handle = OpenHandle(project.Workspace, true, false); return StatOf(handle, true); }
        var parts = Parts(relative); using var parent = OpenDirectory(string.Join('/', parts.Take(parts.Length - 1)));
        var path = Path.Combine(parent.Path, parts[^1]); var directory = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
        using var target = OpenHandle(path, directory, false); return StatOf(target, directory);
    }
    [SupportedOSPlatform("windows")]
    internal IReadOnlyList<DirectoryEntry> List(string relative)
    {
        using var directory = OpenDirectory(relative); var result = new List<DirectoryEntry>();
        foreach (var path in Directory.EnumerateFileSystemEntries(directory.Path))
        {
            if (result.Count >= 10000) throw new IOException("Project directory exceeds its entry limit.");
            var name = Path.GetFileName(path); _ = Parts(name);
            var isDirectory = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
            using var child = OpenHandle(path, isDirectory, false);
            result.Add(new DirectoryEntry(name, StatOf(child, isDirectory)));
        }
        return result.OrderBy(entry => entry.Name, StringComparer.OrdinalIgnoreCase).ToArray();
    }
    [SupportedOSPlatform("windows")]
    internal WindowsProjectChangeJournal Watch()
    {
        var root = OpenDirectory("");
        return new WindowsProjectChangeJournal(root.Path, root, relative => {
            var parts = Parts(relative);
            using var parent = OpenDirectory(string.Join('/', parts.Take(parts.Length - 1)));
        });
    }
    static FileStat StatOf(SafeFileHandle handle, bool directory)
    {
        if (!GetFileInformationByHandle(handle, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        static long UnixTime(uint low, uint high) => new DateTimeOffset(DateTime.FromFileTimeUtc(unchecked((long)(((ulong)high << 32) | low)))).ToUnixTimeMilliseconds();
        var size = directory ? 0 : checked((long)(((ulong)info.SizeHigh << 32) | info.SizeLow));
        return new FileStat(directory, size, UnixTime(info.CreationLow, info.CreationHigh), UnixTime(info.WriteLow, info.WriteHigh));
    }
    [SupportedOSPlatform("windows")]
    OpenDirectoryLease OpenDirectory(string relative)
    {
        var parts = relative == "" ? Array.Empty<string>() : Parts(relative); var handles = new List<SafeFileHandle>();
        try
        {
            var ancestors = new Stack<string>(); for (var dir = project.Workspace; !string.IsNullOrEmpty(dir); dir = Path.GetDirectoryName(dir)) ancestors.Push(dir);
            var current = ""; while (ancestors.Count != 0) { current = ancestors.Pop(); handles.Add(OpenHandle(current, true, false)); }
            foreach (var part in parts) { current = Path.Combine(current, part); handles.Add(OpenHandle(current, true, false)); }
            return new OpenDirectoryLease(current, handles);
        }
        catch { foreach (var handle in handles) handle.Dispose(); throw; }
    }
    [SupportedOSPlatform("windows")]
    internal string SaveExisting(string relative, string expectedSha256, byte[] content)
        => SaveExistingCore(relative, expectedSha256, content, null);
    [SupportedOSPlatform("windows")]
    string SaveExistingCore(string relative, string expectedSha256, byte[] content, string? recovering, IdentifiedFile? identified = null)
    {
        if (content.Length > MaximumBytes || !Digest(expectedSha256)) throw new ArgumentException("Invalid project save input.");
        using var file = OpenForSave(relative, identified != null);
        if (identified != null && (IdentityOf(identified.Handle) != identified.Identity || IdentityOf(file.Stream.SafeFileHandle) != identified.Identity))
            throw new WindowsProjectConflictException("The original project file was replaced; editor changes were retained.");
        var original = SnapshotOf(file.Stream);
        if (original.Sha256 != expectedSha256) {
            if (identified != null) throw new WindowsProjectConflictException("Project file changed; the original and editor contents were retained.");
            throw new IOException("Project file changed; the original and editor contents were retained.");
        }
        using var privateProfile = LockAncestors(project.Profile);
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var owner = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1");
        WindowsLocalProject.CreatePrivateDirectory(backups, owner, allowExisting: true);
        using var backupsLease = OpenHandle(backups, true, false);
        var pending = PendingRecords(backups).ToList();
        if (pending.Count >= 10000) throw new IOException("Too many original project saves remain unresolved.");
        if (recovering != null && !pending.Any(record => record.Id == recovering && string.Equals(record.Record.Path, relative, StringComparison.OrdinalIgnoreCase) && record.Record.OriginalSha256 == Hash(content)))
            throw new IOException("Original save record changed before recovery.");
        if (pending.Any(record => string.Equals(record.Record.Path, relative, StringComparison.OrdinalIgnoreCase) && record.Id != recovering))
            throw new IOException("A previous save is unresolved; recover or reconcile its original backup first.");
        var id = Guid.NewGuid().ToString("N"); var backup = Path.Combine(backups, id + ".bin");
        using (var saved = new FileStream(backup, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { saved.Write(original.Content); saved.Flush(true); }
        var metadata = JsonSerializer.SerializeToUtf8Bytes(new { version = 1, projectId = project.ProjectId, path = relative, originalSha256 = original.Sha256, replacementSha256 = Hash(content), backup = id + ".bin" });
        using (var record = new FileStream(Path.Combine(backups, id + ".json"), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { record.Write(metadata); record.Flush(true); }
        file.Stream.Position = 0; file.Stream.Write(content); file.Stream.SetLength(content.Length); file.Stream.Flush(true);
        MarkComplete(backups, id, Hash(content));
        return Hash(content);
    }
    [SupportedOSPlatform("windows")]
    Opened OpenForSave(string relative, bool identified)
    {
        try { return Open(relative, true); }
        catch (Exception error) when (identified && (error is UnauthorizedAccessException || error is Win32Exception win && win.NativeErrorCode == 5))
        { throw new WindowsProjectDeniedException("Permission to write the original project file was denied before writing.", error); }
    }
    [SupportedOSPlatform("windows")]
    internal IReadOnlyList<PendingSave> InspectPending()
    {
        using var profile = LockAncestors(project.Profile); _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1"); if (!Directory.Exists(backups)) return Array.Empty<PendingSave>();
        ValidateBackups(backups);
        using var backupsLease = OpenHandle(backups, true, false);
        var result = new List<PendingSave>();
        foreach (var pending in PendingRecords(backups))
            result.Add(InspectPendingRecord(pending.Id, pending.Record.Path, pending.Record.OriginalSha256, pending.Record.ReplacementSha256, ReadExisting));
        return result;
    }
    internal static PendingSave InspectPendingRecord(string id, string path, string original, string replacement, Func<string, Snapshot> read)
    {
        try
        {
            var current = read(path).Sha256;
            return new PendingSave(id, path, original, replacement, current, ClassifyPending(current, original, replacement));
        }
        // Missing is an observation only. The backup and unresolved record
        // remain intact; it never authorizes a new file or reconciliation.
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException || error is Win32Exception win && win.NativeErrorCode is 2 or 3)
        { return new PendingSave(id, path, original, replacement, null, "missing"); }
        // Access denial, sharing violations and other I/O failures do not
        // establish absence or a completed write. Keep this record visible
        // without preventing review of the other protected backups.
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or Win32Exception)
        { return new PendingSave(id, path, original, replacement, null, "unavailable"); }
    }
    internal static string ClassifyPending(string current, string original, string replacement)
        => current == original ? "original" : current == replacement ? "replacement" : "unknown";
    // Read only the backup named by the still-pending project-bound record.
    // Neither this operation nor opening a recovery copy settles the save.
    [SupportedOSPlatform("windows")]
    internal Snapshot ReadPendingBackup(string id)
    {
        if (id == null || id.Length != 32 || id.Any(c => !(c is >= '0' and <= '9' or >= 'a' and <= 'f'))) throw new ArgumentException("Invalid original save record.");
        using var profile = LockAncestors(project.Profile); _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1"); ValidateBackups(backups);
        using var backupsLease = OpenHandle(backups, true, false);
        var pending = PendingRecords(backups).SingleOrDefault(item => item.Id == id);
        if (pending.Record == null) throw new IOException("Original save record is unavailable.");
        using var stream = new FileStream(OpenHandle(Path.Combine(backups, pending.Record.Backup), false, false), FileAccess.Read, 4096, false);
        var snapshot = SnapshotOf(stream);
        if (snapshot.Sha256 != pending.Record.OriginalSha256) throw new IOException("Original save backup changed.");
        return snapshot;
    }
    // Reconciliation never alters the file. It is permitted only when the
    // current bytes prove either the original or the intended replacement.
    [SupportedOSPlatform("windows")]
    internal void ReconcilePending(string id, string expectedCurrentSha256)
    {
        var pending = InspectPending().SingleOrDefault(item => item.Id == id) ?? throw new IOException("Original save record is unavailable.");
        if (!Digest(expectedCurrentSha256) || pending.CurrentSha256 != expectedCurrentSha256 || pending.State is "unknown" or "missing") throw new IOException("Original save remains unresolved.");
        using var file = Open(pending.Path, false);
        if (SnapshotOf(file.Stream).Sha256 != expectedCurrentSha256) throw new IOException("Project file changed during reconciliation.");
        using var profile = LockAncestors(project.Profile); var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1"); ValidateBackups(backups);
        using var backupsLease = OpenHandle(backups, true, false);
        var original = PendingRecords(backups).SingleOrDefault(item => item.Id == id);
        if (original.Record == null || original.Record.Path != pending.Path) throw new IOException("Original save record changed.");
        MarkComplete(backups, id, expectedCurrentSha256);
    }
    // Restoring is an explicit operation against the currently observed bytes;
    // SaveExistingCore first preserves those bytes in a second private backup.
    [SupportedOSPlatform("windows")]
    internal string RestorePending(string id, string expectedCurrentSha256)
    {
        var pending = InspectPending().SingleOrDefault(item => item.Id == id) ?? throw new IOException("Original save record is unavailable.");
        if (!Digest(expectedCurrentSha256) || pending.CurrentSha256 != expectedCurrentSha256 || pending.State == "missing") throw new IOException("Project file changed before recovery.");
        byte[] backup;
        using (var profile = LockAncestors(project.Profile))
        {
            var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1"); ValidateBackups(backups);
            using var backupsLease = OpenHandle(backups, true, false);
            var original = PendingRecords(backups).SingleOrDefault(item => item.Id == id);
            if (original.Record == null || original.Record.Path != pending.Path) throw new IOException("Original save record changed.");
            using var stream = new FileStream(OpenHandle(Path.Combine(backups, original.Record.Backup), false, false), FileAccess.Read, 4096, false);
            var snapshot = SnapshotOf(stream); if (snapshot.Sha256 != pending.OriginalSha256) throw new IOException("Original save backup changed."); backup = snapshot.Content;
        }
        var restored = SaveExistingCore(pending.Path, expectedCurrentSha256, backup, id);
        using (var profile = LockAncestors(project.Profile)) { var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1"); ValidateBackups(backups); using var backupsLease = OpenHandle(backups, true, false); MarkComplete(backups, id, restored); }
        return restored;
    }
    [SupportedOSPlatform("windows")]
    void ValidateBackups(string backups)
    {
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var owner = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        WindowsLocalProject.CreatePrivateDirectory(backups, owner, allowExisting: true);
    }
    [SupportedOSPlatform("windows")]
    IEnumerable<(string Id, SaveRecord Record)> PendingRecords(string backups) => LimitUnresolved(ScanRecords(backups));
    internal static IEnumerable<T> LimitUnresolved<T>(IEnumerable<T?> records, int limit = 10000) where T : struct
    {
        if (limit < 1) throw new ArgumentOutOfRangeException(nameof(limit));
        var count = 0;
        foreach (var record in records)
        {
            if (!record.HasValue) continue;
            if (++count > limit) throw new IOException("Too many original project saves remain unresolved.");
            yield return record.Value;
        }
    }
    [SupportedOSPlatform("windows")]
    IEnumerable<(string Id, SaveRecord Record)?> ScanRecords(string backups)
    {
        // Confirmed backups are retained indefinitely. Enumerate history
        // incrementally, validate every record, and bound only unresolved ones.
        foreach (var path in Directory.EnumerateFiles(backups, "*.json"))
        {
            var id = Path.GetFileNameWithoutExtension(path);
            if (id.Length != 32 || id.Any(c => !(c is >= '0' and <= '9' or >= 'a' and <= 'f'))) throw new IOException("Original save record name is invalid.");
            using var stream = new FileStream(OpenHandle(path, false, false), FileAccess.Read, 4096, false);
            if (stream.Length > 16384) throw new IOException("Original save record exceeds its limit.");
            var record = JsonSerializer.Deserialize<SaveRecord>(stream, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? throw new IOException("Original save record is invalid.");
            if (record.Version != 1 || record.ProjectId != project.ProjectId || !Digest(record.OriginalSha256 ?? "") || !Digest(record.ReplacementSha256 ?? "") || record.Backup != id + ".bin") throw new IOException("Original save record changed.");
            _ = Parts(record.Path);
            var donePath = Path.Combine(backups, id + ".done");
            if (File.Exists(donePath))
            {
                using var done = new FileStream(OpenHandle(donePath, false, false), FileAccess.Read, 4096, false);
                if (done.Length > 4096) throw new IOException("Original save completion is invalid.");
                using var doc = JsonDocument.Parse(done); var completion = doc.RootElement;
                var result = completion.GetProperty("sha256").GetString();
                if (completion.GetProperty("version").GetInt32() != 1 || completion.GetProperty("id").GetString() != id || (result != record.OriginalSha256 && result != record.ReplacementSha256)) throw new IOException("Original save completion changed.");
                yield return null;
                continue;
            }
            yield return (id, record);
        }
    }
    static void MarkComplete(string backups, string id, string sha256)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { version = 1, id, sha256 });
        using var done = new FileStream(Path.Combine(backups, id + ".done"), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough);
        done.Write(bytes); done.Flush(true);
    }
    static bool Digest(string? value) => value is { Length: 64 } && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    static string Hash(byte[] value) => Convert.ToHexString(SHA256.HashData(value)).ToLowerInvariant();
    static Snapshot SnapshotOf(FileStream file)
    {
        if (file.Length > MaximumBytes) throw new IOException("Project file exceeds its size limit.");
        file.Position = 0; var bytes = new byte[checked((int)file.Length)]; file.ReadExactly(bytes); return new Snapshot(bytes, Hash(bytes));
    }
    internal static string[] Parts(string relative)
    {
        if (string.IsNullOrEmpty(relative) || relative.Length > 32760 || relative.Contains('\\')) throw new ArgumentException("Invalid project path.");
        var parts = relative.Split('/');
        foreach (var part in parts)
        {
            if (part.Length == 0 || part is "." or ".." || part.EndsWith(' ') || part.EndsWith('.') || part.Any(c => c < 32 || "<>:\"|?*".Contains(c))) throw new ArgumentException("Invalid project path.");
            var stem = part.Split('.')[0].ToUpperInvariant();
            if (stem is "CON" or "PRN" or "AUX" or "NUL" || (stem.Length == 4 && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal)) && (stem[3] is >= '1' and <= '9' or '¹' or '²' or '³'))) throw new ArgumentException("Invalid project path.");
        }
        return parts;
    }
    [SupportedOSPlatform("windows")]
    Opened Open(string relative, bool write)
    {
        var parts = Parts(relative); var handles = new List<SafeFileHandle>();
        try
        {
            // Hold every ancestor from the volume root down, so a directory
            // cannot be replaced between the path checks and the file open.
            var ancestors = new Stack<string>();
            for (var dir = project.Workspace; !string.IsNullOrEmpty(dir); dir = Path.GetDirectoryName(dir)) ancestors.Push(dir);
            var current = "";
            while (ancestors.Count != 0) { current = ancestors.Pop(); handles.Add(OpenHandle(current, true, false)); }
            for (var i = 0; i < parts.Length - 1; i++) { current = Path.Combine(current, parts[i]); handles.Add(OpenHandle(current, true, false)); }
            var target = Path.Combine(current, parts[^1]); var handle = OpenHandle(target, false, write);
            try { return new Opened(target, handles, new FileStream(handle, write ? FileAccess.ReadWrite : FileAccess.Read, 4096, false)); }
            catch { handle.Dispose(); throw; }
        }
        catch { foreach (var handle in handles) handle.Dispose(); throw; }
    }
    internal static IDisposable LockAncestors(string path)
    {
        var pending = new Stack<string>(); var handles = new List<SafeFileHandle>();
        try
        {
            for (var directory = path; !string.IsNullOrEmpty(directory); directory = Path.GetDirectoryName(directory)) pending.Push(directory);
            while (pending.Count != 0) handles.Add(OpenHandle(pending.Pop(), true, false));
            return new DirectoryLease(handles);
        }
        catch { foreach (var handle in handles) handle.Dispose(); throw; }
    }
    internal static SafeFileHandle OpenHandle(string path, bool directory, bool write)
    {
        var handle = CreateFileW(path, directory ? ReadAttributes : GenericRead | (write ? GenericWrite : 0), directory ? ShareRead | ShareWrite : ShareRead, IntPtr.Zero, OpenExisting, OpenReparsePoint | (directory ? BackupSemantics : 0), IntPtr.Zero);
        if (handle.IsInvalid) { var error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
        if (!GetFileInformationByHandle(handle, out var info) || (info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory || (!directory && info.Links != 1))
        { handle.Dispose(); throw new IOException("Project path is a link, hard link, or has the wrong type."); }
        return handle;
    }
    sealed class Opened : IDisposable
    {
        readonly List<SafeFileHandle> directories; public FileStream Stream { get; } public string Path { get; }
        public Opened(string path, List<SafeFileHandle> directories, FileStream stream) { Path = path; this.directories = directories; Stream = stream; }
        public void Dispose() { Stream.Dispose(); foreach (var directory in directories) directory.Dispose(); }
    }
    sealed class DirectoryLease : IDisposable
    {
        readonly List<SafeFileHandle> handles;
        public DirectoryLease(List<SafeFileHandle> handles) { this.handles = handles; }
        public void Dispose() { foreach (var handle in handles) handle.Dispose(); }
    }
    sealed class OpenDirectoryLease : IDisposable
    {
        readonly List<SafeFileHandle> handles; public string Path { get; }
        public OpenDirectoryLease(string path, List<SafeFileHandle> handles) { Path = path; this.handles = handles; }
        public void Dispose() { foreach (var handle in handles) handle.Dispose(); }
    }
    [StructLayout(LayoutKind.Sequential)] struct FileInformation { public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [StructLayout(LayoutKind.Sequential)] readonly struct FileIdentity : IEquatable<FileIdentity>
    {
        readonly ulong volume, low, high;
        public bool Equals(FileIdentity other) => volume == other.volume && low == other.low && high == other.high;
        public override bool Equals(object? value) => value is FileIdentity other && Equals(other);
        public override int GetHashCode() => HashCode.Combine(volume, low, high);
        public static bool operator ==(FileIdentity left, FileIdentity right) => left.Equals(right);
        public static bool operator !=(FileIdentity left, FileIdentity right) => !left.Equals(right);
        public bool Valid => low != 0 || high != 0;
    }
    static FileIdentity IdentityOf(SafeFileHandle handle)
    {
        if (!GetFileInformationByHandleEx(handle, 18, out var identity, (uint)Marshal.SizeOf<FileIdentity>())) throw new Win32Exception(Marshal.GetLastWin32Error());
        if (!identity.Valid) throw new IOException("The filesystem cannot confirm the original file identity.");
        return identity;
    }
    sealed class IdentifiedFile : IDisposable
    {
        public string Path { get; } public string Sha256 { get; } public SafeFileHandle Handle { get; private set; } public FileIdentity Identity { get; }
        public IdentifiedFile(string path, string sha256, SafeFileHandle handle, FileIdentity identity) { Path = path; Sha256 = sha256; Handle = handle; Identity = identity; }
        public IdentifiedFile Transfer(string sha256) { var handle = Handle; Handle = null!; return new IdentifiedFile(Path, sha256, handle, Identity); }
        public void Dispose() => Handle?.Dispose();
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass, out FileIdentity information, uint size);
}

// One-time capabilities are confined to a single inherited broker session.
// Exhaustion fails before dispatch; no live editor lease is silently evicted.
internal sealed class WindowsFileLeases<T> : IDisposable where T : IDisposable
{
    readonly Dictionary<string, T> entries = new(StringComparer.Ordinal); readonly int limit; bool closed;
    internal WindowsFileLeases(int limit) { if (limit < 1) throw new ArgumentOutOfRangeException(nameof(limit)); this.limit = limit; }
    internal string Add(T entry)
    {
        lock (entries) { if (closed || entries.Count >= limit) throw new IOException("Original file identity capacity is unavailable."); var token = Guid.NewGuid().ToString("D"); entries.Add(token, entry); return token; }
    }
    internal T Take(string token)
    {
        lock (entries) { if (closed || token == null || !entries.Remove(token, out var entry)) throw new IOException("Original file identity is unavailable."); return entry; }
    }
    public void Dispose() { lock (entries) { if (closed) return; closed = true; foreach (var entry in entries.Values) entry.Dispose(); entries.Clear(); } }
}
internal sealed class WindowsProjectConflictException : IOException
{
    internal WindowsProjectConflictException(string message) : base(message) { }
}
internal sealed class WindowsProjectDeniedException : IOException
{
    internal WindowsProjectDeniedException(string message, Exception inner) : base(message, inner) { }
}
