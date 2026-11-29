using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

internal interface IWindowsDraftFiles
{
    string[] List(); byte[] Read(string name); object Manifest(); object Check(string uri, bool target); object Baseline(string uri, string text);
    object Commit(string target, string request, byte[] bytes, JsonElement expected);
}

// Fixed original draft directory and a/b snapshot names; no request can choose a
// host path. A retained pending file always blocks a subsequent mutation.
[SupportedOSPlatform("windows")]
internal sealed class WindowsDraftFiles : IWindowsDraftFiles
{
    readonly WindowsLocalProject project; readonly WindowsProjectFiles files; readonly string directory;
    static readonly Regex Pending = new("^\\.pending-[a-f0-9-]+$", RegexOptions.CultureInvariant);
    internal WindowsDraftFiles(WindowsProjectFiles files) { this.files = files; project = files.Project; directory = Path.Combine(project.Profile, "ynx-draft-recovery-v1"); }
    T InDirectory<T>(Func<string, T> action)
    {
        using var profile = WindowsProjectFiles.LockAncestors(project.Profile);
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        // Existing Node-created draft directories may safely inherit the
        // already-verified private profile ACL; never rewrite their ACL.
        if (Directory.Exists(directory)) WindowsLocalProject.CheckPrivateDirectory(directory, user, requireProtected: false);
        else WindowsLocalProject.CreatePrivateDirectory(directory, user, allowExisting: true);
        using var lease = WindowsProjectFiles.LockAncestors(directory);
        WindowsLocalProject.CheckPrivateDirectory(directory, user, requireProtected: false);
        return action(directory);
    }
    static bool ValidName(string name) => name is "a.json" or "b.json" || name.Length <= 255 && Pending.IsMatch(name);
    static string[] Names(string dir)
    {
        var names = new List<string>();
        foreach (var path in Directory.EnumerateFileSystemEntries(dir))
        {
            var name = Path.GetFileName(path);
            if (name.Equals("a.json", StringComparison.OrdinalIgnoreCase)) name = "a.json";
            else if (name.Equals("b.json", StringComparison.OrdinalIgnoreCase)) name = "b.json";
            else if (!Pending.IsMatch(name)) continue;
            if (names.Count >= 1024 || names.Contains(name, StringComparer.Ordinal)) throw new IOException("Draft directory inventory is invalid.");
            names.Add(name);
        }
        return names.OrderBy(name => name, StringComparer.Ordinal).ToArray();
    }
    public string[] List() => InDirectory(Names);
    public object Manifest() => InDirectory(dir => {
        using var commitLease = AcquireCommitLease(dir);
        var names = Names(dir);
        if (names.Count(name => Pending.IsMatch(name)) > 8) throw new IOException("Interrupted draft backups were kept for review.");
        return new { records = names.Select(name => new { name, sha256 = WindowsDraftSnapshot.Hash(ReadCore(Path.Combine(dir, name))) }).ToArray() };
    });
    public byte[] Read(string name)
    {
        if (!ValidName(name)) throw new ArgumentException("Invalid original draft record name.");
        return InDirectory(dir => ReadCore(Path.Combine(dir, name)));
    }
    static FileStream OpenPrivate(string path, bool delete = false)
    {
        var handle = CreateFileW(path, 0x80000000u | (delete ? 0x00010000u : 0), delete ? 0u : 1u, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
        if (handle.IsInvalid) { var error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
        try
        {
            if (!GetFileInformationByHandle(handle, out var info) || info.Links != 1 || (info.Attributes & (0x400 | 0x10)) != 0) throw new IOException("Original draft record identity is unsafe.");
            var file = new FileStream(handle, FileAccess.Read, 4096, false); handle = null!;
            try { WindowsWorkbenchUiStore.CheckPrivateFile(file); return file; } catch { file.Dispose(); throw; }
        }
        finally { handle?.Dispose(); }
    }
    static byte[] Contents(FileStream file)
    {
        if (file.Length > WindowsDraftSnapshot.MaxArchive) throw new IOException("Original draft record exceeds its limit.");
        var bytes = new byte[checked((int)file.Length)]; file.ReadExactly(bytes); return bytes;
    }
    static byte[] ReadCore(string path) { using var file = OpenPrivate(path); return Contents(file); }
    // A stable private file provides an OS-held lease across independent host
    // processes. The handle closes on crash; the lock file itself is retained.
    internal static FileStream AcquireCommitLease(string dir)
    {
        var handle = CreateFileW(Path.Combine(dir, ".commit.lock"), 0xc0000000, 0, IntPtr.Zero, 4, 0x00200000, IntPtr.Zero);
        if (handle.IsInvalid) { var error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
        try
        {
            if (!GetFileInformationByHandle(handle, out var info) || info.Links != 1 || (info.Attributes & (0x400 | 0x10)) != 0) throw new IOException("Original draft commit lease identity is unsafe.");
            var file = new FileStream(handle, FileAccess.ReadWrite, 1, false); handle = null!;
            try { WindowsWorkbenchUiStore.CheckPrivateFile(file); return file; } catch { file.Dispose(); throw; }
        }
        finally { handle?.Dispose(); }
    }
    public object Commit(string target, string request, byte[] bytes, JsonElement expected)
    {
        if (target is not ("a.json" or "b.json") || !Guid.TryParseExact(request, "D", out var id) || id.ToString("D") != request || bytes.Length > WindowsDraftSnapshot.MaxArchive || expected.ValueKind != JsonValueKind.Array) throw new ArgumentException("Invalid draft commit.");
        return InDirectory(dir => {
            using var commitLease = AcquireCommitLease(dir);
            var names = Names(dir); if (names.Any(name => Pending.IsMatch(name))) throw new IOException("Original interrupted draft record needs review.");
            var manifest = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var item in expected.EnumerateArray())
            {
                var name = item.GetProperty("name").GetString(); var sha = item.GetProperty("sha256").GetString();
                if (name is not ("a.json" or "b.json") || sha?.Length != 64 || !sha.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f') || !manifest.TryAdd(name, sha)) throw new IOException("Original draft manifest is invalid.");
            }
            if (!names.SequenceEqual(manifest.Keys.OrderBy(name => name, StringComparer.Ordinal))) throw new IOException("Original draft inventory changed.");
            long previous = 0; var generations = new Dictionary<long, string>();
            foreach (var name in names)
            {
                var existing = ReadCore(Path.Combine(dir, name));
                if (WindowsDraftSnapshot.Hash(existing) != manifest[name]) throw new IOException("Original draft record changed.");
                var existingGeneration = WindowsDraftSnapshot.Validate(existing, project.Workspace, uri => Resolve(uri));
                var existingHash = WindowsDraftSnapshot.Hash(existing);
                if (generations.TryGetValue(existingGeneration, out var earlier) && earlier != existingHash) throw new IOException("Conflicting original draft snapshots were retained.");
                generations[existingGeneration] = existingHash; previous = Math.Max(previous, existingGeneration);
            }
            var generation = WindowsDraftSnapshot.Validate(bytes, project.Workspace, uri => Resolve(uri));
            if (generation != previous + 1 || target != (generation % 2 == 1 ? "a.json" : "b.json")) throw new IOException("Draft generation changed.");
            var pending = Path.Combine(dir, ".pending-" + request); var destination = Path.Combine(dir, target);
            using (var output = new FileStream(pending, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { output.Write(bytes); output.Flush(true); }
            if (WindowsDraftSnapshot.Hash(ReadCore(pending)) != WindowsDraftSnapshot.Hash(bytes)) throw new IOException("Pending draft record changed.");
            if (!manifest.ContainsKey(target)) File.Move(pending, destination);
            else
            {
                var backup = Path.Combine(dir, ".pending-" + Guid.NewGuid().ToString("D"));
                File.Replace(pending, destination, backup, false);
                // Delete only the exact handle of our redundant backup, after
                // both the replaced original and new snapshot are verified.
                using var original = OpenPrivate(backup, delete: true);
                if (WindowsDraftSnapshot.Hash(Contents(original)) != manifest[target] || WindowsDraftSnapshot.Hash(ReadCore(destination)) != WindowsDraftSnapshot.Hash(bytes)) throw new IOException("Draft replacement is unresolved; original backup was retained.");
                var disposition = new FileDisposition { Delete = true };
                if (!SetFileInformationByHandle(original.SafeFileHandle, 4, ref disposition, 1)) throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            if (WindowsDraftSnapshot.Hash(ReadCore(destination)) != WindowsDraftSnapshot.Hash(bytes)) throw new IOException("Draft commit was not confirmed.");
            return new { saved = true, generation, sha256 = WindowsDraftSnapshot.Hash(bytes) };
        });
    }
    // Resolve the URI independently of the untrusted backend. Only a project
    // file, the two original profile settings, or an untitled draft is valid.
    (string? Relative, string? ProfileName) Resolve(string uri)
    {
        if (uri == null || uri.Length > 8192) throw new ArgumentException("Invalid draft location.");
        if (uri.StartsWith("file:///", StringComparison.OrdinalIgnoreCase) && uri.Length >= 12 && char.IsAsciiLetter(uri[8]) && uri.Substring(9, 3).Equals("%3a", StringComparison.OrdinalIgnoreCase)) uri = uri[..9] + ":" + uri[12..];
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var parsed) || parsed.Query != "" || parsed.Fragment != "" || parsed.UserInfo != "") throw new IOException("Invalid draft location.");
        if (parsed.Scheme.Equals("untitled", StringComparison.OrdinalIgnoreCase)) return (null, null);
        if (!parsed.IsFile) throw new IOException("Draft is outside this project.");
        var path = Path.GetFullPath(parsed.LocalPath);
        foreach (var name in new[] { "settings.json", "keybindings.json" }) if (path.Equals(Path.Combine(project.Profile, name), StringComparison.OrdinalIgnoreCase)) return (null, name);
        var relative = Path.GetRelativePath(project.Workspace, path);
        if (Path.IsPathFullyQualified(relative) || relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) || relative == ".") throw new IOException("Draft is outside this project.");
        relative = relative.Replace('\\', '/'); _ = WindowsProjectFiles.Parts(relative); return (relative, null);
    }
    public object Check(string uri, bool target)
    {
        var resolved = Resolve(uri); if (!target) return new { valid = true };
        if (resolved.ProfileName != null)
        {
            using var profile = WindowsProjectFiles.LockAncestors(project.Profile); _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
            try { using var file = OpenPrivate(Path.Combine(project.Profile, resolved.ProfileName)); }
            catch (Exception error) when (Missing(error)) { }
            return new { valid = true };
        }
        if (resolved.Relative == null) return new { valid = true };
        try { if (files.Stat(resolved.Relative).Directory) throw new IOException("Draft target is a directory."); }
        catch (Exception error) when (Missing(error))
        {
            var slash = resolved.Relative.LastIndexOf('/'); var parent = slash < 0 ? "" : resolved.Relative[..slash];
            if (!files.Stat(parent).Directory) throw new IOException("Draft parent is unavailable.");
        }
        return new { valid = true };
    }
    public object Baseline(string uri, string text)
    {
        if (text == null || Encoding.UTF8.GetByteCount(text) > WindowsDraftSnapshot.MaxDraft) throw new ArgumentException("Draft baseline exceeds its limit.");
        var resolved = Resolve(uri); if (resolved.Relative == null && resolved.ProfileName == null) return new { hash = (string?)null, exists = false };
        _ = Check(uri, true);
        try
        {
            byte[] bytes;
            if (resolved.Relative != null) bytes = files.ReadExisting(resolved.Relative).Content;
            else { using var profile = WindowsProjectFiles.LockAncestors(project.Profile); _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId); bytes = ReadCore(Path.Combine(project.Profile, resolved.ProfileName!)); }
            if (bytes.Length > WindowsDraftSnapshot.MaxDraft) throw new IOException("Draft baseline exceeds its limit.");
            static string Normalize(string value) => (value.StartsWith('\ufeff') ? value[1..] : value).Replace("\r\n", "\n", StringComparison.Ordinal);
            return new { hash = Normalize(Encoding.UTF8.GetString(bytes)) == Normalize(text) ? WindowsDraftSnapshot.Hash(bytes) : null, exists = true };
        }
        catch (Exception error) when (Missing(error)) { return new { hash = (string?)null, exists = false }; }
    }
    static bool Missing(Exception error) => error is FileNotFoundException or DirectoryNotFoundException || error is Win32Exception win && win.NativeErrorCode is 2 or 3;
    [StructLayout(LayoutKind.Sequential)] struct FileInformation { public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [StructLayout(LayoutKind.Sequential)] struct FileDisposition { [MarshalAs(UnmanagedType.U1)] public bool Delete; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool SetFileInformationByHandle(SafeFileHandle handle, int informationClass, ref FileDisposition information, uint size);
}
