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
    const uint ShareRead = 1, ShareWrite = 2, OpenExisting = 3, BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    const int MaximumBytes = 16 * 1024 * 1024;
    readonly WindowsLocalProject project;
    internal sealed record Snapshot(byte[] Content, string Sha256);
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
    internal string SaveExisting(string relative, string expectedSha256, byte[] content)
    {
        if (content.Length > MaximumBytes || !Digest(expectedSha256)) throw new ArgumentException("Invalid project save input.");
        using var file = Open(relative, true); var original = SnapshotOf(file.Stream);
        if (original.Sha256 != expectedSha256) throw new IOException("Project file changed; the original and editor contents were retained.");
        using var privateProfile = LockAncestors(project.Profile);
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var owner = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var backups = Path.Combine(project.Profile, "ynx-file-save-backups-v1");
        WindowsLocalProject.CreatePrivateDirectory(backups, owner, allowExisting: true);
        var id = Guid.NewGuid().ToString("N"); var backup = Path.Combine(backups, id + ".bin");
        using (var saved = new FileStream(backup, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { saved.Write(original.Content); saved.Flush(true); }
        var metadata = JsonSerializer.SerializeToUtf8Bytes(new { version = 1, projectId = project.ProjectId, path = relative, originalSha256 = original.Sha256, replacementSha256 = Hash(content), backup = id + ".bin" });
        using (var record = new FileStream(Path.Combine(backups, id + ".json"), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { record.Write(metadata); record.Flush(true); }
        file.Stream.Position = 0; file.Stream.Write(content); file.Stream.SetLength(content.Length); file.Stream.Flush(true);
        return Hash(content);
    }
    static bool Digest(string value) => value.Length == 64 && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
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
            try { return new Opened(handles, new FileStream(handle, write ? FileAccess.ReadWrite : FileAccess.Read, 4096, false)); }
            catch { handle.Dispose(); throw; }
        }
        catch { foreach (var handle in handles) handle.Dispose(); throw; }
    }
    static DirectoryLease LockAncestors(string path)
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
    static SafeFileHandle OpenHandle(string path, bool directory, bool write)
    {
        var handle = CreateFileW(path, directory ? ReadAttributes : GenericRead | (write ? GenericWrite : 0), directory ? ShareRead | ShareWrite : ShareRead, IntPtr.Zero, OpenExisting, OpenReparsePoint | (directory ? BackupSemantics : 0), IntPtr.Zero);
        if (handle.IsInvalid) { var error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
        if (!GetFileInformationByHandle(handle, out var info) || (info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory || (!directory && info.Links != 1))
        { handle.Dispose(); throw new IOException("Project path is a link, hard link, or has the wrong type."); }
        return handle;
    }
    sealed class Opened : IDisposable
    {
        readonly List<SafeFileHandle> directories; public FileStream Stream { get; }
        public Opened(List<SafeFileHandle> directories, FileStream stream) { this.directories = directories; Stream = stream; }
        public void Dispose() { Stream.Dispose(); foreach (var directory in directories) directory.Dispose(); }
    }
    sealed class DirectoryLease : IDisposable
    {
        readonly List<SafeFileHandle> handles;
        public DirectoryLease(List<SafeFileHandle> handles) { this.handles = handles; }
        public void Dispose() { foreach (var handle in handles) handle.Dispose(); }
    }
    [StructLayout(LayoutKind.Sequential)] struct FileInformation { public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
}
