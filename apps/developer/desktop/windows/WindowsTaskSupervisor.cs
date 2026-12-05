using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// One original operation, owned independently of the workbench backend. The
// caller supplies only a previously verified worker executable and arguments;
// authentication of controllers is handled by WindowsTaskPipe.
internal sealed class WindowsTaskSupervisor
{
    const int ReplayLimit = 1024 * 1024, FrameLimit = 256 * 1024;
    readonly IWindowsTaskJournal journal;
    readonly string workspace;
    readonly Func<string, IWindowsTaskWorker> workerFactory;
    readonly bool allowNewTasks;
    readonly object gate = new();
    readonly SemaphoreSlim inputGate = new(1, 1);
    Operation? operation;
    string? preparedRequest;
    internal sealed record Chunk(long Offset, byte[] Bytes);
    internal sealed record Snapshot(string Request, long First, long Next, IReadOnlyList<Chunk> Output, bool Ended, uint? ExitCode, bool Unknown, bool OutputUnavailable, bool Draining, string? FirstFailure = null);
    // Byte-bounded replay prevents one allocation per output frame from
    // growing without bound when a terminal emits many very small frames.
    internal sealed class ReplayBuffer
    {
        readonly byte[] buffer;
        public long Next { get; private set; }
        public long First => Math.Max(0, Next - buffer.Length);
        public ReplayBuffer(int capacity) { if (capacity <= 0) throw new ArgumentOutOfRangeException(nameof(capacity)); buffer = new byte[capacity]; }
        public void Append(byte[] bytes)
        {
            var next = checked(Next + bytes.Length); var kept = Math.Min(bytes.Length, buffer.Length);
            var start = (int)((next - kept) % buffer.Length); var left = Math.Min(kept, buffer.Length - start);
            Buffer.BlockCopy(bytes, bytes.Length - kept, buffer, start, left);
            Buffer.BlockCopy(bytes, bytes.Length - kept + left, buffer, 0, kept - left);
            Next = next;
        }
        public byte[] Read(long cursor)
        {
            if (cursor < 0 || cursor > Next) throw new ArgumentOutOfRangeException(nameof(cursor));
            var first = Math.Max(cursor, First); var result = new byte[(int)(Next - first)];
            var start = (int)(first % buffer.Length); var left = Math.Min(result.Length, buffer.Length - start);
            Buffer.BlockCopy(buffer, start, result, 0, left); Buffer.BlockCopy(buffer, 0, result, left, result.Length - left);
            return result;
        }
    }
    sealed class Operation
    {
        public required string Request;
        public IWindowsTaskWorker? Worker;
        public WindowsTaskTranscript? Transcript;
        public bool TargetRecorded, ExitObserved, Ended, Unknown;
        public TaskCompletionSource<bool>? Cancellation;
        public uint? ExitCode;
        public readonly ReplayBuffer Output = new(ReplayLimit);
    }
    public WindowsTaskSupervisor(IWindowsTaskJournal journal, string workspace, Func<ProcessStartInfo> verifiedWorkerFactory)
        : this(journal, workspace, _ => FixtureTaskWorker.Start(verifiedWorkerFactory()), true) { }
    internal static WindowsTaskSupervisor WithWorker(IWindowsTaskJournal journal, string workspace, Func<string, IWindowsTaskWorker> verifiedWorkerFactory, bool allowNewTasks)
        => new WindowsTaskSupervisor(journal, workspace, verifiedWorkerFactory, allowNewTasks);
    WindowsTaskSupervisor(IWindowsTaskJournal journal, string workspace, Func<string, IWindowsTaskWorker> verifiedWorkerFactory, bool allowNewTasks)
    {
        if (!Path.IsPathFullyQualified(workspace) || !string.Equals(Path.GetFullPath(workspace), workspace, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) throw new ArgumentException("Canonical original project workspace required.");
        if (OperatingSystem.IsWindows()) WindowsTaskPathPolicy.RequireCanonical(workspace, true);
        this.journal = journal; this.workspace = workspace; workerFactory = verifiedWorkerFactory; this.allowNewTasks = allowNewTasks;
    }

    public void Prepare(string request)
    {
        if (!Guid.TryParseExact(request, "D", out var id) || id.ToString("D") != request) throw new ArgumentException("Invalid original task request.");
        if (!allowNewTasks) throw new IOException("New task admission requires a verified isolated ConPTY producer.");
        lock (gate)
        {
            if (operation != null || preparedRequest != null || journal.ActiveRequest() != null || journal.Unreviewed().Count != 0) throw new IOException("An original task is still active or unreviewed.");
            journal.Prepare(request); preparedRequest = request;
        }
    }
    public void AbandonPrepared(string request)
    {
        lock (gate)
        {
            if (operation != null || preparedRequest != request || journal.ActiveRequest() != request) throw new IOException("The original prepared task may already have been dispatched.");
            journal.AbandonPrepared(request); preparedRequest = null;
        }
    }

    public async Task StartAsync(string request, string startFrame)
    {
        if (!Guid.TryParseExact(request, "D", out var id) || id.ToString("D") != request || Encoding.UTF8.GetByteCount(startFrame) > 1024 * 1024) throw new ArgumentException("Invalid original task request.");
        using (var document = JsonDocument.Parse(startFrame))
        {
            var frame = document.RootElement;
            if (frame.GetProperty("op").GetString() != "start" || frame.GetProperty("request").GetString() != request) throw new ArgumentException("Original task frame does not match its request.");
            var command = frame.GetProperty("command").GetString(); var cwd = frame.GetProperty("cwd").GetString();
            if (string.IsNullOrEmpty(command) || command.Contains('\0') || !Path.IsPathFullyQualified(command) || string.IsNullOrEmpty(cwd) || cwd.Contains('\0') || !Path.IsPathFullyQualified(cwd)) throw new ArgumentException("Original task paths are invalid.");
            if (!string.Equals(Path.GetFullPath(cwd), cwd, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) throw new ArgumentException("Original task working directory is not canonical.");
            var relative = Path.GetRelativePath(workspace, cwd); if (relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) || Path.IsPathFullyQualified(relative)) throw new ArgumentException("Original task working directory is outside its project.");
            if (OperatingSystem.IsWindows()) WindowsTaskPathPolicy.RequireCanonical(cwd, true);
            var args = frame.GetProperty("args");
            if (args.ValueKind == JsonValueKind.String) { if ((args.GetString() ?? "").Contains('\0')) throw new ArgumentException("Original task command line is invalid."); }
            else { if (args.ValueKind != JsonValueKind.Array || args.GetArrayLength() > 4096) throw new ArgumentException("Original task arguments are invalid."); foreach (var arg in args.EnumerateArray()) if (arg.ValueKind != JsonValueKind.String || (arg.GetString() ?? "").Contains('\0')) throw new ArgumentException("Original task arguments are invalid."); }
            var environment = frame.GetProperty("env"); if (environment.ValueKind != JsonValueKind.Object) throw new ArgumentException("Original task environment is invalid.");
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in environment.EnumerateObject()) if (entry.Name.Length == 0 || entry.Name.Contains('=') || entry.Name.Contains('\0') || !keys.Add(entry.Name) || keys.Count > 4096 || entry.Value.ValueKind != JsonValueKind.String || (entry.Value.GetString() ?? "").Contains('\0')) throw new ArgumentException("Original task environment is invalid.");
            if (!frame.GetProperty("cols").TryGetInt32(out var cols) || cols < 1 || cols > 1000 || !frame.GetProperty("rows").TryGetInt32(out var rows) || rows < 1 || rows > 1000) throw new ArgumentException("Original task terminal dimensions are invalid.");
        }
        Operation state;
        lock (gate)
        {
            if (operation != null || preparedRequest != request || journal.ActiveRequest() != request || journal.Unreviewed().Count != 0) throw new IOException("The original task admission is unavailable or ambiguous.");
            preparedRequest = null; state = new Operation { Request = request }; operation = state;
            try
            {
                journal.Claim(request, Environment.ProcessId);
                state.Transcript = journal.BeginTranscript(request);
                state.Worker = workerFactory(request);
                _ = DrainErrorsAsync(state.Worker);
                _ = ReadWorkerAsync(state);
            }
            catch (Exception error) { state.Unknown = true; try { journal.RecordFailure(request, error.Message); } catch { } throw; }
        }
        try { await SendWorkerAsync(state, startFrame).ConfigureAwait(false); }
        catch (Exception error) { lock (gate) { state.Unknown = true; try { journal.RecordFailure(request, error.Message); } catch { } } throw; }
    }

    static async Task DrainErrorsAsync(IWindowsTaskWorker worker)
    {
        var buffer = new char[4096];
        try { while (await worker.StandardError.ReadAsync(buffer).ConfigureAwait(false) != 0) { } } catch (IOException) { }
    }
    async Task SendWorkerAsync(Operation state, string frame, Action? onDispatch = null)
    {
        await inputGate.WaitAsync().ConfigureAwait(false);
        try
        {
            IWindowsTaskWorker worker;
            lock (gate) { if (operation != state || state.Worker == null || state.ExitObserved || state.Ended || state.Unknown) throw new IOException("Original task control is unavailable."); worker = state.Worker; onDispatch?.Invoke(); }
            await worker.StandardInput.WriteLineAsync(frame).ConfigureAwait(false); await worker.StandardInput.FlushAsync().ConfigureAwait(false);
        }
        finally { inputGate.Release(); }
    }
    public async Task<string?> ControlAsync(string request, string frame)
    {
        if (Encoding.UTF8.GetByteCount(frame) > 128 * 1024) throw new ArgumentException("Original task control frame exceeds its limit.");
        string? op, control = null;
        using (var document = JsonDocument.Parse(frame))
        {
            op = document.RootElement.GetProperty("op").GetString();
            if (op != "input" && op != "resize" && op != "cancel") throw new ArgumentException("Invalid original task control.");
            if (document.RootElement.TryGetProperty("controlId", out var controlValue)) {
                control = controlValue.ValueKind == JsonValueKind.String ? controlValue.GetString() : null;
                if (op == "cancel" || !Guid.TryParseExact(control, "D", out var parsedControl) || parsedControl.ToString("D") != control) throw new ArgumentException("Invalid original control identity.");
            }
            if (op == "input" && (document.RootElement.GetProperty("data").ValueKind != JsonValueKind.String || Encoding.UTF8.GetByteCount(document.RootElement.GetProperty("data").GetString() ?? "") > 65536)) throw new ArgumentException("Original task input exceeds its limit.");
            if (op == "resize" && (!document.RootElement.GetProperty("cols").TryGetInt32(out var cols) || cols < 1 || cols > 1000 || !document.RootElement.GetProperty("rows").TryGetInt32(out var rows) || rows < 1 || rows > 1000)) throw new ArgumentException("Original terminal dimensions are invalid.");
        }
        Operation state;
        TaskCompletionSource<bool>? cancellation = null; var dispatchCancellation = false;
        lock (gate)
        {
            state = operation ?? throw new IOException("Original task owner is unavailable.");
            if (state.Request != request) throw new IOException("Original task identity changed.");
            if (op == "cancel")
            {
                cancellation = state.Cancellation;
                if (cancellation == null) { cancellation = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously); state.Cancellation = cancellation; dispatchCancellation = true; }
            }
        }
        if (cancellation != null && !dispatchCancellation) { await cancellation.Task.ConfigureAwait(false); return null; }
        var dispatched = false; var trackingAttempted = false; var receipt = control == null ? null : Guid.NewGuid().ToString("D");
        try { await SendWorkerAsync(state, frame, () => { if (op != "cancel" && journal.PendingControl(request) != null) throw new IOException("An original control remains unconfirmed."); if (control != null) { trackingAttempted = true; journal.BeginControl(request, control, receipt!); } dispatched = true; }).ConfigureAwait(false); cancellation?.TrySetResult(true); }
        catch (Exception error)
        {
            lock (gate)
            {
                if (dispatched || trackingAttempted) { state.Unknown = true; if (control != null) { try { journal.MarkControlUncertain(request); } catch { } } try { journal.RecordFailure(request, error.Message); } catch { } }
                else if (cancellation != null && ReferenceEquals(state.Cancellation, cancellation)) state.Cancellation = null;
            }
            if (cancellation == null) throw;
            cancellation.TrySetException(error);
            await cancellation.Task.ConfigureAwait(false);
        }
        return receipt;
    }
    async Task ReadWorkerAsync(Operation state)
    {
        try
        {
            var stream = state.Worker!.StandardOutput.BaseStream; var buffer = new byte[16384]; using var line = new MemoryStream();
            for (;;)
            {
                var count = await stream.ReadAsync(buffer).ConfigureAwait(false); if (count == 0) break;
                for (var index = 0; index < count; index++)
                {
                    if (buffer[index] == (byte)'\n') { HandleWorkerFrame(state, line.ToArray()); line.SetLength(0); }
                    else { if (line.Length >= FrameLimit) throw new IOException("Original worker frame exceeds its limit."); line.WriteByte(buffer[index]); }
                }
            }
            if (line.Length != 0) throw new IOException("Original worker frame was truncated.");
            await state.Worker.WaitForExitAsync().ConfigureAwait(false);
            lock (gate) if (operation == state) {
                if (state.ExitObserved && !state.Unknown) { var digest = state.Transcript!.Complete(); state.Transcript.Dispose(); state.Transcript = null; journal.SealTranscript(state.Request, digest); state.Ended = true; }
                // The worker is gone, so its output handle can close. Do not
                // seal or retire an uncertain record: cold recovery must
                // still expose the retained transcript as unconfirmed.
                else if (state.ExitObserved && state.Unknown) { state.Transcript?.Dispose(); state.Transcript = null; }
                else if (!state.ExitObserved) { state.Unknown = true; try { journal.RecordFailure(state.Request, "Original task worker closed before its exit was proven."); } catch { } state.Transcript?.Dispose(); state.Transcript = null; }
            }
        }
        catch (Exception error) { lock (gate) if (operation == state) { state.Unknown = true; try { journal.RecordFailure(state.Request, error.Message); } catch { } } }
    }
    void HandleWorkerFrame(Operation state, byte[] bytes)
    {
        using var document = JsonDocument.Parse(bytes); var frame = document.RootElement; var op = frame.GetProperty("op").GetString();
        lock (gate)
        {
            if (operation != state || state.Ended || state.ExitObserved && op != "output") throw new IOException("Original worker identity changed.");
            if (op == "started")
            {
                if (state.TargetRecorded || !frame.GetProperty("pid").TryGetInt32(out var pid) || pid <= 1) throw new IOException("Original target identity is invalid.");
                state.Worker!.VerifyTarget(pid);
                journal.RecordTarget(state.Request, pid); state.TargetRecorded = true;
            }
            else if (op == "output")
            {
                var data = Convert.FromBase64String(frame.GetProperty("data").GetString() ?? ""); if (data.Length > 16384) throw new IOException("Original output frame exceeds its limit.");
                state.Transcript!.Append(data); state.Output.Append(data);
            }
            else if (op == "exit")
            {
                if (!state.TargetRecorded || !frame.GetProperty("code").TryGetUInt32(out var code)) throw new IOException("Original task exit is not proven.");
                // A target exit proves that process ended; it does not prove
                // whether an earlier uncertain control reached that process.
                // Leave the active journal intact so cold recovery cannot turn
                // that uncertainty into an acknowledgeable completed task.
                if (!state.Unknown) journal.Finish(state.Request, code);
                state.ExitObserved = true; state.ExitCode = code;
                state.Worker!.StandardInput.Close();
            }
            else if (op == "unknown" || op == "error") { state.Unknown = true; var reason = frame.TryGetProperty("reason", out var detail) && detail.ValueKind == JsonValueKind.String ? detail.GetString() : "Original worker reported an unresolved result."; journal.RecordFailure(state.Request, reason ?? "Original worker reported an unresolved result."); }
            else throw new IOException("Original worker frame is invalid.");
        }
    }
    public Snapshot Inspect(string request, long cursor)
    {
        lock (gate)
        {
            if (operation == null && cursor >= 0 && journal.ActiveRequest() == request) return ColdSnapshot(request, cursor, false, null, true);
            if (operation == null && cursor >= 0 && journal.UnreviewedExit(request) is uint oldCode) return ColdSnapshot(request, cursor, true, oldCode, journal.RetirementPending(request) || journal.ControlUncertain(request) || journal.PendingControl(request) != null);
            var state = operation ?? throw new IOException("Original task owner is unavailable.");
            if (state.Request != request || cursor < 0 || cursor > state.Output.Next) throw new IOException("Original task identity or output cursor changed.");
            var bytes = state.Output.Read(cursor);
            var output = bytes.Length == 0 ? Array.Empty<Chunk>() : new[] { new Chunk(Math.Max(cursor, state.Output.First), bytes) };
            return new Snapshot(request, state.Output.First, state.Output.Next, output, state.Ended, state.ExitCode, state.Unknown || journal.PendingControl(request) != null, false, state.ExitObserved && !state.Ended, journal.FirstFailure(request));
        }
    }
    Snapshot ColdSnapshot(string request, long cursor, bool ended, uint? code, bool unknown)
    {
        var firstFailure = journal.FirstFailure(request);
        WindowsTaskTranscript.Capture? capture;
        try { capture = journal.ReadTranscript(request); }
        catch (IOException) { return new Snapshot(request, cursor, cursor, Array.Empty<Chunk>(), ended, code, true, true, false, firstFailure); }
        if (capture == null) return new Snapshot(request, cursor, cursor, Array.Empty<Chunk>(), ended, code, unknown, true, false, firstFailure);
        var incomplete = !capture.Complete || !capture.Sealed; var unavailable = incomplete || capture.Truncated;
        if (cursor > capture.Bytes.Length) return new Snapshot(request, cursor, cursor, Array.Empty<Chunk>(), ended, code, unknown || incomplete, true, false, firstFailure);
        var output = cursor == capture.Bytes.Length ? Array.Empty<Chunk>() : new[] { new Chunk(cursor, capture.Bytes[(int)cursor..]) };
        return new Snapshot(request, 0, capture.Bytes.Length, output, ended, code, unknown || incomplete, unavailable, false, firstFailure);
    }
    public (string? Active, IReadOnlyDictionary<string, uint> Unreviewed) Discover()
    { lock (gate) return (journal.ActiveRequest(), journal.Unreviewed()); }
    public void RecordFailure(string request, string message) { lock (gate) journal.RecordFailure(request, message); }
    public void ObserveControl(string request, string control, string receipt) { lock (gate) { if (operation?.Request == request && operation.Unknown || journal.ControlUncertain(request)) throw new IOException("Original control remains uncertain."); journal.ObserveControl(request, control, receipt); } }
    public void MarkControlUncertain(string request)
    {
        lock (gate) {
            if (operation?.Request == request) operation.Unknown = true;
            journal.MarkControlUncertain(request);
            journal.RecordFailure(request, "The original task accepted a control but its reply could not be delivered.");
        }
    }
    public void Acknowledge(string request)
    {
        lock (gate)
        {
            if (operation == null && journal.UnreviewedExit(request) != null) {
                if (journal.RetirementPending(request) || journal.ControlUncertain(request) || journal.PendingControl(request) != null) throw new IOException("Original task retirement remains unresolved.");
                var transcript = journal.ReadTranscript(request);
                if (transcript != null && (!transcript.Complete || !transcript.Sealed)) throw new IOException("Original task output completion remains unresolved.");
                journal.Acknowledge(request); return;
            }
            var state = operation ?? throw new IOException("Original task owner is unavailable.");
            if (state.Request != request || !state.Ended || state.Unknown || journal.ControlUncertain(request) || journal.PendingControl(request) != null || journal.ActiveRequest() != null) throw new IOException("Original task completion is not proven.");
            try {
                // Commit intent before touching the worker. If this owner
                // crashes or cleanup fails, cold recovery must retain UNKNOWN.
                journal.BeginRetirement(request); state.Worker?.Dispose(); journal.Acknowledge(request); operation = null;
            } catch (Exception error) { state.Unknown = true; try { journal.RecordFailure(request, error.Message); } catch { } throw; }
        }
    }
}
