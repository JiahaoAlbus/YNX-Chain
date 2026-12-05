using System;
using System.IO;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// The trusted host owns this relay and the original owner's capability. The
// caller receives only an already-authorized byte stream, never the capability
// or an arbitrary pipe selector. This is a transport, not a sandbox or an
// authorization to execute tasks outside the original owner's policy.
internal sealed class WindowsTaskRelay
{
    const int Limit = 1024 * 1024;
    readonly string name, capability;
    internal WindowsTaskRelay(string name, string capability)
    {
        if (!WindowsTaskPipe.ValidEndpoint(name, capability)) throw new ArgumentException("Invalid original task channel.");
        this.name = name; this.capability = capability;
    }
    internal bool Matches(string originalName, string originalCapability)
    {
        if (name != originalName || !WindowsTaskPipe.ValidEndpoint(originalName, originalCapability)) return false;
        var first = Convert.FromHexString(capability); var second = Convert.FromHexString(originalCapability);
        try { return CryptographicOperations.FixedTimeEquals(first, second); }
        finally { CryptographicOperations.ZeroMemory(first); CryptographicOperations.ZeroMemory(second); }
    }
    internal async Task RunAsync(Stream input, Stream output, CancellationToken cancellationToken)
    {
        var reader = new FrameReader(input, Limit);
        while (!cancellationToken.IsCancellationRequested)
        {
            var request = await reader.ReadAsync(cancellationToken).ConfigureAwait(false); if (request == null) return;
            ValidateRequest(request);
            byte[]? response;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken); timeout.CancelAfter(TimeSpan.FromSeconds(15));
            try
            {
                await using var owner = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await owner.ConnectAsync(timeout.Token).ConfigureAwait(false);
                var auth = Encoding.ASCII.GetBytes(capability + "\n");
                try { await owner.WriteAsync(auth, timeout.Token).ConfigureAwait(false); }
                finally { Array.Clear(auth); }
                // A failed write or missing reply may already have affected the
                // original owner. Never resend this frame or invent an outcome.
                await owner.WriteAsync(request, timeout.Token).ConfigureAwait(false);
                await owner.WriteAsync(new byte[] { (byte)'\n' }, timeout.Token).ConfigureAwait(false);
                await owner.FlushAsync(timeout.Token).ConfigureAwait(false);
                response = await new FrameReader(owner, 2 * Limit).ReadAsync(timeout.Token).ConfigureAwait(false);
                if (response == null) throw new IOException("Original owner closed before acknowledgement.");
                using var document = JsonDocument.Parse(response);
                if (document.RootElement.ValueKind != JsonValueKind.Object || !document.RootElement.TryGetProperty("op", out var op) || op.ValueKind != JsonValueKind.String) throw new IOException("Original owner returned an invalid response.");
            }
            catch (Exception error) when (error is IOException or OperationCanceledException or JsonException)
            {
                if (cancellationToken.IsCancellationRequested) throw;
                response = Encoding.UTF8.GetBytes("{\"op\":\"error\",\"message\":\"Original task result is unknown; original record retained.\"}");
                await output.WriteAsync(response, cancellationToken).ConfigureAwait(false); await output.WriteAsync(new byte[] { (byte)'\n' }, cancellationToken).ConfigureAwait(false); await output.FlushAsync(cancellationToken).ConfigureAwait(false);
                return;
            }
            await output.WriteAsync(response, cancellationToken).ConfigureAwait(false); await output.WriteAsync(new byte[] { (byte)'\n' }, cancellationToken).ConfigureAwait(false); await output.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
    }
    static void ValidateRequest(byte[] bytes)
    {
        using var document = JsonDocument.Parse(bytes); var value = document.RootElement;
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("op", out var operation) || operation.ValueKind != JsonValueKind.String) throw new IOException("Invalid original task request.");
        var op = operation.GetString();
        if (op == "list") return;
        // The retained owner currently launches its worker outside the
        // AppContainer. Until that execution path has its own isolation proof,
        // this inherited endpoint is recovery-only even if the backend is
        // compromised. It must not become a full-trust task launch capability.
        if (op is not ("input" or "resize" or "cancel" or "inspect" or "ack" or "control-observed") ||
            !value.TryGetProperty("request", out var request) || request.ValueKind != JsonValueKind.String || !Guid.TryParseExact(request.GetString(), "D", out var id) || id.ToString("D") != request.GetString())
            throw new IOException("Invalid original task request.");
        if (value.TryGetProperty("controlId", out var control)) {
            if (op is not ("input" or "resize" or "control-observed") || control.ValueKind != JsonValueKind.String || !Guid.TryParseExact(control.GetString(), "D", out var controlId) || controlId.ToString("D") != control.GetString()) throw new IOException("Invalid original control identity.");
        } else if (op == "control-observed") throw new IOException("Original control identity is unavailable.");
        if (value.TryGetProperty("receiptToken", out var receipt)) {
            if (op != "control-observed" || receipt.ValueKind != JsonValueKind.String || !Guid.TryParseExact(receipt.GetString(), "D", out var token) || token.ToString("D") != receipt.GetString()) throw new IOException("Invalid original control receipt.");
        } else if (op == "control-observed") throw new IOException("Original control receipt is unavailable.");
    }
    sealed class FrameReader
    {
        readonly Stream stream; readonly int limit; readonly byte[] buffer = new byte[4096]; int offset, end;
        internal FrameReader(Stream stream, int limit) { this.stream = stream; this.limit = limit; }
        internal async Task<byte[]?> ReadAsync(CancellationToken cancellationToken)
        {
            using var line = new MemoryStream();
            for (;;)
            {
                if (offset == end)
                {
                    end = await stream.ReadAsync(buffer, cancellationToken).ConfigureAwait(false); offset = 0;
                    if (end == 0) { if (line.Length == 0) return null; throw new IOException("Original task frame was truncated."); }
                }
                var newline = Array.IndexOf(buffer, (byte)'\n', offset, end - offset); var stop = newline < 0 ? end : newline;
                var length = stop - offset; if (line.Length + length > limit) throw new IOException("Original task frame exceeds its limit.");
                line.Write(buffer, offset, length); offset = newline < 0 ? end : newline + 1;
                if (newline >= 0) return line.ToArray();
            }
        }
    }
}
