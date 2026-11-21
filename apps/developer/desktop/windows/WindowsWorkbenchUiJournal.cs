using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace YNXDeveloper;

// Project presentation data only. The append-only record and its hash chain
// preserve an interrupted write for review rather than replaying or replacing it.
internal sealed class WindowsWorkbenchUiJournal
{
    const int Limit = 16 * 1024 * 1024, ValueLimit = 1024 * 1024, KeyLimit = 256;
    const string Zero = "0000000000000000000000000000000000000000000000000000000000000000";
    static readonly string[] Keys = { "layout", "perspective-layouts", "keyboard", "commands", "editor-navigation-contribution", "recently-closed-editors", "debug.configurations", "debug:watch", "breakpoints", "mergeEditor/layoutMode" };
    readonly string project, workspaceUri;
    internal WindowsWorkbenchUiJournal(string project, string workspaceUri)
    {
        if (!Guid.TryParseExact(project, "D", out var id) || id.ToString("D") != project || !Uri.TryCreate(workspaceUri, UriKind.Absolute, out var uri) || !uri.IsFile || uri.Query != "" || uri.Fragment != "") throw new ArgumentException("Invalid original UI project binding.");
        this.project = project; this.workspaceUri = workspaceUri;
    }
    sealed record Record(int Version, string Project, string WorkspaceUri, long Sequence, string Key, bool Remove, JsonElement Value, string Previous);
    sealed record Envelope(string Data, string Sha256);
    internal sealed record Result(bool Found, JsonElement? Value);
    sealed record State(Dictionary<string, JsonElement> Entries, long Sequence, string Previous);
    static string Hash(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
    void CheckKey(string key)
    {
        if (key == null || key.Length > 4096 || key.Any(c => c < 32)) throw new IOException("UI key is outside the original project presentation state.");
        foreach (var name in Keys)
        {
            if (key == name || key == "_global_:" + name) return;
            if (!key.EndsWith(":" + name, StringComparison.Ordinal)) continue;
            var prefix = key[..^(name.Length + 1)];
            // Theia's URI serializer escapes the colon in a Windows drive.
            // System.Uri rejects that spelling, so normalize only that exact
            // drive position before comparing the full file URI.
            if (prefix.Length >= 12 && prefix.StartsWith("file:///", StringComparison.OrdinalIgnoreCase) && char.IsAsciiLetter(prefix[8]) && prefix.Substring(9, 3).Equals("%3a", StringComparison.OrdinalIgnoreCase))
                prefix = prefix[..9] + ":" + prefix[12..];
            if (Uri.TryCreate(prefix, UriKind.Absolute, out var uri) && uri.IsFile && uri.Query == "" && uri.Fragment == "")
            {
                var original = new Uri(workspaceUri);
                if (string.Equals(uri.Host, original.Host, StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(Uri.UnescapeDataString(uri.AbsolutePath), Uri.UnescapeDataString(original.AbsolutePath), StringComparison.OrdinalIgnoreCase)) return;
            }
        }
        throw new IOException("UI key is outside the original project presentation state.");
    }
    State Load(Stream stream, bool fresh)
    {
        if (!stream.CanSeek || stream.Length > Limit) throw new IOException("Original UI journal exceeds its limit.");
        if (stream.Length == 0 && !fresh) throw new IOException("Original UI journal is incomplete.");
        stream.Position = 0; var bytes = new byte[checked((int)stream.Length)]; stream.ReadExactly(bytes);
        if (bytes.Length != 0 && bytes[^1] != (byte)'\n') throw new IOException("Original UI journal has an interrupted record.");
        var entries = new Dictionary<string, JsonElement>(StringComparer.Ordinal); var previous = Zero; long sequence = 0;
        string text;
        try { text = new UTF8Encoding(false, true).GetString(bytes); }
        catch (DecoderFallbackException error) { throw new IOException("Original UI journal encoding is damaged.", error); }
        var lines = text.Split('\n');
        for (var index = 0; index < lines.Length - 1; index++)
        {
            var line = lines[index]; if (line.Length == 0) throw new IOException("Original UI journal contains an empty record.");
            Envelope envelope; Record record;
            try
            {
                envelope = JsonSerializer.Deserialize<Envelope>(line) ?? throw new JsonException();
                var payload = Convert.FromBase64String(envelope.Data);
                if (Hash(payload) != envelope.Sha256) throw new IOException("Original UI journal hash changed.");
                record = JsonSerializer.Deserialize<Record>(payload) ?? throw new JsonException();
            }
            catch (Exception error) when (error is JsonException or FormatException or ArgumentNullException) { throw new IOException("Original UI journal is damaged.", error); }
            if (record.Version != 1 || record.Project != project || record.WorkspaceUri != workspaceUri || record.Sequence != sequence + 1 || record.Previous != previous || record.Key == null) throw new IOException("Original UI journal binding changed.");
            CheckKey(record.Key);
            if (record.Remove) entries.Remove(record.Key);
            else
            {
                if (record.Value.ValueKind == JsonValueKind.Undefined || Encoding.UTF8.GetByteCount(record.Value.GetRawText()) > ValueLimit) throw new IOException("Original UI value is invalid.");
                entries[record.Key] = record.Value.Clone();
            }
            if (entries.Count > KeyLimit) throw new IOException("Original UI journal contains too many keys.");
            sequence = record.Sequence; previous = envelope.Sha256;
        }
        return new State(entries, sequence, previous);
    }
    internal Result Get(Stream stream, bool fresh, string key)
    {
        CheckKey(key); var state = Load(stream, fresh);
        return state.Entries.TryGetValue(key, out var value) ? new Result(true, value) : new Result(false, null);
    }
    internal void Flush(Stream stream, bool fresh) => _ = Load(stream, fresh);
    internal void Set(Stream stream, bool fresh, string key, JsonElement value, bool remove)
    {
        CheckKey(key); var state = Load(stream, fresh);
        if (value.ValueKind == JsonValueKind.Undefined || Encoding.UTF8.GetByteCount(value.GetRawText()) > ValueLimit) throw new IOException("UI value exceeds its limit.");
        if (!remove && !state.Entries.ContainsKey(key) && state.Entries.Count >= KeyLimit) throw new IOException("UI state contains too many keys.");
        var payload = JsonSerializer.SerializeToUtf8Bytes(new Record(1, project, workspaceUri, checked(state.Sequence + 1), key, remove, value, state.Previous));
        var line = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new Envelope(Convert.ToBase64String(payload), Hash(payload))) + "\n");
        if (stream.Length + line.Length > Limit) throw new IOException("Original UI journal exceeds its limit.");
        stream.Position = stream.Length; stream.Write(line); stream.Flush();
        if (stream is FileStream file) file.Flush(true);
    }
}
