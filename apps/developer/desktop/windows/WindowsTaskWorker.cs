using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;

namespace YNXDeveloper;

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
