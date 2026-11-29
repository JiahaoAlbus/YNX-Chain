using YNXDeveloper;
using System.Text;
using System.Text.Json;

internal static class WindowsProjectChangeJournalTests
{
    sealed class Lease : IDisposable { internal bool Released; public void Dispose() { Released = true; } }
    internal static async Task RunAsync()
    {
        var root = Directory.CreateTempSubdirectory("ynx-watch-fixture-"); var lease = new Lease();
        try {
            var broker = new WindowsProjectFileBroker(_ => new WindowsProjectFiles.Snapshot(Encoding.UTF8.GetBytes("original"), new string('a', 64)), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
                () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), watchFactory: () => throw new IOException("Unexpected monitor start."));
            var frames = string.Join('\n', new[] { "watch-poll", "watch-stop", "read" }.Select(op => JsonSerializer.Serialize(op == "read" ? (object)new { id = Guid.NewGuid(), op, path = "a" } : new { id = Guid.NewGuid(), op }))) + "\n";
            using (var input = new MemoryStream(Encoding.UTF8.GetBytes(frames))) using (var output = new MemoryStream()) {
                await broker.RunAsync(input, output, CancellationToken.None);
                var replies = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
                using var poll = JsonDocument.Parse(replies[0]); using var stop = JsonDocument.Parse(replies[1]); using var read = JsonDocument.Parse(replies[2]);
                if (poll.RootElement.GetProperty("code").GetString() != "PROJECT_REQUEST_FAILED" || !stop.RootElement.GetProperty("result").GetProperty("stopped").GetBoolean() || !read.RootElement.GetProperty("ok").GetBoolean()) throw new IOException("Absent monitor was not safely stopped while preserving project access.");
            }
            var failedLease = new Lease();
            try { using var invalid = new WindowsProjectChangeJournal(Path.Combine(root.FullName, "missing"), failedLease, _ => { }); throw new IOException("Missing monitor root was accepted."); }
            catch (ArgumentException) { } catch (DirectoryNotFoundException) { }
            if (!failedLease.Released) throw new IOException("Failed monitor did not release its original root lease.");
            var failedWatchLease = new Lease();
            var failedWatchBroker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
                () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(), watchFactory: () => {
                    var monitor = new WindowsProjectChangeJournal(root.FullName, failedWatchLease, _ => { }); monitor.Fail(); return monitor;
                });
            var failureFrames = string.Join('\n', new[] { "watch-start", "watch-poll", "watch-poll", "watch-stop" }.Select(op => JsonSerializer.Serialize(new { id = Guid.NewGuid(), op }))) + "\n";
            using (var input = new MemoryStream(Encoding.UTF8.GetBytes(failureFrames))) using (var output = new MemoryStream()) {
                await failedWatchBroker.RunAsync(input, output, CancellationToken.None);
                var replies = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
                using var started = JsonDocument.Parse(replies[0]); using var firstPoll = JsonDocument.Parse(replies[1]); using var secondPoll = JsonDocument.Parse(replies[2]); using var stopped = JsonDocument.Parse(replies[3]);
                if (!started.RootElement.GetProperty("ok").GetBoolean() || firstPoll.RootElement.GetProperty("code").GetString() != "PROJECT_REQUEST_FAILED" || secondPoll.RootElement.GetProperty("code").GetString() != "PROJECT_REQUEST_FAILED" || !stopped.RootElement.GetProperty("result").GetProperty("stopped").GetBoolean() || !failedWatchLease.Released) throw new IOException("A failed monitor was not retained until the original stop.");
            }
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
                journal.Fail();
                for (var i = 0; i < 2; i++) { try { journal.Drain(); throw new Exception("A failed native monitor was reported as healthy."); } catch (IOException) { } }
            }
            if (!lease.Released) throw new IOException("Original monitor lease was not released.");
            Console.WriteLine("Project monitor observed real changes and reported overflow without crossing its root.");
        } finally { root.Delete(true); }
    }
}
