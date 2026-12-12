using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using YNXBrowser.Windows;
using Microsoft.Web.WebView2.Core;

// Await continuations on one thread, like the owning WPF dispatcher. This is not WPF.
sealed class SerialContext : SynchronizationContext
{
    readonly BlockingCollection<(SendOrPostCallback callback, object? state)> queue = new();
    public override void Post(SendOrPostCallback callback, object? state) => queue.Add((callback, state));
    public static void Run(Func<Task> action)
    {
        var context = new SerialContext();
        SetSynchronizationContext(context);
        var task = action();
        task.ContinueWith(_ => context.queue.CompleteAdding(), TaskScheduler.Default);
        foreach (var work in context.queue.GetConsumingEnumerable())
            work.callback(work.state);
        task.GetAwaiter().GetResult();
    }
}
static class Checks
{
    static readonly List<object> results = [];
    static string root = "";
    static TaskCompletionSource Gate()
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        TestHost.ReleaseActions.Add(() => { gate.TrySetResult(); });
        return gate;
    }
    static void Assert(bool condition, string detail)
    {
        if (!condition)
            throw new Exception(detail);
    }
    static async Task Wait(Func<bool> condition)
    {
        for (var i = 0; i < 1000; i++)
        {
            if (condition())
                return;
            await Task.Delay(1);
        }
        throw new Exception("fixture deadline");
    }
    static string[] Urls(string file)
    {
        if (!File.Exists(file))
            return [];
        return JsonDocument.Parse(File.ReadAllText(file)).RootElement.EnumerateArray().Select(x => x.GetProperty("Url").GetString()!).ToArray();
    }
    static void Seed(string file, params string[] urls)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, JsonSerializer.Serialize(urls.Select(url => new { Id = Guid.NewGuid(), Url = url, Title = url, Private = false })));
    }
    static async Task Case(string name, Func<string, Task> test)
    {
        var folder = Path.Combine(root, name);
        Directory.CreateDirectory(folder);
        TestHost.Reset(folder);
        try
        {
            await test(Path.Combine(folder, "state.json"));
            results.Add(new
            {
                name,
                status = "PASS",
                fakeEngineNavigations = TestHost.NavigatedUrls.ToArray()
            });
        }
        catch (Exception error)
        {
            results.Add(new { name, status = "FAIL", reason = error.Message, fakeEngineNavigations = TestHost.NavigatedUrls.ToArray() });
        }
        finally
        {
            foreach (var release in TestHost.ReleaseActions) release();
            try { await Task.WhenAll(TestHost.TrackedTasks).WaitAsync(TimeSpan.FromSeconds(5)); }
            catch { /* The case already records the error; release owned fake continuations. */ }
        }
    }
    static async Task Run()
    {
        root = Path.GetFullPath(Environment.GetCommandLineArgs()[1]);
        Directory.CreateDirectory(root);
        await Case("clear-close-restart", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/old");
            await w.TestClear();
            w.TestClose();
            Assert(Urls(file).Length == 0, "old tabs returned on close");
            var reopened = new MainWindow(file);
            await reopened.TestRestore();
            Assert(!Urls(file).Contains("https://qa.invalid/old"), "cold restore resurrected old URL");
        });
        await Case("clear-continue-private-repeat", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            await w.TestOpen("https://qa.invalid/B");
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(file)!, "bookmarks.jsonl"), "keep-bookmarks");
            await w.TestClear();
            await w.TestOpen("https://qa.invalid/private", true);
            w.TestSave();
            Assert(Urls(file).Length == 0, "private activity revived ordinary state");
            w.TestCore(0).NavigateFromPage("https://qa.invalid/passive", false);
            Assert(Urls(file).Length == 0, "passive cleared page revived recovery");
            await w.TestAddress(0, "https://qa.invalid/new");
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/new" }), "fresh navigation revived other old tabs");
            await w.TestOpen("https://qa.invalid/new-tab");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/new", "https://qa.invalid/new-tab" }), "new ordinary recovery incorrect");
            var reopened = new MainWindow(file);
            await reopened.TestRestore();
            await reopened.TestClear();
            await reopened.TestClear();
            reopened.TestClose();
            Assert(Urls(file).Length == 0, "repeat clear/close revived state");
            Assert(File.ReadAllText(Path.Combine(Path.GetDirectoryName(file)!, "bookmarks.jsonl")) == "keep-bookmarks", "unrelated local record was cleared");
        });
        await Case("clear-late-callback", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://qa.invalid/old-pending");
            var oldId = core.Latest;
            await w.TestClear();
            Assert(core.ReplayStart(oldId), "revoked navigation start was accepted");
            core.Complete(oldId);
            w.TestSave();
            Assert(Urls(file).Length == 0, "late completion revived cleared URL");
            core.AutoComplete = true;
            await w.TestAddress(0, "https://qa.invalid/new");
            core.Complete(oldId);
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/new" }), "old callback contaminated fresh navigation");
        });
        await Case("restore-pending-order-close", async file =>
        {
            var expected = new[] { "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C" };
            Seed(file, expected);
            var gate = Gate();
            TestHost.EnvironmentSteps.Enqueue(() => Task.CompletedTask);
            TestHost.EnvironmentSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            var restoring = w.TestRestore();
            await Wait(() => TestHost.EnvironmentCalls == 2);
            w.TestSave();
            Assert(Urls(file).SequenceEqual(expected), "partial restore overwrote or reordered original snapshot");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "close lost pending restoration records");
            gate.SetResult();
            await restoring;
            Assert(w.TestCount == 1, "late Open added tabs after close");
            Assert(Urls(file).SequenceEqual(expected), "late restore overwrote the closing snapshot");
        });
        await Case("restore-failed-item-cold-reopen", async file =>
        {
            var expected = new[] { "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C" };
            Seed(file, expected);
            TestHost.EnvironmentSteps.Enqueue(() => Task.CompletedTask);
            TestHost.EnvironmentSteps.Enqueue(() => Task.FromException(new TaskCanceledException("fixture init cancelled")));
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "failed restore lost or reordered an unopened record");
            var next = new MainWindow(file);
            await next.TestRestore();
            next.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "cold retry did not retain original order");
        });
        await Case("restore-clear-wins-new-activity", async file =>
        {
            Seed(file, "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C");
            var gate = Gate();
            TestHost.EnvironmentSteps.Enqueue(() => Task.CompletedTask);
            TestHost.EnvironmentSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            var restoring = w.TestRestore();
            await Wait(() => TestHost.EnvironmentCalls == 2);
            await w.TestClear();
            await w.TestOpen("https://qa.invalid/fresh");
            w.TestSave();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/fresh" }), "cleared pending restore blocked or contaminated new recovery");
            gate.SetResult();
            await restoring;
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/fresh" }), "late restore reversed explicit clear");
        });
        await Case("cancel-clear-and-cancel-close", async file =>
        {
            Seed(file, "https://qa.invalid/A", "https://qa.invalid/B");
            var gate = Gate();
            TestHost.EnvironmentSteps.Enqueue(() => Task.CompletedTask);
            TestHost.EnvironmentSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            var restoring = w.TestRestore();
            await Wait(() => TestHost.EnvironmentCalls == 2);
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.No;
            await w.TestClear();
            w.TestClose(true);
            gate.SetResult();
            await restoring;
            Assert(w.TestCount == 2 && Urls(file).Length == 2, "cancelled clear/close discarded recovery");
        });
        await Case("clear-close-while-profile-awaits", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            var gate = Gate();
            TestHost.ClearSteps.Enqueue(() => gate.Task);
            var clearing = w.TestClear();
            await Wait(() => TestHost.ProfileClearCalls == 1);
            await w.TestClear();
            w.TestClose();
            Assert(Urls(file).Length == 0, "close while clearing revived state");
            gate.SetResult();
            await clearing;
            Assert(Urls(file).Length == 0, "late profile clear saved old state");
        });
        await Case("unknown-file-kept", async file =>
        {
            var raw = "{\"futureVersion\":99,\"tabs\":\"unknown\"}";
            File.WriteAllText(file, raw);
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestSave();
            w.TestClose();
            Assert(File.ReadAllText(file) == raw, "unreadable original recovery was overwritten");
        });
        await Case("unknown-fields-kept", async file =>
        {
            File.WriteAllText(file, "[{\"Id\":\"" + Guid.NewGuid() + "\",\"Url\":\"https://qa.invalid/A\",\"Title\":\"A\",\"Private\":false,\"Future\":42}]");
            var raw = File.ReadAllText(file);
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestClose();
            Assert(File.ReadAllText(file) == raw, "future recovery fields silently dropped");
        });
        foreach (var privacy in new[] { "missing", "null", "string", "duplicate" })
        {
            await Case("unknown-private-" + privacy, async file =>
            {
                var suffix = privacy switch
                {
                    "missing" => "",
                    "null" => ",\"Private\":null",
                    "string" => ",\"Private\":\"false\"",
                    _ => ",\"Private\":true,\"Private\":false"
                };
                var url = "https://qa.invalid/unknown-private";
                var raw = "[{\"Id\":\"" + Guid.NewGuid() + "\",\"Url\":\"" + url + "\",\"Title\":\"unknown\"" + suffix + "}]";
                File.WriteAllText(file, raw);
                var w = new MainWindow(file);
                await w.TestRestore();
                w.TestClose();
                Assert(File.ReadAllText(file) == raw, "unknown privacy recovery was rewritten");
                Assert(!TestHost.NavigatedUrls.Contains(url), "unknown privacy address was automatically opened");
            });
        }
        await Case("profile-failure-not-false-success", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            TestHost.ClearSteps.Enqueue(() => Task.FromException(new Exception("fixture profile failure")));
            await w.TestClear();
            w.TestClose();
            Assert(Urls(file).Length == 0, "profile failure revived recovery");
            Assert(w.TestStatus.Contains("some website data could not"), "profile failure claimed complete success");
        });
        await Case("record-only-finished-download-once", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            var log = Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl");
            var d = w.TestCore(0).BeginDownload("proposed.bin").DownloadOperation;
            Assert(!File.Exists(log), "prompt acceptance was recorded as a completed download");
            d.SetState(CoreWebView2DownloadState.Interrupted, true);
            Assert(!File.Exists(log), "interrupted transfer was recorded");
            d.SetState(CoreWebView2DownloadState.InProgress);
            d.ResultFilePath = "final.bin";
            d.SetState(CoreWebView2DownloadState.Completed);
            d.SetState(CoreWebView2DownloadState.Completed);
            Assert(File.ReadAllLines(log).Single().Contains("final.bin"), "missing or duplicated final filename");
            w.TestClose();
        });
        await Case("no-private-cancelled-or-retired-download-records", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            await w.TestOpen("https://qa.invalid/private", true);
            var log = Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl");
            w.TestCore(1).BeginDownload("private.bin").DownloadOperation.SetState(CoreWebView2DownloadState.Completed);
            var ordinary = w.TestCore(0);
            var cancelled = ordinary.BeginDownload("cancelled.bin").DownloadOperation;
            cancelled.SetState(CoreWebView2DownloadState.Interrupted);
            cancelled.SetState(CoreWebView2DownloadState.Completed);
            var cleared = ordinary.BeginDownload("cleared.bin").DownloadOperation;
            await w.TestClear();
            cleared.SetState(CoreWebView2DownloadState.Completed);
            var late = ordinary.BeginDownload("late.bin").DownloadOperation;
            w.TestClose();
            late.SetState(CoreWebView2DownloadState.Completed);
            Assert(!File.Exists(log), "unexpected private, cancelled or retired download record");
        });
        await Case("private-popup-stays-private", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/private", true);
            w.TestCore(0).Popup("https://qa.invalid/child");
            await Wait(() => w.TestCount == 2);
            w.TestClose();
            Assert(Urls(file).Length == 0 && w.TestPrivateCount == 2, "private popup or recovery escaped private mode");
        });
        var failed = results.Any(item => JsonSerializer.Serialize(item).Contains("\"FAIL\""));
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            status = failed ? "FAIL" : "PASS",
            checks = results,
            engine = "EXPLICIT_WEBVIEW2_AND_WPF_DOUBLES",
            fileIO = "REAL_BCL_ISOLATED_DIRECTORY",
            windowsRuntime = "NOT_TESTED",
            sdkCertificateGeneration = Environment.GetEnvironmentVariable("DOTNET_GENERATE_ASPNET_CERTIFICATE"),
            sdkGlobalToolsPath = Environment.GetEnvironmentVariable("DOTNET_ADD_GLOBAL_TOOLS_TO_PATH")
        }));
        if (failed)
            Environment.ExitCode = 1;
    }
    public static void Main() => SerialContext.Run(Run);
}
