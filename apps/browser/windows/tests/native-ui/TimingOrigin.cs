using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace YNXBrowser.NativeUi;

// Disposable UIA stimulus only. A local page gives both browsers the exact
// same link activation, without remote debugging, injected scripts or typing
// into the Edge omnibox. The measured document must come from real IANA HTTPS.
sealed class TimingOrigin : IDisposable
{
    readonly TcpListener listener = new(IPAddress.Loopback, 0) { ExclusiveAddressUse = true };
    readonly CancellationTokenSource stop = new(TimeSpan.FromSeconds(120));
    readonly Task service;
    readonly string host, path;
    readonly byte[] page;
    internal enum Response { StartLink, Forbidden, Pending }
    readonly Response responseMode;
    public string Url => "http://" + host + path;
    public string Title { get; }
    public string Link { get; }
    public bool Healthy => !service.IsCompleted;
    int exactRequests;
    public int ExactRequests => Volatile.Read(ref exactRequests);

    public TimingOrigin(Response response = Response.StartLink)
    {
        responseMode = response;
        string run = Guid.NewGuid().ToString("N");
        Title = "YNX QA start " + run;
        Link = "Open IANA reference " + run;
        path = "/" + Guid.NewGuid().ToString("N");
        listener.Start(4);
        host = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
        string html = "<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer>" +
            "<title>" + Title + "</title><a rel=noreferrer referrerpolicy=no-referrer " +
            "href=\"" + Probe.Iana + "\">" + Link + "</a>";
        // These two cases exercise the installed address bar after the real
        // HTTPS flows. Neither is an Internet result or a timing benchmark.
        if (response == Response.Forbidden)
            html = "<!doctype html><title>Restricted</title><p>Request denied.</p>" + new string(' ', 1024);
        string status = response == Response.Forbidden ? "403 Forbidden" : "200 OK";
        page = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: text/html; charset=utf-8\r\n" +
            "Content-Security-Policy: default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n" +
            "X-Content-Type-Options: nosniff\r\nX-DNS-Prefetch-Control: off\r\nReferrer-Policy: no-referrer\r\n" +
            "Cache-Control: no-store\r\nConnection: close\r\nContent-Length: " + html.Length + "\r\n\r\n" + html);
        service = Serve();
    }

    async Task Serve()
    {
        while (!stop.IsCancellationRequested)
        {
            using var client = await listener.AcceptTcpClientAsync(stop.Token).ConfigureAwait(false);
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            deadline.CancelAfter(TimeSpan.FromMilliseconds(1500));
            try
            {
                using var stream = client.GetStream();
                var bytes = new byte[12288];
                int received = 0;
                while (received < bytes.Length)
                {
                    int n = await stream.ReadAsync(bytes.AsMemory(received), deadline.Token).ConfigureAwait(false);
                    if (n == 0) break;
                    received += n;
                    string headers = Encoding.ASCII.GetString(bytes, 0, received);
                    if (!headers.Contains("\r\n\r\n", StringComparison.Ordinal)) continue;
                    var lines = headers.Split("\r\n", StringSplitOptions.None);
                    bool exact = headers.EndsWith("\r\n\r\n", StringComparison.Ordinal) &&
                        lines[0] == "GET " + path + " HTTP/1.1" &&
                        lines.Where(s => s.StartsWith("Host:", StringComparison.OrdinalIgnoreCase))
                             .SequenceEqual(new[] { "Host: " + host }, StringComparer.OrdinalIgnoreCase);
                    if (exact) Interlocked.Increment(ref exactRequests);
                    if (exact && responseMode == Response.Pending)
                    {
                        // Until the observer confirms Stop the server sends
                        // no response. Disposal always releases this task.
                        await Task.Delay(TimeSpan.FromSeconds(23), stop.Token).ConfigureAwait(false);
                        break;
                    }
                    byte[] response = exact ? page :
                        Encoding.ASCII.GetBytes("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                    await stream.WriteAsync(response, deadline.Token).ConfigureAwait(false);
                    break;
                }
            }
            catch (Exception error) when (error is IOException or SocketException or OperationCanceledException) { }
        }
    }

    public void Dispose()
    {
        stop.Cancel();
        listener.Stop();
        try { service.GetAwaiter().GetResult(); }
        catch (Exception e) when (e is OperationCanceledException or ObjectDisposedException or SocketException) { }
        stop.Dispose();
    }
}
