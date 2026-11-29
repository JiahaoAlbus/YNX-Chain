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
