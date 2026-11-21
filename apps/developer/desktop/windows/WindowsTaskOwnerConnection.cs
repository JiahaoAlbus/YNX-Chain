using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// A readiness query never starts, acknowledges, cancels or replays a task.
// A timeout is deliberately not evidence that the original owner is dead.
internal static class WindowsTaskOwnerConnection
{
    internal sealed record Attached(string Name, string Capability, JsonElement Tasks);

    // Only a newly and exclusively created journal permits a new owner. If any
    // subsequent step fails, its partial state stays on disk and this method
    // cannot be used to launch a replacement.
    [SupportedOSPlatform("windows")]
    internal static async Task<Attached> StartFreshAsync(string profile, string workspace, string project, CancellationToken cancellationToken)
    {
        var journal = WindowsTaskJournal.CreateNew(profile, workspace, project);
        var endpoint = WindowsTaskPipe.GenerateEndpoint();
        journal.PublishChannel(endpoint.Name, endpoint.Capability);
        try
        {
            using var launch = WindowsTaskHostLauncher.Start(profile, workspace, project, endpoint.Name, endpoint.Capability);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken); timeout.CancelAfter(TimeSpan.FromSeconds(20));
            var tasks = await DiscoverAsync(endpoint.Name, endpoint.Capability, timeout.Token).ConfigureAwait(false);
            return new Attached(endpoint.Name, endpoint.Capability, tasks);
        }
        catch
        {
            // Process handle closure does not terminate the owner. Its outcome
            // may be unknown, so neither retry nor remove the original record.
            try { journal.RecordOwnerFailure("Initial owner readiness was not confirmed; original state retained."); } catch { }
            throw;
        }
    }

    // Recovery only attaches to the persisted endpoint. A timeout, missing pipe
    // or malformed response cannot authorize a replacement owner.
    [SupportedOSPlatform("windows")]
    internal static async Task<Attached> AttachExistingAsync(string profile, string workspace, string project, CancellationToken cancellationToken)
    {
        var journal = WindowsTaskJournal.OpenExisting(profile, workspace, project);
        var endpoint = journal.ReadChannel();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken); timeout.CancelAfter(TimeSpan.FromSeconds(20));
        var tasks = await DiscoverAsync(endpoint.Name, endpoint.Capability, timeout.Token).ConfigureAwait(false);
        return new Attached(endpoint.Name, endpoint.Capability, tasks);
    }

    internal static async Task<JsonElement> DiscoverAsync(string name, string capability, CancellationToken cancellationToken)
    {
        if (!WindowsTaskPipe.ValidEndpoint(name, capability)) throw new ArgumentException("Invalid original owner channel.");
        await using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await client.ConnectAsync(cancellationToken).ConfigureAwait(false);
        var request = Encoding.ASCII.GetBytes(capability + "\n{\"op\":\"list\"}\n");
        try { await client.WriteAsync(request, cancellationToken).ConfigureAwait(false); await client.FlushAsync(cancellationToken).ConfigureAwait(false); }
        finally { Array.Clear(request); }
        // Do not use an unbounded StreamReader against a local peer.
        using var response = new MemoryStream(); var one = new byte[1];
        while (response.Length <= 1024 * 1024)
        {
            if (await client.ReadAsync(one, cancellationToken).ConfigureAwait(false) == 0) throw new IOException("Original owner disconnected before discovery completed.");
            if (one[0] == (byte)'\n') break;
            response.WriteByte(one[0]);
        }
        if (response.Length > 1024 * 1024) throw new IOException("Original owner discovery exceeded its limit.");
        using var document = JsonDocument.Parse(response.ToArray()); var value = document.RootElement;
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("op", out var op) || op.ValueKind != JsonValueKind.String || op.GetString() != "list" ||
            !value.TryGetProperty("active", out var active) || (active.ValueKind != JsonValueKind.Null && (active.ValueKind != JsonValueKind.String || !ValidRequest(active.GetString()))) ||
            !value.TryGetProperty("unreviewed", out var unreviewed) || unreviewed.ValueKind != JsonValueKind.Object)
            throw new IOException("Original owner discovery response is invalid.");
        foreach (var task in unreviewed.EnumerateObject())
            if (!ValidRequest(task.Name) || task.Value.ValueKind != JsonValueKind.Number || !task.Value.TryGetUInt32(out _)) throw new IOException("Original owner discovery response is invalid.");
        return value.Clone();
    }
    static bool ValidRequest(string? value) => value != null && Guid.TryParseExact(value, "D", out var request) && request.ToString("D") == value;
}
