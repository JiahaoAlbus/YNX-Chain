using YNXDeveloper;

internal static class WindowsProjectChangeJournalTests
{
    sealed class Lease : IDisposable { internal bool Released; public void Dispose() { Released = true; } }
    internal static async Task RunAsync()
    {
        var root = Directory.CreateTempSubdirectory("ynx-watch-fixture-"); var lease = new Lease();
        try {
            var failedLease = new Lease();
            try { using var invalid = new WindowsProjectChangeJournal(Path.Combine(root.FullName, "missing"), failedLease, _ => { }); throw new IOException("Missing monitor root was accepted."); }
            catch (ArgumentException) { } catch (DirectoryNotFoundException) { }
            if (!failedLease.Released) throw new IOException("Failed monitor did not release its original root lease.");
            using (var journal = new WindowsProjectChangeJournal(root.FullName, lease, relative => {
                if (string.IsNullOrEmpty(relative) || relative.Split('/').Any(part => part is "" or "." or "..")) throw new IOException("Outside fixture.");
            })) {
                var path = Path.Combine(root.FullName, "original.txt"); await File.WriteAllTextAsync(path, "one");
                var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5); bool observed = false;
                while (!observed && DateTime.UtcNow < deadline) { var batch = journal.Drain(); observed = batch.changes.Any(change => change.path == "original.txt" && (change.type == 0 || change.type == 1)); if (!observed) await Task.Delay(20); }
                if (!observed) throw new IOException("Original directory change was not observed.");
                var renamed = Path.Combine(root.FullName, "renamed.txt"); File.Move(path, renamed);
                bool oldRemoved = false, newAdded = false; deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5);
                while ((!oldRemoved || !newAdded) && DateTime.UtcNow < deadline) { var batch = journal.Drain(); oldRemoved |= batch.changes.Any(change => change.path == "original.txt" && change.type == 2); newAdded |= batch.changes.Any(change => change.path == "renamed.txt" && change.type == 1); if (!oldRemoved || !newAdded) await Task.Delay(20); }
                if (!oldRemoved || !newAdded) throw new IOException("Original project rename was not reported as removal and addition.");
                File.Delete(renamed); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5); bool removed = false;
                while (!removed && DateTime.UtcNow < deadline) { var batch = journal.Drain(); removed = batch.changes.Any(change => change.path == "renamed.txt" && change.type == 2); if (!removed) await Task.Delay(20); }
                if (!removed) throw new IOException("Original project removal was not observed.");
                for (int i = 0; i < 2050; i++) journal.Record(path, 0);
                var overflow = journal.Drain(); if (!overflow.overflow || overflow.changes.Length != 0) throw new IOException("Monitor overflow did not request a refresh.");
                journal.Record(Path.Combine(root.FullName, "..", "foreign.txt"), 0);
                if (!journal.Drain().overflow) throw new IOException("An invalid event escaped its original root.");
            }
            if (!lease.Released) throw new IOException("Original monitor lease was not released.");
            Console.WriteLine("Project monitor observed real changes and reported overflow without crossing its root.");
        } finally { root.Delete(true); }
    }
}
