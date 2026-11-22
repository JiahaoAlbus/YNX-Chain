using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace YNXDeveloper;

// Validates the original JavaScript a/b snapshot format without rewriting it.
internal static class WindowsDraftSnapshot
{
    internal const int MaxDraft = 2 * 1024 * 1024, MaxArchive = 16 * 1024 * 1024, MaxEntries = 64;
    internal static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    static bool Digest(string? value) => value?.Length == 64 && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    internal static long Validate(byte[] bytes, string workspace, Action<string> validateUri)
    {
        if (bytes.Length > MaxArchive) throw new IOException("Draft archive exceeds its limit.");
        try
        {
            using var document = JsonDocument.Parse(bytes); var envelope = document.RootElement;
            var data = envelope.GetProperty("data");
            if (data.GetProperty("schema").GetInt32() != 1 || data.GetProperty("workspaceHash").GetString() != Hash(Encoding.UTF8.GetBytes(workspace)) ||
                !data.GetProperty("generation").TryGetInt64(out var generation) || generation < 1 || generation > 9007199254740991L ||
                !Digest(envelope.GetProperty("sha256").GetString()) || envelope.GetProperty("sha256").GetString() != Hash(Encoding.UTF8.GetBytes(data.GetRawText())))
                throw new IOException("Draft archive binding or checksum changed.");
            var entries = data.GetProperty("entries"); if (entries.ValueKind != JsonValueKind.Array || entries.GetArrayLength() > MaxEntries) throw new IOException("Draft archive has too many entries.");
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var entry in entries.EnumerateArray())
            {
                var uri = entry.GetProperty("uri").GetString(); var text = entry.GetProperty("text").GetString(); var baseline = entry.GetProperty("baseHash");
                if (uri == null || uri.Length > 8192 || !seen.Add(uri) || text == null || Encoding.UTF8.GetByteCount(text) > MaxDraft ||
                    !(baseline.ValueKind == JsonValueKind.Null || baseline.ValueKind == JsonValueKind.String && Digest(baseline.GetString()))) throw new IOException("Draft entry is invalid.");
                validateUri(uri);
            }
            return generation;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        { throw new IOException("Draft archive is damaged; original records were retained.", error); }
    }
}
