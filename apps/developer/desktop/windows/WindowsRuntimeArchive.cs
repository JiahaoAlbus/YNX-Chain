using System;
using System.Collections.Generic;
using System.Formats.Tar;
using System.IO;
using System.Linq;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace YNXDeveloper;

// Extract only authenticated, bounded regular files into a new private staging
// directory. The staging directory is retained on failure and never activated.
internal static class WindowsRuntimeArchive
{
    internal sealed record Pin(string ArchiveSha256, string TreeSha256, string ManifestSha256, string LockSha256);
    sealed record Entry(bool Directory, int Mode, string Digest);
    static string Hash(Stream input) => Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant();
    static string HashFile(string name) { using var input = new FileStream(name, FileMode.Open, FileAccess.Read, FileShare.Read); return Hash(input); }

    internal static string Extract(string archive, string privateParent, Pin pin)
    {
        foreach (var hash in new[] { pin.ArchiveSha256, pin.TreeSha256, pin.ManifestSha256, pin.LockSha256 })
            if (hash.Length != 64 || hash.Any(c => !(c is >= '0' and <= '9' or >= 'a' and <= 'f'))) throw new IOException("Invalid runtime digest.");
        using var input = new FileStream(archive, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (input.Length > 4L * 1024 * 1024 * 1024 || Hash(input) != pin.ArchiveSha256) throw new IOException("Bundled runtime archive changed.");
        var volume = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(privateParent)) ?? throw new IOException("Runtime staging volume unavailable."));
        if (volume.AvailableFreeSpace < input.Length + 2L * 1024 * 1024 * 1024) throw new IOException("Insufficient space for the runtime and the 2 GiB reserve.");
        input.Position = 0;
        // Caller must supply an already verified private parent. Random staging
        // is never promoted or reused merely because a prior extraction exists.
        var staging = Path.Combine(privateParent, "ynx-runtime-" + Guid.NewGuid().ToString("N"));
        if (OperatingSystem.IsWindows()) { if (!CreateDirectoryW(staging, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error()); }
        else { if (Directory.Exists(staging)) throw new IOException("Runtime staging already exists."); Directory.CreateDirectory(staging); }
        var entries = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        long total = 0; var count = 0;
        using (var tar = new TarReader(input, leaveOpen: true))
        {
            TarEntry? item;
            while ((item = tar.GetNextEntry()) != null)
            {
                if (++count > 100000) throw new IOException("Runtime archive contains too many entries.");
                var name = Name(item.Name);
                if (name == "") { if (item.EntryType != TarEntryType.Directory) throw new IOException("Invalid archive root."); continue; }
                var directory = item.EntryType == TarEntryType.Directory;
                if (!directory && item.EntryType != TarEntryType.RegularFile && item.EntryType != TarEntryType.V7RegularFile) throw new IOException("Runtime archive contains a link or unsupported entry.");
                if (entries.ContainsKey(name)) throw new IOException("Runtime archive contains duplicate paths.");
                var parent = name.LastIndexOf('/');
                if (parent >= 0 && (!entries.TryGetValue(name[..parent], out var parentEntry) || !parentEntry.Directory)) throw new IOException("Runtime archive directory is missing or out of order.");
                var destination = Path.Combine(staging, name.Replace('/', Path.DirectorySeparatorChar));
                if (directory) { Directory.CreateDirectory(destination); entries.Add(name, new Entry(true, 0, "")); continue; }
                if (item.Length < 0 || item.Length > 128L * 1024 * 1024 || (total += item.Length) > 4L * 1024 * 1024 * 1024) throw new IOException("Runtime archive exceeds its expanded size limit.");
                using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                { (item.DataStream ?? throw new IOException("Runtime archive data is missing.")).CopyTo(output); output.Flush(true); }
                var info = new FileInfo(destination); if (info.Length != item.Length) throw new IOException("Runtime archive file length changed.");
                entries.Add(name, new Entry(false, (int)item.Mode & 511, HashFile(destination)));
            }
        }
        using var tree = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        void Walk(string parent)
        {
            var prefix = parent == "" ? "" : parent + "/";
            foreach (var entry in entries.Where(pair => pair.Key.StartsWith(prefix, StringComparison.Ordinal) && pair.Key.IndexOf('/', prefix.Length) < 0).OrderBy(pair => pair.Key, StringComparer.Ordinal))
            {
                if (entry.Key == "YNX-COMPOSED-RUNTIME.json") continue;
                var line = entry.Value.Directory ? $"directory:{entry.Key}\n" : $"file:{entry.Key}:{entry.Value.Mode}:{entry.Value.Digest}\n";
                tree.AppendData(Encoding.UTF8.GetBytes(line)); if (entry.Value.Directory) Walk(entry.Key);
            }
        }
        Walk("");
        if (Convert.ToHexString(tree.GetHashAndReset()).ToLowerInvariant() != pin.TreeSha256) throw new IOException("Runtime tree does not match its producer pin.");
        var verifiedCount = 0;
        void VerifyExtracted(string directory, string relative)
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(directory))
            {
                var name = relative == "" ? Path.GetFileName(path) : relative + "/" + Path.GetFileName(path);
                var attributes = File.GetAttributes(path);
                if (!entries.TryGetValue(name, out var expected) || (attributes & FileAttributes.ReparsePoint) != 0 ||
                    expected.Directory != ((attributes & FileAttributes.Directory) != 0)) throw new IOException("Extracted runtime inventory changed.");
                verifiedCount++;
                if (expected.Directory) VerifyExtracted(path, name);
                else if (HashFile(path) != expected.Digest) throw new IOException("Extracted runtime file changed.");
            }
        }
        VerifyExtracted(staging, ""); if (verifiedCount != entries.Count) throw new IOException("Extracted runtime entry is missing.");
        var manifestPath = Path.Combine(staging, "YNX-COMPOSED-RUNTIME.json"); var lockPath = Path.Combine(staging, "package-lock.json");
        if (!entries.TryGetValue("YNX-COMPOSED-RUNTIME.json", out var manifestEntry) || manifestEntry.Directory || manifestEntry.Digest != pin.ManifestSha256 ||
            !entries.TryGetValue("package-lock.json", out var lockEntry) || lockEntry.Directory || lockEntry.Digest != pin.LockSha256)
            throw new IOException("Runtime manifest or lock does not match its producer pin.");
        using (var manifest = File.OpenRead(manifestPath))
        {
            if (manifest.Length > 1024 * 1024) throw new IOException("Runtime manifest exceeds its limit.");
            using var doc = JsonDocument.Parse(manifest); var root = doc.RootElement;
            if (root.GetProperty("kind").GetString() != "ynx-theia" || root.GetProperty("version").GetString() != "1.76.0" || root.GetProperty("architecture").GetString() != "win32-x64" ||
                root.GetProperty("treeSha256").GetString() != pin.TreeSha256 || root.GetProperty("lockSha256").GetString() != pin.LockSha256 ||
                root.GetProperty("entry").GetString() != "lib/backend/main.js" || root.GetProperty("frontend").GetString() != "lib/frontend/index.html") throw new IOException("Runtime manifest identity changed.");
        }
        if (!File.Exists(Path.Combine(staging, "lib", "backend", "main.js")) || !File.Exists(Path.Combine(staging, "lib", "frontend", "index.html")) || !File.Exists(lockPath)) throw new IOException("Runtime entry is missing.");
        return staging;
    }
    static string Name(string raw)
    {
        while (raw.StartsWith("./", StringComparison.Ordinal)) raw = raw[2..];
        raw = raw.TrimEnd('/'); if (raw == "." || raw == "") return "";
        foreach (var part in raw.Split('/'))
        {
            if (part.Length == 0 || part is "." or ".." || part.EndsWith(' ') || part.EndsWith('.') || part.Any(c => c < 32 || "\\<>:\"|?*".Contains(c))) throw new IOException("Unsafe runtime archive path.");
            var stem = part.Split('.')[0].ToUpperInvariant();
            if (stem is "CON" or "PRN" or "AUX" or "NUL" || (stem.Length == 4 && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal)) && stem[3] is >= '1' and <= '9')) throw new IOException("Reserved runtime archive path.");
        }
        return raw;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateDirectoryW(string path, IntPtr attributes);
}
