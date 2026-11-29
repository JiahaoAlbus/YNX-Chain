using System;
using System.IO;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// A single-controller channel for an original task owner. The pipe is limited
// to the same OS user; possession of the per-owner capability is also required.
// Its name and capability must be kept in the protected original-task record,
// not placed on a command line, in logs, or in a project file.
internal sealed class WindowsTaskPipe : IAsyncDisposable
{
    readonly NamedPipeServerStream server;
    readonly byte[] capability;
    readonly SemaphoreSlim gate = new(1, 1);
    readonly CancellationTokenSource shutdown = new();
    readonly TimeSpan authenticationTimeout;
    bool disposed;
    public string Name { get; }
    public string Capability => Convert.ToHexString(capability).ToLowerInvariant();

    WindowsTaskPipe(string name, byte[] token, TimeSpan timeout)
    {
        Name = name; capability = token; authenticationTimeout = timeout;
        server = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly,
            0, 0);
    }

    public static (string Name, string Capability) GenerateEndpoint()
        => ("ynx-cpp-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant(), Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant());
    public static WindowsTaskPipe Create(TimeSpan? timeout = null) { var endpoint = GenerateEndpoint(); return Restore(endpoint.Name, endpoint.Capability, timeout); }

    // The original owner may restart its pipe using only its own protected
    // record. A different name, project or capability is never inferred.
    public static WindowsTaskPipe Restore(string name, string token, TimeSpan? timeout = null)
    {
        if (!ValidEndpoint(name, token))
            throw new ArgumentException("Invalid original task pipe capability.");
        var limit = timeout ?? TimeSpan.FromSeconds(10); if (limit <= TimeSpan.Zero || limit > TimeSpan.FromMinutes(1)) throw new ArgumentOutOfRangeException(nameof(timeout));
        return new WindowsTaskPipe(name, Convert.FromHexString(token), limit);
    }

    internal static bool ValidEndpoint(string? name, string? token) => name?.Length == 56 && name.StartsWith("ynx-cpp-", StringComparison.Ordinal) && IsHex(name.AsSpan(8)) && token?.Length == 64 && IsHex(token.AsSpan());

    static bool IsHex(ReadOnlySpan<char> value)
    {
        foreach (var character in value) if (!((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f'))) return false;
        return true;
    }

    public async Task<Session> AcceptAsync(CancellationToken cancellationToken)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, shutdown.Token);
        await gate.WaitAsync(linked.Token).ConfigureAwait(false);
        var hasConnection = false;
        try
        {
            if (disposed) throw new ObjectDisposedException(nameof(WindowsTaskPipe));
            for (;;)
            {
                await server.WaitForConnectionAsync(linked.Token).ConfigureAwait(false);
                hasConnection = true;
                bool authenticated;
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(linked.Token); deadline.CancelAfter(authenticationTimeout);
                try { authenticated = await AuthenticateAsync(server, capability, deadline.Token).ConfigureAwait(false); }
                catch (OperationCanceledException) when (!linked.IsCancellationRequested) { authenticated = false; }
                catch (IOException) { authenticated = false; }
                if (authenticated) return new Session(this, server);
                // A peer can close after connecting, leaving the pipe broken
                // and IsConnected false. Disconnect still resets that server
                // instance so that the original owner can accept a reconnect.
                server.Disconnect();
                hasConnection = false;
            }
        }
        catch { try { if (hasConnection) server.Disconnect(); } finally { gate.Release(); } throw; }
    }

    static async Task<bool> AuthenticateAsync(Stream stream, byte[] expected, CancellationToken cancellationToken)
    {
        // Read exactly one bounded line, without buffering any subsequent task
        // frame. Invalid clients do not learn whether a prefix was correct.
        var line = new byte[65]; var count = 0;
        while (count < line.Length)
        {
            var read = await stream.ReadAsync(line.AsMemory(count, 1), cancellationToken).ConfigureAwait(false);
            if (read == 0) return false;
            if (line[count++] == (byte)'\n') break;
        }
        if (count != 65 || line[64] != (byte)'\n') return false;
        var text = Encoding.ASCII.GetString(line, 0, 64);
        if (!IsHex(text.AsSpan())) return false;
        var supplied = Convert.FromHexString(text);
        try { return CryptographicOperations.FixedTimeEquals(supplied, expected); }
        finally { CryptographicOperations.ZeroMemory(supplied); }
    }

    void Release()
    {
        try { server.Disconnect(); }
        finally { gate.Release(); }
    }

    public async ValueTask DisposeAsync()
    {
        shutdown.Cancel();
        await gate.WaitAsync().ConfigureAwait(false);
        try { if (!disposed) { disposed = true; server.Dispose(); CryptographicOperations.ZeroMemory(capability); } }
        finally { gate.Release(); }
    }

    internal sealed class Session : IAsyncDisposable
    {
        WindowsTaskPipe? owner;
        public Stream Stream { get; }
        internal Session(WindowsTaskPipe owner, Stream stream) { this.owner = owner; Stream = stream; }
        public ValueTask DisposeAsync() { Interlocked.Exchange(ref owner, null)?.Release(); return ValueTask.CompletedTask; }
    }
}
