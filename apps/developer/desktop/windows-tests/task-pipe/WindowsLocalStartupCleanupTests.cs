using YNXDeveloper;

internal static class WindowsLocalStartupCleanupTests
{
    sealed class Resource : IAsyncDisposable
    {
        internal int Calls; internal Exception? Failure;
        public ValueTask DisposeAsync() { Calls++; return Failure == null ? ValueTask.CompletedTask : ValueTask.FromException(Failure); }
    }
    internal static async Task RunAsync()
    {
        var startup = new IOException("original startup failure"); var processError = new IOException("process cleanup unknown"); var pipeError = new IOException("pipe cleanup unknown");
        var process = new Resource { Failure = processError }; var gateway = new Resource(); var pipes = new Resource { Failure = pipeError };
        try { await WindowsLocalStartupCleanup.AfterFailureAsync(startup, process, gateway, pipes); throw new Exception("Uncertain cleanup accepted."); }
        catch (WindowsLocalStartupUncertainException error)
        {
            if (error.InnerExceptions.Count != 3 || !ReferenceEquals(error.InnerExceptions[0], startup) || !ReferenceEquals(error.InnerExceptions[1], processError) || !ReferenceEquals(error.InnerExceptions[2], pipeError) ||
                !ReferenceEquals(error.OriginalResources[0], process) || !ReferenceEquals(error.OriginalResources[1], gateway) || !ReferenceEquals(error.OriginalResources[2], pipes)) throw;
        }
        if (process.Calls != 1 || gateway.Calls != 1 || pipes.Calls != 1) throw new Exception("Original cleanup was repeated or skipped.");
        var clean = new Resource(); await WindowsLocalStartupCleanup.AfterFailureAsync(startup, clean); if (clean.Calls != 1) throw new Exception("Confirmed cleanup was not performed.");
        var signals = 0; var waits = 0; var signalError = new IOException("signal failed");
        WindowsStartupExitCheck.Confirm(() => { signals++; throw signalError; }, () => { waits++; return true; });
        if (signals != 1 || waits != 1) throw new Exception("Confirmed original exit was not observed exactly once.");
        try { WindowsStartupExitCheck.Confirm(() => { signals++; throw signalError; }, () => { waits++; return false; }); throw new Exception("Unconfirmed exit accepted."); }
        catch (AggregateException error) { if (!error.InnerExceptions.Contains(signalError)) throw; }
        if (signals != 2 || waits != 2) throw new Exception("Original termination was repeated or not observed.");
        var releaseCount = 0; var waitError = new IOException("wait failed");
        try { WindowsJobExitMonitor.Observe(() => throw waitError, () => 0, () => releaseCount++); throw new Exception("Failed wait was accepted."); }
        catch (IOException error) { if (!ReferenceEquals(error, waitError)) throw; }
        if (releaseCount != 0) throw new Exception("Unconfirmed process released its original handles.");
        var codeError = new IOException("exit code unavailable");
        try { WindowsJobExitMonitor.Observe(() => { }, () => throw codeError, () => releaseCount++); throw new Exception("Missing exit code was accepted."); }
        catch (IOException error) { if (!ReferenceEquals(error, codeError)) throw; }
        if (releaseCount != 1 || WindowsJobExitMonitor.Observe(() => { }, () => 23, () => releaseCount++) != 23 || releaseCount != 2) throw new Exception("Confirmed process exit did not release its original handles.");
        Console.WriteLine("Startup cleanup retained original resources and all failure causes without replay.");
    }
}
