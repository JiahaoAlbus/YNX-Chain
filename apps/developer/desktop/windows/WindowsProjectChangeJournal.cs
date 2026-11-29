using System;
using System.Collections.Generic;
using System.IO;

namespace YNXDeveloper;

// One trusted-host monitor per broker. Overflow is explicit: callers must
// refresh instead of treating an incomplete event stream as complete.
internal sealed class WindowsProjectChangeJournal : IDisposable
{
    internal sealed record Change(string path, int type);
    internal sealed record Batch(bool overflow, Change[] changes);
    const int MaxEvents = 2048, MaxCharacters = 262144;
    readonly object gate = new(); readonly string root; readonly IDisposable rootLease;
    readonly Action<string> validate; readonly FileSystemWatcher watcher;
    readonly List<Change> pending = new(); int characters; bool overflow, failed, disposed;
    internal WindowsProjectChangeJournal(string root, IDisposable rootLease, Action<string> validate)
    {
        this.root = root; this.rootLease = rootLease; this.validate = validate;
        FileSystemWatcher? created = null;
        try {
            watcher = created = new FileSystemWatcher(root) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime };
            watcher.Created += (_, e) => Record(e.FullPath, 1); watcher.Changed += (_, e) => Record(e.FullPath, 0); watcher.Deleted += (_, e) => Record(e.FullPath, 2);
            watcher.Renamed += (_, e) => { Record(e.OldFullPath, 2); Record(e.FullPath, 1); };
            watcher.Error += (_, _) => Fail(); watcher.EnableRaisingEvents = true;
        } catch { try { created?.Dispose(); } finally { rootLease.Dispose(); } throw; }
    }
    void Lost() { lock (gate) { if (disposed) return; overflow = true; pending.Clear(); characters = 0; } }
    // A native watcher error may mean that monitoring has stopped altogether.
    // Do not let a single overflow acknowledgement make it appear healthy.
    internal void Fail() { lock (gate) { if (disposed) return; failed = true; pending.Clear(); characters = 0; } }
    internal void Record(string fullPath, int type)
    {
        string relative;
        try {
            relative = Path.GetRelativePath(root, fullPath).Replace('\\', '/');
            validate(relative);
        } catch { Lost(); return; }
        lock (gate) {
            if (disposed || failed || overflow) return;
            if (pending.Count >= MaxEvents || characters + relative.Length > MaxCharacters) { overflow = true; pending.Clear(); characters = 0; return; }
            pending.Add(new Change(relative, type)); characters += relative.Length;
        }
    }
    internal Batch Drain()
    {
        lock (gate) { if (disposed) throw new ObjectDisposedException(nameof(WindowsProjectChangeJournal)); if (failed) throw new IOException("Original project monitor failed; refresh and restart it."); var batch = new Batch(overflow, pending.ToArray()); overflow = false; pending.Clear(); characters = 0; return batch; }
    }
    public void Dispose()
    {
        lock (gate) { if (disposed) return; disposed = true; }
        try { watcher.Dispose(); } finally { rootLease.Dispose(); }
    }
}
