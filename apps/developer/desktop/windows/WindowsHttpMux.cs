using System;
using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// Multiplex already-authorized local browser connections over one inherited
// duplex stream. Authentication and listener ownership belong to the host;
// this type never opens or selects a network endpoint.
internal sealed class WindowsHttpMux : IAsyncDisposable
{
    const int MaxFrame = 64 * 1024, MaxConnections = 32;
    const byte Open = 1, Data = 2, End = 3, Abort = 4;
    readonly Stream pipe; readonly SemaphoreSlim writeLock = new(1, 1), openLock = new(1, 1), slots = new(MaxConnections, MaxConnections);
    readonly CancellationTokenSource shutdown = new(); readonly ConcurrentDictionary<uint, Connection> connections = new();
    readonly Task reader; long nextId; int disposed;
    sealed class Connection
    {
        internal readonly Socket Socket;
        internal bool LocalEnded, RemoteEnded; internal readonly object Gate = new();
        internal Connection(Socket socket) => Socket = socket;
    }
    internal WindowsHttpMux(Stream pipe) { this.pipe = pipe; if (!pipe.CanRead || !pipe.CanWrite) throw new ArgumentException("Duplex transport required."); reader = ReadAsync(); }
    // HttpClient needs a duplex Stream. Construct a short-lived owned socket
    // pair; only the exact peer created here can enter the inherited channel.
    internal async Task<Stream> OpenStreamAsync(CancellationToken cancellationToken)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start(1); Socket? client = null;
        try
        {
            client = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
            await client.ConnectAsync((IPEndPoint)listener.LocalEndpoint, cancellationToken).ConfigureAwait(false);
            Socket accepted;
            for (;;)
            {
                accepted = await listener.AcceptSocketAsync(cancellationToken).ConfigureAwait(false);
                if (accepted.RemoteEndPoint is IPEndPoint peer && client.LocalEndPoint is IPEndPoint own && peer.Equals(own)) break;
                accepted.Dispose();
            }
            try { await AttachAsync(accepted, cancellationToken).ConfigureAwait(false); }
            catch { accepted.Dispose(); throw; }
            var stream = new NetworkStream(client, ownsSocket: true); client = null; return stream;
        }
        finally { client?.Dispose(); listener.Stop(); }
    }
    internal async Task AttachAsync(Socket socket, CancellationToken cancellationToken)
    {
        if (socket == null || !socket.Connected || Volatile.Read(ref disposed) != 0) throw new IOException("Local browser connection is unavailable.");
        await slots.WaitAsync(cancellationToken).ConfigureAwait(false);
        try { await openLock.WaitAsync(cancellationToken).ConfigureAwait(false); }
        catch { slots.Release(); throw; }
        try
        {
            var serial = Interlocked.Increment(ref nextId);
            if (serial > uint.MaxValue) { slots.Release(); throw new IOException("Local browser connection identity exhausted."); }
            var id = (uint)serial; var connection = new Connection(socket);
            if (!connections.TryAdd(id, connection)) { slots.Release(); throw new IOException("Duplicate local browser connection."); }
            try { await SendAsync(Open, id, ReadOnlyMemory<byte>.Empty, cancellationToken).ConfigureAwait(false); }
            catch { Remove(id); throw; }
            _ = PumpAsync(id, connection);
        }
        finally { openLock.Release(); }
    }
    async Task PumpAsync(uint id, Connection connection)
    {
        var buffer = new byte[MaxFrame];
        try
        {
            while (!shutdown.IsCancellationRequested)
            {
                var count = await connection.Socket.ReceiveAsync(buffer, SocketFlags.None, shutdown.Token).ConfigureAwait(false);
                if (count == 0)
                {
                    lock (connection.Gate) connection.LocalEnded = true;
                    await SendAsync(End, id, ReadOnlyMemory<byte>.Empty, shutdown.Token).ConfigureAwait(false);
                    lock (connection.Gate) if (connection.RemoteEnded) Remove(id);
                    return;
                }
                await SendAsync(Data, id, buffer.AsMemory(0, count), shutdown.Token).ConfigureAwait(false);
            }
        }
        catch (Exception error) when (error is IOException or SocketException or ObjectDisposedException or OperationCanceledException)
        {
            if (!shutdown.IsCancellationRequested && connections.ContainsKey(id)) try { await SendAsync(Abort, id, ReadOnlyMemory<byte>.Empty, shutdown.Token).ConfigureAwait(false); } catch (Exception e) when (e is IOException or ObjectDisposedException or OperationCanceledException) { }
            Remove(id);
        }
    }
    async Task SendAsync(byte kind, uint id, ReadOnlyMemory<byte> payload, CancellationToken cancellationToken)
    {
        var header = new byte[9]; header[0] = kind; BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(1), id); BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(5), (uint)payload.Length);
        await writeLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try { await pipe.WriteAsync(header, cancellationToken).ConfigureAwait(false); if (!payload.IsEmpty) await pipe.WriteAsync(payload, cancellationToken).ConfigureAwait(false); await pipe.FlushAsync(cancellationToken).ConfigureAwait(false); }
        finally { writeLock.Release(); }
    }
    async Task ReadAsync()
    {
        var header = new byte[9];
        try
        {
            while (!shutdown.IsCancellationRequested)
            {
                await pipe.ReadExactlyAsync(header, shutdown.Token).ConfigureAwait(false);
                var kind = header[0]; var id = BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(1)); var size = BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(5));
                if (id == 0 || size > MaxFrame || kind is not (Data or End or Abort) || kind != Data && size != 0 || kind == Data && size == 0) throw new IOException("Invalid local HTTP frame.");
                var payload = new byte[(int)size]; if (size != 0) await pipe.ReadExactlyAsync(payload, shutdown.Token).ConfigureAwait(false);
                if (!connections.TryGetValue(id, out var connection)) { if (id <= Volatile.Read(ref nextId) && kind is End or Abort) continue; throw new IOException("Unknown local HTTP connection."); }
                if (kind == Data)
                {
                    lock (connection.Gate) if (connection.RemoteEnded) throw new IOException("Data followed local HTTP close.");
                    try {
                        var offset = 0; while (offset < payload.Length) { var sent = await connection.Socket.SendAsync(payload.AsMemory(offset), SocketFlags.None, shutdown.Token).ConfigureAwait(false); if (sent == 0) throw new SocketException((int)SocketError.ConnectionReset); offset += sent; }
                    } catch (Exception error) when (error is SocketException or ObjectDisposedException) {
                        Remove(id); await SendAsync(Abort, id, ReadOnlyMemory<byte>.Empty, shutdown.Token).ConfigureAwait(false);
                    }
                }
                else if (kind == End)
                {
                    lock (connection.Gate) { if (connection.RemoteEnded) throw new IOException("Duplicate local HTTP close."); connection.RemoteEnded = true; }
                    try { connection.Socket.Shutdown(SocketShutdown.Send); } catch (SocketException) { }
                    lock (connection.Gate) if (connection.LocalEnded) Remove(id);
                }
                else Remove(id);
            }
        }
        catch (Exception error) when (error is IOException or SocketException or ObjectDisposedException or OperationCanceledException)
        { shutdown.Cancel(); foreach (var id in connections.Keys) Remove(id); }
    }
    void Remove(uint id) { if (connections.TryRemove(id, out var connection)) { connection.Socket.Dispose(); slots.Release(); } }
    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        shutdown.Cancel(); pipe.Dispose(); foreach (var id in connections.Keys) Remove(id);
        await reader.ConfigureAwait(false);
    }
}
