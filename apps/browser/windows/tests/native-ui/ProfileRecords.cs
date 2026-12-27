using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const int SharingViolation = unchecked((int)0x80070020);
    int observedRecordSharingConflicts;

    // Hold the same file object for sizing and reading. State and bookmarks
    // are replaced atomically. History and downloads append to a live write
    // handle, so sharing just Read would conflict in *both* directions.
    static FileStream? OpenObservedRecord(string path, bool log, Func<int, bool> backoff)
    {
        var share = FileShare.Read | FileShare.Delete;
        if (log) share |= FileShare.Write;
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                try { Regular(path, false); }
                catch (FileNotFoundException) when (attempt == 0) { return null; }
                return new FileStream(path, FileMode.Open, FileAccess.Read, share);
            }
            catch (IOException ex) when (ex.HResult == SharingViolation && attempt < 4)
            {
                // Retrying is only possible BEFORE any bytes have been read.
                if (!backoff(20 << attempt)) throw;
            }
        }
    }

    bool RecordBackoff(int milliseconds)
    {
        Metric("profileRecordSharingConflicts", ++observedRecordSharingConflicts);
        if (expired || watch.ElapsedMilliseconds + milliseconds >= phaseEnd) return false;
        Thread.Sleep(milliseconds);
        return !expired && watch.ElapsedMilliseconds < phaseEnd;
    }

    static byte[] ReadBoundedRecord(Stream input, int limit, string sizeError)
    {
        long length = input.Length;
        Require(length < limit, sizeError);
        Require(length > 0, "EmptyRecordFile");
        var bytes = new byte[checked((int)length)];
        input.ReadExactly(bytes);
        Require(input.Length == length, sizeError == "StateFileTooLarge" ? "StateSizeChanged" : "RecordSizeChanged");
        return bytes;
    }

    static JsonElement[] ParseProfileRows(byte[] bytes, bool log)
    {
        // Do not join lines into an array: one line must be exactly one
        // complete object, including its terminator from WriteRecord.
        var rows = new List<JsonElement>();
        if (log)
        {
            for (int start = 0; start < bytes.Length;)
            {
                int end = Array.IndexOf(bytes, (byte)'\n', start);
                Require(end >= 0, "UnterminatedRecord");
                using var line = JsonDocument.Parse(bytes.AsMemory(start, end - start));
                rows.Add(line.RootElement.Clone());
                start = end + 1;
            }
        }
        else
        {
            using var state = JsonDocument.Parse(bytes);
            Require(state.RootElement.ValueKind == JsonValueKind.Array, "UnexpectedStateFormat");
            rows.AddRange(state.RootElement.Clone().EnumerateArray());
        }
        // Same four typed fields as the application's recovery reader.
        foreach (var row in rows)
            Require(row.ValueKind == JsonValueKind.Object && row.EnumerateObject().Count() == 4 &&
                row.TryGetProperty("Id", out var id) && id.ValueKind == JsonValueKind.String && id.TryGetGuid(out _) &&
                row.TryGetProperty("Title", out var title) && title.ValueKind == JsonValueKind.String && title.GetString() != null &&
                row.TryGetProperty("Url", out var url) && url.ValueKind == JsonValueKind.String && url.GetString() != null &&
                row.TryGetProperty("Private", out var privacy) && (privacy.ValueKind is JsonValueKind.True or JsonValueKind.False),
                "UnexpectedRecordFormat");
        return rows.ToArray();
    }

    JsonElement[]? ReadProfileRows(string name, int byteLimit)
    {
        bool log = name is "history.jsonl" or "downloads.jsonl" or BookmarkLog;
        Require(log || name == "state.json", "UnrecognizedRecord");
        string path = Path.Combine(profile, name);
        try
        {
            Regular(profile, true);
            byte[] bytes;
            using (var input = OpenObservedRecord(path, log, RecordBackoff))
            {
                if (input == null) return null;
                bytes = ReadBoundedRecord(input, byteLimit, log ? "RecordFileTooLarge" : "StateFileTooLarge");
                // A rename can replace a regular path. Reject loss, redirection
                // or a directory; never stitch its new contents onto this handle.
                Regular(path, false);
            }
            return ParseProfileRows(bytes, log);
        }
        catch (Exception ex) when (ex is IOException or JsonException or InvalidOperationException)
        {
            // The outer UI wait retries many transient UI errors. A short read,
            // corrupt business record or exhausted share conflict is terminal.
            throw new Rejected(Reason(ex));
        }
    }

    // Disposable Windows runner only, after Preflight. No profile, browser,
    // network or user content. Exercise real sharing, rename and line framing.
    void CheckProfileObserver()
    {
        string scratch = Path.Combine(output, "observer-" + Guid.NewGuid().ToString("N"));
        MustBeAbsent(scratch);
        Directory.CreateDirectory(scratch);
        Regular(scratch, true);
        string path = Path.Combine(scratch, "sample");
        string staged = Path.Combine(scratch, "replacement");
        string retired = Path.Combine(scratch, "retired");
        const string sample = """{"Id":"00000000-0000-0000-0000-000000000001","Url":"https://qa.invalid/","Title":"QA","Private":false}""";
        static bool UnexpectedConflict(int _) => throw new Rejected("ObserverUnexpectedConflict");
        try
        {
            File.WriteAllText(path, "[]");
            File.WriteAllText(staged, "[" + sample + "]");
            using (var old = OpenObservedRecord(path, false, UnexpectedConflict) ?? throw new Rejected("ObserverMissingState"))
            {
                // Exercise rename sharing on a held source without depending
                // on overwrite semantics for an open destination on every FS.
                File.Move(path, retired);
                File.Move(staged, path, true);
                Require(!old.CanWrite && ParseProfileRows(ReadBoundedRecord(old, 512, "ObserverSize"), false).Length == 0,
                    "ObserverMixedStateVersions");
            }
            int conflicts = 0;
            using (var held = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.None))
            using (var current = OpenObservedRecord(path, false, delay =>
            {
                conflicts++;
                held.Dispose();
                return delay == 20 && conflicts == 1;
            }) ?? throw new Rejected("ObserverMissingReplacement"))
                Require(conflicts == 1 && ParseProfileRows(ReadBoundedRecord(current, 512, "ObserverSize"), false).Length == 1,
                    "ObserverReplacementReadFailed");

            File.WriteAllText(path, sample + Environment.NewLine);
            using (var reader = OpenObservedRecord(path, true, UnexpectedConflict) ?? throw new Rejected("ObserverMissingLog"))
            using (var writer = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read))
            {
                writer.Write(Encoding.UTF8.GetBytes(sample));
                writer.Flush();
                try
                {
                    ParseProfileRows(ReadBoundedRecord(reader, 512, "ObserverSize"), true);
                    throw new Rejected("ObserverAcceptedUnterminatedLog");
                }
                catch (Rejected ex) when (ex.Message == "UnterminatedRecord") { }
                writer.Write(Encoding.UTF8.GetBytes(Environment.NewLine));
                writer.Flush();
                using var next = OpenObservedRecord(path, true, UnexpectedConflict) ?? throw new Rejected("ObserverLostLog");
                Require(!next.CanWrite && ParseProfileRows(ReadBoundedRecord(next, 512, "ObserverSize"), true).Length == 2,
                    "ObserverInvalidAppend");
            }
            File.WriteAllText(staged, "[{");
            File.Move(staged, path, true);
            using var invalid = OpenObservedRecord(path, false, UnexpectedConflict) ?? throw new Rejected("ObserverMissingCorruptSample");
            try
            {
                ParseProfileRows(ReadBoundedRecord(invalid, 512, "ObserverSize"), false);
                throw new Rejected("ObserverAcceptedCorruptState");
            }
            catch (JsonException) { }

            // Force a short read and an exact-bound rejection without a race.
            using var shortInput = new MemoryStream(new byte[8]) { Position = 1 };
            try
            {
                ReadBoundedRecord(shortInput, 9, "ObserverSize");
                throw new Rejected("ObserverAcceptedShortRead");
            }
            catch (EndOfStreamException) { }
            try
            {
                ReadBoundedRecord(shortInput, 8, "ObserverSize");
                throw new Rejected("ObserverAcceptedOversize");
            }
            catch (Rejected ex) when (ex.Message == "ObserverSize") { }
        }
        finally
        {
            File.Delete(staged);
            File.Delete(retired);
            File.Delete(path);
            Directory.Delete(scratch);
        }
        Metric("profileObserverSelfCheck", true);
    }
}
