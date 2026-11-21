using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// This full-trust host authenticates every HTTP request and WebSocket upgrade
// before forwarding it to the unbound AppContainer backend. It does not grant
// that backend network access or expose project/owner handles to the browser.
internal sealed class WindowsLocalGateway : IAsyncDisposable
{
    const string CookieName = "ynx_local_session";
    const long MaxBody = 32L * 1024 * 1024;
    readonly HttpListener listener = new(); readonly CancellationTokenSource shutdown = new();
    readonly SemaphoreSlim requests = new(32, 32); readonly HttpMessageInvoker client; readonly Task accept;
    readonly byte[] secret; readonly string authority;
    readonly ConcurrentDictionary<long, Task> active = new(); long nextRequest;
    internal Uri Origin { get; }
    internal string CookieValue => Convert.ToHexString(secret).ToLowerInvariant();
    internal string CookieDomain => Origin.Host;
    internal string SessionCookieName => CookieName;
    internal WindowsLocalGateway(WindowsHttpMux mux)
    {
        secret = RandomNumberGenerator.GetBytes(32);
        var name = "ynx-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant() + ".localhost";
        var probe = new TcpListener(IPAddress.Loopback, 0); probe.Start(); var port = ((IPEndPoint)probe.LocalEndpoint).Port; probe.Stop();
        Origin = new Uri($"http://{name}:{port}/"); authority = Origin.Authority;
        var handler = new SocketsHttpHandler { UseProxy = false, UseCookies = false, AllowAutoRedirect = false,
            ConnectCallback = async (context, cancellationToken) => {
                if (!context.DnsEndPoint.Host.Equals(name, StringComparison.OrdinalIgnoreCase) || context.DnsEndPoint.Port != port) throw new IOException("Unexpected local backend destination.");
                return await mux.OpenStreamAsync(cancellationToken).ConfigureAwait(false);
            } };
        client = new HttpMessageInvoker(handler, true);
        try { listener.Prefixes.Add(Origin.AbsoluteUri); listener.Start(); }
        catch { client.Dispose(); CryptographicOperations.ZeroMemory(secret); throw; }
        accept = AcceptAsync();
    }
    async Task AcceptAsync()
    {
        try
        {
            while (!shutdown.IsCancellationRequested)
            {
                var context = await listener.GetContextAsync().WaitAsync(shutdown.Token).ConfigureAwait(false);
                var id = Interlocked.Increment(ref nextRequest); var running = HandleAsync(context); active[id] = running;
                _ = running.ContinueWith(_ => active.TryRemove(id, out var ignored), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            }
        }
        catch (Exception error) when (error is OperationCanceledException or HttpListenerException or ObjectDisposedException) { }
    }
    bool Authorized(HttpListenerRequest request)
    {
        if (request.RemoteEndPoint == null || !IPAddress.IsLoopback(request.RemoteEndPoint.Address) ||
            !string.Equals(request.UserHostName, authority, StringComparison.OrdinalIgnoreCase) || request.Url == null ||
            !string.Equals(request.Url.Host, Origin.Host, StringComparison.OrdinalIgnoreCase) || request.Url.Port != Origin.Port) return false;
        var origin = request.Headers["Origin"];
        if (!string.IsNullOrEmpty(origin) && !string.Equals(origin, Origin.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase)) return false;
        var cookies = request.Cookies.Cast<Cookie>().Where(item => item.Name == CookieName).ToArray();
        if (cookies.Length != 1 || cookies[0].Value.Length != 64) return false;
        try { var supplied = Convert.FromHexString(cookies[0].Value); try { return CryptographicOperations.FixedTimeEquals(secret, supplied); } finally { CryptographicOperations.ZeroMemory(supplied); } }
        catch (FormatException) { return false; }
    }
    async Task HandleAsync(HttpListenerContext context)
    {
        if (!Authorized(context.Request)) { context.Response.StatusCode = 403; context.Response.Close(); return; }
        var held = false;
        try
        {
            await requests.WaitAsync(shutdown.Token).ConfigureAwait(false); held = true;
            if (context.Request.IsWebSocketRequest) await WebSocketAsync(context).ConfigureAwait(false);
            else await HttpAsync(context).ConfigureAwait(false);
        }
        catch (Exception error) when (error is IOException or HttpRequestException or WebSocketException or HttpListenerException or OperationCanceledException or ObjectDisposedException or InvalidOperationException or ArgumentException or SocketException or NotSupportedException)
        { try { context.Response.Abort(); } catch (Exception failure) when (failure is ObjectDisposedException or HttpListenerException or InvalidOperationException) { } }
        finally { if (held) requests.Release(); }
    }
    Uri Target(HttpListenerRequest request, bool webSocket = false)
    {
        var raw = request.RawUrl ?? throw new IOException("Local request path is unavailable.");
        if (!raw.StartsWith('/') || raw.StartsWith("//", StringComparison.Ordinal) || raw.Contains('\r') || raw.Contains('\n')) throw new IOException("Invalid local request path.");
        var builder = new UriBuilder(Origin) { Scheme = webSocket ? "ws" : "http", Path = raw.Split('?')[0], Query = raw.Contains('?') ? raw[(raw.IndexOf('?') + 1)..] : "" };
        return builder.Uri;
    }
    static bool HopHeader(string name) => name.Equals("Host", StringComparison.OrdinalIgnoreCase) || name.Equals("Connection", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase) || name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase) || name.Equals("Upgrade", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("Keep-Alive", StringComparison.OrdinalIgnoreCase) || name.Equals("Proxy-Connection", StringComparison.OrdinalIgnoreCase);
    async Task HttpAsync(HttpListenerContext context)
    {
        var incoming = context.Request;
        if (incoming.HasEntityBody && (incoming.ContentLength64 < 0 || incoming.ContentLength64 > MaxBody)) { context.Response.StatusCode = 413; context.Response.Close(); return; }
        using var request = new HttpRequestMessage(new HttpMethod(incoming.HttpMethod), Target(incoming));
        request.Version = HttpVersion.Version11; request.Headers.Host = authority;
        if (incoming.HasEntityBody) { request.Content = new StreamContent(incoming.InputStream); request.Content.Headers.ContentLength = incoming.ContentLength64; }
        foreach (var name in incoming.Headers.AllKeys.Where(name => name != null && !HopHeader(name!)))
            foreach (var value in incoming.Headers.GetValues(name!) ?? Array.Empty<string>())
                if (!request.Headers.TryAddWithoutValidation(name!, value)) request.Content?.Headers.TryAddWithoutValidation(name!, value);
        using var response = await client.SendAsync(request, shutdown.Token).ConfigureAwait(false);
        context.Response.StatusCode = (int)response.StatusCode;
        foreach (var header in response.Headers.Concat(response.Content.Headers))
        {
            if (HopHeader(header.Key)) continue;
            if (header.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) { context.Response.ContentType = string.Join(", ", header.Value); continue; }
            foreach (var value in header.Value) context.Response.AppendHeader(header.Key, value);
        }
        if (response.Content.Headers.ContentLength is long length) context.Response.ContentLength64 = length;
        else context.Response.SendChunked = true;
        await response.Content.CopyToAsync(context.Response.OutputStream, shutdown.Token).ConfigureAwait(false); context.Response.Close();
    }
    async Task WebSocketAsync(HttpListenerContext context)
    {
        using var upstream = new ClientWebSocket();
        var origin = context.Request.Headers["Origin"]; if (!string.IsNullOrEmpty(origin)) upstream.Options.SetRequestHeader("Origin", origin);
        var cookie = context.Request.Headers["Cookie"]; if (!string.IsNullOrEmpty(cookie)) upstream.Options.SetRequestHeader("Cookie", cookie);
        foreach (var value in (context.Request.Headers["Sec-WebSocket-Protocol"] ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)) upstream.Options.AddSubProtocol(value);
        await upstream.ConnectAsync(Target(context.Request, true), client, shutdown.Token).ConfigureAwait(false);
        var accepted = await context.AcceptWebSocketAsync(upstream.SubProtocol).ConfigureAwait(false);
        using var browser = accepted.WebSocket; using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token);
        async Task Copy(WebSocket source, WebSocket destination)
        {
            var buffer = new byte[64 * 1024];
            for (;;) {
                var result = await source.ReceiveAsync(buffer, lifetime.Token).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) { if (destination.State == WebSocketState.Open) await destination.CloseOutputAsync(result.CloseStatus ?? WebSocketCloseStatus.NormalClosure, result.CloseStatusDescription, lifetime.Token).ConfigureAwait(false); return; }
                await destination.SendAsync(buffer.AsMemory(0, result.Count), result.MessageType, result.EndOfMessage, lifetime.Token).ConfigureAwait(false);
            }
        }
        var first = Copy(browser, upstream); var second = Copy(upstream, browser);
        try {
            var completed = await Task.WhenAny(first, second).ConfigureAwait(false); await completed.ConfigureAwait(false);
            await Task.WhenAny(ReferenceEquals(completed, first) ? second : first, Task.Delay(TimeSpan.FromSeconds(3), shutdown.Token)).ConfigureAwait(false);
            lifetime.Cancel(); await Task.WhenAll(first, second).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { }
    }
    public async ValueTask DisposeAsync()
    {
        shutdown.Cancel(); listener.Close(); client.Dispose(); await accept.ConfigureAwait(false);
        var remaining = Task.WhenAll(active.Values); await Task.WhenAny(remaining, Task.Delay(TimeSpan.FromSeconds(5))).ConfigureAwait(false);
        CryptographicOperations.ZeroMemory(secret);
    }
}
