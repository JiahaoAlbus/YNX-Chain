using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace YNXBrowser.Windows;

// Offsets refer to one exact copy of the original file. Keeping them lets us
// remove a single confirmed row without rewriting malformed or future records.
internal sealed record LibraryEntry(string Title, string Url, int Offset = -1, int Length = 0);

public partial class MainWindow
{
    const int RecentRecordLimit = 500;
    static readonly UTF8Encoding StrictUtf8 = new(false, true);

    static LibraryEntry? FromLibraryLine(string line)
    {
        try
        {
            var record = ReadRecoveryRecords("[" + line + "]").Single();
            if (record.Private || !AddressPolicy.TryWeb(record.Url, out _)) return null;
            return new(record.Title, record.Url);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) { return null; }
    }

    static bool IsLibraryError(Exception ex) => ex is IOException or UnauthorizedAccessException or
        System.Security.SecurityException or ArgumentException or NotSupportedException or JsonException;

    static List<LibraryEntry> ReadRecent(string path)
    {
        // Read a bounded tail even if the ordinary history spans years.
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        int size = (int)Math.Min(file.Length, 4 * 1024 * 1024);
        bool clipped = file.Seek(-size, SeekOrigin.End) != 0;
        var contents = new byte[size];
        file.ReadExactly(contents);
        return DecodeLibrary(contents, clipped).Take(RecentRecordLimit).ToList();
    }

    static IEnumerable<LibraryEntry> DecodeLibrary(byte[] bytes, bool skipFirst)
    {
        int first = !skipFirst && bytes.Length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf ? 3 : 0;
        int end = bytes.Length;
        while (end > first)
        {
            int last = bytes[end - 1] == '\n' ? end - 1 : end;
            int start = last <= first ? first : Array.LastIndexOf(bytes, (byte)'\n', last - 1, last - first) + 1;
            if (start < first) start = first;
            if (skipFirst && start == first) yield break;
            int length = end - start;
            end = start;
            if (last <= start || last - start > 1024 * 1024) continue;
            string raw;
            try { raw = StrictUtf8.GetString(bytes, start, last - start); }
            catch (DecoderFallbackException) { continue; }
            if (FromLibraryLine(raw) is { } entry)
                yield return entry with { Offset = start, Length = length };
        }
    }

    sealed class Bookmarks(string path)
    {
        const int Capacity = 16 * 1024 * 1024;
        byte[] original = [];
        public List<LibraryEntry> Entries { get; private set; } = [];

        static byte[] Read(FileStream file)
        {
            if (file.Length > Capacity) throw new IOException("Bookmark file too large for safe editing.");
            var bytes = new byte[(int)file.Length];
            file.ReadExactly(bytes);
            return bytes;
        }

        public void Load()
        {
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            Load(Read(file));
        }

        void Load(byte[] bytes)
        {
            original = bytes;
            Entries = DecodeLibrary(bytes, false).ToList();
        }

        public bool Add(TabState page)
        {
            if (page.Private || !AddressPolicy.TryWeb(page.Url, out _)) return false;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            // Exclude other writers for the short compare-and-replace.
            // Never hold the handle while the user reviews a deletion.
            using var input = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read | FileShare.Delete);
            Load(Read(input));
            if (Entries.Any(entry => entry.Url == page.Url)) return false;
            var separator = original.Length != 0 && original[^1] != '\n' ? Environment.NewLine : "";
            var line = StrictUtf8.GetBytes(separator + JsonSerializer.Serialize(page) + Environment.NewLine);
            if (line.Length > 1024 * 1024 || original.Length + line.Length > Capacity)
                throw new IOException("Bookmark file limit.");
            byte[] updated = [..original, ..line];
            Replace(updated);
            Load(updated);
            return true;
        }

        public bool Remove(LibraryEntry entry)
        {
            if (!Entries.Contains(entry)) return false;
            using var input = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read | FileShare.Delete);
            if (!original.AsSpan().SequenceEqual(Read(input))) return false;
            int tail = checked(entry.Offset + entry.Length);
            var updated = new byte[original.Length - entry.Length];
            original.AsSpan(0, entry.Offset).CopyTo(updated);
            original.AsSpan(tail).CopyTo(updated.AsSpan(entry.Offset));
            Replace(updated);
            Load(updated);
            return true;
        }

        void Replace(ReadOnlySpan<byte> contents)
        {
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            bool mine = false;
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    mine = true;
                    output.Write(contents);
                    output.Flush(true);
                }
                File.Replace(temp, path, null);
                mine = false;
            }
            finally
            {
                if (mine) File.Delete(temp);
            }
        }
    }
}
