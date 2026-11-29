using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace YNXDeveloper;

// Keep the original handles alive when cleanup cannot be confirmed. A caller
// must not treat this as permission to start a replacement workbench.
internal sealed class WindowsLocalStartupUncertainException : AggregateException
{
    internal IReadOnlyList<IAsyncDisposable?> OriginalResources { get; }
    internal WindowsLocalStartupUncertainException(List<Exception> errors, IAsyncDisposable?[] resources)
        : base("Local workbench startup and cleanup are unresolved; original resources were retained.", errors)
    { OriginalResources = Array.AsReadOnly(resources); }
}

internal static class WindowsLocalStartupCleanup
{
    internal static async Task AfterFailureAsync(Exception startup, params IAsyncDisposable?[] resources)
    {
        var errors = new List<Exception> { startup };
        foreach (var resource in resources)
        {
            if (resource == null) continue;
            try { await resource.DisposeAsync().ConfigureAwait(false); }
            catch (Exception error) { errors.Add(error); }
        }
        if (errors.Count > 1) throw new WindowsLocalStartupUncertainException(errors, resources);
    }
}

internal static class WindowsStartupExitCheck
{
    // A failed termination call may mean that the process already exited.
    // Only the wait result proves that the original process is no longer live.
    internal static void Confirm(Action terminate, Func<bool> waitForExit)
    {
        Exception? terminationError = null;
        try { terminate(); } catch (Exception error) { terminationError = error; }
        try { if (waitForExit()) return; }
        catch (Exception error) { throw new AggregateException("Original startup process exit is unconfirmed.", terminationError == null ? new[] { error } : new[] { terminationError, error }); }
        throw new AggregateException("Original startup process exit is unconfirmed.", terminationError == null ? Array.Empty<Exception>() : new[] { terminationError });
    }
}

internal static class WindowsJobExitMonitor
{
    internal static uint Observe(Action waitForExit, Func<uint> readExitCode, Action release)
    {
        var exited = false;
        try { waitForExit(); exited = true; return readExitCode(); }
        finally { if (exited) release(); }
    }
}
