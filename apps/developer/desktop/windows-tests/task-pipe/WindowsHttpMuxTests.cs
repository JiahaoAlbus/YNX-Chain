using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using YNXDeveloper;

internal static class WindowsHttpMuxTests
{
    internal static async Task RunAsync(string node, string bridge)
    {
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e");
        options.ArgumentList.Add("const http=require('node:http'),{Duplex}=require('node:stream'),{createHash}=require('node:crypto');const server=http.createServer((req,res)=>{if(req.url!=='/slow'){res.end('bound:'+req.url);return}const hash=createHash('sha256');let size=0;req.pause();setTimeout(()=>req.resume(),30);req.on('data',part=>{size+=part.length;hash.update(part)});req.on('end',()=>res.end(size+':'+hash.digest('hex')))});const ws=new (require(process.env.YNX_HTTP_WS_FIXTURE).WebSocketServer)({server});ws.on('connection',s=>s.on('message',(data,binary)=>s.send(data,{binary})));require(process.env.YNX_HTTP_BRIDGE_FIXTURE).attach(server,Duplex.from({readable:process.stdin,writable:process.stdout}));");
        options.Environment["YNX_HTTP_BRIDGE_FIXTURE"] = bridge;
        options.Environment["YNX_HTTP_WS_FIXTURE"] = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(bridge)!, "../../theia/node_modules/ws"));
        using var process = Process.Start(options) ?? throw new IOException("HTTP bridge fixture did not start.");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            await using var mux = new WindowsHttpMux(new DuplexStream(process.StandardOutput.BaseStream, process.StandardInput.BaseStream));
            var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start();
            try
            {
                async Task Exchange(string path)
                {
                    using var client = new TcpClient();
                    var connect = client.ConnectAsync((IPEndPoint)listener.LocalEndpoint, deadline.Token);
                    var accepted = await listener.AcceptSocketAsync(deadline.Token); await connect;
                    await mux.AttachAsync(accepted, deadline.Token);
                    var request = Encoding.ASCII.GetBytes($"GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
                    await client.GetStream().WriteAsync(request, deadline.Token);
                    using var reader = new StreamReader(client.GetStream(), Encoding.UTF8);
                    var response = await reader.ReadToEndAsync(deadline.Token);
                    if (!response.Contains("HTTP/1.1 200 OK") || !response.Contains("bound:" + path)) throw new IOException("Original HTTP response changed across the inherited transport.");
                }
                await Exchange("/first");
                await Task.WhenAll(Exchange("/second"), Exchange("/third"));
                await Exchange("/after-close");
                await using var owned = await mux.OpenStreamAsync(deadline.Token);
                await owned.WriteAsync(Encoding.ASCII.GetBytes("GET /owned HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"), deadline.Token);
                using var ownedReader = new StreamReader(owned, Encoding.UTF8, false, 1024, true);
                if (!(await ownedReader.ReadToEndAsync(deadline.Token)).Contains("bound:/owned")) throw new IOException("Owned HTTP stream did not reach the original backend.");
            }
            finally { listener.Stop(); }
            await using (var gateway = new WindowsLocalGateway(mux))
            {
                using var browserHandler = new SocketsHttpHandler { UseProxy = false, UseCookies = false,
                    ConnectCallback = async (_, cancellationToken) => {
                        var socket = new Socket(AddressFamily.InterNetworkV6, SocketType.Stream, ProtocolType.Tcp);
                        try { await socket.ConnectAsync(IPAddress.IPv6Loopback, gateway.Origin.Port, cancellationToken); }
                        catch (SocketException) { socket.Dispose(); socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp); await socket.ConnectAsync(IPAddress.Loopback, gateway.Origin.Port, cancellationToken); }
                        return new NetworkStream(socket, true);
                    } };
                using var browser = new HttpClient(browserHandler);
                using var noCookie = await browser.GetAsync(new Uri(gateway.Origin, "no-cookie"), deadline.Token);
                if (noCookie.StatusCode != HttpStatusCode.Forbidden) throw new IOException("Local gateway accepted a request without its session cookie.");
                using var crossOrigin = new HttpRequestMessage(HttpMethod.Get, new Uri(gateway.Origin, "cross-origin"));
                crossOrigin.Headers.Add("Cookie", gateway.SessionCookieName + "=" + gateway.CookieValue); crossOrigin.Headers.Add("Origin", "https://untrusted.example");
                using var denied = await browser.SendAsync(crossOrigin, deadline.Token);
                if (denied.StatusCode != HttpStatusCode.Forbidden) throw new IOException("Local gateway accepted another origin.");
                using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(gateway.Origin, "owned%20file?q=one"));
                request.Headers.Add("Cookie", gateway.SessionCookieName + "=" + gateway.CookieValue);
                using var response = await browser.SendAsync(request, deadline.Token); var body = await response.Content.ReadAsStringAsync(deadline.Token);
                if (!response.IsSuccessStatusCode || body != "bound:/owned%20file?q=one") throw new IOException("Authorized original HTTP request changed in the gateway.");
                var originalBody = new byte[512000]; Array.Fill(originalBody, (byte)'b');
                using var slowRequest = new HttpRequestMessage(HttpMethod.Post, new Uri(gateway.Origin, "slow"));
                slowRequest.Headers.Add("Cookie", gateway.SessionCookieName + "=" + gateway.CookieValue); slowRequest.Content = new ByteArrayContent(originalBody);
                using var slowResponse = await browser.SendAsync(slowRequest, deadline.Token);
                var slowBody = await slowResponse.Content.ReadAsStringAsync(deadline.Token);
                var expectedDigest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(originalBody)).ToLowerInvariant();
                if (!slowResponse.IsSuccessStatusCode || slowBody != originalBody.Length + ":" + expectedDigest) throw new IOException("Slow original HTTP request changed across the inherited transport.");
                Console.WriteLine("Native gateway and Node backend preserved a large request under backpressure.");
                using var browserSocket = new ClientWebSocket(); browserSocket.Options.SetRequestHeader("Cookie", gateway.SessionCookieName + "=" + gateway.CookieValue);
                browserSocket.Options.SetRequestHeader("Origin", gateway.Origin.GetLeftPart(UriPartial.Authority));
                using var invoker = new HttpMessageInvoker(browserHandler, false);
                var wsOrigin = new UriBuilder(gateway.Origin) { Scheme = "ws", Path = "/rpc" }.Uri;
                using (var deniedSocket = new ClientWebSocket())
                {
                    try { await deniedSocket.ConnectAsync(wsOrigin, invoker, deadline.Token); throw new IOException("Unauthenticated WebSocket was accepted."); }
                    catch (WebSocketException) { }
                }
                await browserSocket.ConnectAsync(wsOrigin, invoker, deadline.Token);
                await browserSocket.SendAsync(Encoding.UTF8.GetBytes("original-rpc"), WebSocketMessageType.Text, true, deadline.Token);
                var bytes = new byte[128]; var result = await browserSocket.ReceiveAsync(bytes, deadline.Token);
                if (result.MessageType != WebSocketMessageType.Text || Encoding.UTF8.GetString(bytes, 0, result.Count) != "original-rpc") throw new IOException("WebSocket message changed across the gateway.");
            }
            Console.WriteLine("Native mux and real Node HTTP backend exchanged an original browser request over the inherited stream.");
        }
        finally
        {
            if (!process.HasExited) process.Kill();
            await process.WaitForExitAsync();
        }
    }
    sealed class DuplexStream : Stream
    {
        readonly Stream input, output;
        internal DuplexStream(Stream input, Stream output) { this.input = input; this.output = output; }
        public override bool CanRead => input.CanRead; public override bool CanWrite => output.CanWrite; public override bool CanSeek => false;
        public override long Length => throw new NotSupportedException(); public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() => output.Flush(); public override Task FlushAsync(CancellationToken cancellationToken) => output.FlushAsync(cancellationToken);
        public override int Read(byte[] buffer, int offset, int count) => input.Read(buffer, offset, count);
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => input.ReadAsync(buffer, cancellationToken);
        public override void Write(byte[] buffer, int offset, int count) => output.Write(buffer, offset, count);
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) => output.WriteAsync(buffer, cancellationToken);
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException(); public override void SetLength(long value) => throw new NotSupportedException();
        protected override void Dispose(bool disposing) { if (disposing) { input.Dispose(); output.Dispose(); } base.Dispose(disposing); }
    }
}
