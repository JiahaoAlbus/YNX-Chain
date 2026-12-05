using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// A disconnected workbench never owns the task or its transcript. A later
// authenticated controller can inspect the same request and output cursor.
internal sealed class WindowsTaskSupervisorServer
{
    const int FrameLimit = 1024 * 1024;
    readonly WindowsTaskPipe pipe;
    readonly WindowsTaskSupervisor owner;
    public WindowsTaskSupervisorServer(WindowsTaskPipe pipe, WindowsTaskSupervisor owner) { this.pipe = pipe; this.owner = owner; }

    public async Task RunAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            await using var session = await pipe.AcceptAsync(cancellationToken).ConfigureAwait(false);
            try { await ServeAsync(session.Stream, cancellationToken).ConfigureAwait(false); }
            catch (IOException) { } // The original owner and worker continue.
        }
    }
    async Task ServeAsync(Stream stream, CancellationToken cancellationToken)
    {
        var buffer = new byte[16384]; using var line = new MemoryStream();
        while (!cancellationToken.IsCancellationRequested)
        {
            var count = await stream.ReadAsync(buffer, cancellationToken).ConfigureAwait(false); if (count == 0) return;
            for (var index = 0; index < count; index++)
            {
                if (buffer[index] == (byte)'\n') { await DispatchAsync(stream, line.ToArray(), cancellationToken).ConfigureAwait(false); line.SetLength(0); }
                else { if (line.Length >= FrameLimit) throw new IOException("Task control frame exceeds its limit."); line.WriteByte(buffer[index]); }
            }
        }
    }
    async Task DispatchAsync(Stream stream, byte[] bytes, CancellationToken cancellationToken)
    {
        object response; string? acceptedControlRequest = null;
        try
        {
            using var document = JsonDocument.Parse(bytes); var frame = document.RootElement;
            var op = frame.GetProperty("op").GetString(); var request = frame.TryGetProperty("request", out var requestValue) ? requestValue.GetString() ?? "" : "";
            if (op == "list") { var records = owner.Discover(); response = new { op = "list", active = records.Active, unreviewed = records.Unreviewed }; }
            else if (op == "prepare") { owner.Prepare(request); response = new { op = "prepared", request }; }
            else if (op == "abandon-prepared") { owner.AbandonPrepared(request); response = new { op = "prepared-abandoned", request }; }
            else if (op == "failure") { var message = frame.GetProperty("message").GetString() ?? ""; if (message.Length > 2048) throw new ArgumentException("Failure exceeds its limit."); owner.RecordFailure(request, message); response = new { op = "failure-recorded", request }; }
            else if (op == "start") { await owner.StartAsync(request, Encoding.UTF8.GetString(bytes)).ConfigureAwait(false); response = new { op = "admitted", request }; }
            else if (op == "input" || op == "resize" || op == "cancel") {
                var receipt = await owner.ControlAsync(request, Encoding.UTF8.GetString(bytes)).ConfigureAwait(false);
                // Tracked controls already have a durable pending identity. A
                // returned receipt token can prove delivery after a flush error;
                // an untracked legacy control still needs permanent uncertainty.
                if (receipt == null) acceptedControlRequest = request;
                if (frame.TryGetProperty("controlId", out var control)) response = new { op = "control-accepted", request, controlId = control.GetString(), receiptToken = receipt };
                else response = new { op = "control-accepted", request };
            }
            else if (op == "control-observed") {
                var control = frame.GetProperty("controlId").GetString();
                if (!Guid.TryParseExact(control, "D", out var id) || id.ToString("D") != control) throw new ArgumentException("Invalid original control identity.");
                var receipt = frame.GetProperty("receiptToken").GetString();
                if (!Guid.TryParseExact(receipt, "D", out var token) || token.ToString("D") != receipt) throw new ArgumentException("Invalid original control receipt.");
                owner.ObserveControl(request, control, receipt); response = new { op = "control-observed", request, controlId = control };
            }
            else if (op == "inspect")
            {
                if (!frame.GetProperty("cursor").TryGetInt64(out var cursor)) throw new ArgumentException("Invalid output cursor.");
                var state = owner.Inspect(request, cursor);
                response = new { op = "snapshot", request, first = state.First, next = state.Next, gap = cursor < state.First, ended = state.Ended, code = state.ExitCode, unknown = state.Unknown, outputUnavailable = state.OutputUnavailable, draining = state.Draining, firstFailure = state.FirstFailure, controlReceiptVersion = 1,
                    output = state.Output.Select(chunk => new { offset = chunk.Offset, data = Convert.ToBase64String(chunk.Bytes) }).ToArray() };
            }
            else if (op == "ack") { owner.Acknowledge(request); response = new { op = "acknowledged", request }; }
            else throw new ArgumentException("Invalid task control.");
        }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException or JsonException or IOException or UnauthorizedAccessException or KeyNotFoundException)
        { response = new { op = "error", message = "Original task control was not accepted; the original record was retained." }; }
        var output = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(response) + "\n");
        try { await stream.WriteAsync(output, cancellationToken).ConfigureAwait(false); await stream.FlushAsync(cancellationToken).ConfigureAwait(false); }
        catch {
            // A successful control followed by a failed response is not a
            // delivered receipt. Persist this before accepting a new session.
            if (acceptedControlRequest != null) { try { owner.MarkControlUncertain(acceptedControlRequest); } catch { } }
            throw;
        }
    }
}
