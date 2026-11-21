using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

namespace YNXDeveloper;

internal static class WindowsTaskSandboxIdentity
{
    internal static string For(string projectId, string requestId)
    {
        if (!Guid.TryParseExact(projectId, "D", out var project) || project.ToString("D") != projectId || !Guid.TryParseExact(requestId, "D", out var request) || request.ToString("D") != requestId) throw new ArgumentException("Original task identity is invalid.");
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes("ynx-cpp-task-sandbox-v1\n" + projectId + "\n" + requestId));
        var result = new Guid(digest.AsSpan(0, 16)).ToString("D");
        if (result == projectId || result == Guid.Empty.ToString("D")) throw new IOException("Original task isolation identity is invalid.");
        return result;
    }
}

internal interface IWindowsTaskWorker : IDisposable
{
    StreamWriter StandardInput { get; }
    StreamReader StandardOutput { get; }
    StreamReader StandardError { get; }
    Task WaitForExitAsync();
    void VerifyTarget(int pid);
}

// Used by the portable supervisor fixtures. The Windows production owner
// supplies a separate worker launcher and never uses this adapter.
internal sealed class FixtureTaskWorker : IWindowsTaskWorker
{
    readonly Process process;
    FixtureTaskWorker(Process process) { this.process = process; }
    internal static IWindowsTaskWorker Start(ProcessStartInfo options)
    {
        if (options.UseShellExecute || !options.RedirectStandardInput || !options.RedirectStandardOutput || !options.RedirectStandardError || !Path.IsPathFullyQualified(options.FileName)) throw new IOException("Original worker input is not verified.");
        return new FixtureTaskWorker(Process.Start(options) ?? throw new IOException("Original worker did not start."));
    }
    public StreamWriter StandardInput => process.StandardInput;
    public StreamReader StandardOutput => process.StandardOutput;
    public StreamReader StandardError => process.StandardError;
    public Task WaitForExitAsync() => process.WaitForExitAsync();
    public void VerifyTarget(int pid) { }
    public void Dispose() => process.Dispose();
}
