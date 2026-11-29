using System;
using System.IO;
using System.Linq;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// Bound to one project by the trusted host. The stream itself must already be
// restricted to the selected AppContainer; this class does not create or
// authenticate an endpoint and cannot be exposed as a network listener.
internal sealed class WindowsProjectFileBroker
{
    const int FrameLimit = 24 * 1024 * 1024;
    readonly Func<string, WindowsProjectFiles.Snapshot> read;
    readonly Func<string, WindowsProjectFiles.FileStat> stat;
    readonly Func<string, System.Collections.Generic.IReadOnlyList<WindowsProjectFiles.DirectoryEntry>> list;
    readonly Func<string, string, byte[], string> save;
    readonly Func<System.Collections.Generic.IReadOnlyList<WindowsProjectFiles.PendingSave>> pending;
    readonly Action<string, string> reconcile;
    readonly Func<string, string, string> restore;
    readonly Func<string, WindowsProjectFiles.Snapshot>? readBackup;
    readonly Func<string, WindowsProjectFiles.IdentifiedSnapshot>? readIdentified;
    readonly Func<string, string, string, byte[], WindowsProjectFiles.IdentifiedSave>? saveIdentified;
    readonly Action<string>? releaseIdentified;
    readonly Action? closeIdentified;
    readonly Func<string, WindowsWorkbenchUiJournal.Result>? uiGet;
    readonly Action<string, JsonElement, bool>? uiSet;
    readonly Action? uiFlush;
    readonly IWindowsDraftFiles? drafts;
    readonly Func<WindowsProjectChangeJournal>? watchFactory; WindowsProjectChangeJournal? watcher;
    internal string? ProjectId { get; }
    [SupportedOSPlatform("windows")]
    internal WindowsProjectFileBroker(WindowsProjectFiles files) : this(files.ReadExisting, files.Stat, files.List, files.SaveExisting, files.InspectPending, files.ReconcilePending, files.RestorePending)
    {
        ProjectId = files.ProjectId;
        var ui = new WindowsWorkbenchUiStore(files.Project); uiGet = ui.Get; uiSet = ui.Set; uiFlush = ui.Flush;
        drafts = new WindowsDraftFiles(files);
        readBackup = files.ReadPendingBackup;
        readIdentified = files.ReadIdentified; saveIdentified = files.SaveIdentified; releaseIdentified = files.ReleaseIdentified; closeIdentified = files.CloseIdentified;
        watchFactory = files.Watch;
    }
    internal WindowsProjectFileBroker(Func<string, WindowsProjectFiles.Snapshot> read, Func<string, WindowsProjectFiles.FileStat> stat,
        Func<string, System.Collections.Generic.IReadOnlyList<WindowsProjectFiles.DirectoryEntry>> list, Func<string, string, byte[], string> save,
        Func<System.Collections.Generic.IReadOnlyList<WindowsProjectFiles.PendingSave>> pending, Action<string, string> reconcile, Func<string, string, string> restore,
        Func<string, WindowsWorkbenchUiJournal.Result>? uiGet = null, Action<string, JsonElement, bool>? uiSet = null, Action? uiFlush = null, IWindowsDraftFiles? drafts = null, Func<WindowsProjectChangeJournal>? watchFactory = null, Func<string, WindowsProjectFiles.Snapshot>? readBackup = null,
        Func<string, WindowsProjectFiles.IdentifiedSnapshot>? readIdentified = null, Func<string, string, string, byte[], WindowsProjectFiles.IdentifiedSave>? saveIdentified = null, Action<string>? releaseIdentified = null, Action? closeIdentified = null)
    { this.read = read; this.stat = stat; this.list = list; this.save = save; this.pending = pending; this.reconcile = reconcile; this.restore = restore; this.uiGet = uiGet; this.uiSet = uiSet; this.uiFlush = uiFlush; this.drafts = drafts; this.watchFactory = watchFactory; this.readBackup = readBackup; this.readIdentified = readIdentified; this.saveIdentified = saveIdentified; this.releaseIdentified = releaseIdentified; this.closeIdentified = closeIdentified; }

    internal async Task RunAsync(Stream input, Stream output, CancellationToken cancellationToken)
    {
        try { await RunCoreAsync(input, output, cancellationToken).ConfigureAwait(false); }
        finally { try { watcher?.Dispose(); watcher = null; } finally { closeIdentified?.Invoke(); } }
    }
    async Task RunCoreAsync(Stream input, Stream output, CancellationToken cancellationToken)
    {
        var reader = new FrameReader(input);
        for (;;)
        {
            var bytes = await reader.ReadAsync(cancellationToken).ConfigureAwait(false); if (bytes == null) return;
            using var document = JsonDocument.Parse(bytes); var frame = document.RootElement;
            if (frame.ValueKind != JsonValueKind.Object || !frame.TryGetProperty("id", out var idValue) || idValue.ValueKind != JsonValueKind.String || !Guid.TryParseExact(idValue.GetString(), "D", out var id) || id.ToString("D") != idValue.GetString() ||
                !frame.TryGetProperty("op", out var opValue) || opValue.ValueKind != JsonValueKind.String) throw new IOException("Invalid project broker frame.");
            var op = opValue.GetString(); object response;
            try
            {
                object? result = op switch
                {
                    "read" when Keys(frame, "id", "op", "path") => Read(frame.GetProperty("path").GetString()!),
                    "read-identified" when Keys(frame, "id", "op", "path") && readIdentified != null => ReadIdentified(frame.GetProperty("path").GetString()!),
                    "save-identified" when Keys(frame, "content", "expected", "id", "lease", "op", "path") && saveIdentified != null => SaveIdentified(frame.GetProperty("path").GetString()!, frame.GetProperty("expected").GetString()!, frame.GetProperty("lease").GetString()!, frame.GetProperty("content").GetString()!),
                    "release-identified" when Keys(frame, "id", "lease", "op") && releaseIdentified != null => ReleaseIdentified(frame.GetProperty("lease").GetString()!),
                    "stat" when Keys(frame, "id", "op", "path") => stat(frame.GetProperty("path").GetString()!),
                    "list" when Keys(frame, "id", "op", "path") => list(frame.GetProperty("path").GetString()!),
                    "watch-start" when Keys(frame, "id", "op") && watchFactory != null => StartWatch(),
                    "watch-poll" when Keys(frame, "id", "op") && watcher != null => watcher.Drain(),
                    "watch-stop" when Keys(frame, "id", "op") && watchFactory != null => StopWatch(),
                    "save" when Keys(frame, "content", "expected", "id", "op", "path") => Save(frame.GetProperty("path").GetString()!, frame.GetProperty("expected").GetString()!, frame.GetProperty("content").GetString()!),
                    "pending" when Keys(frame, "id", "op") => pending(),
                    "save-backup" when Keys(frame, "id", "op", "record") && readBackup != null => ReadBackup(frame.GetProperty("record").GetString()!),
                    "reconcile" when Keys(frame, "expected", "id", "op", "record") => Reconcile(frame.GetProperty("record").GetString()!, frame.GetProperty("expected").GetString()!),
                    "restore" when Keys(frame, "expected", "id", "op", "record") => restore(frame.GetProperty("record").GetString()!, frame.GetProperty("expected").GetString()!),
                    "ui-get" when Keys(frame, "id", "key", "op") && uiGet != null => uiGet(frame.GetProperty("key").GetString()!),
                    "ui-set" when Keys(frame, "id", "key", "op", "remove", "value") && uiSet != null => SetUi(frame),
                    "ui-flush" when Keys(frame, "id", "op") && uiFlush != null => FlushUi(),
                    "draft-list" when Keys(frame, "id", "op") && drafts != null => new { names = drafts.List() },
                    "draft-manifest" when Keys(frame, "id", "op") && drafts != null => drafts.Manifest(),
                    "draft-read" when Keys(frame, "id", "name", "op") && drafts != null => new { content = Convert.ToBase64String(drafts.Read(frame.GetProperty("name").GetString()!)) },
                    "draft-check" when Keys(frame, "id", "op", "target", "uri") && drafts != null => drafts.Check(frame.GetProperty("uri").GetString()!, frame.GetProperty("target").GetBoolean()),
                    "draft-baseline" when Keys(frame, "id", "op", "text", "uri") && drafts != null => drafts.Baseline(frame.GetProperty("uri").GetString()!, frame.GetProperty("text").GetString()!),
                    "draft-commit" when Keys(frame, "content", "expected", "id", "op", "record", "target") && drafts != null => DraftCommit(frame),
                    _ => throw new ArgumentException("Unknown project operation.")
                };
                response = new { id, ok = true, result };
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or FormatException or InvalidOperationException or System.ComponentModel.Win32Exception or JsonException or System.Collections.Generic.KeyNotFoundException)
            {
                // A failed mutating call might have reached the original file.
                // A caller must inspect it and the retained save record, never
                // automatically resend the operation.
                var missing = error is FileNotFoundException or DirectoryNotFoundException || error is System.ComponentModel.Win32Exception win && win.NativeErrorCode is 2 or 3;
                var denied = error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception winDenied && winDenied.NativeErrorCode == 5;
                var draftReadRace = op == "draft-manifest" && error is System.ComponentModel.Win32Exception busy && busy.NativeErrorCode is 32 or 33 || op == "draft-read" && (missing || error is System.ComponentModel.Win32Exception shared && shared.NativeErrorCode is 32 or 33);
                response = new { id, ok = false, code = draftReadRace ? "PROJECT_DRAFT_BUSY" : op == "save-identified" && error is WindowsProjectConflictException ? "PROJECT_CONFLICT" :
                    op == "save-identified" && error is WindowsProjectDeniedException ? "PROJECT_NO_PERMISSIONS" : op is "save" or "save-identified" or "restore" or "reconcile" or "ui-set" or "draft-commit" ? "PROJECT_WRITE_UNKNOWN" :
                    op is "read" or "read-identified" or "stat" or "list" && missing ? "PROJECT_NOT_FOUND" :
                    op is "read" or "read-identified" or "stat" or "list" && denied ? "PROJECT_NO_PERMISSIONS" : "PROJECT_REQUEST_FAILED" };
            }
            var encoded = JsonSerializer.SerializeToUtf8Bytes(response);
            if (encoded.Length > FrameLimit) throw new IOException("Project broker response exceeds its limit.");
            await output.WriteAsync(encoded, cancellationToken).ConfigureAwait(false); await output.WriteAsync(new byte[] { (byte)'\n' }, cancellationToken).ConfigureAwait(false); await output.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
    }
    object Read(string path) { var value = read(path); return new { content = Convert.ToBase64String(value.Content), sha256 = value.Sha256 }; }
    object ReadIdentified(string path) { var value = readIdentified!(path); return new { content = Convert.ToBase64String(value.Content), sha256 = value.Sha256, lease = value.Lease }; }
    object SaveIdentified(string path, string expected, string lease, string content) { var bytes = Convert.FromBase64String(content); if (bytes.Length > 16 * 1024 * 1024) throw new ArgumentException("Project file exceeds its limit."); var value = saveIdentified!(path, expected, lease, bytes); return new { sha256 = value.Sha256, lease = value.Lease }; }
    object ReleaseIdentified(string lease) { releaseIdentified!(lease); return new { released = true }; }
    object ReadBackup(string record) { var value = readBackup!(record); return new { content = Convert.ToBase64String(value.Content), sha256 = value.Sha256 }; }
    object StartWatch() { watcher ??= watchFactory!(); return new { watching = true }; }
    object StopWatch() { watcher?.Dispose(); watcher = null; return new { stopped = true }; }
    object Save(string path, string expected, string content) { var bytes = Convert.FromBase64String(content); if (bytes.Length > 16 * 1024 * 1024) throw new ArgumentException("Project file exceeds its limit."); return new { sha256 = save(path, expected, bytes) }; }
    object Reconcile(string record, string expected) { reconcile(record, expected); return new { reconciled = true }; }
    object SetUi(JsonElement frame) { uiSet!(frame.GetProperty("key").GetString()!, frame.GetProperty("value"), frame.GetProperty("remove").GetBoolean()); return new { saved = true }; }
    object FlushUi() { uiFlush!(); return new { flushed = true }; }
    object DraftCommit(JsonElement frame)
    {
        var bytes = Convert.FromBase64String(frame.GetProperty("content").GetString()!);
        if (bytes.Length > WindowsDraftSnapshot.MaxArchive) throw new ArgumentException("Draft archive exceeds its limit.");
        return drafts!.Commit(frame.GetProperty("target").GetString()!, frame.GetProperty("record").GetString()!, bytes, frame.GetProperty("expected"));
    }
    static bool Keys(JsonElement value, params string[] expected) => value.EnumerateObject().Select(item => item.Name).OrderBy(name => name, StringComparer.Ordinal).SequenceEqual(expected);
    sealed class FrameReader
    {
        readonly Stream input; readonly byte[] buffer = new byte[8192]; int offset, count;
        internal FrameReader(Stream input) { this.input = input; }
        internal async Task<byte[]?> ReadAsync(CancellationToken cancellationToken)
        {
            using var line = new MemoryStream();
            for (;;)
            {
                if (offset == count) { count = await input.ReadAsync(buffer, cancellationToken).ConfigureAwait(false); offset = 0; if (count == 0) { if (line.Length == 0) return null; throw new IOException("Project broker frame was truncated."); } }
                var newline = Array.IndexOf(buffer, (byte)'\n', offset, count - offset); var end = newline < 0 ? count : newline;
                var length = end - offset; if (line.Length + length > FrameLimit) throw new IOException("Project broker frame exceeds its limit.");
                line.Write(buffer, offset, length); offset = newline < 0 ? count : newline + 1;
                if (newline >= 0) return line.ToArray();
            }
        }
    }
}
