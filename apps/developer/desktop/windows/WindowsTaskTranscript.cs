using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace YNXDeveloper;

// One append-only transcript for one journal-bound task. Each complete frame
// is chained; an interrupted final frame is never presented as complete.
internal sealed class WindowsTaskTranscript : IDisposable
{
    internal const int RetainedLimit = 1024 * 1024;
    const int FileLimit = 2 * 1024 * 1024, FrameLimit = 128 * 1024;
    const string Zero = "0000000000000000000000000000000000000000000000000000000000000000";
    internal sealed record Capture(byte[] Bytes, bool Complete, bool Truncated, string? Digest = null, bool Sealed = false);
    sealed record Frame(int Version, string Project, string Workspace, string Request, string Kind, long Offset, string? Data, long? Total, bool? Truncated, string Previous, string? Digest = null);
    readonly Stream stream; readonly string project, workspace, request;
    string previous = Zero; long total; int stored; bool complete, saturated;

    internal WindowsTaskTranscript(Stream stream, string project, string workspace, string request)
    {
        if (stream.Length != 0) throw new IOException("Original task transcript already exists.");
        this.stream = stream; this.project = project; this.workspace = workspace; this.request = request;
        Write(new Frame(1, project, workspace, request, "binding", 0, null, null, null, previous));
    }
    static string Hash(string line) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
    bool Write(Frame frame, bool reserveCompletion = false)
    {
        var body = JsonSerializer.Serialize(frame with { Digest = null }); var line = JsonSerializer.Serialize(frame with { Digest = Hash(body) }); var bytes = Encoding.UTF8.GetBytes(line + "\n");
        if (bytes.Length > FrameLimit) throw new IOException("Original task transcript exceeds its limit.");
        if (stream.Length + bytes.Length > FileLimit - (reserveCompletion ? FrameLimit : 0)) {
            if (reserveCompletion) return false;
            throw new IOException("Original task transcript exceeds its limit.");
        }
        stream.Write(bytes); if (stream is FileStream file) file.Flush(true); else stream.Flush(); previous = Hash(line);
        return true;
    }
    internal void Append(byte[] bytes)
    {
        if (complete || bytes.Length > 16384) throw new IOException("Original task output frame is invalid.");
        var take = Math.Min(bytes.Length, RetainedLimit - stored);
        if (take > 0 && !saturated) {
            if (Write(new Frame(1, project, workspace, request, "output", stored, Convert.ToBase64String(bytes, 0, take), null, null, previous), reserveCompletion: true)) stored += take;
            else saturated = true;
        }
        total = checked(total + bytes.Length);
    }
    internal string Complete()
    {
        if (complete) throw new IOException("Original task transcript was already completed.");
        Write(new Frame(1, project, workspace, request, "complete", stored, null, total, total > stored, previous)); complete = true; return previous;
    }
    public void Dispose() => stream.Dispose();

    internal static Capture Read(Stream stream, string project, string workspace, string request)
    {
        try { return ReadCore(stream, project, workspace, request); }
        catch (Exception error) when (error is JsonException or FormatException or DecoderFallbackException or OverflowException) { throw new IOException("Original task transcript is invalid; its data was retained.", error); }
    }
    static Capture ReadCore(Stream stream, string project, string workspace, string request)
    {
        if (stream.Length <= 0 || stream.Length > FileLimit) throw new IOException("Original task transcript is incomplete or oversized.");
        stream.Position = 0; var bytes = new byte[checked((int)stream.Length)]; stream.ReadExactly(bytes);
        var last = Array.LastIndexOf(bytes, (byte)'\n'); if (last < 0) throw new IOException("Original task transcript binding is incomplete.");
        var text = new UTF8Encoding(false, true).GetString(bytes, 0, last + 1); var lines = text.Split('\n');
        using var output = new MemoryStream(); string previous = Zero; bool finished = false, truncated = false;
        for (var i = 0; i < lines.Length - 1; i++) {
            var line = lines[i]; if (line.Length == 0 || Encoding.UTF8.GetByteCount(line) > FrameLimit) throw new IOException("Original task transcript frame is invalid.");
            var frame = JsonSerializer.Deserialize<Frame>(line) ?? throw new IOException("Original task transcript frame is invalid.");
            if (finished || frame.Version != 1 || frame.Project != project || frame.Workspace != workspace || frame.Request != request || frame.Previous != previous || frame.Digest != Hash(JsonSerializer.Serialize(frame with { Digest = null }))) throw new IOException("Original task transcript binding or chain changed.");
            if (i == 0) {
                if (frame.Kind != "binding" || frame.Offset != 0 || frame.Data != null || frame.Total != null || frame.Truncated != null) throw new IOException("Original task transcript binding is invalid.");
            } else if (frame.Kind == "output" && frame.Offset == output.Length && frame.Data != null && frame.Total == null && frame.Truncated == null) {
                var data = Convert.FromBase64String(frame.Data); if (data.Length == 0 || data.Length > 16384 || output.Length + data.Length > RetainedLimit || Convert.ToBase64String(data) != frame.Data) throw new IOException("Original task transcript output is invalid.");
                output.Write(data);
            } else if (frame.Kind == "complete" && frame.Offset == output.Length && frame.Data == null && frame.Total >= output.Length && frame.Truncated != null && frame.Truncated == (frame.Total > output.Length)) {
                finished = true; truncated = frame.Truncated.Value;
            } else throw new IOException("Original task transcript transition is invalid.");
            previous = Hash(line);
        }
        if (finished && last != bytes.Length - 1) throw new IOException("Original task transcript changed after completion.");
        return new Capture(output.ToArray(), finished && last == bytes.Length - 1, truncated, finished ? previous : null);
    }
}
