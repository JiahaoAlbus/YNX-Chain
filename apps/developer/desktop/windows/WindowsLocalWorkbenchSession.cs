using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

[SupportedOSPlatform("windows")]
internal sealed class WindowsLocalWorkbenchSession : IAsyncDisposable
{
    readonly WindowsBrokerPipes pipes; readonly WindowsJobProcess process; readonly WindowsLocalGateway gateway;
    internal Uri Origin => gateway.Origin;
    internal string CookieName => gateway.SessionCookieName;
    internal string CookieValue => gateway.CookieValue;
    internal string CookieDomain => gateway.CookieDomain;
    internal Task<uint> Exit => process.Exit;
    WindowsLocalWorkbenchSession(WindowsBrokerPipes pipes, WindowsJobProcess process, WindowsLocalGateway gateway) { this.pipes = pipes; this.process = process; this.gateway = gateway; }
    internal bool Owns(Uri uri) => uri.Scheme == Origin.Scheme && uri.Port == Origin.Port && string.Equals(uri.Host, Origin.Host, StringComparison.OrdinalIgnoreCase) && string.IsNullOrEmpty(uri.UserInfo);

    internal static async Task<WindowsLocalWorkbenchSession> StartAsync(string workspace, CancellationToken cancellationToken)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        // Inspect installed inputs before creating any project binding or owner.
        var payload = LocalWorkbenchPayload.Inspect(Path.Combine(AppContext.BaseDirectory, "Resources"));
        var mayCreate = WindowsLocalProject.WouldCreate(workspace);
        if (mayCreate) WindowsTaskHostLauncher.CheckStartPrerequisites();
        var project = WindowsLocalProject.Open(workspace, allowCreate: mayCreate);
        var original = await project.ConnectOwnerAsync(cancellationToken).ConfigureAwait(false);
        using var container = new WindowsAppContainer(project.ProjectId);
        var runtime = await Task.Run(() => project.PrepareRuntime(payload, container), cancellationToken).ConfigureAwait(false);
        var state = project.PrepareSandbox(container).State;
        WindowsBrokerPipes? pipes = null; WindowsLocalGateway? gateway = null; WindowsJobProcess? process = null;
        try
        {
            pipes = await WindowsBrokerPipes.CreateAsync(cancellationToken).ConfigureAwait(false);
            var mux = pipes.CreateUiTransport(); gateway = new WindowsLocalGateway(mux);
            var system = Environment.GetEnvironmentVariable("SystemRoot") ?? throw new IOException("Windows system environment is unavailable.");
            var environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
                ["SystemRoot"] = system, ["WINDIR"] = system, ["PATH"] = Path.Combine(system, "System32"),
                ["HOME"] = state, ["USERPROFILE"] = state, ["TEMP"] = state, ["TMP"] = state,
                ["THEIA_APP_PROJECT_PATH"] = runtime, ["THEIA_CONFIG_DIR"] = project.Profile, ["THEIA_HOSTS"] = gateway.Origin.Authority,
                ["YNX_WORKSPACE_MODE"] = "local", ["YNX_LOCAL_WORKSPACE"] = project.Workspace,
                ["YNX_LOCAL_PROFILE"] = project.Profile, ["YNX_LOCAL_PROJECT_ID"] = project.ProjectId,
                ["YNX_WINDOWS_PROJECT_PIPE"] = "9", ["YNX_WINDOWS_TASK_PIPE"] = "10", ["YNX_WINDOWS_HTTP_PIPE"] = "11",
            };
            var files = new WindowsProjectFileBroker(new WindowsProjectFiles(project)); var tasks = new WindowsTaskRelay(original.Name, original.Capability);
            var entry = Path.Combine(runtime, "lib", "backend", "main.js");
            process = WindowsJobProcess.Start(payload.Node, new[] { entry, project.Workspace }, project.Workspace, project.Profile, environment, container, project.ProjectId, pipes, files, tasks);
            await WaitReadyAsync(gateway, process, cancellationToken).ConfigureAwait(false);
            var session = new WindowsLocalWorkbenchSession(pipes, process, gateway); pipes = null; process = null; gateway = null; return session;
        }
        finally
        {
            try { if (process != null) await process.DisposeAsync(); }
            finally { try { if (gateway != null) await gateway.DisposeAsync(); } finally { if (pipes != null) await pipes.DisposeAsync(); } }
        }
    }
    static async Task WaitReadyAsync(WindowsLocalGateway gateway, WindowsJobProcess process, CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken); timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var handler = new SocketsHttpHandler { UseProxy = false, UseCookies = false,
            ConnectCallback = async (_, token) => {
                Socket? socket = null;
                try {
                    socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                    try { await socket.ConnectAsync(IPAddress.Loopback, gateway.Origin.Port, token).ConfigureAwait(false); }
                    catch (SocketException) { socket.Dispose(); socket = new Socket(AddressFamily.InterNetworkV6, SocketType.Stream, ProtocolType.Tcp); await socket.ConnectAsync(IPAddress.IPv6Loopback, gateway.Origin.Port, token).ConfigureAwait(false); }
                    var stream = new NetworkStream(socket, true); socket = null; return stream;
                } finally { socket?.Dispose(); }
            } };
        using var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(3) };
        while (!timeout.IsCancellationRequested)
        {
            if (process.Exit.IsCompleted) throw new IOException("Local workbench backend exited before readiness.");
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, gateway.Origin);
                request.Headers.Add("Cookie", gateway.SessionCookieName + "=" + gateway.CookieValue);
                using var response = await client.SendAsync(request, timeout.Token).ConfigureAwait(false);
                if (response.IsSuccessStatusCode && response.Content.Headers.ContentType?.MediaType == "text/html") return;
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException) { if (timeout.IsCancellationRequested) break; }
            await Task.Delay(200, timeout.Token).ConfigureAwait(false);
        }
        throw new IOException("Local workbench readiness was not confirmed; original project and task state were retained.");
    }
    public async ValueTask DisposeAsync()
    {
        try { await process.DisposeAsync(); }
        finally { try { await gateway.DisposeAsync(); } finally { await pipes.DisposeAsync(); } }
    }
}
