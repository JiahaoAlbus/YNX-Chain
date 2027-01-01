using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using YNXBrowser.Windows;
using Microsoft.Web.WebView2.Core;
using WebError = Microsoft.Web.WebView2.Core.CoreWebView2WebErrorStatus;
using System.Windows.Input;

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
    static async Task<CoreWebView2DownloadOperation> Begin(CoreWebView2 core, string filename)
    {
        var request = core.BeginDownload(filename);
        Assert(!request.Completed, "download review re-entered the engine callback");
        await Wait(() => request.Completed);
        Assert(!request.Cancel, "an explicitly approved transfer was cancelled");
        return request.DownloadOperation;
    }
    static bool Reopen(MainWindow window, bool repeat = false) =>
        window.TestTabKey(Key.T, ModifierKeys.Control | ModifierKeys.Shift, repeat);

    static async Task CheckReopening()
    {
        await Case("reopen-verified-page-requires-explicit-address-enter", async file =>
        {
            const string page = "https://qa.invalid/receipt?confirmation=42";
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen(page);
            var old = w.TestTabId(1);
            w.TestDraft("never copy this draft");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")).Press();
            await w.TestCloseTab();
            await w.TestCloseStale(old);
            await w.TestWrites();
            var history = Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl");
            var previous = File.ReadAllBytes(history);
            Assert(w.TestClosedPages == 1 && w.ReopenItem.IsEnabled && Urls(file).Length == 0, "close not recorded exactly once");
            w.TestDraft("current tab draft");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            int controllers = TestHost.ControllerCalls;
            Assert(Reopen(w) && w.TestCount == 2 && w.TestSelected == 1 && w.TestTabId(1) != old &&
                w.TestAddressText == page && w.TestHomeText == page && w.TestOnceEngine == null &&
                w.TestIdentity == "普通网络 · 待确认网址" && w.TestTitle(1) == "待打开 · qa.invalid" &&
                w.ReviewOpenButton.IsVisible && !w.HomeSubmitButton.IsVisible && Keyboard.FocusedElement == w.Address,
                "reopen did not present the confirmed address as a fresh local review");
            Assert(w.TestTabKey(Key.L, ModifierKeys.Control) && w.TestTabKey(Key.Escape, ModifierKeys.None),
                "review shortcut not handled");
            w.TestReviewBack();
            w.TestShow(0);
            Assert(w.TestAddressText == "current tab draft" && w.TestOnceEngine == "Google", "source tab lost its draft or selection");
            await w.TestSelect(1);
            w.TestSave();
            Assert(w.TestHomeText == page && TestHost.ControllerCalls == controllers &&
                TestHost.NavigatedUrls.SequenceEqual(new[] {page}) && Urls(file).Length == 0 &&
                File.ReadAllBytes(history).SequenceEqual(previous), "merely reviewing reloaded, replayed or persisted a page");
            await w.TestAddress(1, page);
            await w.TestWrites();
            Assert(TestHost.ControllerCalls == controllers + 1 && TestHost.NavigatedUrls.SequenceEqual(new[] {page,page}) &&
                Urls(file).Single() == page && !w.TestCore(1).Profile.IsInPrivateModeEnabled &&
                !w.ReviewOpenButton.IsVisible && !w.ReopenItem.IsEnabled, "explicit Enter did not open exactly once");
            w.TestClose();
        });
        await Case("reopen-bounded-lifo-with-empty-and-auto-repeat", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            for (int i = 0; i < 12; i++)
            {
                await w.TestOpen("https://qa.invalid/tab/" + i);
                await w.TestCloseTab();
            }
            Assert(w.TestClosedPages == 10 && Reopen(w, repeat:true) && w.TestCount == 1 && w.TestClosedPages == 10,
                "stack overflowed or held shortcut consumed a tab");
            for (int i = 11; i >= 2; i--)
            {
                w.TestReopenMenu();
                Assert(w.TestAddressText == "https://qa.invalid/tab/" + i, "wrong close order");
                await w.TestCloseTab();
            }
            Assert(Reopen(w) && !w.ReopenItem.IsEnabled && w.TestStatus.Contains("暂无") &&
                TestHost.NavigatedUrls.Count == 12 && w.TestCount == 1 && w.TestClosedPages == 0,
                "empty command sent a request or a preview was pushed again");
            w.TestClose();
        });
        await Case("reopen-private-boundary-and-background-close", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen("https://normal.invalid/path");
            await w.TestOpen("https://private.invalid/path", true);
            w.TestDraft("private draft");
            await w.TestCloseIndex(1);
            w.TestReopenMenu();
            Assert(!w.ReopenItem.IsEnabled && Reopen(w) && w.TestCount == 2 && w.TestClosedPages == 1 &&
                w.TestAddressText == "private draft" && !w.TestStatus.Contains("normal.invalid"),
                "ordinary reopen entry exposed in private context");
            await w.TestCloseTab();
            Assert(w.TestClosedPages == 1 && Reopen(w) && w.TestAddressText == "https://normal.invalid/path",
                "private page captured instead of the closed ordinary page");
            await w.TestOpen(AddressPolicy.Blank, true);
            await w.TestReviewButton();
            Assert(!w.TestTitle(1).Contains("normal.invalid") && w.TestAddressText == "" &&
                !w.ReviewOpenButton.IsVisible && TestHost.NavigatedUrls.Count == 2, "review leaked or sent into private tab");
            w.TestClose();
        });
        foreach (string cause in new[] { "blank", "pending", "failed", "same-address-failed", "renderer", "onion", "encoded-onion" })
        {
            await Case("reopen-denies-" + cause, async file =>
            {
                const string page = "https://qa.invalid/known";
                var w = new MainWindow(file);
                await w.TestOpen(AddressPolicy.Blank);
                await w.TestOpen(cause == "blank" ? AddressPolicy.Blank : page);
                var core = w.TestCore(1);
                if (cause == "renderer") core.FailRenderer();
                else if (cause == "onion") core.Navigate("https://example.onion/");
                else if (cause == "encoded-onion") core.Navigate("https://qa.invalid/?redirect=hidden%252eonion");
                else if (cause == "blank") w.TestDraft("https://qa.invalid/not-committed");
                else
                {
                    core.AutoComplete = false;
                    core.Navigate(cause == "same-address-failed" ? page : "https://qa.invalid/unknown");
                    if (cause != "pending") core.Complete(core.Latest, false);
                }
                int calls = TestHost.NavigatedUrls.Count;
                await w.TestCloseTab();
                core.Complete(core.Latest);
                Assert(Reopen(w) && w.TestClosedPages == 0 && w.TestCount == 1 &&
                    TestHost.NavigatedUrls.Count == calls, "unconfirmed or retired controller became a recoverable page");
                w.TestClose();
            });
        }
        await Case("reopen-edited-review-and-stale-button", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/first");
            await w.TestCloseTab();
            w.TestReopenMenu();
            w.TestHomeDraft("revised draft");
            await w.TestReviewButton();
            w.TestShow(0);
            await w.TestSelect(1);
            Assert(w.TestAddressText == "revised draft" && w.TestHomeText == "revised draft" &&
                w.HomeSubmitButton.IsVisible && !w.ReviewOpenButton.IsVisible && TestHost.NavigatedUrls.Count == 1,
                "stale address confirmation submitted edited text");
            await w.TestAddress(1, "https://qa.invalid/revised");
            Assert(TestHost.NavigatedUrls.Last() == "https://qa.invalid/revised" && TestHost.NavigatedUrls.Count == 2,
                "ordinary address editing stopped working");
            w.TestClose();
        });
        foreach (string cause in new[] { "escape", "back", "switch", "stop", "clear", "close" })
        {
            await Case("reopen-confirmed-start-cancel-" + cause, async file =>
            {
                var w = new MainWindow(file);
                await w.TestOpen(AddressPolicy.Blank);
                await w.TestOpen("https://qa.invalid/first");
                await w.TestCloseTab();
                w.TestReopenMenu();
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                int calls = TestHost.ControllerCalls;
                var opening = w.TestReviewButton();
                await Wait(() => TestHost.ControllerCalls == calls + 1);
                await w.TestReviewButton();
                switch (cause)
                {
                    case "escape": Assert(w.TestTabKey(Key.Escape, ModifierKeys.None), "Escape not handled"); break;
                    case "back": w.TestReviewBack(); break;
                    case "switch": w.TestShow(0); w.TestShow(1); break;
                    case "stop": w.TestStop(); break;
                    case "clear": await w.TestClear(); break;
                    case "close": await w.TestCloseTab(); break;
                }
                gate.SetResult();
                await opening;
                Assert(TestHost.NavigatedUrls.Count == 1 && w.TestClosedPages == 0, "cancelled confirmation ran after startup");
                if (cause == "escape")
                {
                    Assert(Keyboard.FocusedElement == w.Address && w.ReviewOpenButton.IsEnabled,
                        "cancelled controller left the address unusable");
                    await w.TestReviewButton();
                    Assert(TestHost.NavigatedUrls.Count == 2 && !w.ReviewOpenButton.IsVisible,
                        "fresh explicit click could not open the reviewed page");
                }
                if (cause == "clear") Assert(w.TestAddressText == "" && w.TestHomeText == "" && !w.ReviewOpenButton.IsVisible,
                    "cleared preview survived a late controller");
                w.TestClose();
            });
        }
        await Case("reopen-clear-exit-and-relaunch", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            foreach (string suffix in new[] { "one", "two" })
            {
                await w.TestOpen("https://qa.invalid/" + suffix);
                await w.TestCloseTab();
            }
            w.TestReopenMenu();
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.No;
            await w.TestClear();
            w.TestClose(cancel:true);
            Assert(w.TestClosedPages == 1 && w.TestAddressText.EndsWith("/two"), "declined clear or exit discarded a review");
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.Yes;
            await w.TestClear();
            Assert(w.TestClosedPages == 0 && w.TestAddressText == "" && !w.ReopenItem.IsEnabled &&
                !w.ReviewOpenButton.IsVisible && !File.Exists(file), "clear left a review or a recoverable entry");
            await w.TestOpen("https://qa.invalid/fresh");
            await w.TestCloseTab();
            Assert(w.TestClosedPages == 1 && w.ReopenItem.IsEnabled, "fresh post-clear visit not eligible");
            w.TestClose();
            Assert(w.TestClosedPages == 0 && !w.ReopenItem.IsEnabled, "exit did not forget closed pages");
            var next = new MainWindow(file);
            await next.TestRestore();
            Assert(Reopen(next) && next.TestCount == 1 && next.TestClosedPages == 0 && TestHost.NavigatedUrls.Count == 3,
                "old window stack reached next session");
            next.TestClose();
        });
    }

    static async Task CheckLibrary()
    {
        const string site = "https://qa.invalid/bookmark?a=1&b=2";
        static string Row(string url, bool privacy = false) =>
            JsonSerializer.Serialize(new { Id = Guid.NewGuid(), Url = url, Title = "中文 · Example", Private = privacy });
        static bool Bookmarks(MainWindow w) => w.TestTabKey(Key.O, ModifierKeys.Control | ModifierKeys.Shift);
        await Case("bookmark-single-save-reopen-and-remove", async file =>
        {
            var w = new MainWindow(file);
            string path = Path.Combine(Path.GetDirectoryName(file)!, "bookmarks.jsonl");
            await w.TestOpen(AddressPolicy.Blank);
            Assert(w.TestTabKey(Key.D, ModifierKeys.Control) && !File.Exists(path), "blank bookmark");
            await w.TestOpen(site);
            Assert(w.TestTabKey(Key.D, ModifierKeys.Control) && File.Exists(path), "bookmark not created");
            var original = File.ReadAllBytes(path);
            Assert(w.TestTabKey(Key.D, ModifierKeys.Control) && original.SequenceEqual(File.ReadAllBytes(path)), "duplicate bookmark");
            int shows = 0;
            try
            {
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    var row = dialog.Source().Single();
                    Assert(dialog.CanOpen && row.Url == site && dialog.Remove != null, "record identity");
                    dialog.Selected = row;
                    return true;
                };
                Assert(Bookmarks(w) && shows == 1, "bookmark panel not opened");
                await Wait(() => w.TestCount == 3 && TestHost.NavigatedUrls.Count == 2);
                Assert(TestHost.NavigatedUrls.SequenceEqual(new [] {site, site}), "did not open the exact saved address");
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    Assert(dialog.Remove!(dialog.Source().Single()) && dialog.Source().Count == 0, "remove failed");
                    return false;
                };
                Assert(Bookmarks(w) && shows == 2 && File.ReadAllBytes(path).Length == 0, "empty file not saved");
            }
            finally { LibraryWindow.Visit = null; w.TestClose(); }
        });
        await Case("bookmark-unknown-input-roundtrip-and-stale-confirmation", async file =>
        {
            var w = new MainWindow(file);
            string path = Path.Combine(Path.GetDirectoryName(file)!, "bookmarks.jsonl");
            byte[] prefix = [0xef, 0xbb, 0xbf, 0xfe, 0x0a];
            string opaque = Row(site, true) + "\r\n" + Row("http://not-a-target.onion/") +
                "\n{ \"unexpected\": true }\n" + Row("file:///tmp/q") + "\r\n";
            byte[] untouched = [..prefix, ..System.Text.Encoding.UTF8.GetBytes(opaque)];
            File.WriteAllBytes(path, untouched);
            await w.TestOpen(site);
            w.TestTabKey(Key.D, ModifierKeys.Control);
            int shows = 0;
            try
            {
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    var row = dialog.Source().Single();
                    Assert(row.Url == site && dialog.Remove!(row), "wrong bookmark removed");
                    Assert(File.ReadAllBytes(path).SequenceEqual(untouched), "unknown/private records rewritten");
                    return false;
                };
                Bookmarks(w);
                w.TestTabKey(Key.D, ModifierKeys.Control);
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    var row = dialog.Source().Single();
                    File.AppendAllText(path, Row("https://second.invalid/") + "\n");
                    var before = File.ReadAllBytes(path);
                    Assert(!dialog.Remove!(row) && File.ReadAllBytes(path).SequenceEqual(before), "stale remove lost a new record");
                    return false;
                };
                Assert(Bookmarks(w) && shows == 2, "confirmation not exercised");
            }
            finally { LibraryWindow.Visit = null; w.TestClose(); }
        });
        await Case("library-private-boundaries-downloads-read-only", async file =>
        {
            var w = new MainWindow(file);
            var directory = Path.GetDirectoryName(file)!;
            File.WriteAllText(Path.Combine(directory, "downloads.jsonl"), Row(site) + "\n");
            await w.TestOpen(site);
            await w.TestWrites();
            int shows = 0;
            try
            {
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    dialog.Selected = dialog.Source().Single();
                    Assert(dialog.Selected.Url == site && dialog.Remove == null, "wrong download row");
                    Assert(!dialog.CanOpen, "download offered execution");
                    return true;
                };
                Assert(w.TestTabKey(Key.J, ModifierKeys.Control) && shows == 1 && w.TestCount == 1, "download opened a network tab");
                LibraryWindow.Visit = dialog =>
                {
                    shows++;
                    Assert(dialog.CanOpen && dialog.Remove == null && dialog.Source().Single().Url == site, "wrong history row");
                    return false;
                };
                Assert(w.TestTabKey(Key.H, ModifierKeys.Control) && shows == 2 && w.TestCount == 1, "history visit unexpected");
                await w.TestOpen("https://private.invalid/", true);
                w.TestTabKey(Key.J, ModifierKeys.Control);
                w.TestTabKey(Key.H, ModifierKeys.Control);
                Bookmarks(w);
                w.TestTabKey(Key.D, ModifierKeys.Control);
                Assert(shows == 2 && !File.Exists(Path.Combine(directory, "bookmarks.jsonl")), "private records crossed profiles");
            }
            finally { LibraryWindow.Visit = null; w.TestClose(); }
        });
    }

    static async Task CheckNavigationOutcomes()
    {
        var failures = new (string name, WebError error, int? http, string message)[]
        {
            ("cancel", WebError.OperationCanceled, 0, "加载已取消。"),
            ("abort-after-headers", WebError.ConnectionAborted, 200, "加载已中断。"),
            ("timeout-after-headers", WebError.Timeout, 200, "连接超时，请稍后重试。"),
            ("dns", WebError.HostNameNotResolved, 0, "无法解析域名，请检查网址和网络连接。"),
            ("offline", WebError.Disconnected, 0, "网络已断开，请检查网络连接。"),
            ("connection", WebError.CannotConnect, 0, "无法连接到网站，请检查网络连接或稍后重试。"),
            ("expired", WebError.CertificateExpired, 0, "证书验证失败，无法建立安全连接。"),
            ("cert-before-http", WebError.CertificateIsInvalid, 403, "证书验证失败，无法建立安全连接。"),
            ("client-cert", WebError.ClientCertificateContainsErrors, null, "证书验证失败，无法建立安全连接。"),
            ("site-refused", WebError.Unknown, 403, "网站拒绝访问（HTTP 403）。"),
            ("missing", WebError.Unknown, 404, "网页不存在（HTTP 404）。"),
            ("rate-limit", WebError.Unknown, 429, "请求过于频繁（HTTP 429），请稍后重试。"),
            ("server", WebError.Unknown, 503, "服务器出错（HTTP 503），请稍后重试。"),
            ("fallback", (WebError)9999, 200, "导航未完成，请核对网址后再重试。")
        };
        foreach (var failure in failures)
        {
            await Case("navigation-failure-" + failure.name, async file =>
            {
                var w = new MainWindow(file);
                await w.TestOpen(AddressPolicy.Blank);
                var core = w.TestCore(0);
                core.AutoComplete = false;
                await w.TestAddress(0, "https://qa.invalid/target");
                core.Complete(core.Latest, false, failure.error, failure.http);
                Assert(w.TestStatus == failure.message && !w.StopButton.IsVisible && w.ReloadButton.IsVisible,
                    "status not specific to the failed navigation or still busy");
                w.TestSave();
                await w.TestWrites();
                var folder = Path.GetDirectoryName(file)!;
                Assert(TestHost.NavigatedUrls.Count == 1 && Urls(file).Length == 0 &&
                    !File.Exists(Path.Combine(folder, "history.jsonl")), "failed page replayed or recorded");
                Assert(w.TestTabKey(Key.D, ModifierKeys.Control) && !File.Exists(Path.Combine(folder, "bookmarks.jsonl")),
                    "failed page became a bookmark");
                await w.TestCloseTab();
                Assert(w.TestClosedPages == 0, "failed navigation eligible for undo");
                w.TestClose();
            });
        }
        await Case("navigation-stop-is-bound-to-current-request", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://qa.invalid/pending");
            w.TestStop();
            Assert(core.StopCalls == 1 && w.StopButton.IsVisible, "Stop was not sent or completion was assumed");
            core.Complete(core.Latest, false, WebError.OperationCanceled);
            Assert(w.TestStatus == "已停止加载。" && w.ReloadButton.IsVisible, "user Stop looked like a failed address");
            core.Navigate("https://qa.invalid/headers");
            w.TestStop();
            core.Complete(core.Latest, false, WebError.ConnectionAborted, 200);
            Assert(w.TestStatus == "已停止加载。", "received headers hid Stop");
            core.Navigate("https://qa.invalid/old");
            ulong old = core.Latest;
            w.TestStop();
            core.Navigate("https://qa.invalid/current");
            core.Complete(old, false, WebError.OperationCanceled);
            Assert(w.StopButton.IsVisible && w.TestStatus == "正在加载…", "late Stop interrupted the new request");
            core.Complete(core.Latest, false, WebError.OperationCanceled);
            Assert(w.TestStatus == "加载已取消。" && w.ReloadButton.IsVisible, "new request inherited Stop");
            core.Navigate("https://qa.invalid/finished");
            w.TestStop();
            core.Complete(core.Latest, true, http: 200);
            await w.TestWrites();
            Assert(w.TestStatus.StartsWith("HTTPS") && Urls(file).SequenceEqual(new[] { core.Source }) &&
                File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")).Length == 1,
                "Stop overrode a real success or earlier cancellations persisted");
            w.TestClose();
        });
        await Case("navigation-stopped-before-headers-denies-redirect", async file =>
        {
            const string previous = "https://kept.invalid/article";
            var w = new MainWindow(file);
            await w.TestOpen(previous);
            var core = w.TestCore(0);
            // NavigationStarting without SourceChanged. The old document is still live.
            ulong id = ++core.Latest;
            Assert(!core.ReplayStart(id, false, "https://pending.invalid/jump"), "initial request denied");
            w.TestStop();
            bool denied = core.ReplayStart(id, url: "https://landing.invalid/stale");
            core.Complete(id, false, WebError.OperationCanceled);
            await w.TestWrites();
            Assert(denied && core.StopCalls == 1 && w.TestStatus == "已停止加载。" && w.ReloadButton.IsVisible &&
                w.TestAddressText == previous && w.TestIdentity == "普通网络 · kept.invalid" &&
                Urls(file).SequenceEqual(new[] { previous }), "a stopped navigation could still follow a redirect");
            w.TestClose();
        });
        foreach (var privacy in new[] { false, true })
        {
            await Case("navigation-superseded-search-redirect-" + privacy, async file =>
            {
                var w = new MainWindow(file);
                await w.TestOpen(AddressPolicy.Blank, privacy);
                var core = w.TestCore(0);
                core.AutoComplete = false;
                w.TestDraft("first search");
                await w.TestSubmit();
                ulong old = core.Latest;
                w.TestStop();
                w.TestChoose("Yandex");
                w.TestDraft("新的搜索");
                await w.TestSubmit();
                ulong current = core.Latest;
                string live = core.Source;
                Assert(old != current && live.Contains("yandex") && w.TestAddressText == live,
                    "second submission did not use the selected engine");
                w.TestDraft("正在编辑的草稿");
                await w.TestOpen(AddressPolicy.Blank);
                bool denied = core.ReplayStart(old, url: "https://stale.invalid/from-first-search");
                core.Complete(old, false, WebError.OperationCanceled);
                Assert(w.TestSelected == 1 && w.TestAddressText == "" && w.ReloadButton.IsVisible,
                    "background cancellation changed the active tab");
                await w.TestCloseTab();
                Assert(w.TestSelected == 0 && w.TestAddressText == "正在编辑的草稿" &&
                    w.TestStatus == "正在加载…" && w.StopButton.IsVisible && w.TestEngine == "Yandex",
                    "a superseded redirect took over the current search while its tab was hidden");
                Assert(denied && !core.ReplayStart(current, url: "https://final.invalid/document"),
                    "old redirect escaped or current redirect denied");
                core.CurrentUri = new Uri("https://final.invalid/document");
                core.SignalSource();
                core.DocumentTitle = "Correct result";
                core.Complete(current);
                await w.TestWrites();
                Assert(w.TestAddressText == "正在编辑的草稿" && w.TestIdentity.EndsWith("final.invalid") &&
                    w.TestTitle(0).EndsWith("Correct result") && w.ReloadButton.IsVisible &&
                    TestHost.NavigatedUrls.Count == 2 && (privacy ? !File.Exists(file) :
                    Urls(file).SequenceEqual(new[] { core.Source })),
                    "the final page lost its draft or title, or persisted under the wrong profile");
                w.TestClose();
            });
        }
        await Case("navigation-superseded-policy-redirect-keeps-current-page", async file =>
        {
            const string current = "https://current.invalid/page";
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://older.invalid/jump");
            ulong old = core.Latest;
            core.Navigate(current);
            core.DocumentTitle = "Current document";
            core.Complete(core.Latest);
            Assert(core.ReplayStart(old, url: "https://late.onion/"), "unsupported redirect escaped policy");
            core.Complete(old, false, WebError.OperationCanceled);
            Assert(w.TestAddressText == current && w.TestStatus.StartsWith("HTTPS") &&
                w.TestTitle(0) == "Current document", "an old policy refusal was displayed on the current page");
            await w.TestCloseTab();
            Assert(w.TestClosedPages == 1, "a stale redirect revoked the current page's close review");
            w.TestClose();
        });
        await Case("navigation-cancelled-identity-is-terminal", async file =>
        {
            const string previous = "https://kept.invalid/success";
            var w = new MainWindow(file);
            await w.TestOpen(previous);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://pending.invalid/document");
            ulong id = core.Latest;
            w.TestStop();
            core.Complete(id, false, WebError.OperationCanceled);
            core.DocumentTitle = "Late title";
            core.Complete(id, true, http: 200);
            await w.TestWrites();
            Assert(w.TestStatus == "已停止加载。" && w.TestTitle(0) == "pending.invalid" &&
                Urls(file).SequenceEqual(new[] { previous }) &&
                File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")).Length == 1,
                "a second completion revived a cancelled request in status, recovery or history");
            Assert(core.ReplayStart(id, url: "https://late.invalid/") && w.ReloadButton.IsVisible,
                "a terminal navigation accepted a redirect");
            w.TestClose();
        });
        await Case("navigation-http-error-document-preserves-last-good-page", async file =>
        {
            const string previous = "https://qa.invalid/first";
            var w = new MainWindow(file);
            await w.TestOpen(previous);
            await w.TestWrites();
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://qa.invalid/refused");
            core.Complete(core.Latest, true, http: 403);
            Assert(w.TestStatus == "网站拒绝访问（HTTP 403）。", "rendered HTTP error promoted to success");
            w.TestSave();
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { previous }) &&
                File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")).Length == 1,
                "failed navigation displaced the previous successful page");
            w.TestClose();
        });
        await Case("navigation-cancel-keeps-policy-warning", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.Navigate("https://qa.invalid/redirect");
            Assert(core.ReplayStart(core.Latest, url: "https://blocked.onion/"), "blocked redirect accepted");
            core.Complete(core.Latest, false, WebError.OperationCanceled);
            Assert(w.TestStatus == AddressPolicy.OnionWarning && w.ReloadButton.IsVisible,
                "generic cancellation hid the original policy decision");
            w.TestClose();
        });
        await Case("navigation-private-background-error-stays-local", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen(AddressPolicy.Blank, true);
            var core = w.TestCore(1);
            core.AutoComplete = false;
            core.Navigate("https://private.invalid/request");
            w.TestShow(0);
            string visible = w.TestStatus;
            core.Complete(core.Latest, false, WebError.Unknown, 429);
            Assert(w.TestStatus == visible, "background private failure changed the ordinary tab");
            w.TestShow(1);
            Assert(w.TestStatus == "请求过于频繁（HTTP 429），请稍后重试。", "private failure leaked a URL or lost its reason");
            w.TestClose();
            Assert(Urls(file).Length == 0 && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")),
                "private error persisted");
        });
    }

    static async Task CancelClearAndClose(string file, bool holdWriter)
    {
        // A must publish its new title. A count-only read could pass by reading the two seed records.
        var saved = new[] { "https://qa.invalid/A", "https://qa.invalid/B" }
            .Select(url => new { Id = Guid.NewGuid(), Url = url, Title = "saved", Private = false }).ToArray();
        File.WriteAllText(file, JsonSerializer.Serialize(saved));
        var gate = Gate();
        TestHost.ControllerSteps.Enqueue(() => Task.CompletedTask);
        TestHost.ControllerSteps.Enqueue(() => gate.Task);
        var w = new MainWindow(file);
        var blocked = holdWriter ? Gate() : null;
        if (blocked != null) w.TestHoldWriter(blocked.Task.WaitAsync(TimeSpan.FromSeconds(5)));
        await w.TestRestore();
        Assert(TestHost.ControllerCalls == 1, "unselected controller started eagerly");
        var restoring = w.TestSelect(1);
        await Wait(() => TestHost.ControllerCalls == 2);
        System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.No;
        await w.TestClear();
        w.TestClose(true);
        gate.SetResult();
        await restoring;
        Assert(w.TestCount == 2 && w.TestSelected == 1 && TestHost.ProfileClearCalls == 0 &&
            w.TestCore(1).Source == AddressPolicy.Blank && TestHost.NavigatedUrls.SequenceEqual(new[] { saved[0].Url }),
            "cancelled clear/close retired the tabs, cleared the profile or replayed a pending navigation");

        // Restoring B waits for its controller, NOT for A's queued atomic replace.
        // Neither cancelled action should force a Save or drain on the UI thread.
        async Task CheckPublication()
        {
            var writer = w.TestWrites() as Task<string?> ?? throw new Exception("missing queued recovery write");
            var error = await writer.WaitAsync(TimeSpan.FromSeconds(5));
            Assert(error == null && ReferenceEquals(writer, w.TestWrites()), "recovery writer failed or changed");
            using var snapshot = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            using var state = JsonDocument.Parse(snapshot);
            var rows = state.RootElement.EnumerateArray().ToArray();
            Assert(rows.Length == saved.Length &&
                rows.Select(x => x.GetProperty("Id").GetGuid()).SequenceEqual(saved.Select(x => x.Id)) &&
                rows.Select(x => x.GetProperty("Url").GetString()).SequenceEqual(saved.Select(x => x.Url)) &&
                rows.All(x => !x.GetProperty("Private").GetBoolean()) &&
                rows[0].GetProperty("Title").GetString() == saved[0].Url &&
                rows[1].GetProperty("Title").GetString() == saved[1].Title,
                "cancelled clear/close discarded, reordered or failed to update recovery");
        }
        var observed = CheckPublication();
        if (blocked != null)
        {
            Assert(!observed.IsCompleted, "state read did not wait for the pending recovery write");
            blocked.SetResult();
        }
        await observed;
    }

    static async Task CheckBlankRecoveryInput()
    {
        foreach (string start in new[] { "empty", "background", "other-control", "draft", "saved-web" })
        await Case("startup-restored-editor-" + start, async file =>
        {
            const string deferred = "https://qa.invalid/second";
            Seed(file, start == "saved-web" ? "https://qa.invalid/first" : AddressPolicy.Blank, deferred);
            var original = File.ReadAllText(file);
            Keyboard.FocusedElement = null;
            var w = new MainWindow(file) { TestForeground = start != "background" };
            if (start == "other-control") w.NetworkModeButton.Focus();
            if (start == "draft") w.TestDraft("local draft");
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var restoring = w.TestRestore();
            await Wait(() => TestHost.ControllerCalls == 1);
            Assert(w.Address.FocusCalls == (start == "empty" ? 1 : 0) &&
                (start != "empty" || ReferenceEquals(Keyboard.FocusedElement, w.Address)) &&
                (start != "other-control" || w.NetworkModeButton.IsKeyboardFocused) &&
                (start != "draft" || w.TestAddressText == "local draft"),
                "deferred blank did not honor first editor ownership before controller readiness");
            gate.SetResult();
            await restoring;
            await w.TestWrites();
            Assert(w.TestCount == 2 && w.TestViewCount == 1 && !TestHost.NavigatedUrls.Contains(deferred) &&
                (start == "saved-web" || (TestHost.NavigatedUrls.Count == 0 && File.ReadAllText(file) == original)),
                "startup mutated records or started a second controller");
            w.TestClose();
        });
        await Case("startup-filter-preserves-blocked-records", async file =>
        {
            Seed(file, "https://unavailable.onion/", AddressPolicy.Blank, "https://qa.invalid/later");
            var original = File.ReadAllText(file);
            Keyboard.FocusedElement = null;
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestCount == 2 && w.TestViewCount == 1 && TestHost.NavigatedUrls.Count == 0 &&
                File.ReadAllText(file) == original && w.OnionNotice.Visibility == System.Windows.Visibility.Collapsed,
                "recovery promoted a blocked record or discarded the original file");
            w.TestClose();
        });
    }

    static async Task CheckSelectorReturn()
    {
        string host = new string('c', 56) + ".onion";
        static bool ReturnVisible(MainWindow w) => w.OnionReturn.Visibility == System.Windows.Visibility.Visible;
        foreach (bool privacy in new[] { false, true })
        foreach (bool home in new[] { false, true })
        await Case($"selector-return-private-{privacy}-home-{home}", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            if (privacy) await w.TestOpen(AddressPolicy.Blank, true);
            w.TestChromeWidth(534);
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")).Press();
            var mode = w.TestMode;
            var engine = w.TestEngine;
            var origin = w.TestSelected;
            // The button that submitted the address is authoritative, even if
            // an accessibility client did not first focus the target field.
            if (home) { w.TestHomeDraft(host); await w.TestHomeSubmit(); }
            else { w.TestOnceHomeFocus(); w.TestDraft(host); await w.TestSubmit(); }
            var exit = Gate();
            w.TestChildExit = exit.Task;
            var waiting = w.TestOnionClick();
            Assert(!waiting.IsCompleted && !ReturnVisible(w) &&
                w.OnionNotice.Visibility == System.Windows.Visibility.Collapsed &&
                w.CompanionStatus.Text == "独立启动器运行中", "running selector advertised an early return");
            await w.TestOnionClick();
            var external = new FakeText();
            external.Focus();
            w.TestForeground = false;
            exit.SetResult();
            await waiting;
            Assert(ReturnVisible(w) && w.CompanionStatus.Text == "" && w.TestChildDisposals == 1 &&
                w.TestLaunches == 1 && w.TestVerifications == 1 && ReferenceEquals(Keyboard.FocusedElement, external),
                "missing draft return or implicit foreground/launch on exit");
            w.TestOnionResume();
            Assert(ReturnVisible(w) && ReferenceEquals(Keyboard.FocusedElement, external),
                "background return took another window's focus");
            w.TestForeground = true;
            w.TestOnionResume();
            Assert(!ReturnVisible(w) && ReferenceEquals(Keyboard.FocusedElement, home ? w.HomeInput : w.Address) &&
                w.TestMode == mode && w.TestEngine == engine && w.TestSelected == origin && w.TestOnceEngine == "Yandex" &&
                w.TestAddressText == host && w.TestHomeText == host && TestHost.NavigatedUrls.Count == 0,
                "resume changed draft, provider, focus, selected tab, or network");
            w.NetworkModeButton.Focus();
            w.TestOnionResume();
            Assert(w.NetworkModeButton.IsKeyboardFocused, "stale resume command moved focus");
            w.TestClose();
        });
        foreach (string action in new[] { "edit-back", "switch-back", "stop", "navigate", "close", "exit", "clear", "new-offer" })
        await Case("selector-running-retire-" + action, async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft(host);
            await w.TestSubmit();
            var exit = Gate();
            w.TestChildExit = exit.Task;
            var waiting = w.TestOnionClick();
            switch (action)
            {
                case "edit-back": w.TestDraft("changed"); w.TestDraft(host); break;
                case "switch-back": w.TestShow(0); w.TestShow(1); break;
                case "stop": w.TestStop(); break;
                case "navigate": w.TestCore(1).ReplayStart(5, false, "https://new.invalid/"); break;
                case "close": await w.TestCloseTab(); break;
                case "clear": await w.TestClear(); break;
                case "new-offer": w.TestHomeDraft("sub." + host); await w.TestHomeSubmit(); break;
                case "exit": w.TestClose(); break;
            }
            exit.SetResult();
            await waiting;
            Assert(!ReturnVisible(w) && w.TestLaunches == 1 && w.TestChildDisposals == 1 &&
                TestHost.NavigatedUrls.Count == 0, "old process exit revived a withdrawn offer");
            if (action == "new-offer")
                Assert(w.OnionNotice.Visibility == System.Windows.Visibility.Visible && w.OnionLauncher.IsEnabled,
                    "new submission was lost during child shutdown");
            if (action != "exit") w.TestClose();
        });
        await Case("selector-return-withdrawal-never-selects-or-opens-an-editor", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            foreach (string action in new[] { "escape", "dismiss", "edit" })
            {
                w.TestDraft(host);
                await w.TestSubmit();
                await w.TestOnionClick();
                Assert(ReturnVisible(w), "no return action after known exit");
                w.NetworkModeButton.Focus();
                if (action == "escape") Assert(w.TestTabKey(Key.Escape, ModifierKeys.None), "Escape inactive");
                else if (action == "dismiss") w.TestOnionDismiss();
                else { w.TestDraft("new"); w.TestDraft(host); }
                w.TestOnionResume();
                Assert(!ReturnVisible(w) && w.NetworkModeButton.IsKeyboardFocused && w.TestAddressText == host &&
                    TestHost.NavigatedUrls.Count == 0, "dismissal altered or reactivated the draft");
            }
            w.TestClose();
        });
        await Case("selector-unobserved-exit-close-drops-only-original-handle", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestChildExit = Task.FromException(new InvalidOperationException());
            await w.TestMenuClick();
            var other = new FakeText();
            other.Focus();
            w.TestForeground = false;
            await w.TestMenuClick();
            Assert(w.TestVerifications == 1 && w.TestExitReads == 0 && w.TestChildDisposals == 0 &&
                ReferenceEquals(Keyboard.FocusedElement, other), "background operation touched the original process");
            w.TestClose();
            Assert(w.TestLaunches == 1 && w.TestChildDisposals == 1 && w.TestPinDisposals == 1,
                "window close lost the original handles");
        });
        foreach (bool delayed in new[] { false, true })
        foreach (bool unknownCode in new[] { false, true })
        await Case($"selector-exit-result-delayed-{delayed}-unknown-{unknownCode}", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestDraft(host);
            await w.TestSubmit();
            w.TestChildCode = 1;
            w.TestExitCodeUnavailable = unknownCode;
            if (delayed) w.TestChildExit = Task.FromException(new InvalidOperationException("private detail"));
            await w.TestOnionClick();
            if (delayed)
            {
                await w.TestMenuClick();
                Assert(w.TestCodeReads == 0 && w.TestChildDisposals == 0 && w.TestPinDisposals == 0 &&
                    w.CompanionStatus.Text.Contains("退出未确认"), "an unobserved launcher was treated as closed");
                w.TestChildEnded = true;
                await w.TestMenuClick();
            }
            Assert(w.TestLaunches == 1 && w.TestCodeReads == 1 && w.TestChildDisposals == 1 &&
                w.TestPinDisposals == 1 && w.CompanionStatus.Text.Contains(unknownCode ? "结果未知" : "未完成") &&
                !w.CompanionStatus.Text.Contains("private detail") && ReturnVisible(w) == !delayed &&
                w.TestAddressText == host && TestHost.NavigatedUrls.Count == 0,
                "nonzero or unknown exit was lost, replayed, disclosed or misreported");
            w.TestClose();
        });

        await Case("selector-unobserved-exit-never-relaunches", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestDraft(host);
            await w.TestSubmit();
            w.TestChildExit = Task.FromException(new InvalidOperationException("private detail"));
            await w.TestOnionClick();
            Assert(!ReturnVisible(w) && w.TestChildDisposals == 0 && w.TestPinDisposals == 0 &&
                w.CompanionStatus.Text.Contains("退出未确认") && !w.CompanionStatus.Text.Contains("private detail"),
                "unconfirmed child was released or misreported");
            w.TestExitUnavailable = true;
            await w.TestMenuClick();
            w.TestExitUnavailable = false;
            await w.TestMenuClick();
            Assert(w.TestLaunches == 1 && w.TestExitReads == 2 && w.TestChildDisposals == 0 &&
                w.TestPinDisposals == 0, "duplicate child or released pins after wait failure");
            w.TestChildEnded = true;
            await w.TestMenuClick();
            Assert(w.TestLaunches == 1 && w.TestExitReads == 3 && w.TestChildDisposals == 1 && !ReturnVisible(w) &&
                w.TestPinDisposals == 1 && w.CompanionStatus.Text.Length == 0,
                "status check started another child or revived a stale offer");
            w.TestChildExit = Task.CompletedTask;
            await w.TestMenuClick();
            Assert(w.TestLaunches == 2 && w.TestChildDisposals == 2 && w.TestPinDisposals == 2 &&
                !ReturnVisible(w), "new explicit menu action could not start");
            w.TestClose();
        });
    }

    static async Task CheckOnionOffer()
    {
        // Synthetic grammar only. The browser never validates or resolves the address.
        string label = new string('a', 53) + "2B7";
        string host = label + ".onion";
        string address = "https://sub-domain." + label + ".OnIoN.:443/qa";
        static bool Visible(MainWindow w) => w.OnionNotice.Visibility == System.Windows.Visibility.Visible;
        foreach (var privacy in new[] { false, true })
        await Case("onion-explicit-selector-" + (privacy ? "private" : "ordinary"), async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            if (privacy) await w.TestOpen(AddressPolicy.Blank, true);
            w.TestChromeWidth(534);
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")).Press();
            var mode = w.TestMode;
            var provider = w.TestEngine;
            var owner = w.TestSelected;
            var focus = Keyboard.FocusedElement;
            if (privacy) { w.TestHomeDraft(address); await w.TestHomeEnter(); }
            else { w.TestDraft(address); await w.TestSubmit(); }
            Assert(w.TestStatus == AddressPolicy.OnionWarning && Visible(w) && w.OnionLauncher.IsEnabled &&
                w.TestVerifications == 0 && ReferenceEquals(focus, Keyboard.FocusedElement),
                "missing explicit onion offer or automatic launch/focus");
            w.TestForeground = false;
            await w.TestOnionClick();
            Assert(w.TestVerifications == 0, "background selector request accepted");
            w.TestForeground = true;
            await w.TestOnionClick();
            await w.TestOnionClick();
            Assert(w.TestLaunches == 1 && w.TestVerifications == 1 && !Visible(w) &&
                w.TestSelected == owner && w.TestMode == mode && w.TestEngine == provider &&
                w.TestOnceEngine == "Yandex" && w.TestAddressText == address && w.TestHomeText == address &&
                TestHost.NavigatedUrls.Count == 0, "selector changed the originating tab or replayed a request");
            w.TestClose();
            await w.TestWrites();
            Assert(!Directory.EnumerateFiles(TestHost.Root, "*", SearchOption.AllDirectories)
                .Any(path => File.ReadAllText(path).Contains(".onion", StringComparison.OrdinalIgnoreCase)),
                "blocked input persisted");
        });
        await Case("onion-web-content-cannot-offer-or-launch", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            var core = w.TestCore(0);
            core.NavigateFromPage(address, true);
            core.Popup(address);
            Assert(!Visible(w) && w.TestVerifications == 0, "web content promoted to a selector");
            foreach (var text in new[] { "qa-check.onion", "https://box.invalid/?q=" + host, "box.invalid/" + host,
                    host + ".invalid", "qa " + host, "https://" + host + "@box.invalid/", "https://user@" + host + "/",
                    "ftp://" + host, "x.." + host, "-bad." + host, host[1..], "a" + host, "0" + host[1..],
                    "8" + host[1..], "1" + host[1..], host + ":65536", host + ":0", "target=" + host,
                    label + "%2Eonion", label + "。onion", label + ".o\u200bnion", "%61" + host[1..] })
            {
                w.TestDraft(text);
                await w.TestSubmit();
                Assert(!Visible(w) && w.TestStatus == AddressPolicy.OnionWarning, "ambiguous input promoted");
            }
            await w.TestOnionClick();
            Assert(w.TestVerifications == 0 && TestHost.NavigatedUrls.Count == 0, "external or hidden action accepted");
            await w.TestMenuClick();
            Assert(w.TestLaunches == 1, "normal menu launch regressed");
            w.TestClose();
        });
        await Case("onion-late-verification-cannot-consume-a-new-offer", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestDraft(host);
            await w.TestSubmit();
            var gate = Gate();
            w.TestVerification = gate.Task;
            var first = w.TestOnionClick();
            w.TestHomeDraft(address);
            await w.TestHomeSubmit();
            gate.SetResult();
            await first;
            Assert(Visible(w) && w.OnionLauncher.IsEnabled && w.TestLaunches == 0,
                "stale verification used or hid the new offer");
            await w.TestOnionClick();
            Assert(w.TestLaunches == 1 && w.TestVerifications == 2 && !Visible(w),
                "new offer did not require its own verified click");
            w.TestClose();
        });
        await Case("onion-escape-retains-one-shot-choice", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            w.TestDraft(host);
            await w.TestSubmit();
            Assert(Visible(w) && w.TestTabKey(Key.Escape, ModifierKeys.None) && !Visible(w) &&
                w.TestTabKey(Key.Escape, ModifierKeys.None, repeat: true) && w.TestOnceEngine == "Google" && w.TestAddressText == host, "Escape changed the draft or engine");
            w.TestHomeDraft(address);
            w.TestHomeDraft(host);
            await w.TestOnionClick();
            Assert(!Visible(w) && w.TestVerifications == 0, "retyping reopened the dismissed action");
            w.TestClose();
        });
        await Case("onion-owned-dialog-late-dismissal", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestDraft(host);
            await w.TestSubmit();
            w.TestOwnedModal = true;
            var waiting = w.TestOnionClick();
            Assert(!waiting.IsCompleted && w.TestVerifications == 1, "ignored local dialog");
            w.TestStop();
            w.TestSetActive(true);
            await waiting;
            Assert(!Visible(w) && w.TestLaunches == 0, "returned from dialog with a retired request");
            w.TestClose();
        });
        await Case("onion-verification-failure-remains-local", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestDraft(host);
            await w.TestSubmit();
            w.TestVerification = Task.FromException(new IOException("invalid component"));
            await w.TestOnionClick();
            Assert(!Visible(w) && w.TestLaunches == 0 && w.TestAddressText == host &&
                TestHost.NavigatedUrls.Count == 0 && ReferenceEquals(System.Windows.MessageBox.LastOwner, w) &&
                !System.Windows.MessageBox.LastText.Contains(host), "failed verification disclosed or resent the address");
            w.TestClose();
        });
        foreach (string action in new[] { "dismiss", "escape", "edit", "switch", "stop", "source", "navigation",
                                           "close", "exit", "deactivate", "final-check", "app-lost", "clear" })
        await Case("onion-validation-cancel-" + action, async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft(host);
            await w.TestSubmit();
            var gate = Gate();
            w.TestVerification = gate.Task;
            var check = w.TestOnionClick();
            Assert(Visible(w) && !w.OnionLauncher.IsEnabled && !check.IsCompleted,
                "offer did not enter cancellable verification");
            await w.TestOnionClick();
            switch (action)
            {
                case "dismiss": w.TestOnionDismiss(); break;
                case "escape": Assert(w.TestTabKey(Key.Escape, ModifierKeys.None), "Escape not handled"); break;
                case "edit": w.TestHomeDraft("other"); w.TestDraft(host); break;
                case "switch": w.TestShow(0); w.TestShow(1); break;
                case "stop": w.TestStop(); break;
                case "source":
                    w.TestCore(1).CurrentUri = new Uri("https://changed.invalid/");
                    w.TestCore(1).SignalSource();
                    break;
                case "navigation": w.TestCore(1).ReplayStart(17, false, "https://changed.invalid/"); break;
                case "close": await w.TestCloseTab(); break;
                case "exit": w.TestClose(); break;
                case "clear": await w.TestClear(); break;
                case "app-lost": w.TestBeforeStart = () => w.TestForeground = false; break;
                case "deactivate": System.Windows.Application.Current.TestLeave(); break;
                case "final-check": w.TestBeforeStart = () => w.TestDraft("updated"); break;
            }
            gate.SetResult();
            await check;
            Assert(!Visible(w) && w.TestVerifications == 1 && w.TestLaunches == 0 &&
                TestHost.NavigatedUrls.Count == 0, "stale or duplicate selector request survived");
            if (action is "dismiss" or "escape" or "switch")
                Assert(w.TestAddressText == host && w.TestPrivateCount == 1, "cancel lost private draft");
            if (action != "exit") w.TestClose();
        });
    }

    static async Task Run()
    {
        root = Path.GetFullPath(Environment.GetCommandLineArgs()[1]);
        Directory.CreateDirectory(root);
        await CheckBlankRecoveryInput();
        await CheckSelectorReturn();
        await CheckOnionOffer();
        await CheckLibrary();
        await CheckReopening();
        await CheckNavigationOutcomes();
        await Case("window-tab-finder-privacy-filter-keyboard-and-dismissal", async file =>
        {
            var w = new MainWindow(file);
            var ctrlShift = System.Windows.Input.ModifierKeys.Control | System.Windows.Input.ModifierKeys.Shift;
            void Find() => Assert(w.TestTabKey(System.Windows.Input.Key.A, ctrlShift) && w.TestFinderOpen, "finder shortcut did not open");
            async Task<CoreWebView2> OpenTitled(string url, string title, bool privacy = false)
            {
                // TestOpen(url) completes synchronously with the URL as its title.
                // Supply the document title before the one terminal callback.
                await w.TestOpen(AddressPolicy.Blank, privacy);
                int index = w.TestCount - 1;
                var core = w.TestCore(index);
                core.AutoComplete = false;
                await w.TestAddress(index, url);
                Assert(core.Latest != 0 && core.Source == url && core.Profile.IsInPrivateModeEnabled == privacy,
                       "finder fixture did not navigate in the requested profile");
                core.DocumentTitle = title;
                core.Complete(core.Latest);
                return core;
            }
            var first = await OpenTitled("https://first.invalid/a", "公开文档");
            await OpenTitled("https://second.invalid/search?token=never-expose#fragment", "never-expose");
            var secret = await OpenTitled("https://private.invalid/item", "PRIVATE TITLE", true);
            Assert(TestHost.NavigatedUrls.Count == 3, "finder setup issued an extra navigation");
            w.TestDraft("UNSENT PRIVATE");
            Find();
            Assert(!w.TestHits().SequenceEqual(new[] { "private.invalid" }), "the private result omitted its completed title");
            Assert(w.TestHits().SequenceEqual(new[] { "PRIVATE TITLE  ·  private.invalid" }), "private scope leaked a draft or ordinary tab");
            // A late duplicate completion must not publish a new title or history entry.
            first.DocumentTitle = secret.DocumentTitle = "STALE TITLE";
            first.Complete(first.Latest);
            secret.Complete(secret.Latest);
            Assert(w.TestHits().SequenceEqual(new[] { "PRIVATE TITLE  ·  private.invalid" }),
                   "a duplicate completion relabelled the open private finder");
            w.TestShow(0);
            Assert(!w.TestFinderOpen && w.TestHits().Length == 0 && w.TabFindInput.Text == "" &&
                   !w.TestTitle(2).Contains("PRIVATE"), "private tab text remained visible from Standard");
            w.TestDraft("UNSENT STANDARD");
            w.Address.Focus();
            int navigations = TestHost.NavigatedUrls.Count;
            Find();
            Assert(w.TestHits().SequenceEqual(new[] { "公开文档  ·  first.invalid", "second.invalid" }), "wrong name or host, or sensitive URL echoed");
            w.TestFindText("never-expose");
            Assert(w.TestHits().Length == 0 && w.TestFinderKey(System.Windows.Input.Key.Enter) &&
                   w.TestSelected == 0 && w.TestFinderOpen, "empty match must not activate a tab");
            foreach (var value in new[] { "UNSENT", "PRIVATE TITLE", "private.invalid", "/search", "#fragment" })
            {
                w.TestFindText(value); Assert(w.TestHits().Length == 0, "finder indexed a private or address component");
            }
            w.TestFindText("FIRST.INVALID");
            Assert(w.TestHits().Length == 1, "host matching is not case insensitive");
            w.TestFindText("公开");
            Assert(w.TestHits().Length == 1 && w.TestFinderKey(System.Windows.Input.Key.Escape) &&
                   !w.TestFinderOpen && ReferenceEquals(System.Windows.Input.Keyboard.FocusedElement, w.Address) &&
                   w.TestAddressText == "UNSENT STANDARD", "Escape lost original focus, tab or draft");
            Find();
            Assert(w.TestFinderKey(System.Windows.Input.Key.Down) && w.TabFindResults.SelectedIndex == 1 &&
                w.TestFinderKey(System.Windows.Input.Key.Up) && w.TabFindResults.SelectedIndex == 0 &&
                w.TestFinderKey(System.Windows.Input.Key.Down) && w.TestFinderKey(System.Windows.Input.Key.Enter) &&
                w.TestSelected == 1 && !w.TestFinderOpen && w.TestHits().Length == 0 &&
                TestHost.NavigatedUrls.Count == navigations, "local keyboard choice discarded or navigated a tab");
            w.TestShow(0);
            Assert(w.TestAddressText == "UNSENT STANDARD", "switching via the finder clobbered the original draft");
            Find(); w.TestFindText("LOCAL FILTER ONLY"); w.TestClose(); await w.TestWrites();
            Assert(TabFinderWindow.Shown == TabFinderWindow.ClosedCount, "an owned finder survived its owner");
            var history = File.ReadLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            Assert(history.Length == 2 && history.All(row => !row.GetProperty("Private").GetBoolean()) &&
                   history.Select(row => row.GetProperty("Url").GetString()).SequenceEqual(TestHost.NavigatedUrls.Take(2)) &&
                   history.Select(row => row.GetProperty("Title").GetString()).SequenceEqual(new[] { "公开文档", "never-expose" }),
                   "private, transient or duplicate navigation was saved to ordinary history");
            string saved = File.ReadAllText(file);
            Assert(!w.TestFinderOpen && w.TestHits().Length == 0 && !saved.Contains("PRIVATE TITLE") &&
                   !saved.Contains("private.invalid") && !saved.Contains("LOCAL FILTER ONLY") && !saved.Contains("UNSENT"), "private or transient data persisted");
        });
        await Case("qa11-tab-shortcuts-wrap-select-and-preserve-drafts", async file =>
        {
            var w = new MainWindow(file);
            for (int i = 0; i < 10; i++) await w.TestOpen(AddressPolicy.Blank);
            var ctrl = System.Windows.Input.ModifierKeys.Control;
            var shift = ctrl | System.Windows.Input.ModifierKeys.Shift;
            Assert(w.TestTabKey(System.Windows.Input.Key.D1, ctrl) && w.TestSelected == 0, "Ctrl+1 did not select the first tab");
            int reveals = w.TestRevealCount;
            Assert(w.TestTabKey(System.Windows.Input.Key.D1, ctrl) && w.TestRevealCount == reveals,
                "reselecting the active tab disturbed tab visibility");
            w.TestHomeDraft("中文 QA11 未提交草稿 %20");
            var original = w.TestCore(0);
            int requests = TestHost.NavigatedUrls.Count;
            Assert(w.TestTabKey(System.Windows.Input.Key.Tab, shift) && w.TestSelected == 9, "reverse did not wrap to the last tab");
            Assert(w.TestTabKey(System.Windows.Input.Key.Tab, ctrl) && w.TestSelected == 0, "forward did not wrap to the first tab");
            Assert(w.TestCore(0) == original && w.TestHomeText == "中文 QA11 未提交草稿 %20" && w.TestAddressText == w.TestHomeText,
                "switching discarded the controller or input draft");
            Assert(w.TestTabKey(System.Windows.Input.Key.D8, ctrl) && w.TestSelected == 7, "Ctrl+8 selected the wrong tab");
            Assert(w.TestTabKey(System.Windows.Input.Key.D9, ctrl) && w.TestSelected == 9, "Ctrl+9 did not select the last tab");
            Assert(!w.TestTabKey(System.Windows.Input.Key.D1, shift) && w.TestSelected == 9,
                "Ctrl+Shift+digit was stolen from editing");
            Assert(TestHost.NavigatedUrls.Count == requests, "local switching sent a request");
            w.TestClose();
            Assert(!w.TestTabKey(System.Windows.Input.Key.Tab, ctrl), "a closed window accepted a tab command");
        });
        await Case("qa11-tab-shortcuts-keep-private-tabs-out-of-recovery", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            await w.TestOpen(AddressPolicy.Blank, true);
            var ctrl = System.Windows.Input.ModifierKeys.Control;
            Assert(w.TestTabKey(System.Windows.Input.Key.D1, ctrl) && w.TestSelected == 0 && w.TestPrivateCount == 2,
                "private selection changed the profile");
            w.TestHomeDraft("无痕本地草稿");
            Assert(w.TestTabKey(System.Windows.Input.Key.D8, ctrl) && w.TestSelected == 0,
                "out-of-range shortcut selected another tab");
            w.TestTabKey(System.Windows.Input.Key.D9, ctrl);
            w.TestTabKey(System.Windows.Input.Key.Tab, ctrl);
            Assert(w.TestHomeText == "无痕本地草稿" && w.TestPrivateCount == 2 && TestHost.NavigatedUrls.Count == 0,
                "private local switching lost its draft or navigated");
            w.TestClose();
            await w.TestWrites();
            Assert(!File.Exists(file), "private shortcut wrote a recovery record");
        });
        foreach (var (scenario, system, process, win10, win11, indication) in new[]
        {
            ("win10-arm", Architecture.Arm64, Architecture.Arm64, true, false, "Windows 11 ARM64"),
            ("emulated-x64", Architecture.Arm64, Architecture.X64, true, true, "win-arm64"),
            ("wrong-arm", Architecture.X64, Architecture.Arm64, true, true, "win-x64"),
            ("before-2004", Architecture.X64, Architecture.X64, false, false, "Windows 10 2004")
        })
        await Case("vm-host-unsupported-" + scenario, async file =>
        {
            var w = new MainWindow(file);
            w.CompanionPlatform = (system, process, win10, win11);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("unsent text");
            int inspections = 0;
            w.InspectInstalledLauncherAsync = _ => { inspections++; return Task.FromResult((system, 191)); };
            await w.TestVmCheck();
            string text = w.VmHelpText.Text;
            Assert(inspections == 0 && w.VmCheckResult.Text.Contains("未核验") &&
                text.Contains(indication) && text.Contains("不会启动虚拟机") && !text.Contains("unsent text") &&
                !text.Contains(".zip") && !text.Contains(".exe") && !text.Contains(".deb") && !text.Contains(".tar"),
                "unsupported OS or package offered a launcher or appeared verified");
            w.TestCloseGuideButton();
            await w.TestMenuClick();
            Assert(w.VmHelpPanel.Visibility == System.Windows.Visibility.Visible && w.VmHelpText.Text == text &&
                w.TestVerifications == 0 && w.TestLaunches == 0 && w.TestAddressText == "unsent text" &&
                w.TestPrivateCount == 1 && TestHost.NavigatedUrls.Count == 0, "unsupported menu launch disturbed the tab");
            w.TestClose();
            await w.TestWrites();
            Assert(!File.Exists(file), "unsupported system saved private state");
        });
        await Case("vm-host-win10-arm-onion-no-launch-or-replay", async file =>
        {
            var w = new MainWindow(file);
            w.CompanionPlatform = (Architecture.Arm64, Architecture.Arm64, true, false);
            await w.TestOpen(AddressPolicy.Blank, true);
            string draft = new string('c', 56) + ".onion";
            w.TestDraft(draft);
            await w.TestSubmit();
            Assert(w.OnionNotice.Visibility == System.Windows.Visibility.Visible, "local refusal missing");
            w.TestForeground = false;
            var other = new FakeText();
            other.Focus();
            await w.TestOnionClick();
            Assert(ReferenceEquals(Keyboard.FocusedElement, other) &&
                w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed, "background request changed focus");
            w.TestForeground = true;
            await w.TestOnionClick();
            Assert(w.VmHelpText.Text.Contains("Windows 11 ARM64") && !w.VmHelpText.Text.Contains(draft) &&
                w.TestVerifications == 0 && w.TestLaunches == 0 &&
                w.OnionReturn.Visibility == System.Windows.Visibility.Collapsed,
                "ineligible VM was started or reported a launcher return");
            w.TestCloseGuideButton();
            Assert(w.TestAddressText == draft && w.TestPrivateCount == 1 && TestHost.NavigatedUrls.Count == 0,
                "refusing the companion changed or submitted the draft");
            w.TestClose();
            await w.TestWrites();
            Assert(!File.Exists(file), "blocked launcher saved private state");
        });
        foreach (var host in new[] { Architecture.Arm64, Architecture.X64 })
        await Case("vm-host-supported-" + host, async file =>
        {
            var w = new MainWindow(file);
            w.CompanionPlatform = (host, host, true, host == Architecture.Arm64);
            await w.TestOpen(AddressPolicy.Blank);
            int inspections = 0;
            w.InspectInstalledLauncherAsync = _ => { inspections++; return Task.FromResult((host, 191)); };
            await w.TestVmCheck();
            Assert(inspections == 1 && w.VmCheckResult.Text.Contains("本次核验通过") &&
                w.TestLaunches == 0 && w.TestVerifications == 0, "local verification started the companion");
            w.TestCloseGuideButton();
            await w.TestMenuClick();
            Assert(w.TestVerifications == 1 && w.TestLaunches == 1 && TestHost.NavigatedUrls.Count == 0,
                "explicit supported menu intent did not reach the original verified kit");
            w.TestClose();
        });
        await Case("qa11-vm-guide-uses-the-system-architecture-and-rejects-unsupported-hosts", file =>
        {
            const string x64Zip = "YNX-Browser-VM-0.4.3-windows-vm-qa30-win-x64.zip";
            const string arm64Zip = "YNX-Browser-VM-0.4.3-windows-vm-qa30-win-arm64.zip";
            string x64 = MainWindow.TestVmGuideFor(Architecture.X64);
            string arm64 = MainWindow.TestVmGuideFor(Architecture.Arm64);
            const string intro = "本版包含启动器。请在网络菜单选择“打开 Tor / Nym 独立窗口…”。\n"
                + "81.40.1.1 可用原 .deb 或 .tar，二选一。已有 Linux 安装包可直接选用，无需再找另一份。\n\n"
                + "无需另下启动器。以下为可选独立 ZIP 的核对信息。\n\n";
            Assert(x64.StartsWith(intro + "本机 Windows x64，请选择\n" + x64Zip + "\n以下仅供 ARM64 系统使用，不能混用\n" + arm64Zip + "\n", StringComparison.Ordinal)
                && arm64.StartsWith(intro + "本机 Windows ARM64，请选择\n" + arm64Zip + "\n以下仅供 x64 系统使用，不能混用\n" + x64Zip + "\n", StringComparison.Ordinal),
                "guide recommends an incompatible archive or omits the cross-architecture warning");
            foreach (string guide in new[] { x64, arm64 })
                Assert(guide.Contains("ynx-browser-vm-qa_81.40.1.1-1_all.deb\n或原离线包\nYNX-Browser-Linux-Offline-81.40.1.1.tar") &&
                    guide.Contains("首次导入任选一份，不要解压") && guide.Contains("不执行 Debian 安装脚本") &&
                    guide.Contains("81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本首次导入只接受对应的原 .tar") &&
                    guide.Contains("已有 81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1、81.32.1.1、81.31.1.1、81.30.1.1、81.29.1.1、81.28.1.1、81.27.1.1、81.25.1.1、81.24.1.1、81.23.1.1、81.21.1.1 或 81.20.1.1") && guide.Contains("明确选择复用，不必重导入或自动升级") &&
                    guide.Contains("另备并核验 QEMU 和固件") && guide.Contains("TCG 软件模拟较慢，明确同意后再启动") &&
                    guide.Contains("等待来宾实际验证") && guide.Contains("遇到系统拒绝时停止"), "guide omits a VM prerequisite");
            foreach (var architecture in new[] { Architecture.X86, Architecture.Arm, (Architecture)999 })
            {
                string unavailable = MainWindow.TestVmGuideFor(architecture);
                Assert(unavailable.Contains("不受 VM-QA30 支持") && unavailable.Contains("请停止操作") &&
                    unavailable.Contains("不会启动虚拟机") && !unavailable.Contains(".zip") &&
                    !unavailable.Contains(".exe") && !unavailable.Contains(".tar") && !unavailable.Contains(".deb"),
                    "unsupported host offers an executable or fallback");
            }
            return Task.CompletedTask;
        });
        await Case("qa11-vm-guide-never-sends-the-active-query-or-launches-a-page", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasVmGuide, "VM entry guidance is absent");
            w.TestHomeDraft("QA 私人草稿 不可传送");
            var core = w.TestCore(0);
            int controllers = TestHost.ControllerCalls, navigations = TestHost.NavigatedUrls.Count;
            int dialogs = System.Windows.MessageBox.Calls;
            Assert(w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed, "unexpected guide at startup");
            w.TestVmGuide();
            Assert(w.VmHelpPanel.Visibility == System.Windows.Visibility.Visible &&
                w.VmHelpTitle.Text == "Tor / Nym 独立虚拟机说明" && System.Windows.MessageBox.Calls == dialogs,
                "the read-only guide must be part of this window, without a blocking dialog");
            string text = w.VmHelpText.Text;
            Assert(text == MainWindow.TestVmGuideFor(RuntimeInformation.OSArchitecture) &&
                text.Contains("0.4.3-windows-vm-qa30-win-x64.zip") &&
                text.Contains("0.4.3-windows-vm-qa30-win-arm64.zip") &&
                text.Contains("YNXBrowser.VM.exe · 0.4.3-windows-vm-qa30") &&
                text.Contains("81.23.1.1") && text.Contains("81.21.1.1") && text.Contains("81.20.1.1") && text.Contains("不会启动虚拟机") &&
                text.Contains("不能单独证明发布者身份") && !text.Contains(w.TestHomeText),
                "guide misrepresents identity/launch authority or includes the active query");
            Assert(TestHost.ControllerCalls == controllers && TestHost.NavigatedUrls.Count == navigations &&
                w.TestCore(0) == core && w.TestHomeText == "QA 私人草稿 不可传送" && !File.Exists(file),
                "guide changed the current controller, query, navigation or ordinary recovery");
            w.TestClose();
        });
        await Case("qa11-vm-guide-shortcut-keeps-private-context-local", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(w.TestHasVmGuide, "VM entry guidance is absent");
            w.TestHomeDraft("无痕资料 不可传送");
            w.HomeInput.Focus();
            int dialogs = System.Windows.MessageBox.Calls;
            Assert(w.TestVmGuideKey() && w.VmHelpPanel.Visibility == System.Windows.Visibility.Visible &&
                w.VmHelpTitle.Text == "Tor / Nym 独立虚拟机说明" && System.Windows.MessageBox.Calls == dialogs &&
                w.VmHelpText.Text == MainWindow.TestVmGuideFor(RuntimeInformation.OSArchitecture) &&
                ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll),
                "Ctrl+Shift+P did not open the same read-only guide");
            Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) &&
                w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed &&
                ReferenceEquals(Keyboard.FocusedElement, w.HomeInput), "guide dismissal lost private editor focus");
            Assert(w.TestCore(0).Profile.IsInPrivateModeEnabled && w.TestHomeText == "无痕资料 不可传送" &&
                w.TestPrivateCount == 1 && TestHost.NavigatedUrls.Count == 0 && !File.Exists(file) &&
                !w.VmHelpText.Text.Contains(w.TestHomeText), "guide exposed or changed private context");
            w.TestClose();
        });
        await Case("vm-help-preserves-one-shot-search-draft-and-scroll-through-resize", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("未提交的输入");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            w.Address.Focus();
            Assert(w.TestVmGuideKey(), "shortcut unavailable");
            foreach (int width in new[] { 1200, 880, 879, 515, 940 })
            {
                w.TestChromeWidth(width);
                bool below = width < 880;
                Assert(w.VmHelpPanel.Side == (below ? System.Windows.Controls.Dock.Bottom : System.Windows.Controls.Dock.Right)
                    && (below ? double.IsNaN(w.VmHelpPanel.Width) && w.VmHelpPanel.Height == 176 :
                        w.VmHelpPanel.Width == 356 && double.IsNaN(w.VmHelpPanel.Height)),
                    "guide took over the remaining page area");
            }
            Assert(w.TestVmGuideKey() && w.VmHelpScroll.Resets == 1 && w.VmHelpText.Writes == 1 &&
                w.TestTabKey(Key.Escape, ModifierKeys.None) && ReferenceEquals(Keyboard.FocusedElement, w.Address) &&
                w.TestAddressText == "未提交的输入" && w.TestOnceEngine == "Google" && w.TestEngine == "Bing" &&
                TestHost.NavigatedUrls.Count == 0, "guide reset reading position, submitted or consumed a search");
            Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) && w.TestOnceEngine == null,
                "normal escape did not return to the tab after guide dismissal");
            w.TestClose();
        });
        await Case("vm-help-keeps-inactive-window-unfocused-and-rechecks-the-active-tab", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var before = new FakeText();
            before.Focus();
            w.IsActive = false;
            w.TestVmGuide();
            Assert(w.VmHelpPanel.Visibility == System.Windows.Visibility.Visible && w.VmHelpScroll.FocusCalls == 0 &&
                ReferenceEquals(Keyboard.FocusedElement, before), "inactive guide acquired focus");
            w.IsActive = true;
            w.Address.Focus();
            w.TestVmGuide();
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestHomeDraft("仅限这个标签");
            w.VmHelpClose.Focus();
            Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) && w.TestPrivateCount == 1 &&
                !ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.TestHomeText == "仅限这个标签" &&
                TestHost.NavigatedUrls.Count == 0, "closing guide replayed the previous tab's focus or draft");
            w.TestClose();
        });
        await Case("vm-network-guide-returns-to-command-unless-the-user-edited", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("network menu draft");
            w.TestNetworkGuide();
            Assert(ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll) &&
                w.TestTabKey(Key.Escape, ModifierKeys.None) &&
                ReferenceEquals(Keyboard.FocusedElement, w.NetworkModeButton),
                "leaving the network guide did not return to its invoking button");
            w.TestNetworkGuide();
            w.TestGuideAddressFocus();
            w.TestDraft("revised while reading");
            w.TestCloseGuideButton();
            Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.TestAddressText == "revised while reading" &&
                TestHost.NavigatedUrls.Count == 0, "guide closure stole focus or consumed a revised draft");
            w.TestNetworkGuide();
            var other = new FakeText();
            w.IsActive = false;
            other.Focus();
            w.TestCloseInactiveGuide();
            Assert(ReferenceEquals(Keyboard.FocusedElement, other) &&
                w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed, "inactive guide took focus");
            w.TestClose();
        });
        await Case("vm-installed-check-is-explicit-read-only-and-does-not-take-focus", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestHomeDraft("仅本标签使用");
            var external = new FakeText();
            w.IsActive = false;
            external.Focus();
            int calls = 0, boxes = System.Windows.MessageBox.Calls;
            w.InspectInstalledLauncherAsync = token =>
            {
                calls++;
                return Task.FromResult((Architecture.Arm64, 191));
            };
            w.TestVmGuide();
            Assert(calls == 0 && w.VmCheckResult.Visibility == System.Windows.Visibility.Collapsed,
                "opening a guide performed I/O");
            await w.TestVmCheck();
            Assert(calls == 1 && w.VmCheckResult.Visibility == System.Windows.Visibility.Visible &&
                w.VmCheckResult.Text == "启动器本次核验通过 · ARM64 · 191 个文件\n未启动。Linux 包、QEMU 和固件需另核验。" &&
                ReferenceEquals(Keyboard.FocusedElement, external) && w.VmHelpScroll.FocusCalls == 0 &&
                w.TestAddressText == "仅本标签使用" && w.TestHomeText == w.TestAddressText &&
                w.TestPrivateCount == 1 && TestHost.NavigatedUrls.Count == 0 &&
                System.Windows.MessageBox.Calls == boxes, "inspection changed the inactive private tab");
            w.TestCloseInactiveGuide();
            w.TestVmGuide();
            Assert(w.VmCheckResult.Text == "" && w.VmCheckResult.Visibility == System.Windows.Visibility.Collapsed,
                "reopening the guide exposed an earlier result");
            w.TestClose();
            await w.TestWrites();
            Assert(!File.Exists(file), "private check persisted a profile");
        });
        await Case("vm-installed-check-dismiss-withdraws-and-ignores-late-success", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.Address.Focus();
            w.TestDraft("仍在编辑");
            var old = new TaskCompletionSource<(Architecture, int)>(TaskCreationOptions.RunContinuationsAsynchronously);
            var fresh = new TaskCompletionSource<(Architecture, int)>(TaskCreationOptions.RunContinuationsAsynchronously);
            int calls = 0;
            CancellationToken first = default, second = default;
            w.InspectInstalledLauncherAsync = token =>
            {
                if (++calls == 1) { first = token; return old.Task; }
                second = token;
                return fresh.Task;
            };
            var pending = w.TestVmCheck();
            await w.TestVmCheck();
            Assert(calls == 1 && w.VmCheckResult.Text.Contains("正在核验") &&
                w.TestTabKey(Key.Escape, ModifierKeys.None) && first.IsCancellationRequested &&
                ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.VmCheckResult.Text == "",
                "duplicate check ran or Esc did not withdraw the first check");
            var newer = w.TestVmCheck();
            old.SetResult((Architecture.Arm64, 191));
            await pending;
            Assert(calls == 2 && !second.IsCancellationRequested && w.VmCheckResult.Text.Contains("正在核验"),
                "stale success replaced the more recent in-flight result");
            fresh.SetResult((Architecture.X64, 191));
            await newer;
            Assert(w.VmCheckResult.Text.Contains("x64 · 191") && w.TestAddressText == "仍在编辑" &&
                TestHost.NavigatedUrls.Count == 0, "read-only check disturbed the active draft");
            w.TestClose();
            await w.TestWrites();
        });
        await Case("vm-installed-check-failure-is-local-redacted-and-not-a-launch", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            int calls = 0, dialogs = System.Windows.MessageBox.Calls;
            w.InspectInstalledLauncherAsync = token =>
            {
                calls++;
                return Task.FromException<(Architecture, int)>(new InvalidDataException("not-for-display"));
            };
            w.TestSetPickerBusy(true);
            await w.TestVmCheck();
            Assert(calls == 0 && w.VmCheckResult.Text.Contains("正在使用"), "busy launcher was rechecked");
            w.TestSetPickerBusy(false);
            await w.TestVmCheck();
            Assert(calls == 1 && w.VmCheckResult.Text.Contains("核验未通过") &&
                !w.VmCheckResult.Text.Contains("not-for-display") && System.Windows.MessageBox.Calls == dialogs &&
                TestHost.NavigatedUrls.Count == 0, "failure leaked an exception, navigated or opened a dialog");
            w.InspectInstalledLauncherAsync = token => Task.FromException<(Architecture, int)>(
                new DirectoryNotFoundException("untrusted-path"));
            await w.TestVmCheck();
            Assert(w.VmCheckResult.Text == "请先完整安装，再从开始菜单打开同版浏览器核验。",
                "portable folder was mistaken for an installed launcher");
            w.InspectInstalledLauncherAsync = token => Task.FromException<(Architecture, int)>(
                new PlatformNotSupportedException());
            await w.TestVmCheck();
            Assert(w.VmCheckResult.Text.Contains("架构不匹配"), "unsupported process suggested a different launcher");
            w.TestClose();
            await w.TestWrites();
        });
        await Case("vm-installed-check-confirmed-clear-withdraws-without-late-result", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var gate = new TaskCompletionSource<(Architecture, int)>(TaskCreationOptions.RunContinuationsAsynchronously);
            CancellationToken token = default;
            w.InspectInstalledLauncherAsync = t => { token = t; return gate.Task; };
            var pending = w.TestVmCheck();
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.No;
            await w.TestClear();
            Assert(!token.IsCancellationRequested && w.VmCheckResult.Text.Contains("正在核验"),
                "cancelled clear lost the current scan");
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.Yes;
            await w.TestClear();
            Assert(token.IsCancellationRequested, "confirmed clear retained a pending scan");
            gate.SetResult((Architecture.X64, 191));
            await pending;
            Assert(w.VmCheckResult.Text == "" && w.VmCheckResult.Visibility == System.Windows.Visibility.Collapsed,
                "late result appeared in the cleared session");
            w.TestClose();
            await w.TestWrites();
        });
        await Case("vm-installed-check-window-exit-cancels-the-pending-reader", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var gate = new TaskCompletionSource<(Architecture, int)>(TaskCreationOptions.RunContinuationsAsynchronously);
            CancellationToken token = default;
            w.InspectInstalledLauncherAsync = t => { token = t; return gate.Task; };
            var pending = w.TestVmCheck();
            w.TestClose();
            Assert(token.IsCancellationRequested, "reader outlived exit");
            gate.SetException(new IOException("late failure"));
            await pending;
            await w.TestWrites();
            Assert(w.VmCheckResult.Text == "" && w.VmCheckResult.Visibility == System.Windows.Visibility.Collapsed &&
                TestHost.NavigatedUrls.Count == 0, "late failure reappeared after exit");
        });
        // The dispatcher can still report IsActive while Windows has
        // transferred foreground ownership or disabled a modal owner.
        foreach (bool disabled in new[] { false, true })
        {
            string loss = disabled ? "disabled" : "background";
            await Case("network-guide-no-focus-" + loss, async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank, true);
                    w.TestHomeDraft("本地草稿");
                    var other = new FakeText();
                    other.Focus();
                    w.TestForeground = disabled;
                    w.TestEnabled = !disabled;
                    w.TestNetworkGuide();
                    Assert(w.IsActive && w.VmHelpPanel.Visibility == System.Windows.Visibility.Visible &&
                        w.VmHelpScroll.FocusCalls == 0 && ReferenceEquals(Keyboard.FocusedElement, other),
                        "a background read-only guide requested keyboard focus");
                    w.TestCloseInactiveGuide();
                    w.TestForeground = w.TestEnabled = true;
                    w.TestNetworkGuide();
                    Assert(ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll) &&
                        w.TestTabKey(Key.Escape, ModifierKeys.None) && w.NetworkModeButton.IsKeyboardFocused &&
                        w.TestHomeText == "本地草稿" && TestHost.NavigatedUrls.Count == 0,
                        "an explicit foreground guide could not return to its button");
                }
                finally { w.TestClose(); }
            });
            await Case("network-guide-no-stale-restore-" + loss, async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank);
                    w.TestNetworkGuide();
                    Assert(ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll), "guide did not own focus");
                    w.TestForeground = disabled;
                    w.TestEnabled = !disabled;
                    w.TestCloseInactiveGuide();
                    Assert(w.IsActive && w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed &&
                        !w.NetworkModeButton.IsKeyboardFocused, "a stale guide moved focus on dismissal");
                    int calls = System.Windows.MessageBox.Calls;
                    w.TestModeInformation();
                    Assert(System.Windows.MessageBox.Calls == calls, "a stale menu opened a modal dialog");
                }
                finally { w.TestClose(); }
            });
            await Case("network-setup-no-late-activation-" + loss, async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank, true);
                    w.TestHomeDraft("保留草稿");
                    var gate = Gate();
                    w.TestVerification = gate.Task;
                    w.TestForeground = disabled;
                    w.TestEnabled = !disabled;
                    var stale = w.TestMenuClick();
                    // Regaining the foreground cannot authorize an earlier request.
                    w.TestForeground = w.TestEnabled = true;
                    gate.SetResult();
                    await stale;
                    Assert(w.TestLaunches == 0 && w.TestVerifications == 0 &&
                        w.CompanionStatus.Visibility == System.Windows.Visibility.Collapsed,
                        "a stale menu command survived until the browser regained input");
                    await w.TestMenuClick();
                    Assert(w.TestLaunches == 1 && w.TestVerifications == 1 && w.TestPrivateCount == 1 &&
                        w.TestHomeText == "保留草稿" && TestHost.NavigatedUrls.Count == 0,
                        "a new foreground command failed or changed private browsing");
                }
                finally { w.TestClose(); }
            });
        }
        await Case("network-guide-owner-lost-while-cancelling-check", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.Address.Focus();
                w.TestDraft("待编辑");
                var other = new FakeText();
                var gate = Gate();
                w.InspectInstalledLauncherAsync = async token =>
                {
                    using var registration = token.Register(() =>
                    {
                        w.TestForeground = false;
                        other.Focus();
                        gate.TrySetResult();
                    });
                    await gate.Task;
                    token.ThrowIfCancellationRequested();
                    return (Architecture.X64, 191);
                };
                var pending = w.TestVmCheck();
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll), "guide not open");
                w.TestCloseGuideButton();
                Assert(gate.Task.IsCompleted, "pending check not cancelled");
                await pending;
                Assert(ReferenceEquals(Keyboard.FocusedElement, other) && w.VmCheckResult.Text == "" &&
                    w.TestAddressText == "待编辑" && TestHost.NavigatedUrls.Count == 0,
                    "panel dismissal reclaimed input following a mid-close ownership change");
            }
            finally { w.TestClose(); }
        });
        foreach (bool privacy in new[] { false, true })
            await Case("network-key-guide-return-" + (privacy ? "private" : "standard"), async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank, privacy);
                    w.TestHomeDraft("本页未提交的草稿");
                    w.TestOnceOpen();
                    w.OnceOptions.Children.Single(button => Equals(button.Tag, "Google")).Press();
                    var original = w.TestTabId(0);
                    var controllers = TestHost.ControllerCalls;
                    Assert(w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift) &&
                           w.NetworkModeButton.IsKeyboardFocused, "network key could not reach the button");
                    Assert(w.TestVmGuideKey() && w.TestVmGuideKey() &&
                           ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll),
                           "guide did not retain keyboard focus");
                    w.TestChromeWidth(640);
                    Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) && w.NetworkModeButton.IsKeyboardFocused,
                           "the guide shortcut sent focus into the page instead of the invoking network button");
                    Assert(w.TestCount == 1 && w.TestTabId(0) == original && w.TestPrivateCount == (privacy ? 1 : 0) &&
                           w.TestHomeText == "本页未提交的草稿" && w.TestOnceEngine == "Google" &&
                           TestHost.ControllerCalls == controllers && TestHost.NavigatedUrls.Count == 0 &&
                           w.TestLaunches == 0 && w.TestVerifications == 0,
                           "closing the keyboard guide consumed the draft or requested a route");
                    Assert(w.TestVmGuideKey(), "guide unavailable on a second invocation");
                    w.TestGuideAddressFocus();
                    w.TestCloseGuideButton();
                    Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address),
                           "a newer editor choice must supersede the guide's original button");
                }
                finally { w.TestClose(); }
            });
        await Case("network-key-guide-latest-choice", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("保留的输入");
                w.Address.Focus();
                Assert(w.TestVmGuideKey() && w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift) &&
                       w.NetworkModeButton.IsKeyboardFocused, "could not move from the guide to the network button");
                w.TestCloseGuideButton();
                Assert(w.NetworkModeButton.IsKeyboardFocused && w.TestAddressText == "保留的输入" &&
                       TestHost.NavigatedUrls.Count == 0 && w.TestLaunches == 0,
                       "close returned to the older address focus instead of the user's later network shortcut");
            }
            finally { w.TestClose(); }
        });
        await Case("network-key-guide-foreground-lost", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank, true);
                Assert(w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift) &&
                       w.TestVmGuideKey() && ReferenceEquals(Keyboard.FocusedElement, w.VmHelpScroll),
                       "keyboard guide failed to open");
                w.TestForeground = false;
                w.TestCloseInactiveGuide();
                Assert(!w.NetworkModeButton.IsKeyboardFocused && w.TestLaunches == 0 &&
                       TestHost.NavigatedUrls.Count == 0, "a background guide reclaimed the network button");
            }
            finally { w.TestClose(); }
        });

        await Case("network-shortcut-requires-live-foreground", async file =>
        {
            const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("保留草稿");
                var other = new FakeText();
                foreach (bool disabled in new[] { false, true })
                {
                    other.Focus();
                    w.TestForeground = disabled;
                    w.TestEnabled = !disabled;
                    Assert(w.IsActive && !w.TestTabKey(Key.M, combo) && ReferenceEquals(Keyboard.FocusedElement, other),
                        "a stale WPF active flag claimed keyboard focus for the mode button");
                }
                w.TestForeground = w.TestEnabled = true;
                w.Address.Focus();
                Assert(w.TestTabKey(Key.M, combo) && w.NetworkModeButton.IsKeyboardFocused &&
                       w.TestAddressText == "保留草稿" && TestHost.NavigatedUrls.Count == 0,
                       "ordinary foreground shortcut did not preserve the draft");
            }
            finally { w.TestClose(); }
        });
        await Case("engine-list-requires-live-foreground", async file =>
        {
            const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("选择前的草稿");
                var other = new FakeText();
                foreach (bool disabled in new[] { false, true })
                {
                    other.Focus();
                    w.TestForeground = disabled;
                    w.TestEnabled = !disabled;
                    Assert(w.IsActive && !w.TestTabKey(Key.E, combo) && !w.Engine.IsDropDownOpen &&
                        ReferenceEquals(Keyboard.FocusedElement, other), "a stale WPF active flag opened the engine list");
                }
                w.TestForeground = w.TestEnabled = true;
                w.Address.Focus();
                Assert(w.TestTabKey(Key.E, combo) && w.Engine.IsDropDownOpen && w.Engine.IsKeyboardFocusWithin,
                    "the normal foreground engine shortcut was blocked");
                w.TestEngineClosed();
                Assert(w.TestAddressText == "选择前的草稿" && TestHost.NavigatedUrls.Count == 0, "switching focus sent the draft");
            }
            finally { w.TestClose(); }
        });
        await Case("engine-list-rechecks-owner-after-focus", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("输入法草稿");
                var switched = new FakeText();
                w.Engine.Focused = () => { w.TestForeground = false; switched.Focus(); };
                Assert(w.TestTabKey(Key.E, ModifierKeys.Control | ModifierKeys.Shift) &&
                    !w.Engine.IsDropDownOpen && ReferenceEquals(Keyboard.FocusedElement, switched) &&
                    w.TestAddressText == "输入法草稿" && TestHost.NavigatedUrls.Count == 0,
                    "focus transfer reopened the dropdown from another foreground");
            }
            finally { w.TestClose(); }
        });
        await Case("network-window-first-frame-preserves-monitor-and-dpi", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("保留输入法草稿");
                w.Address.Focus();
                var monitor = (X: -1366, Y: 32, Width: 1366, Height: 720);
                var initial = (X: -1320, Y: 70, Width: 1920, Height: 1260);
                var fit = MainWindow.InitialFrame(initial, monitor, 144, 560, 480);
                Assert(fit == monitor && MainWindow.InitialFrame(fit, monitor, 144, 560, 480) == fit,
                    "150% DPI secondary startup frame crossed the work area or changed repeatedly");
                var intact = (X: 48, Y: 62, Width: 1280, Height: 840);
                Assert(MainWindow.InitialFrame(intact, (0, 36, 1920, 1044), 96, 560, 480) == intact,
                    "a fully visible window was moved or expanded");
                Assert(MainWindow.InitialFrame(initial, monitor, 0, 560, 480) == initial &&
                       MainWindow.InitialFrame(initial, (0, 0, 0, 900), 144, 560, 480) == initial,
                    "invalid DPI or monitor dimensions changed placement");
                Assert(MainWindow.InitialFrame((2000, -800, 1600, 1050), (1952, -950, 1536, 824), 120, 560, 480)
                       == (1952, -950, 1536, 824), "left-taskbar offset or negative Y was lost");
                Assert(MainWindow.InitialFrame((0, 0, 2560, 1680), (0, 40, 1000, 700), 192, 560, 480)
                       == (0, 40, 1120, 960), "a tiny work area overrode the existing WPF minimum");
                var small = MainWindow.InitialFrame((44, 55, 2560, 1680), (16, 0, 1280, 1000), 192, 560, 480);
                Assert(small == (16, 0, 1280, 1000), "200% work area did not include its rightmost action");
                w.TestChromeWidth(small.Width / 2.0 - 20);
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.TestAddressText == "保留输入法草稿" &&
                       w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift) && w.NetworkModeButton.IsKeyboardFocused,
                    "stacked layout interrupted typing or mode focus");
                w.TestChromeWidth(1180);
                Assert(w.NetworkModeButton.IsKeyboardFocused && w.TestAddressText == "保留输入法草稿" &&
                       TestHost.NavigatedUrls.Count == 0, "resizing moved focus or submitted a draft");
            }
            finally { w.TestClose(); }
        });
        await Case("network-button-key-requires-active-window-and-keeps-draft", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
                await w.TestOpen(AddressPolicy.Blank);
                w.TestDraft("保留这个草稿");
                var other = new FakeText();
                other.Focus();
                w.IsActive = false;
                int calls = System.Windows.MessageBox.Calls;
                w.TestModeInformation();
                Assert(!w.TestTabKey(Key.M, combo) && ReferenceEquals(Keyboard.FocusedElement, other) &&
                    System.Windows.MessageBox.Calls == calls, "unfocused browser took the keyboard or opened a dialog");
                w.IsActive = true;
                w.Address.Focus();
                w.Engine.IsDropDownOpen = true;
                Assert(!w.TestTabKey(Key.M, combo), "active dropdown lost the keyboard");
                w.Engine.IsDropDownOpen = false;
                Assert(!w.TestTabKey(Key.M, ModifierKeys.Control) && w.TestTabKey(Key.M, combo, repeat: true) &&
                    ReferenceEquals(Keyboard.FocusedElement, w.Address), "unrelated or repeated key moved focus");
                Assert(w.TestTabKey(Key.M, combo) && w.NetworkModeButton.IsKeyboardFocused &&
                    System.Windows.MessageBox.Calls == calls && w.TestAddressText == "保留这个草稿" &&
                    w.TestCount == 1 && w.TestPrivateCount == 0 && TestHost.NavigatedUrls.Count == 0,
                    "network key changed the draft, tab, network or dialog");
                w.TestModeInformation();
                Assert(ReferenceEquals(System.Windows.MessageBox.LastOwner, w) &&
                    System.Windows.MessageBox.LastText.Contains("Ctrl+Shift+M") &&
                    System.Windows.MessageBox.LastText.Contains("81.40.1.1 可用原 .deb 或 .tar，二选一。") &&
                    System.Windows.MessageBox.LastText.Contains("Ctrl+Shift+P") &&
                    !System.Windows.MessageBox.LastText.Contains("保留这个草稿"), "network explanation lost its owner or exposed a draft");
            }
            finally { w.TestClose(); }
        });
        await Case("network-focus-request-survives-late-private-controller", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.NetworkModeButton.Focus();
            var gate = Gate();
            int count = TestHost.ControllerCalls;
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == count + 1);
            w.Address.Focus();
            Assert(w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift), "network command unavailable");
            gate.SetResult();
            await pending;
            Assert(w.NetworkModeButton.IsKeyboardFocused && w.TestPrivateCount == 1 &&
                TestHost.NavigatedUrls.Count == 0, "private controller reclaimed the later focus request");
            w.TestClose();
        });
        // A newly published ordinary Home accepts input before its controller.
        // Completing the controller must not override a later keyboard choice.
        foreach (string choice in new[] { "draft", "address", "engine", "custom", "tabs", "unowned" })
            await Case("home-focus-during-start-" + choice, async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank);
                    var gate = Gate();
                    int count = TestHost.ControllerCalls;
                    TestHost.ControllerSteps.Enqueue(() => gate.Task);
                    var pending = w.TestHomeOpen();
                    await Wait(() => TestHost.ControllerCalls == count + 1);
                    Assert(w.TestSelected == 1 && w.TestHasHome && !pending.IsCompleted,
                        "home was not usable during initialization");
                    switch (choice)
                    {
                        case "draft":
                            w.Address.Focus();
                            w.TestDraft("本机待编辑");
                            break;
                        case "address":
                            Assert(w.TestTabKey(Key.L, ModifierKeys.Control), "address shortcut not handled");
                            break;
                        case "engine":
                            Assert(w.TestTabKey(Key.E, ModifierKeys.Control | ModifierKeys.Shift)
                                && w.Engine.IsDropDownOpen && w.Engine.IsKeyboardFocusWithin,
                                "engine list did not open");
                            break;
                        case "custom":
                            w.TestPickEngine("Custom");
                            w.TemplateInput.Text = "https://qa.invalid/{query}";
                            break;
                        case "tabs":
                            w.Tabs.Focus();
                            w.Tabs.IsDropDownOpen = true;
                            break;
                        case "unowned":
                            w.TestForeground = false;
                            new FakeText().Focus();
                            break;
                    }
                    var chosen = Keyboard.FocusedElement;
                    int calls = w.HomeInput.FocusCalls;
                    gate.SetResult();
                    await pending;
                    string expected = choice == "draft" ? "本机待编辑" : "";
                    Assert(ReferenceEquals(chosen, Keyboard.FocusedElement) && calls == w.HomeInput.FocusCalls &&
                           w.TestAddressText == expected && w.TestHomeText == expected &&
                           (choice != "custom" || w.TemplateInput.Text == "https://qa.invalid/{query}") &&
                           w.TestSelected == 1 && TestHost.NavigatedUrls.Count == 0,
                        "a late Home controller reclaimed the next interaction");
                }
                finally { w.TestClose(); }
            });
        // A second InPrivate controller can finish while the original verified
        // private tab is being edited. It may open, but not consume that edit.
        foreach (string choice in new[] { "address", "home", "engine", "custom", "once", "picked", "armed" })
            await Case("private-later-edit-" + choice, async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank, true);
                    var gate = Gate();
                    int count = TestHost.ControllerCalls;
                    TestHost.ControllerSteps.Enqueue(() => gate.Task);
                    var pending = w.TestHomeOpen();
                    await Wait(() => TestHost.ControllerCalls == count + 1);
                    Assert(!w.Address.IsReadOnly && !w.HomeInput.IsReadOnly && w.TestSelected == 0,
                        "verified private editor must stay available");
                    switch (choice)
                    {
                        case "address": w.Address.Focus(); w.TestDraft("本机未提交"); break;
                        case "home": w.HomeInput.Focus(); w.TestHomeDraft("本机未提交"); break;
                        case "engine":
                            Assert(w.TestTabKey(Key.E, ModifierKeys.Control | ModifierKeys.Shift)
                                && w.Engine.IsDropDownOpen && w.Engine.IsKeyboardFocusWithin,
                                "private engine list unavailable");
                            break;
                        case "custom":
                            w.TestPickEngine("Custom");
                            w.TemplateInput.Text = "https://qa.invalid/{query}";
                            break;
                        case "picked":
                            w.TestPickEngine("Google");
                            break;
                        case "once":
                        case "armed":
                            w.TestOnceOpen();
                            if (choice == "armed")
                                w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
                            break;
                    }
                    var chosen = Keyboard.FocusedElement;
                    gate.SetResult();
                    await pending;
                    string expected = choice is "address" or "home" ? "本机未提交" : "";
                    Assert(w.TestSelected == 0 && w.TestPrivateCount == 2 && w.TestCount == 2 &&
                        ReferenceEquals(Keyboard.FocusedElement, chosen) && w.TestAddressText == expected &&
                        w.TestHomeText == expected && !w.Address.IsReadOnly && !w.HomeInput.IsReadOnly &&
                        (choice != "custom" || w.TemplateInput.Text == "https://qa.invalid/{query}") &&
                        (choice != "once" || w.OnceOptions.Children.Count > 0) &&
                        (choice != "picked" || w.TestEngine == "Google") &&
                        (choice != "armed" || w.TestOnceEngine == "Google"),
                        "late private controller took over an active private editor");
                    if (choice == "engine")
                    {
                        w.TestPickEngine("Google");
                        w.TestEngineClosed();
                        Assert(w.TestEngine == "Google", "engine selection left its originating profile");
                    }
                    await w.TestSelect(1);
                    Assert(w.TestCore(1).Profile.IsInPrivateModeEnabled && w.TestEngine == "Bing" && w.TestOnceEngine == null &&
                        w.TestAddressText == "" && w.TestHomeText == "" && TestHost.NavigatedUrls.Count == 0 &&
                        !File.Exists(file), "new private tab inherited input or persisted a page");
                    await w.TestSelect(0);
                    Assert(w.TestAddressText == expected && w.TestHomeText == expected &&
                        (choice is not ("engine" or "picked") || w.TestEngine == "Google") &&
                        (choice != "armed" || w.TestOnceEngine == "Google"), "returning lost the original edit");
                }
                finally { w.TestClose(); }
            });
        await Case("home-focus-during-start-background-template", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                // WPF can still report IsActive while another HWND is foreground.
                var other = new FakeText();
                other.Focus();
                w.TestForeground = false;
                w.TestPickEngine("Custom");
                w.TemplateInput.Text = "https://qa.invalid/{query}";
                w.TestPickEngine("Custom");
                Assert(ReferenceEquals(Keyboard.FocusedElement, other) && w.TemplateInput.FocusCalls == 0 &&
                    w.TemplateInput.Text == "https://qa.invalid/{query}" && w.TestEngine == "Bing" &&
                    TestHost.NavigatedUrls.Count == 0, "background template took focus or committed");
            }
            finally { w.TestClose(); }
        });
        await Case("reopen-mode-direct-focus-after-menu", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                const string page = "https://qa.invalid/restore-focus";
                await w.TestOpen(page);
                await w.TestCloseTab();
                w.TestReopenMenu();
                Assert(w.ReviewOpenButton.IsVisible && w.NetworkModeButton.Focus(),
                       "expected a local review and accessible Mode button");
                await Task.Yield();
                Assert(w.NetworkModeButton.IsKeyboardFocused && w.TestAddressText == page &&
                    TestHost.NavigatedUrls.SequenceEqual(new[] { page }),
                    "delayed reopen moved focus from the network button or sent another request");
            }
            finally { w.TestClose(); }
        });
        await Case("network-key-keeps-focus-while-home-finishes", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            int count = TestHost.ControllerCalls;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var home = w.TestHomeOpen();
            await Wait(() => TestHost.ControllerCalls == count + 1);
            Assert(w.TestTabKey(Key.M, ModifierKeys.Control | ModifierKeys.Shift), "network key rejected on blank tab");
            gate.SetResult();
            await home;
            Assert(w.NetworkModeButton.IsKeyboardFocused && TestHost.NavigatedUrls.Count == 0,
                "late home editor replaced menu focus");
            w.TestClose();
        });
        // A direct focus move (e.g. Tab or accessibility SetFocus) is not
        // Ctrl+Shift+M and does not open the popup. The editor must not
        // reclaim the button between that move and the user's next key.
        foreach (bool privacy in new[] { false, true })
        foreach (bool move in new[] { false, true })
            await Case($"home-ready-private-{privacy}-direct-mode-focus-{move}", async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    await w.TestOpen(AddressPolicy.Blank, privacy);
                    int count = TestHost.ControllerCalls;
                    var gate = Gate();
                    TestHost.ControllerSteps.Enqueue(() => gate.Task);
                    var home = w.TestHomeOpen();
                    await Wait(() => TestHost.ControllerCalls == count + 1);
                    if (move) Assert(w.NetworkModeButton.Focus(), "mode button not focusable");
                    int editorFocuses = w.HomeInput.FocusCalls;
                    gate.SetResult();
                    await home;
                    Assert(w.TestCount == 2 && w.TestPrivateCount == (privacy ? 2 : 0) &&
                        w.TestAddressText == "" && w.TestHomeText == "" && TestHost.NavigatedUrls.Count == 0,
                        "local home changed the tab mode or loaded a page");
                    Assert(move ? w.NetworkModeButton.IsKeyboardFocused && w.HomeInput.FocusCalls == editorFocuses :
                        ReferenceEquals(Keyboard.FocusedElement, w.HomeInput) && w.HomeInput.FocusCalls == editorFocuses + 1,
                        move ? "late home completion took focus from the mode button" : "home editor did not receive focus");
                }
                finally { w.TestClose(); }
            });
        await Case("companion-withdrawal-and-owned-dialog-before-launch", async file =>
        {
            var withdrawn = new MainWindow.PendingCompanion();
            withdrawn.Withdraw(null, EventArgs.Empty);
            withdrawn.OwnerActivated(null, EventArgs.Empty);
            Assert(withdrawn.Withdrawn && !withdrawn.Take(true), "returning replayed a withdrawn click");
            var inactive = new MainWindow.PendingCompanion();
            Assert(!inactive.Take(false) && !inactive.Take(true), "foreground failure replayed");
            var localDialog = new MainWindow.PendingCompanion();
            var held = localDialog.WaitForOwner();
            Assert(!held.IsCompleted, "launch was not held while an owned dialog covered the main window");
            localDialog.OwnerActivated(null, EventArgs.Empty);
            Assert(await held && localDialog.Take(true) && !localDialog.Take(true), "owned dialog lost or duplicated a click");
            localDialog.Withdraw(null, EventArgs.Empty);
            Assert(!localDialog.Withdrawn, "a committed launch was withdrawn");
            var leftDialog = new MainWindow.PendingCompanion();
            var waiting = leftDialog.WaitForOwner();
            leftDialog.Withdraw(null, EventArgs.Empty);
            leftDialog.OwnerActivated(null, EventArgs.Empty);
            Assert(!await waiting && !leftDialog.Take(true), "app switch during a dialog replayed a withdrawn click");
            var late = new MainWindow.PendingCompanion();
            var returning = late.WaitForOwner();
            late.OwnerActivated(null, EventArgs.Empty);
            late.Withdraw(null, EventArgs.Empty);
            Assert(await returning && !late.Take(true), "app switch after dialog closure was ignored");
            Assert(new MainWindow.PendingCompanion().Take(true), "fresh explicit selection rejected");
        });
        await Case("pending-private-controller-respects-network-control-focus", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.Address.Focus();
            int requests = w.Address.FocusCalls;
            int count = TestHost.ControllerCalls;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == count + 1);
            w.NetworkModeButton.Focus();
            gate.SetResult();
            await pending;
            Assert(w.NetworkModeButton.IsKeyboardFocused && w.Address.FocusCalls == requests &&
                w.TestMode == "无痕 · 普通网络" && w.TestPrivateCount == 1 &&
                TestHost.NavigatedUrls.Count == 0, "late private controller replaced network button focus");
            w.TestClose();
        });
        await Case("blank-tab-completion-does-not-focus-an-inactive-window", async file =>
        {
            var w = new MainWindow(file);
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == 1);
            var other = new FakeText();
            other.Focus();
            w.IsActive = false;
            gate.SetResult();
            await pending;
            Assert(w.TestPrivateCount == 1 && ReferenceEquals(Keyboard.FocusedElement, other),
                "private controller completion stole the other window's focus");
            await w.TestOpen(AddressPolicy.Blank);
            Assert(w.TestCount == 2 && ReferenceEquals(Keyboard.FocusedElement, other) &&
                TestHost.NavigatedUrls.Count == 0, "local ordinary tab took focus in the background");
            w.IsActive = true;
            await w.TestOpen(AddressPolicy.Blank);
            Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address), "active new tab did not focus its editor");
            w.TestClose();
        });
        await Case("startup-blank-active-editor-before-controller", async file =>
        {
            Keyboard.FocusedElement = null;
            var w = new MainWindow(file);
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var startup = w.TestRestore();
            await Wait(() => TestHost.ControllerCalls == 1);
            Assert(w.Address.FocusCalls == 1 && ReferenceEquals(Keyboard.FocusedElement, w.Address),
                "initial foreground editor waited for the web controller");
            w.HomeInput.Focus();
            gate.SetResult();
            await startup;
            Assert(w.Address.FocusCalls == 1 && ReferenceEquals(Keyboard.FocusedElement, w.HomeInput) &&
                TestHost.NavigatedUrls.Count == 0, "late controller changed the user's editor");
            w.TestClose();
        });
        await Case("startup-blank-first-owned-activation-only", async file =>
        {
            Keyboard.FocusedElement = null;
            var w = new MainWindow(file) { IsActive = false, TestForeground = false };
            await w.TestRestore();
            Assert(w.TestCount == 1 && w.Address.FocusCalls == 0, "background launch moved focus");
            w.TestForeground = true;
            w.TestSetActive(true);
            await Task.Yield();
            Assert(w.Address.FocusCalls == 1 && ReferenceEquals(Keyboard.FocusedElement, w.Address),
                "the first owned activation left a pristine window without an editor");
            w.TestSetActive(false);
            Keyboard.FocusedElement = null;
            w.TestSetActive(true);
            await Task.Yield();
            Assert(w.Address.FocusCalls == 1 && TestHost.NavigatedUrls.Count == 0 &&
                !File.Exists(file), "a later activation replayed the initial request");
            w.TestClose();
        });
        await Case("startup-blank-slow-restore-keeps-button-focus", async file =>
        {
            Keyboard.FocusedElement = null;
            var w = new MainWindow(file);
            var read = Gate();
            w.TestDelayRecovery(read.Task);
            var startup = w.TestRestore();
            w.NetworkModeButton.Focus();
            read.SetResult();
            await startup;
            Assert(w.NetworkModeButton.IsKeyboardFocused && w.Address.FocusCalls == 0,
                "an empty recovery read stole focus from the network button");
            w.TestClose();
        });
        foreach (string reason in new[] { "other-owner", "pointer", "choice", "home", "draft", "edited-empty",
                                          "guide", "private", "deactivated", "disabled", "cleared", "closed" })
            await Case("startup-blank-yields-to-" + reason, async file =>
            {
                Keyboard.FocusedElement = null;
                var w = new MainWindow(file) { IsActive = false, TestForeground = false };
                await w.TestRestore();
                if (reason == "private") await w.TestOpen(AddressPolicy.Blank, true);
                if (reason == "cleared") await w.TestClear();
                w.TestForeground = reason != "other-owner";
                w.TestEnabled = reason != "disabled";
                try
                {
                    w.TestSetActive(true);
                    if (reason == "pointer") Mouse.LeftButton = MouseButtonState.Pressed;
                    if (reason == "choice") w.NetworkModeButton.Focus();
                    if (reason == "home") w.HomeInput.Focus();
                    if (reason is "draft" or "edited-empty") w.TestDraft("unsent");
                    if (reason == "edited-empty") w.TestDraft("");
                    if (reason == "guide") w.TestNetworkGuide();
                    if (reason == "deactivated") { w.TestSetActive(false); w.TestSetActive(true); }
                    if (reason == "closed") w.TestClose();
                    await Task.Yield();
                    Assert(w.Address.FocusCalls == 0 && TestHost.NavigatedUrls.Count == 0 &&
                        (reason != "choice" || w.NetworkModeButton.IsKeyboardFocused) &&
                        (reason != "home" || ReferenceEquals(Keyboard.FocusedElement, w.HomeInput)) &&
                        (reason != "draft" || w.TestAddressText == "unsent") &&
                        (reason != "private" || w.TestPrivateCount == 1),
                        "a stale startup request took focus or changed the tab");
                    if (reason != "closed") w.TestClose();
                }
                finally { Mouse.LeftButton = MouseButtonState.Released; Keyboard.FocusedElement = null; }
            });
        await Case("owned-tabs-background-standard-and-home-do-not-claim-input", async file =>
        {
            // WPF can still report IsActive while the OS focus has moved.
            var w = new MainWindow(file) { TestForeground = false };
            var other = new FakeText();
            other.Focus();
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestHomeOpen();
            Assert(w.TestCount == 2 && w.TestPrivateCount == 0 && w.Address.FocusCalls == 0 &&
                w.HomeInput.FocusCalls == 0 && ReferenceEquals(Keyboard.FocusedElement, other) &&
                TestHost.NavigatedUrls.Count == 0, "new ordinary tab moved another window's focus");
            w.TestClose();
        });
        await Case("owned-tabs-private-background-to-foreground-keeps-later-choice", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            int calls = w.Address.FocusCalls;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            w.TestForeground = false;
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == 2);
            w.TestForeground = true;
            w.HomeInput.Focus();
            gate.SetResult();
            await pending;
            Assert(w.TestPrivateCount == 1 && w.TestCore(1).Profile.IsInPrivateModeEnabled &&
                ReferenceEquals(Keyboard.FocusedElement, w.HomeInput) && w.Address.FocusCalls == calls &&
                !w.HomeInput.IsReadOnly && !w.Address.IsReadOnly && TestHost.NavigatedUrls.Count == 0,
                "a background private request claimed focus when its controller finished");
            w.TestClose();
        });
        await Case("owned-tabs-background-switch-returns-review-without-focusing-or-replay", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen("https://qa.invalid/review");
            await w.TestCloseTab();
            w.TestReopenMenu();
            await Task.Yield();
            Assert(w.TestIdentity == "普通网络 · 待确认网址", "missing review");
            await w.TestOpen(AddressPolicy.Blank, true);
            var other = new FakeText();
            other.Focus();
            w.IsActive = w.TestForeground = false;
            await w.TestCloseTab();
            Assert(w.TestIdentity == "普通网络 · 待确认网址" &&
                ReferenceEquals(Keyboard.FocusedElement, other) && TestHost.NavigatedUrls.Count == 1,
                "returning from private mode focused or opened an unconfirmed address");
            w.TestClose();
        });
        await Case("owned-tabs-control-pattern-isolation-without-typing", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            var other = new FakeText();
            other.Focus();
            w.TestForeground = false;
            void ChooseOnce(string name)
            {
                w.TestOnceOpen();
                Assert(ReferenceEquals(Keyboard.FocusedElement, other), "the chooser requested background focus");
                w.OnceOptions.Children.Single(x => Equals(x.Tag, name)).Press();
                Assert(w.TestOnceEngine == name && ReferenceEquals(Keyboard.FocusedElement, other),
                    "an inactive one-use selection moved focus");
            }
            ChooseOnce("Google");
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(w.TestOnceEngine == null && w.TestPrivateCount == 1 && w.TestEngine == "Bing" &&
                ReferenceEquals(Keyboard.FocusedElement, other), "private tab borrowed a one-use option or focus");
            ChooseOnce("YNX Search");
            w.TestStripSelect(0);
            Assert(w.TestOnceEngine == "Google" && w.TestMode == "普通网络", "ordinary option changed");
            w.TestStripSelect(1);
            Assert(w.TestOnceEngine == "YNX Search" && w.TestMode == "无痕 · 普通网络", "private option changed");
            await w.TestCloseIndex(1);
            Assert(w.TestOnceEngine == "Google" && w.TestPrivateCount == 0, "private option escaped on close");
            w.TestOnceCancel();
            Assert(w.TestCount == 1 && w.TestOnceEngine == null && w.TestEngine == "Bing" &&
                w.TestAddressText == "" && w.TestHomeText == "" && ReferenceEquals(Keyboard.FocusedElement, other) &&
                !File.Exists(file) && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json")) &&
                TestHost.NavigatedUrls.Count == 0, "the controls modified focus, the default or the session");
            w.TestClose();
        });
        await Case("qa11-vm-guide-is-inert-after-window-retirement", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasVmGuide, "VM entry guidance is absent");
            w.TestClose();
            int calls = System.Windows.MessageBox.Calls;
            w.TestVmGuide();
            Assert(System.Windows.MessageBox.Calls == calls && w.VmHelpPanel.Visibility == System.Windows.Visibility.Collapsed &&
                w.VmHelpText.Writes == 0, "retired window opened a late guide");
        });
        await Case("qa8-inline-close-keeps-background-selection-draft-and-controller", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestOpen("https://qa.invalid/background");
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(w.TestHasInlineClose, "tab-specific native close entry is absent");
            w.TestHomeDraft("私密标签草稿 不发送");
            var current = w.TestCore(2);
            var currentId = w.TestTabId(2);
            var removed = w.TestTabId(1);
            int requests = TestHost.NavigatedUrls.Count;
            int revealed = w.TestRevealCount;
            Assert(w.TestPickerCount == 3 && w.TestActiveCloseCount == 1 &&
                w.TestCloseId(2) == "CloseTab" && w.TestCloseId(1) == "CloseTab_" + removed.ToString("N"),
                "count or unique active close identity does not match actual tabs");
            await w.TestCloseIndex(1);
            Assert(w.TestCount == 2 && w.TestSelected == 1 && w.TestTabId(1) == currentId &&
                w.TestCore(1) == current && w.TestHomeText == "私密标签草稿 不发送" &&
                w.TestMode == "无痕 · 普通网络" && w.TestRevealCount == revealed,
                "closing a background tab replaced the active controller, draft, mode or scroll");
            Assert(TestHost.NavigatedUrls.Count == requests && w.TestPickerCount == 2 && w.TestActiveCloseCount == 1,
                "background close requested a page or left a stale count/active close target");
            await w.TestCloseStale(removed);
            Assert(w.TestCount == 2 && w.TestTabId(1) == currentId, "late close closed an unrelated tab");
            w.TestClose();
        });
        await Case("qa8-inline-close-active-chooses-adjacent-and-keeps-recovery-order", async file =>
        {
            Seed(file, "https://qa.invalid/a", "https://qa.invalid/b", "https://qa.invalid/c");
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasInlineClose, "tab-specific native close entry is absent");
            await w.TestSelect(1);
            var next = w.TestTabId(2);
            await w.TestCloseIndex(1);
            Assert(w.TestCount == 2 && w.TestSelected == 1 && w.TestTabId(1) == next &&
                w.TestActiveCloseCount == 1 && w.TestCloseId(1) == "CloseTab" && w.TestPickerCount == 2,
                "active close did not select the existing adjacent tab and move its close entry");
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/a", "https://qa.invalid/c" }),
                "tab-specific close changed the surviving recovery order or retained the removed tab");
            w.TestClose();
        });
        await Case("qa8-last-inline-private-close-remains-local-and-private", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(w.TestHasInlineClose, "tab-specific native close entry is absent");
            w.TestHomeDraft("不得重放");
            var retired = w.TestTabId(0);
            await w.TestCloseIndex(0);
            Assert(w.TestCount == 1 && w.TestTabId(0) != retired && w.TestCore(0).Profile.IsInPrivateModeEnabled &&
                w.TestHomeText == "" && w.TestMode == "无痕 · 普通网络" && w.TestPickerCount == 1 &&
                w.TestActiveCloseCount == 1 && TestHost.NavigatedUrls.Count == 0 && !File.Exists(file),
                "last private close replayed input, changed privacy or persisted a record");
            w.TestClose();
        });
        await Case("qa8-overflow-count-tracks-real-dormant-tabs-without-loading-them", async file =>
        {
            var urls = Enumerable.Range(0, 35).Select(n => "https://qa.invalid/page/" + n).ToArray();
            Seed(file, urls);
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasInlineClose && w.TestPickerCount == 35 && w.TestActiveCloseCount == 1,
                "all-tabs summary does not count the real saved tabs");
            var current = w.TestTabId(0);
            int requests = TestHost.NavigatedUrls.Count;
            await w.TestCloseIndex(34);
            Assert(w.TestCount == 34 && w.TestPickerCount == 34 && w.TestTabId(0) == current &&
                TestHost.NavigatedUrls.Count == requests && TestHost.ControllerCalls == 1,
                "closing an offscreen dormant tab selected it or loaded a saved destination");
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(urls.Take(34)), "overflow close lost or reordered surviving saved tabs");
            w.TestClose();
        });
        await Case("qa7-native-home-shares-provider-and-submits-once", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasHome && w.TestHomeText == "", "native home is unavailable or contains an old query");
            w.TestChoose("Google");
            const string query = "中文 Windows & C++ # 100%";
            w.TestHomeDraft(query);
            Assert(w.TestHomeText == query && w.TestAddressText == query && TestHost.NavigatedUrls.Count == 0,
                "home edits did not share the current draft or navigated before submission");
            await w.TestHomeEnter();
            await w.TestWrites();
            string expected = "https://www.google.com/search?q=" + Uri.EscapeDataString(query);
            Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { expected }) && Urls(file).SequenceEqual(new[] { expected }),
                "home Enter used a different resolver, duplicated a request, or lost recovery");
            w.TestClose();
        });
        await Case("qa7-home-private-choice-and-draft-stay-private", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasHome, "native home unavailable");
            w.TestChoose("Bing");
            string preference = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            byte[] original = File.ReadAllBytes(preference);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestChoose("Yandex");
            w.TestHomeDraft("无痕测试");
            await w.TestHomeSubmit();
            Assert(w.TestCore(1).Profile.IsInPrivateModeEnabled && TestHost.NavigatedUrls.Single().StartsWith("https://yandex.com/search/"),
                "home left the confirmed private profile or its selected provider");
            Assert(!File.Exists(file) && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")) &&
                File.ReadAllBytes(preference).SequenceEqual(original) && w.TestHomeText == "",
                "private home activity changed ordinary records/preferences or left a hidden home query");
            w.TestStripSelect(0);
            Assert(w.TestHomeText == "" && w.TestMode == "普通网络", "private home query or mode leaked to Standard");
            w.TestClose();
        });
        await Case("qa7-home-pending-stop-requires-an-explicit-new-submit", async file =>
        {
            var environment = Gate();
            TestHost.EnvironmentSteps.Enqueue(() => environment.Task);
            var w = new MainWindow(file);
            var startup = w.TestRestore();
            await Wait(() => TestHost.EnvironmentCalls == 1);
            Assert(w.TestHasHome, "native home unavailable");
            w.TestHomeDraft("尚未发送的查询");
            await w.TestHomeSubmit();
            w.TestStop();
            environment.SetResult();
            await startup;
            Assert(TestHost.NavigatedUrls.Count == 0 && w.TestHomeText == "尚未发送的查询", "Stop replayed or lost a pending home query");
            await w.TestHomeSubmit();
            Assert(TestHost.NavigatedUrls.Count == 1, "explicit submit after Stop was not usable");
            w.TestClose();
        });
        await Case("qa7-tab-strip-keeps-drafts-and-does-not-reveal-on-background-refresh", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasHome, "native home unavailable");
            await w.TestOpen("https://qa.invalid/background");
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestHomeDraft("私密草稿");
            w.TestStripSelect(0);
            Assert(w.TestSelected == 0 && w.TestStripSelected == 0 && w.TestHomeText == "", "strip selection diverged from the real active tab");
            w.TestStripSelect(2);
            int revealed = w.TestRevealCount;
            w.TestCore(1).Navigate("https://qa.invalid/changed");
            Assert(w.TestSelected == 2 && w.TestHomeText == "私密草稿" && w.TestRevealCount == revealed,
                "background navigation stole the active draft or reset tab scrolling");
            w.TestStripSelect(0);
            Assert(w.TestRevealCount == revealed + 1, "newly active tab was not requested into view");
            w.TestClose();
        });
        await Case("qa7-home-retired-window-does-not-refocus-or-navigate", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasHome, "native home unavailable");
            var controller = Gate();
            TestHost.ControllerSteps.Enqueue(() => controller.Task);
            var home = w.TestHomeOpen();
            await Wait(() => TestHost.ControllerCalls == 2);
            w.TestClose();
            controller.SetResult();
            await home;
            Assert(TestHost.NavigatedUrls.Count == 0 && w.HomeInput.FocusCalls == 0 &&
                !File.Exists(file), "late Home startup refocused a retired window or produced a record");
        });
        await Case("qa7-home-onion-and-mode-info-never-claim-a-proxy", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestHasHome, "native home unavailable");
            w.TestHomeDraft("secret-check.onion");
            await w.TestHomeSubmit();
            Assert(TestHost.NavigatedUrls.Count == 0 && w.TestStatus.Contains("未发送至搜索引擎") &&
                w.TestHomeText == "secret-check.onion", "home sent an onion address to a search engine");
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestModeInformation();
            string information = System.Windows.MessageBox.LastText;
            Assert(information.Contains("无痕") && information.Contains("不隐藏 IP") && information.Contains("未提供 Tor 或 Nym"),
                "native privacy information suggests a protected proxy route");
            Assert(TestHost.NavigatedUrls.Count == 0, "mode information itself performed navigation");
            w.TestClose();
        });
        await Case("enter-before-recovery-arrives-uses-confirmed-provider-once", async file =>
        {
            Seed(file, "https://qa.invalid/first", "https://qa.invalid/last");
            var initial = File.ReadAllText(file);
            var recovery = Gate();
            var w = new MainWindow(file);
            w.TestChoose("Google");
            w.TestDelayRecovery(recovery.Task);
            var reading = w.TestRestore();
            try
            {
                w.TestDraft("中文浏览");
                await w.TestSubmit();
                Assert(w.TestCount == 1 && w.TestIdentity.StartsWith("普通网络 · "),
                    "the first Enter was declined because the previous session was still being read");
                await Wait(() => TestHost.NavigatedUrls.Count == 1);
                await w.TestWrites();
                var target = "https://www.google.com/search?q=" + Uri.EscapeDataString("中文浏览");
                Assert(w.TestCore(0).Source == target && File.ReadAllText(file) == initial,
                    "wrong provider or unmerged state replaced the original");
                w.TestDraft("此处正在编辑");
                recovery.SetResult();
                await reading;
                await w.TestWrites();
                Assert(w.TestCount == 3 && w.TestSelected == 0 && w.TestViewCount == 1 &&
                    w.TestAddressText == "此处正在编辑" && TestHost.NavigatedUrls.Count == 1,
                    "late file replaced the foreground or initiated a saved request");
                Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/first", "https://qa.invalid/last", target }) &&
                    File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")).Length == 1 &&
                    !File.ReadAllText(file).Contains("此处正在编辑"), "merge lost a saved record or repeated the visit");
            }
            finally { recovery.TrySetResult(); await reading; w.TestClose(); }
        });
        await Case("webview-callback-reads-one-snapshot-of-navigation-and-success", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            Assert(TestHost.NavigationIdReads == 2 && TestHost.SuccessReads == 1,
                "repeated reads of the same native navigation event");
            w.TestClose();
        });
        foreach (var cause in new[] { "edit", "stop", "engine", "private", "clear", "onion", "exit" })
        {
            await Case("pending-recovery-entry-cancel-" + cause, async file =>
            {
                Seed(file, "https://qa.invalid/retained");
                var recovery = Gate();
                var engine = Gate();
                TestHost.ControllerSteps.Enqueue(() => engine.Task);
                var w = new MainWindow(file);
                w.TestDelayRecovery(recovery.Task);
                var reading = w.TestRestore();
                w.TestDraft("never submit this");
                await w.TestSubmit();
                var init = w.TestSelect(0);
                await Wait(() => TestHost.ControllerCalls == 1);
                switch (cause)
                {
                    case "edit": w.TestDraft("修改后的草稿"); break;
                    case "stop": w.TestStop(); break;
                    case "engine": w.TestChoose("Yandex"); break;
                    case "private": await w.TestOpen(AddressPolicy.Blank, true); break;
                    case "clear": await w.TestClear(); break;
                    case "onion": w.TestDraft("blocked.onion"); await w.TestSubmit(); break;
                    case "exit": w.TestClose(); break;
                }
                recovery.SetResult();
                await reading;
                engine.SetResult();
                await init;
                Assert(TestHost.NavigatedUrls.Count == 0 && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")),
                    "cancelled early request or an old tab issued a request");
                if (cause == "edit") Assert(w.TestAddressText == "修改后的草稿", "late input erased the draft");
                if (cause == "private") Assert(w.TestIdentity.StartsWith("本机无痕（普通网络）"), "reading the file switched away from InPrivate");
                if (cause != "exit") w.TestClose();
                Assert(cause == "clear" ? !File.Exists(file) : Urls(file).SequenceEqual(new[] { "https://qa.invalid/retained" }),
                    "cancelled early entry damaged previous records");
            });
        }
        await Case("entry-during-inprivate-start-cannot-create-a-standard-request", async file =>
        {
            Seed(file, "https://qa.invalid/saved");
            var w = new MainWindow(file);
            var recovery = Gate();
            var engine = Gate();
            w.TestDelayRecovery(recovery.Task);
            var reading = w.TestRestore();
            TestHost.ControllerSteps.Enqueue(() => engine.Task);
            var opening = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == 1);
            w.TestDraft("pending private draft");
            await w.TestSubmit();
            Assert(w.TestCount == 0 && TestHost.NavigatedUrls.Count == 0 && w.TestStatus.Contains("验证"),
                "unconfirmed private input created an ordinary tab");
            engine.SetResult();
            await opening;
            recovery.SetResult();
            await reading;
            Assert(w.TestIdentity.StartsWith("本机无痕（普通网络）") && w.TestAddressText == "pending private draft" &&
                TestHost.NavigatedUrls.Count == 0, "late startup replayed or erased ambiguous input");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/saved" }) &&
                !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")), "unconfirmed input left records");
        });
        foreach (bool refused in new[] { false, true })
        {
            await Case("recovery-beats-private-confirmation-" + (refused ? "refused" : "verified"), async file =>
            {
                Seed(file, "https://qa.invalid/ordinary");
                var recovery = Gate();
                var engine = Gate();
                TestHost.ControllerSteps.Enqueue(() => engine.Task);
                var w = new MainWindow(file);
                w.TestDelayRecovery(recovery.Task);
                var reading = w.TestRestore();
                var opening = w.TestOpen(AddressPolicy.Blank, true);
                await Wait(() => TestHost.ControllerCalls == 1);
                w.TestDraft("private input");
                recovery.SetResult();
                await reading;
                Assert(w.TestSelected == -1 && w.TestViewCount == 0 && w.TestAddressText == "private input",
                    "ordinary recovery claimed the pending private draft");
                TestHost.RefusePrivacy = refused;
                engine.SetResult();
                try { await opening; }
                catch (InvalidOperationException) when (refused) { }
                if (refused)
                {
                    TestHost.RefusePrivacy = false;
                    await w.TestOpen(AddressPolicy.Blank);
                    Assert(w.TestAddressText == "", "a failed private draft was visible in Standard");
                    await w.TestOpen(AddressPolicy.Blank, true);
                }
                Assert(w.TestAddressText == "private input" && w.TestIdentity.StartsWith("本机无痕（普通网络）") &&
                    TestHost.NavigatedUrls.Count == 0, "private draft lost or sent on late initialization");
                w.TestClose();
                Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/ordinary" }) &&
                    !File.ReadAllText(file).Contains("private input"), "private draft persisted into Standard recovery");
            });
        }
        await Case("picker-prepares-at-most-one-blank-controller", async file =>
        {
            Seed(file, "https://qa.invalid/first", "https://qa.invalid/second", "https://qa.invalid/third");
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestOpenPicker();
            await w.TestOpenPicker();
            var blank = w.TestUnassigned();
            Assert(blank != null && blank.Latest == 0 && !blank.Profile.IsInPrivateModeEnabled &&
                TestHost.ControllerCalls == 2 && w.TestViewCount == 1 && w.TestCount == 3 &&
                TestHost.NavigatedUrls.SequenceEqual(new[] {"https://qa.invalid/first"}), "picker prepared a saved site or duplicate control");
            await w.TestSelect(2);
            w.TestDismissPicker();
            Assert(TestHost.ControllerCalls == 2 && ReferenceEquals(blank, w.TestCore(2)) &&
                TestHost.NavigatedUrls.SequenceEqual(new[] {"https://qa.invalid/first", "https://qa.invalid/third"}),
                "selection did not reuse the verified blank target");
            w.TestClose();
            Assert(Urls(file).Length == 3, "picker activity changed the saved count");
        });
        foreach (var action in new[] { "select", "dismiss", "stop", "private", "clear", "exit", "edit", "mismatch" })
        {
            await Case("picker-in-flight-" + action, async file =>
            {
                Seed(file, "https://qa.invalid/one", "https://qa.invalid/two");
                var w = new MainWindow(file);
                await w.TestRestore();
                var pending = Gate();
                TestHost.ControllerSteps.Enqueue(() => pending.Task);
                var preparing = w.TestOpenPicker();
                await Wait(() => TestHost.ControllerCalls == 2);
                Task selected = Task.CompletedTask;
                switch (action)
                {
                    case "dismiss": w.TestDismissPicker(); break;
                    case "stop": w.TestStop(); break;
                    case "private": await w.TestOpen(AddressPolicy.Blank, true); break;
                    case "clear": await w.TestClear(); break;
                    case "exit": w.TestClose(); break;
                    default:
                        selected = w.TestSelect(1);
                        w.TestDismissPicker();
                        if (action == "edit") w.TestDraft("unsubmitted");
                        if (action == "mismatch") TestHost.OrdinaryProfile = "changed";
                        break;
                }
                Assert(TestHost.NavigatedUrls.Count == 1, "navigation started before controller validation");
                pending.SetResult();
                await Task.WhenAll(preparing, selected);
                Assert(TestHost.ControllerCalls == (action == "private" ? 3 : 2), "picker duplicated the native call");
                Assert(TestHost.NavigatedUrls.Count == (action == "select" ? 2 : 1), "late picker navigated a cancelled target");
                if (action == "select") Assert(w.TestCore(1).Source == "https://qa.invalid/two", "wrong selected address");
                if (action == "edit") Assert(w.TestAddressText == "unsubmitted", "late picker erased the draft");
                if (action == "mismatch") Assert(w.TestStatus.Contains("retry"), "wrong profile was not visible to the user");
                if (action == "private")
                {
                    await w.TestOpenPicker();
                    Assert(w.TestIdentity.StartsWith("本机无痕（普通网络）") && w.TestUnassigned() == null &&
                        TestHost.ControllerCalls == 3, "private picker prepared a Standard controller");
                }
                Assert(w.TestUnassigned() == null && w.ViewHost.Children.Count == w.TestViewCount, "unowned controller leaked");
                if (action != "exit") w.TestClose();
                Assert(action == "clear" ? !File.Exists(file) : Urls(file).Length == 2, "picker lost recovery records");
            });
        }
        foreach (var reason in new[] { "source", "owner", "target", "process", "unexpected-navigation" })
        {
            await Case("picker-rejects-changed-" + reason, async file =>
            {
                Seed(file, "https://qa.invalid/one", "https://qa.invalid/two");
                var w = new MainWindow(file);
                await w.TestRestore();
                await w.TestOpenPicker();
                var blank = w.TestUnassigned()!;
                switch (reason)
                {
                    case "source": blank.CurrentUri = new Uri("https://qa.invalid/stale"); break;
                    case "owner": w.TestCore(0).Profile.IsInPrivateModeEnabled = true; break;
                    case "target": blank.Profile.ProfileName = "changed"; break;
                    case "process": blank.FailRenderer(); break;
                    default: blank.NavigateFromPage("https://qa.invalid/unrequested", false); break;
                }
                await w.TestSelect(1);
                Assert(TestHost.NavigatedUrls.Count == 1 && w.TestStatus.Contains("retry") &&
                    w.TestViewCount == 1 && w.TestUnassigned() == null, "invalid picker target was accepted or retried");
                w.TestClose();
                Assert(Urls(file).Length == 2, "picker failure destroyed saved addresses");
            });
        }
        await Case("queued-removal-does-not-stall-visible-tab", async file =>
        {
            var w = new MainWindow(file);
            var gate = Gate();
            w.TestHoldWriter(gate.Task);
            await w.TestOpen("https://qa.invalid/first");
            await w.TestOpen("https://qa.invalid/second");
            // A synchronous drain would deadlock the simulated UI. This
            // watchdog releases it only so the old implementation can fail.
            using var rescue = new Timer(_ => gate.TrySetResult(), null, 2000, Timeout.Infinite);
            await w.TestCloseTab();
            w.TestDraft("仍可编辑");
            Assert(!gate.Task.IsCompleted && !w.TestWrites().IsCompleted && w.TestSelected == 0 &&
                w.TestAddressText == "仍可编辑" && w.TestIdentity == "普通网络 · qa.invalid",
                "tab close stalled behind an earlier recovery write");
            gate.SetResult();
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/first" }), "removed tab returned after queued navigation");
            var history = File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"));
            Assert(history.Length == 2 && history[0].Contains("/first") && history[1].Contains("/second"),
                "tab removal lost or duplicated history");
            w.TestClose();
        });
        await Case("empty-tab-close-leaves-no-recovery-file", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestCloseTab();
            await w.TestWrites();
            w.TestClose();
            Assert(!File.Exists(file), "closing an untouched local tab wrote a recovery snapshot");
        });
        await Case("switch-is-layout-only-and-never-replays", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/standard");
            var ordinary = w.TestCore(0);
            w.TestDraft("ordinary draft");
            await w.TestOpen("https://qa.invalid/private", true);
            var hidden = w.TestCore(1);
            w.TestDraft("private draft");
            for (int i = 0; i < 12; i++)
            {
                int selected = i % 2;
                w.TestShow(selected);
                var views = w.ViewHost.Children;
                Assert(views[selected].Visibility == System.Windows.Visibility.Visible &&
                    views[1 - selected].Visibility == System.Windows.Visibility.Collapsed,
                    "inactive controller remained in the layout pass");
                Assert(w.TestAddressText == (selected == 0 ? "ordinary draft" : "private draft") &&
                    w.TestIdentity == (selected == 0 ? "普通网络 · qa.invalid" : "本机无痕（普通网络） · qa.invalid"),
                    "switch copied a draft or profile identity");
            }
            Assert(ReferenceEquals(w.TestCore(0), ordinary) && ReferenceEquals(w.TestCore(1), hidden) &&
                TestHost.ControllerCalls == 2 && TestHost.NavigatedUrls.Count == 2, "switch allocated or replayed");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/standard" }), "private recovery after switch");
        });
        await Case("visible-host-while-awaiting-standard-completion", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            w.TestDraft("https://results.invalid/search?q=local");
            await w.TestSubmit();
            Assert(w.TestTitle(0) == "results.invalid" && w.TestIdentity == "普通网络 · results.invalid" &&
                   w.StopButton.IsVisible && TestHost.NavigatedUrls.Count == 1,
                   "the first live page was still labelled as a blank tab or exposed the query");
            core.DocumentTitle = "Search results";
            core.Complete(core.Latest);
            Assert(w.TestTitle(0) == "Search results", "the completed title was not restored");
            core.NavigateFromPage("https://docs.invalid/entry", true);
            var second = core.Latest;
            Assert(w.TestTitle(0) == "docs.invalid" && w.TestAddressText == "https://docs.invalid/entry" &&
                   w.StopButton.IsVisible, "the clicked destination was labelled with the old site");
            w.TestDraft("未提交的输入");
            core.CurrentUri = new Uri("https://final.invalid/chapter");
            core.SignalSource();
            Assert(w.TestTitle(0) == "final.invalid" && w.TestAddressText == "未提交的输入" &&
                   w.TestIdentity == "普通网络 · final.invalid", "the changed live source lost its draft or title");
            core.DocumentTitle = "Chapter";
            core.Complete(second);
            Assert(w.TestTitle(0) == "Chapter" && w.TestAddressText == "未提交的输入" &&
                   TestHost.NavigatedUrls.Count == 2, "the final title was stale or navigation was replayed");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://final.invalid/chapter" }), "the wrong address was saved");
        });
        await Case("failure-does-not-adopt-previous-site-title", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://previous.invalid/ok");
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.NavigateFromPage("https://failed.invalid/next", true);
            core.DocumentTitle = "Previous site";
            core.Complete(core.Latest, false);
            Assert(w.TestTitle(0) == "failed.invalid" && w.TestIdentity == "普通网络 · failed.invalid" &&
                   !w.StopButton.IsVisible && w.ReloadButton.IsVisible, "failed destination adopted unconfirmed metadata");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://previous.invalid/ok" }),
                   "the failed page replaced the successful recovery record");
        });
        await Case("in-flight-tab-finder-labels-follow-only-live-public-sources", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://first.invalid/start");
            await w.TestOpen(AddressPolicy.Blank, true);
            await w.TestOpen("https://foreground.invalid/active");
            w.TestDraft("普通窗口草稿");
            var ctrlShift = System.Windows.Input.ModifierKeys.Control | System.Windows.Input.ModifierKeys.Shift;
            Assert(w.TestTabKey(System.Windows.Input.Key.A, ctrlShift) && w.TestFinderOpen, "finder did not open");
            w.TestFindText("newhost.invalid");
            var previous = w.TestCore(0);
            var secret = w.TestCore(1);
            previous.AutoComplete = secret.AutoComplete = false;
            previous.NavigateFromPage("https://newhost.invalid/x?token=do-not-show", true);
            var displayed = w.TabFindResults.Items;
            secret.NavigateFromPage("https://hidden.invalid/item", true);
            Assert(ReferenceEquals(displayed, w.TabFindResults.Items), "invisible private navigation disturbed the Standard list");
            previous.CurrentUri = new Uri("https://newhost.invalid/another?token=do-not-show");
            previous.SignalSource();
            Assert(ReferenceEquals(displayed, w.TabFindResults.Items), "same displayed host rebuilt and scrolled the filtered list");
            Assert(w.TestHits().SequenceEqual(new[] { "newhost.invalid" }) && w.TestTitle(0) == "newhost.invalid" &&
                   w.TestTitle(1) == "无痕标签页" && w.TestSelected == 2 && w.TestAddressText == "普通窗口草稿",
                   "live label, finder scope, selection or draft was incorrect");
            w.TestStripSelect(1);
            Assert(w.TestTitle(1) == "无痕 · hidden.invalid" && !w.TestFinderOpen, "private live host did not follow the selected scope");
            w.TestStripSelect(2);
            Assert(w.TestTitle(1) == "无痕标签页" && w.TestAddressText == "普通窗口草稿", "a switch exposed the private host");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://first.invalid/start", "https://foreground.invalid/active" }),
                   "pending or private location was saved");
        });
        await Case("same-live-source-does-not-revisit-unchanged-window-controls", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.NavigateFromPage("https://steady.invalid/one", true);
            int identity = w.Identity.Reads, mode = w.ModeLabel.Reads, downloads = w.TransferCount.Reads;
            core.SignalSource();
            core.DocumentTitle = "Ready";
            core.Complete(core.Latest);
            Assert(w.Identity.Reads == identity && w.ModeLabel.Reads == mode && w.TransferCount.Reads == downloads,
                   "a duplicate source or unchanged completion ran the full window presentation again");
            Assert(w.TestTitle(0) == "Ready" && w.ReloadButton.IsVisible && !w.StopButton.IsVisible &&
                   w.TestAddressText == "https://steady.invalid/one" && w.TestStatus.StartsWith("HTTPS"),
                   "finishing the unchanged source missed an essential update");
            w.TestClose();
        });
        await Case("renderer-retirement-ignores-unowned-source-until-next-navigation", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://kept.invalid/document");
            var core = w.TestCore(0);
            w.TestDraft("不得重放");
            var label = w.TestTitle(0);
            core.FailRenderer();
            core.CurrentUri = new Uri("https://late.invalid/stale");
            core.SignalSource();
            Assert(w.TestTitle(0) == label && w.TestAddressText == "不得重放" && w.TestIdentity == "普通网络 · kept.invalid" &&
                   w.TestStatus.Contains("已停止") && TestHost.NavigatedUrls.Count == 1,
                   "a late source after renderer failure replaced a retired tab's identity");
            w.TestDraft("https://verified.invalid/after");
            await w.TestSubmit();
            Assert(w.TestIdentity == "普通网络 · verified.invalid" && TestHost.NavigatedUrls.Count == 2,
                   "an explicit new navigation was suppressed with the stale source");
            w.TestClose();
        });
        await Case("tab-switch-does-not-republish-invariant-count-or-search-hint", async file =>
        {
            var w = new MainWindow(file);
            for (int i = 0; i < 12; i++) await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("last draft");
            int counts = w.Tabs.TagWrites, hints = w.OnceHint.Writes;
            foreach (int index in new[] { 4, 0, 10, 11 })
            {
                w.TestStripSelect(index);
                Assert(w.TestActiveCloseCount == 1 && w.TestCloseId(index) == "CloseTab" &&
                       w.TestSelected == index && w.TestPickerCount == 12, "tab selection and accessible close target diverged");
            }
            Assert(w.Tabs.TagWrites == counts && w.OnceHint.Writes == hints && w.TestAddressText == "last draft",
                   "unchanged tab count or temporary search hint was rewritten on every selection");
            await w.TestCloseIndex(3);
            Assert(w.TestActiveCloseCount == 1 && w.TestPickerCount == 11 && w.TestSelected == 10 &&
                   w.TestCloseId(10) == "CloseTab" && w.TestAddressText == "last draft", "moved active label was not rebound after removal");
            await w.TestCloseIndex(10);
            Assert(w.TestActiveCloseCount == 1 && w.TestPickerCount == 10 && w.TestCloseId(9) == "CloseTab" &&
                   w.TestAddressText == "" && TestHost.NavigatedUrls.Count == 0, "removed active label left stale state or caused a request");
            w.TestClose();
        });
        foreach (bool refused in new[] { true, false })
        {
            await Case(refused ? "redirect-refusal-keeps-last-good-session" : "redirect-success-restores-only-final-page", async file =>
            {
                const string previous = "https://start.invalid/verified";
                const string dormant = "https://dormant.invalid/later";
                const string entry = "https://jump.invalid/result";
                const string landing = "https://landing.invalid/document";
                Seed(file, previous, dormant);
                var w = new MainWindow(file);
                await w.TestRestore();
                var core = w.TestCore(0);
                core.AutoComplete = false;
                core.NavigateFromPage(entry, true);
                ulong request = core.Latest;
                Assert(!core.ReplayStart(request, url: landing), "an allowed redirect was blocked");
                Assert(w.TestTitle(0) == "jump.invalid" && w.TestIdentity == "普通网络 · jump.invalid",
                    "the requested redirect was exposed as the loaded host");
                core.CurrentUri = new Uri(landing);
                core.SignalSource();
                Assert(w.TestTitle(0) == "landing.invalid" && w.TestAddressText == landing && w.StopButton.IsVisible,
                    "the confirmed redirect was not shown before load completion");
                core.DocumentTitle = refused ? "Unaccepted document" : "Verified landing";
                core.Complete(request, true, http: refused ? 403 : 200);
                string keep = refused ? previous : landing;
                Assert(w.TestTitle(0) == (refused ? "landing.invalid" : "Verified landing") &&
                       (refused ? w.TestStatus.Contains("403") : w.TestStatus.StartsWith("HTTPS")) &&
                       w.ReloadButton.IsVisible, "redirect title and completion status disagree");
                w.TestClose();
                var history = File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"));
                Assert(Urls(file).SequenceEqual(new[] { keep, dormant }) && history.Length == (refused ? 1 : 2) &&
                       !history.Any(line => line.Contains("jump.invalid") || line.Contains("Unaccepted document")),
                       "intermediate, refused or missing recovery entry");
                var next = new MainWindow(file);
                await next.TestRestore();
                Assert(next.TestCount == 2 && next.TestAddressText == keep &&
                       TestHost.NavigatedUrls.SequenceEqual(new[] { previous, entry, keep }),
                       "restart replayed the redirect, a failed document or an unselected saved tab");
                next.TestClose();
            });
        }
        await Case("completion-preserves-live-identity-without-rewriting-label", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            var core = w.TestCore(0);
            core.AutoComplete = false;
            core.NavigateFromPage("https://fresh.invalid/source", true);
            Assert(w.StopButton.IsVisible && !w.ReloadButton.IsVisible, "active page should show Stop only");
            int touched = w.Identity.Writes;
            w.TestDraft("中文草稿");
            core.Complete(core.Latest);
            Assert(w.ReloadButton.IsVisible && !w.StopButton.IsVisible, "finished document should show Reload only");
            Assert(touched == w.Identity.Writes && w.TestIdentity == "普通网络 · fresh.invalid" &&
                w.TestAddressText == "中文草稿", "same live source republished the identity on completion");
            core.NavigateFromPage("https://fresh.invalid/next", true);
            core.CurrentUri = new Uri("https://other.invalid/final");
            core.Complete(core.Latest);
            Assert(w.TestIdentity == "普通网络 · other.invalid" && w.TestAddressText == "中文草稿",
                "changed completion failed to refresh identity or lost a draft");
            core.NavigateFromPage("https://other.invalid/intermediate", true);
            core.CurrentUri = new Uri("https://blocked.onion/");
            core.Complete(core.Latest);
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://other.invalid/final" }) &&
                !w.TestIdentity.Contains(".onion"), "completion trusted an unvalidated source");
        });
        await Case("retry-last-record-removal-after-transient-write-error", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/remove");
            await w.TestWrites();
            File.Move(file, file + ".blocked");
            Directory.CreateDirectory(file);
            await w.TestCloseTab();
            await w.TestWrites();
            await Wait(() => w.TestStatus.Contains("could not be saved"));
            Directory.Delete(file);
            File.Move(file + ".blocked", file);
            w.TestClose();
            Assert(Urls(file).Length == 0, "last removed record survived exit after a transient error");
        });
        await Case("queued-removal-cannot-recreate-cleared-state", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/first");
            await w.TestOpen("https://qa.invalid/last");
            await w.TestCloseTab();
            await w.TestClear();
            w.TestClose();
            Assert(!File.Exists(file), "queued tab close recreated cleared data on exit");
        });
        await Case("starter-retires-before-controller-creation", async file =>
        {
            var w = new MainWindow(file);
            var exited = Gate();
            TestHost.EnvironmentSteps.Enqueue(() =>
            {
                SynchronizationContext.Current!.Post(_ => { w.TestClose(); exited.SetResult(); }, null);
                return Task.CompletedTask;
            });
            var opening = w.TestOpen(AddressPolicy.Blank);
            await exited.Task;
            await opening;
            Assert(TestHost.ControllerCalls == 0 && TestHost.NavigatedUrls.Count == 0 &&
                w.ViewHost.Children.Count == 0, "queued close did not stop native controller setup");
        });
        await Case("cold-local-tab-accepts-draft-before-engine", async file =>
        {
            var environment = Gate();
            var controller = Gate();
            TestHost.EnvironmentSteps.Enqueue(() => environment.Task);
            TestHost.ControllerSteps.Enqueue(() => controller.Task);
            var w = new MainWindow(file);
            var startup = w.TestRestore();
            await Wait(() => TestHost.EnvironmentCalls == 1);
            Assert(w.TestCount == 1 && w.TestSelected == 0 && w.TestIdentity == "普通网络 · 新标签页" &&
                w.TestEngine == "Bing" && TestHost.ControllerCalls == 0, "cold local tab waited for engine");
            w.TestDraft("我的初稿");
            await w.TestSubmit();
            environment.SetResult();
            await Wait(() => TestHost.ControllerCalls == 1);
            Assert(w.TestAddressText == "我的初稿" && TestHost.NavigatedUrls.Count == 0 && !File.Exists(file),
                "input lost or sent before controller validation");
            w.TestDraft("中文搜索");
            await w.TestSubmit();
            await w.TestSubmit();
            controller.SetResult();
            await startup;
            var expected = "https://www.bing.com/search?q=" + Uri.EscapeDataString("中文搜索");
            Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { expected }), "stale or duplicate pending search");
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { expected }), "approved address did not become recoverable");
            w.TestClose();
        });
        foreach (var action in new[] { "edit", "switch", "stop", "change-engine", "clear", "close-tab", "exit", "onion" })
        {
            await Case("pending-submit-cancel-" + action, async file =>
            {
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                var w = new MainWindow(file);
                var opening = w.TestOpen(AddressPolicy.Blank);
                await Wait(() => TestHost.ControllerCalls == 1);
                w.TestDraft("never send");
                await w.TestSubmit();
                Assert(w.TestStatus.Contains("停止"), "no visible cancellation affordance");
                switch (action)
                {
                    case "edit": w.TestDraft("revised draft"); break;
                    case "switch":
                        await w.TestOpen(AddressPolicy.Blank, true);
                        w.TestDraft("private draft");
                        w.TestShow(0);
                        w.TestShow(1);
                        break;
                    case "stop": w.TestStop(); break;
                    case "change-engine": w.TestChoose("Yandex"); break;
                    case "clear":
                        await w.TestClear();
                        Assert(w.TestStatus.Contains("could not be cleared"), "missing profile clear was reported as complete");
                        break;
                    case "close-tab": await w.TestCloseTab(); break;
                    case "exit": w.TestClose(); break;
                    case "onion": w.TestDraft("hidden.onion"); await w.TestSubmit(); break;
                }
                gate.SetResult();
                await opening;
                Assert(TestHost.NavigatedUrls.Count == 0 && Urls(file).Length == 0, "cancelled submit escaped the local page");
                if (action == "stop") Assert(w.TestStatus == "已停止加载。" && !w.StopButton.IsVisible,
                    "controller readiness erased the cancellation of a queued submit");
                if (action == "exit") return;
                if (action == "edit") Assert(w.TestAddressText == "revised draft", "controller replaced an edit");
                if (action == "switch")
                    Assert(w.TestSelected == 1 && w.TestIdentity.StartsWith("本机无痕（普通网络）") &&
                        w.TestAddressText == "private draft", "late ordinary attachment stole private focus");
                if (action == "onion")
                    Assert(w.TestStatus.Contains("未发送至搜索引擎"), "late controller hid onion warning");
                if (action == "clear")
                {
                    await w.TestClear();
                    Assert(TestHost.ProfileClearCalls == 1, "newly available profile cannot be cleared");
                    w.TestDraft("https://qa.invalid/fresh");
                    await w.TestSubmit();
                    await w.TestWrites();
                    Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/fresh" }), "fresh post-clear submit blocked");
                }
                w.TestClose();
            });
        }
        await Case("failed-blank-controller-retains-input-until-explicit-retry", async file =>
        {
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            var opening = w.TestOpen(AddressPolicy.Blank);
            await Wait(() => TestHost.ControllerCalls == 1);
            w.TestDraft("https://qa.invalid/retry");
            await w.TestSubmit();
            gate.SetException(new InvalidOperationException("fixture controller failure"));
            await opening;
            Assert(w.TestStatus.Contains("press Enter") && w.TestAddressText == "https://qa.invalid/retry" &&
                TestHost.NavigatedUrls.Count == 0 && TestHost.ControllerCalls == 1, "unavailable controller replayed or discarded input");
            await w.TestSubmit();
            Assert(TestHost.ControllerCalls == 2 && TestHost.NavigatedUrls.Single() == "https://qa.invalid/retry", "explicit retry failed");
            w.TestClose();
        });
        foreach (bool refused in new[] { false, true })
        foreach (bool home in new[] { false, true })
        {
            await Case("network-private-entry-" + (home ? "home-" : "address-") + (refused ? "refused" : "verified"), async file =>
            {
                var w = new MainWindow(file);
                await w.TestOpen(AddressPolicy.Blank);
                w.TestChromeWidth(560);
                w.TestDraft("ordinary draft");
                int calls = TestHost.ControllerCalls;
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                var opening = w.TestOpen(AddressPolicy.Blank, true);
                await Wait(() => TestHost.ControllerCalls == calls + 1);
                Assert(w.Address.IsReadOnly && w.HomeInput.IsReadOnly && w.TestStatus.Contains("验证"),
                    "ordinary editors were writable before profile verification");
                // The double deliberately delivers a stale TextChanged even
                // though a real user cannot edit the read-only control.
                if (home) { w.TestHomeDraft("ambiguous input"); await w.TestHomeSubmit(); }
                else { w.TestDraft("ambiguous input"); await w.TestSubmit(); }
                Assert(w.TestCount == 1 && w.TestSelected == 0 && w.TestAddressText == "ordinary draft" &&
                    w.TestHomeText == "ordinary draft" && TestHost.NavigatedUrls.Count == 0,
                    "private startup edited or submitted the ordinary draft");
                TestHost.RefusePrivacy = refused;
                gate.SetResult();
                try { await opening; }
                catch (InvalidOperationException) when (refused) { }
                finally { TestHost.RefusePrivacy = false; }
                Assert(!w.Address.IsReadOnly && !w.HomeInput.IsReadOnly && w.TestPrivateCount == (refused ? 0 : 1) &&
                    w.TestSelected == (refused ? 0 : 1), "entry gate or private selection incorrect after verification");
                if (!refused)
                {
                    Assert(w.TestAddressText == "" && w.TestHomeText == "" && w.TestCore(1).Profile.IsInPrivateModeEnabled,
                        "ambiguous draft replayed into verified tab");
                    w.TestHomeDraft("verified private draft");
                    int addressUndo = w.Address.UndoResets, homeUndo = w.HomeInput.UndoResets;
                    w.TestShow(0);
                    Assert(addressUndo > 0 && homeUndo > 0 && w.Address.UndoResets == addressUndo + 1 &&
                        w.HomeInput.UndoResets == homeUndo + 1 && w.Address.IsUndoEnabled && w.HomeInput.IsUndoEnabled,
                        "shared undo state crossed privacy boundary or remained disabled");
                }
                Assert(w.TestAddressText == "ordinary draft" && w.TestHomeText == "ordinary draft",
                    "private text entered the ordinary tab");
                w.TestDraft("fresh ordinary draft");
                Assert(w.TestHomeText == "fresh ordinary draft", "ordinary entry stayed locked");
                if (!refused)
                {
                    w.TestShow(1);
                    Assert(w.TestAddressText == "verified private draft", "ordinary input displaced the private draft");
                }
                w.TestClose();
                Assert(TestHost.NavigatedUrls.Count == 0 && Urls(file).Length == 0 &&
                    !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl")),
                    "startup input generated a late request or history");
            });
        }
        await Case("network-private-late-return-keeps-explicit-tab-and-focus", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("selected input");
            int calls = TestHost.ControllerCalls;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var opening = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            w.TestShow(0);
            w.TestShow(1);
            w.NetworkModeButton.Focus();
            int focus = w.Address.FocusCalls;
            gate.SetResult();
            await opening;
            Assert(w.TestSelected == 1 && w.TestAddressText == "selected input" && w.TestPrivateCount == 1 &&
                w.NetworkModeButton.IsKeyboardFocused && focus == w.Address.FocusCalls && !w.Address.IsReadOnly,
                "late profile displaced a more recent selection or focus");
            w.TestShow(2);
            Assert(w.TestCore(2).Profile.IsInPrivateModeEnabled && w.TestAddressText == "" &&
                TestHost.NavigatedUrls.Count == 0, "background private tab not available for explicit selection");
            w.TestClose();
        });
        await Case("network-private-older-request-cannot-select-or-release-entry", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            int calls = TestHost.ControllerCalls;
            var first = Gate();
            var last = Gate();
            TestHost.ControllerSteps.Enqueue(() => first.Task);
            TestHost.ControllerSteps.Enqueue(() => last.Task);
            var earlier = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            var latest = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 2);
            first.SetResult();
            await earlier;
            Assert(w.TestSelected == 0 && w.TestPrivateCount == 1 && w.Address.IsReadOnly && w.HomeInput.IsReadOnly,
                "older request stole the current selection or released the gate");
            last.SetResult();
            await latest;
            Assert(w.TestSelected == 2 && w.TestPrivateCount == 2 && !w.Address.IsReadOnly &&
                !w.HomeInput.IsReadOnly && TestHost.NavigatedUrls.Count == 0, "latest verification not respected");
            w.TestClose();
        });
        await Case("network-private-publish-both-editors-before-unlock", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("ordinary only");
            var gate = Gate();
            int calls = TestHost.ControllerCalls, addressUndo = w.Address.UndoResets, homeUndo = w.HomeInput.UndoResets;
            int addressReleases = 0, homeReleases = 0;
            bool isolated = true;
            void CheckOwner()
            {
                // Inspect the actual transition, before Open returns. A
                // check only on the final state misses the old draft.
                isolated &= w.TestSelected == 2 && w.TestMode == "无痕 · 普通网络" &&
                    w.TestPrivateCount == 1 && w.TestCore(2).Profile.IsInPrivateModeEnabled &&
                    w.TestAddressText == "" && w.TestHomeText == "" &&
                    w.Address.UndoResets > addressUndo && w.HomeInput.UndoResets > homeUndo &&
                    w.Address.IsUndoEnabled && w.HomeInput.IsUndoEnabled;
            }
            w.Address.BecameEditable = () => { addressReleases++; CheckOwner(); };
            w.HomeInput.BecameEditable = () => { homeReleases++; CheckOwner(); };
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            Assert(w.Address.IsReadOnly && w.HomeInput.IsReadOnly, "private entry not held");
            gate.SetResult();
            await pending;
            Assert(isolated && addressReleases == 1 && homeReleases == 1 &&
                !w.Address.IsReadOnly && !w.HomeInput.IsReadOnly, "editors released on stale text, mode or undo state");
            w.Address.BecameEditable = w.HomeInput.BecameEditable = null;
            w.TestHomeDraft("private only");
            const ModifierKeys chord = ModifierKeys.Control | ModifierKeys.Shift;
            Assert(w.TestTabKey(Key.M, chord) && w.NetworkModeButton.IsKeyboardFocused &&
                w.TestAddressText == "private only" && w.TestHomeText == w.TestAddressText,
                "private editors diverged at network button");
            await w.TestCloseTab();
            Assert(w.TestSelected == 1 && w.TestPrivateCount == 0 && w.TestMode == "普通网络" &&
                !w.Address.IsReadOnly && !w.HomeInput.IsReadOnly && w.TestAddressText == "ordinary only" &&
                w.TestHomeText == w.TestAddressText && w.TestTabKey(Key.M, chord) &&
                w.NetworkModeButton.IsKeyboardFocused && w.TestEngine == "Bing" && TestHost.NavigatedUrls.Count == 0,
                "closing private did not restore both ordinary editors and mode");
            w.TestClose();
        });
        await Case("network-private-choice-during-another-verification", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("existing private");
            await w.TestOpen(AddressPolicy.Blank);
            w.TestHomeDraft("existing ordinary");
            var gate = Gate();
            int calls = TestHost.ControllerCalls;
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            int published = 0;
            void CheckSelected()
            {
                if (w.TestSelected == 0 && w.TestMode == "无痕 · 普通网络" &&
                    w.TestAddressText == "existing private" && w.TestHomeText == w.TestAddressText)
                    published++;
            }
            w.Address.BecameEditable = w.HomeInput.BecameEditable = CheckSelected;
            w.TestShow(0);
            Assert(published == 2 && !w.Address.IsReadOnly && !w.HomeInput.IsReadOnly,
                "switch to an existing verified profile released stale ordinary text");
            w.Address.BecameEditable = w.HomeInput.BecameEditable = null;
            w.TestShow(1);
            Assert(w.Address.IsReadOnly && w.HomeInput.IsReadOnly && w.TestHomeText == "existing ordinary",
                "pending verification no longer protected the ordinary profile");
            gate.SetResult();
            await pending;
            Assert(w.TestSelected == 1 && w.TestPrivateCount == 2 && w.TestHomeText == "existing ordinary" &&
                w.TestAddressText == w.TestHomeText && !w.Address.IsReadOnly && !w.HomeInput.IsReadOnly &&
                TestHost.NavigatedUrls.Count == 0, "late profile changed the selected editors");
            w.TestClose();
        });
        await Case("network-private-close-clears-both-editors-before-replacement", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestHomeDraft("closed private input");
            Assert(w.TestAddressText == "closed private input" && w.TestHomeText == w.TestAddressText,
                "private draft missing before close");
            int calls = TestHost.ControllerCalls, resets = w.HomeInput.UndoResets;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var closing = w.TestCloseTab();
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            Assert(w.TestCount == 0 && w.TestAddressText == "" && w.TestHomeText == "" &&
                w.HomeInput.UndoResets == resets + 1 && w.HomeInput.IsUndoEnabled,
                "closed private draft remained in a shared editor while waiting");
            TestHost.RefusePrivacy = true;
            gate.SetResult();
            try { await closing; }
            finally { TestHost.RefusePrivacy = false; }
            Assert(w.TestCount == 0 && w.TestHomeText == "" && w.TestAddressText == "" &&
                TestHost.NavigatedUrls.Count == 0, "denied replacement restored the retired draft");
            w.TestClose();
        });
        await Case("inprivate-never-appears-as-speculative-local-tab", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("ordinary input");
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var opening = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == 2);
            Assert(w.TestCount == 1 && w.TestPrivateCount == 0 && w.TestAddressText == "ordinary input",
                "unconfirmed private controller published");
            gate.SetResult();
            await opening;
            Assert(w.TestPrivateCount == 1 && w.TestAddressText == "" && w.TestCore(1).Profile.IsInPrivateModeEnabled,
                "verified private controller unavailable");
            w.TestClose();
        });
        await Case("standard-window-is-an-unnavigated-same-profile-engine-target", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/search");
            var parent = w.TestCore(0);
            var request = parent.Popup("https://qa.invalid/redirect");
            Assert(request.Handled && request.Deferred == 1 && request.Completed == 0, "popup not deferred on the event thread");
            await Wait(() => request.Completed == 1);
            Assert(w.TestCount == 2 && w.TestSelected == 1 && w.TestPrivateCount == 0, "target tab unavailable");
            var child = w.TestCore(1);
            Assert(ReferenceEquals(child, request.NewWindow) && child.Latest == 0 &&
                ReferenceEquals(parent.Environment, child.Environment) && !child.Profile.IsInPrivateModeEnabled &&
                parent.Profile.ProfileName == child.Profile.ProfileName, "provided a pre-navigated or unrelated WebView");
            Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { "https://qa.invalid/search" }), "host replayed redirect URL");
            // Model WebView2 delivering the real request after Complete. The
            // target already has the same navigation policy as any other tab.
            child.NavigateFromPage("https://blocked.onion/", true);
            Assert(child.CurrentUri == null && TestHost.NavigatedUrls.Count == 1, "target policy installed too late");
            child.NavigateFromPage("https://qa.invalid/landing", true);
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/search", "https://qa.invalid/landing" }),
                   "redirect target or opener did not survive");
        });
        foreach (var cause in new[] { "close", "clear", "stop", "exit", "failed-renderer", "navigate", "private-close", "private-failure" })
        {
            await Case("deferred-popup-cancel-" + cause, async file =>
            {
                var w = new MainWindow(file);
                bool privacy = cause.StartsWith("private-");
                await w.TestOpen("https://qa.invalid/opener", privacy);
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                var parent = w.TestCore(0);
                var request = parent.Popup("https://qa.invalid/stale");
                await Wait(() => TestHost.ControllerCalls == 2);
                Assert(request.Handled && request.Deferred == 1 && request.Completed == 0, "no managed deferral");
                switch (cause)
                {
                    case "close": case "private-close": await w.TestCloseTab(); break;
                    case "clear": await w.TestClear(); break;
                    case "stop": w.TestStop(); break;
                    case "exit": w.TestClose(); break;
                    case "failed-renderer": case "private-failure": parent.FailRenderer(); break;
                    case "navigate": parent.Navigate("https://qa.invalid/new"); break;
                }
                Assert(request.Completed == 1 && request.NewWindow == null, "deferral kept opener blocked");
                gate.SetResult();
                await Wait(() => TestHost.RetiredControllers == 1);
                await Task.Yield();
                Assert(request.Completed == 1 && request.NewWindow == null && w.TestCount == 1 &&
                    !TestHost.NavigatedUrls.Contains("https://qa.invalid/stale"), "late task delivered or reopened stale target");
                if (cause != "exit") w.TestClose();
                if (cause == "clear" || privacy) Assert(Urls(file).Length == 0, "retired navigation entered recovery");
            });
        }
        foreach (var cause in new[] { "profile", "source", "private-source", "private-denied", "engine" })
        {
            await Case("deferred-popup-identity-" + cause, async file =>
            {
                var w = new MainWindow(file);
                bool privacy = cause.StartsWith("private-");
                await w.TestOpen("https://qa.invalid/search", privacy);
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                var parent = w.TestCore(0);
                var request = parent.Popup("https://qa.invalid/denied");
                await Wait(() => TestHost.ControllerCalls == 2);
                if (cause == "profile") TestHost.OrdinaryProfile = "Unexpected";
                if (cause == "source" || cause == "private-source") parent.Profile.IsInPrivateModeEnabled = !privacy;
                if (cause == "private-denied") TestHost.RefusePrivacy = true;
                if (cause == "engine") gate.SetException(new InvalidOperationException("controller unavailable"));
                else gate.SetResult();
                await Wait(() => request.Completed == 1);
                Assert(request.Handled && request.NewWindow == null && w.TestCount == 1 &&
                    !TestHost.NavigatedUrls.Contains("https://qa.invalid/denied"), "untrusted popup reached a target");
                w.TestClose();
            });
        }
        // The real target must still be delivered once, but must not take
        // over the selected tab after the user has moved to browser controls.
        foreach (bool privacy in new[] { false, true })
        foreach (string choice in new[] { "mode", "address", "custom" })
            await Case($"deferred-popup-owner-{privacy}-{choice}", async file =>
            {
                var w = new MainWindow(file);
                try
                {
                    const string opener = "https://qa.invalid/input";
                    const string target = "https://qa.invalid/link";
                    await w.TestOpen(opener, privacy);
                    var gate = Gate();
                    TestHost.ControllerSteps.Enqueue(() => gate.Task);
                    var request = w.TestCore(0).Popup(target);
                    await Wait(() => TestHost.ControllerCalls == 2);
                    Assert(request.Handled && request.Deferred == 1 && request.Completed == 0,
                        "popup was not waiting on the owned controller");
                    if (choice == "mode") Assert(w.NetworkModeButton.Focus(), "mode unavailable");
                    if (choice == "address") Assert(w.TestTabKey(Key.L, ModifierKeys.Control), "address unavailable");
                    if (choice == "custom")
                    {
                        w.TestPickEngine("Custom");
                        w.TemplateInput.Text = "https://qa.invalid/{query}";
                    }
                    var chosen = Keyboard.FocusedElement;
                    gate.SetResult();
                    await Wait(() => request.Completed == 1);
                    Assert(w.TestSelected == 0 && w.TestCount == 2 && ReferenceEquals(chosen, Keyboard.FocusedElement) &&
                        w.TestAddressText == opener && (choice != "custom" || w.TemplateInput.Text == "https://qa.invalid/{query}"),
                        "late popup took the active browser control or cleared the template");
                    var child = w.TestCore(1);
                    Assert(child.Profile.IsInPrivateModeEnabled == privacy &&
                        (privacy ? request.NewWindow == null : ReferenceEquals(child, request.NewWindow)) &&
                        TestHost.NavigatedUrls.SequenceEqual(privacy ? new[] { opener, target } : new[] { opener }),
                        "popup lost its verified profile or replayed a URL");
                    if (!privacy) child.NavigateFromPage(target, true);
                    Assert(w.TestSelected == 0 && w.TestAddressText == opener, "background result replaced the opener");
                    await w.TestSelect(1);
                    Assert(w.TestAddressText == target && TestHost.NavigatedUrls.SequenceEqual(new[] { opener, target }),
                        "explicit selection did not reveal the existing target");
                }
                finally { w.TestClose(); }
            });
        await Case("popup-never-claims-input-from-another-tab", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/opener");
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var request = w.TestCore(0).Popup(AddressPolicy.Blank);
            await Wait(() => TestHost.ControllerCalls == 2);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("private input");
            gate.SetResult();
            await Wait(() => request.Completed == 1);
            Assert(w.TestSelected == 1 && w.TestIdentity.StartsWith("本机无痕（普通网络）") && w.TestAddressText == "private input" &&
                ReferenceEquals(request.NewWindow, w.TestCore(2)) && !w.TestCore(2).Profile.IsInPrivateModeEnabled,
                "late popup crossed the active context");
            w.TestClose();
            Assert(!File.ReadAllText(file).Contains("private input"), "draft leaked to disk");
        });
        await Case("slow-storage-retains-order-without-blocking-navigation", async file =>
        {
            var w = new MainWindow(file);
            var gate = Gate();
            w.TestHoldWriter(gate.Task);
            await w.TestOpen("https://qa.invalid/a");
            await w.TestAddress(0, "https://qa.invalid/b");
            w.TestDraft("unsent words");
            Assert(!w.TestWrites().IsCompleted && w.TestAddressText == "unsent words" &&
                w.TestCore(0).Source == "https://qa.invalid/b" && !File.Exists(file), "UI waited for the old write");
            await w.TestOpen("https://qa.invalid/private", true);
            gate.SetResult();
            w.TestClose();
            var history = File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"))
                .Select(x => JsonDocument.Parse(x).RootElement.GetProperty("Url").GetString());
            Assert(history.SequenceEqual(new[] { "https://qa.invalid/a", "https://qa.invalid/b" }) &&
                Urls(file).SequenceEqual(new[] { "https://qa.invalid/b" }), "lost ordering or recorded a private visit");
        });
        await Case("history-failure-does-not-poison-the-recovery-writer", async file =>
        {
            Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"));
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/one");
            await Wait(() => w.TestStatus.Contains("could not be recorded"));
            await w.TestAddress(0, "https://qa.invalid/two");
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/two" }), "history error prevented recovery save");
            await w.TestClear();
            w.TestClose();
            Assert(!File.Exists(file), "queued save undid clear");
        });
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
            await w.TestWrites();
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
            await w.TestWrites();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/new" }), "old callback contaminated fresh navigation");
        });
        await Case("many-saved-tabs-only-load-the-selected-page", async file =>
        {
            var saved = Enumerable.Range(1, 32).Select(x => "https://qa.invalid/item" + x).ToArray();
            Seed(file, saved);
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestCount == saved.Length && w.TestSelected == 0 && w.TestViewCount == 1 &&
                TestHost.ControllerCalls == 1 && TestHost.NavigatedUrls.SequenceEqual(saved.Take(1)),
                "launch allocated or loaded an unselected saved tab");
            Assert(w.TestTitle(20) == MainWindow.TestDeferredTitle(saved[20]),
                "UIA deferred option does not match the real saved-tab title");
            await w.TestRestore();
            Assert(w.TestCount == saved.Length && TestHost.NavigatedUrls.Count == 1, "a repeated Loaded event reopened saved tabs");
            await w.TestSelect(20);
            await w.TestSelect(0);
            await w.TestSelect(20);
            Assert(w.TestAddressText == saved[20] && w.TestViewCount == 2 && TestHost.ControllerCalls == 2 &&
                TestHost.EnvironmentCalls == 1 && TestHost.NavigatedUrls.SequenceEqual(new[] { saved[0], saved[20] }),
                "switch caused a reload or a new environment");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(saved), "unselected records lost or reordered");
            var history = File.ReadAllLines(Path.Combine(Path.GetDirectoryName(file)!, "history.jsonl"));
            Assert(history.Length == 2, "unopened saved pages created history");
        });
        foreach (var action in new[] { "submit", "draft", "stop", "clear", "switch", "reject-onion", "close" })
        {
            await Case("restore-before-initial-environment-" + action, async file =>
            {
                var saved = new[] { "https://qa.invalid/one", "https://qa.invalid/two", "https://qa.invalid/three" };
                Seed(file, saved);
                var gate = Gate();
                TestHost.EnvironmentSteps.Enqueue(() => gate.Task);
                var w = new MainWindow(file);
                var restoring = w.TestRestore();
                await Wait(() => TestHost.EnvironmentCalls == 1);
                Assert(w.TestAddressText == saved[0] && w.TestIdentity == "普通网络 · 已保存的地址" &&
                    TestHost.NavigatedUrls.Count == 0 && TestHost.ControllerCalls == 0,
                    "saved address was shown as a live page or waited for the runtime");
                Task? switched = null;
                switch (action)
                {
                    case "submit": w.TestDraft("https://qa.invalid/new"); await w.TestSubmit(); break;
                    case "draft": w.TestDraft("未发送的草稿"); break;
                    case "stop": w.TestStop(); break;
                    case "clear": await w.TestClear(); break;
                    case "switch": switched = w.TestSelect(2); break;
                    case "reject-onion": w.TestDraft("hidden.onion"); await w.TestSubmit(); break;
                    case "close": w.TestClose(); break;
                }
                gate.SetResult();
                await restoring;
                if (switched != null) await switched;
                Assert(TestHost.EnvironmentCalls == 1, "duplicated cold startup");
                if (action == "submit")
                {
                    Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { "https://qa.invalid/new" }), "restored over an explicit submit");
                    saved[0] = "https://qa.invalid/new";
                }
                else if (action == "switch")
                {
                    Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { saved[2] }), "background tab raced selected tab");
                    await w.TestSelect(0);
                    Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { saved[2], saved[0] }), "selecting the original tab did not resume");
                }
                else Assert(TestHost.NavigatedUrls.Count == 0, "stale startup address escaped");
                if (action == "draft") Assert(w.TestAddressText == "未发送的草稿", "overwrote draft");
                if (action == "reject-onion") Assert(w.TestStatus.Contains("未发送至搜索引擎"), "lost policy warning");
                if (action == "clear")
                {
                    Assert(w.TestCount == 1 && w.TestTitle(0) == "新标签页" && w.TestAddressText == "",
                        "cleared addresses or unused tabs remained visible");
                    saved = [];
                }
                if (action != "close") w.TestClose();
                Assert(Urls(file).SequenceEqual(saved), "startup cancellation corrupted recovery");
            });
        }
        await Case("deferred-ordinary-clear-from-inprivate-is-honest", async file =>
        {
            Seed(file, "https://qa.invalid/one", "https://qa.invalid/two");
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("private draft");
            await w.TestRestore();
            Assert(w.TestSelected == 0 && w.TestCount == 3 && w.TestViewCount == 1 && TestHost.NavigatedUrls.Count == 0,
                "background restore loaded an ordinary site under InPrivate");
            await w.TestClear();
            Assert(w.TestStatus.Contains("some website data could not") && w.TestCount == 1 &&
                w.TestAddressText == "private draft" && w.TestIdentity.StartsWith("本机无痕（普通网络）"),
                "clear claimed a missing ordinary profile or changed private input");
            w.TestClose();
            Assert(!File.Exists(file) && TestHost.NavigatedUrls.Count == 0, "clear restored retired ordinary data");
        });
        await Case("inactive-selection-closed-before-allocation", async file =>
        {
            Seed(file, "https://qa.invalid/one", "https://qa.invalid/two");
            var w = new MainWindow(file);
            await w.TestRestore();
            var opening = w.TestSelect(1);
            await w.TestCloseTab();
            await opening;
            Assert(TestHost.ControllerCalls == 1 && TestHost.NavigatedUrls.Count == 1 && w.TestViewCount == 1,
                "closed saved tab allocated or navigated late");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/one" }), "closed saved tab returned");
        });
        await Case("early-draft-wins-over-reading-saved-state", async file =>
        {
            Seed(file, "https://qa.invalid/one", "https://qa.invalid/two");
            var w = new MainWindow(file);
            w.TestDraft("a draft before the session read");
            await w.TestRestore();
            Assert(w.TestAddressText == "a draft before the session read" && TestHost.NavigatedUrls.Count == 0,
                "session read erased input or sent a saved request");
            w.TestClose();
            Assert(!File.ReadAllText(file).Contains("a draft"), "early draft persisted");
        });
        await Case("restore-pending-order-close", async file =>
        {
            var expected = new[] { "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C" };
            Seed(file, expected);
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => Task.CompletedTask);
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(TestHost.ControllerCalls == 1, "unselected controller started eagerly");
            var restoring = w.TestSelect(1);
            await Wait(() => TestHost.ControllerCalls == 2);
            w.TestSave();
            Assert(Urls(file).SequenceEqual(expected), "partial restore overwrote or reordered original snapshot");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "close lost pending restoration records");
            gate.SetResult();
            await restoring;
            Assert(w.TestCount == expected.Length && w.TestViewCount == 0 && TestHost.NavigatedUrls.SequenceEqual(expected.Take(1)),
                "late selection created a view or navigation after window close");
            Assert(Urls(file).SequenceEqual(expected), "late restore overwrote the closing snapshot");
        });
        await Case("restore-failed-item-cold-reopen", async file =>
        {
            var expected = new[] { "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C" };
            Seed(file, expected);
            TestHost.ControllerSteps.Enqueue(() => Task.CompletedTask);
            TestHost.ControllerSteps.Enqueue(() => Task.FromException(new TaskCanceledException("fixture init cancelled")));
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestSelect(1);
            Assert(w.TestStatus.Contains("press Enter") && TestHost.NavigatedUrls.SequenceEqual(expected.Take(1)),
                "deferred controller failure retried without an explicit request");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "failed restore lost or reordered an unopened record");
            var next = new MainWindow(file);
            await next.TestRestore();
            await next.TestSelect(1);
            Assert(next.TestCore(1).Source == expected[1], "manual selection after failed restore did not recover");
            next.TestClose();
            Assert(Urls(file).SequenceEqual(expected), "cold retry did not retain original order");
        });
        await Case("restore-clear-wins-new-activity", async file =>
        {
            Seed(file, "https://qa.invalid/A", "https://qa.invalid/B", "https://qa.invalid/C");
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => Task.CompletedTask);
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(TestHost.ControllerCalls == 1, "unselected controller started eagerly");
            var restoring = w.TestSelect(1);
            await Wait(() => TestHost.ControllerCalls == 2);
            await w.TestClear();
            await w.TestOpen("https://qa.invalid/fresh");
            w.TestSave();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/fresh" }), "cleared pending restore blocked or contaminated new recovery");
            gate.SetResult();
            await restoring;
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/fresh" }), "late restore reversed explicit clear");
        });
        await Case("cancel-clear-and-cancel-close", file => CancelClearAndClose(file, holdWriter: false));
        await Case("cancel-clear-and-cancel-close-pending-write", file => CancelClearAndClose(file, holdWriter: true));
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
        await Case("save-as-retains-transfer-and-selected-utf8-location", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            var original = Path.ChangeExtension(file, "csv");
            var destination = Path.Combine(Path.GetDirectoryName(file)!, "查询 + #1.CSV");
            Assert(DownloadTarget.Fresh(original, destination), "new local target was refused");
            int before = TestHost.NavigatedUrls.Count;
            try
            {
                DownloadReviewWindow.OnShow = _ => destination;
                var args = w.TestCore(0).BeginDownload(original);
                await Wait(() => args.Completed);
                Assert(!args.Cancel && args.ResultFilePath == destination, "new path was not given to the original operation");
                Assert(!File.Exists(destination) && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl")), "host wrote the file or marked completion early");
                Assert(TestHost.NavigatedUrls.Count == before, "resubmitted on Save As");
            }
            finally { DownloadReviewWindow.OnShow = null; w.TestClose(); }
        });
        await Case("save-as-no-collision-type-change-or-stale-acceptance", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/A");
            var original = Path.ChangeExtension(file, "csv");
            var occupied = Path.ChangeExtension(file, "old.csv");
            File.WriteAllText(occupied, "preserve exactly");
            try
            {
                foreach (var unsafePath in new[] { occupied, "relative.csv", Path.ChangeExtension(file, "exe"),
                    Path.ChangeExtension(file, "bad.\u202ecsv.csv"), Path.Combine(Path.GetDirectoryName(file)!, "missing", "new.csv") })
                {
                    DownloadReviewWindow.OnShow = _ => unsafePath;
                    var args = w.TestCore(0).BeginDownload(original);
                    await Wait(() => args.Completed);
                    Assert(args.Cancel && args.ResultFilePath == original, "unexpected destination was accepted");
                }
                Assert(File.ReadAllText(occupied) == "preserve exactly", "existing file changed");
                DownloadReviewWindow.OnShow = _ => { w.TestClose(); return Path.ChangeExtension(file, "new.csv"); };
                var stale = w.TestCore(0).BeginDownload(original);
                await Wait(() => stale.Completed);
                Assert(stale.Cancel && stale.ResultFilePath == original, "late save survived window closing");
            }
            finally { DownloadReviewWindow.OnShow = null; }
        });
        await Case("toolbar-reflows-without-replacing-editor-or-navigating", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("尚未提交 · QA");
            var editor = w.Address;
            editor.Focus();
            int navigations = TestHost.NavigatedUrls.Count;
            foreach (int width in new[] { 1240, 979, 900, 899, 720, 719, 515, 720, 980 })
            {
                w.TestChromeWidth(width);
                bool narrow = width < 720;
                Assert(w.AddressSurface.Row == (narrow ? 1 : 0) && w.AddressSurface.Column == (narrow ? 0 : 1) &&
                    w.AddressSurface.ColumnSpan == (narrow ? 3 : 1) && w.AddressSurface.Margin.Top == (narrow ? 5 : 0),
                    "address row, span or spacing lost at a toolbar breakpoint");
                Assert(w.AddressSurface.TabIndex == (narrow ? 2 : 1) && w.PageActions.TabIndex == (narrow ? 1 : 2) &&
                    (w.OnceCaption.Visibility == System.Windows.Visibility.Visible) == (narrow || width >= 900) &&
                    (w.DownloadsCaption.Visibility == System.Windows.Visibility.Visible) == (narrow || width >= 980),
                    "tab order or captions do not follow the current layout");
                Assert(ReferenceEquals(editor, w.Address) && ReferenceEquals(Keyboard.FocusedElement, editor) &&
                    w.TestAddressText == "尚未提交 · QA" && w.TestCount == 1 && TestHost.NavigatedUrls.Count == navigations,
                    "resizing replaced the editor, lost an unsent draft, moved focus or submitted a request");
            }
            w.TestClose();
        });
        await Case("address-focus-preserves-unsent-draft", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            w.TestDraft("local draft");
            int requests = TestHost.NavigatedUrls.Count;
            Assert(!w.TestTabKey(Key.F6, ModifierKeys.Control) &&
                w.TestTabKey(Key.F6, ModifierKeys.None) && ReferenceEquals(Keyboard.FocusedElement, w.Address) &&
                w.TestAddressText == "local draft" && TestHost.NavigatedUrls.Count == requests,
                "F6 changed the draft, submitted it or failed to return to the address field");
            w.TestClose();
        });
        await Case("unfinished-count-follows-only-current-ordinary-tab", async file =>
        {
            var w = new MainWindow(file);
            void Count(string text)
            {
                Assert(w.TransferCount.Text == text && w.TransferCount.Visibility ==
                    (text == "" ? System.Windows.Visibility.Collapsed : System.Windows.Visibility.Visible),
                    "unexpected unfinished transfer indicator");
            }
            await w.TestOpen("https://qa.invalid/a");
            var first = await Begin(w.TestCore(0), "one.bin");
            var second = await Begin(w.TestCore(0), "two.bin");
            Count("2");
            first.SetState(CoreWebView2DownloadState.Interrupted, true);
            Count("2");
            await w.TestOpen("https://qa.invalid/b");
            Count("");
            var other = await Begin(w.TestCore(1), "three.bin");
            Count("1");
            other.SetState(CoreWebView2DownloadState.Interrupted);
            Count("");
            await w.TestOpen("https://qa.invalid/private", true);
            var hidden = await Begin(w.TestCore(2), "private.bin");
            second.SetState(CoreWebView2DownloadState.Completed);
            Count("");
            w.TestShow(0);
            Count("1");
            hidden.SetState(CoreWebView2DownloadState.Completed);
            Count("1");
            await w.TestClear();
            Count("");
            first.SetState(CoreWebView2DownloadState.Completed);
            Count("");
            w.TestClose();
        });
        await Case("record-only-finished-download-once", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            var log = Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl");
            var d = await Begin(w.TestCore(0), "proposed.bin");
            Assert(!File.Exists(log), "prompt acceptance was recorded as a completed download");
            d.SetState(CoreWebView2DownloadState.Interrupted, true);
            Assert(!File.Exists(log), "interrupted transfer was recorded");
            d.SetState(CoreWebView2DownloadState.InProgress);
            d.ResultFilePath = "final.bin";
            d.SetState(CoreWebView2DownloadState.Completed);
            d.SetState(CoreWebView2DownloadState.Completed);
            Assert(w.TransferCount.Text == "" && w.TransferCount.Visibility == System.Windows.Visibility.Collapsed,
                "finished transfer counted twice or left active");
            Assert(File.ReadAllLines(log).Single().Contains("final.bin"), "missing or duplicated final filename");
            w.TestClose();
        });
        await Case("no-private-cancelled-or-retired-download-records", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/start");
            await w.TestOpen("https://qa.invalid/private", true);
            var log = Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl");
            (await Begin(w.TestCore(1), "private.bin")).SetState(CoreWebView2DownloadState.Completed);
            var ordinary = w.TestCore(0);
            var cancelled = await Begin(ordinary, "cancelled.bin");
            cancelled.SetState(CoreWebView2DownloadState.Interrupted);
            cancelled.SetState(CoreWebView2DownloadState.Completed);
            var cleared = await Begin(ordinary, "cleared.bin");
            await w.TestClear();
            cleared.SetState(CoreWebView2DownloadState.Completed);
            var late = await Begin(ordinary, "late.bin");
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
        await Case("local-first-start-and-shared-standard-environment", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            Assert(w.TestCount == 1 && w.TestAddressText == "" && w.TestIdentity == "普通网络 · 新标签页", "first start is not local");
            await w.TestOpen(AddressPolicy.Blank);
            Assert(TestHost.EnvironmentCalls == 1 && TestHost.ControllerCalls == 2, "ordinary tabs did not share one environment");
            Assert(ReferenceEquals(w.TestCore(0).Environment, w.TestCore(1).Environment), "ordinary environments diverged");
            Assert(TestHost.NavigatedUrls.Count == 0 && !File.Exists(file), "new tabs made a request or saved a fake URL");
            Assert(w.TestSelected == 1 && w.TestEngine == "Bing", "fresh tab or engine selection incorrect");
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(!ReferenceEquals(w.TestCore(0).Environment, w.TestCore(2).Environment), "private environment inherited ordinary data");
            Assert(w.TestCore(2).Profile.IsInPrivateModeEnabled, "private controller was not configured");
            var profile = w.TestCore(2).Profile;
            await w.TestCloseTab();
            Assert(profile.Deleted && w.TestPrivateCount == 0 && w.TestSelected == 1, "wrong tab closed or private profile not retired");
            w.TestClose();
            Assert(!File.Exists(file), "closing empty tabs wrote a fake recovery entry");
        });
        await Case("local-docs-cancel-does-not-escape-to-public-default", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestChoose("Yandex");
                w.TestDraft("时区");
                w.TestOnceOpen();
                w.OnceOptions.Children.Single(b => Equals(b.Tag, "YNX Search")).Press();
                Assert(w.TestOnceEngine == "YNX Search" && w.TestEngine == "Yandex" &&
                    w.TestAddressText == "时区" && TestHost.NavigatedUrls.Count == 0,
                    "one-shot local engine must arm without an HTTPS template");
                int visits = 0;
                LocalDocsWindow.Visit = dialog =>
                {
                    visits++;
                    Assert(dialog.Query == "时区" && !dialog.Privacy, "wrong local query or scope");
                    return false;
                };
                await w.TestSubmit();
                Assert(visits == 1 && w.TestOnceEngine == null && w.TestEngine == "Yandex" &&
                    !w.TestAddressText.Contains("时区") && !w.TestHomeText.Contains("时区"), "local draft survived cancel");
                await w.TestSubmit();
                Assert(TestHost.NavigatedUrls.Count == 0 && visits == 1, "local search or cancel issued a public query");
                w.TestDraft("https://example.org/");
                await w.TestSubmit();
                Assert(TestHost.NavigatedUrls.Single() == "https://example.org/", "cancel lost manual navigation");
            }
            finally { LocalDocsWindow.Visit = null; w.TestClose(); }
        });
        await Case("once-search-inactive-window-keeps-focus-and-local-query-boundary", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                var other = new FakeText();
                w.IsActive = false;
                other.Focus();
                w.TestOnceOpen();
                Assert(ReferenceEquals(Keyboard.FocusedElement, other), "inactive chooser stole focus");
                w.OnceOptions.Children.Single(b => Equals(b.Tag, "Custom")).Press();
                w.TestOnceTemplate("未完成的模板");
                w.TestOnceOpen();
                Assert(w.OnceTemplate.Text == "未完成的模板" && ReferenceEquals(Keyboard.FocusedElement, other),
                    "inactive custom editor lost the draft or requested focus");
                w.TestOnceCancel();
                w.TestOnceOpen();
                w.OnceOptions.Children.Single(b => Equals(b.Tag, "YNX Search")).Press();
                w.TestDraft("时区");
                Assert(ReferenceEquals(Keyboard.FocusedElement, other) && w.TestOnceEngine == "YNX Search" &&
                    w.TestEngine == "Bing" && w.TestHomeText == "时区", "inactive one-shot choice changed focus or default");
                int visits = 0;
                LocalDocsWindow.Visit = dialog =>
                {
                    Assert(dialog.Query == "时区" && !dialog.Privacy, "wrong inactive query");
                    visits++;
                    return false;
                };
                await w.TestSubmit();
                Assert(visits == 1 && w.TestOnceEngine == null && w.TestEngine == "Bing" &&
                    !w.TestAddressText.Contains("时区") && !w.TestHomeText.Contains("时区") &&
                    TestHost.NavigatedUrls.Count == 0 && ReferenceEquals(Keyboard.FocusedElement, other),
                    "inactive cancel retained the local query, navigated or forced focus");
                w.IsActive = true;
                w.TestOnceOpen();
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.OnceOptions.Children.Single(b => Equals(b.Tag, "Bing"))),
                    "active chooser no longer focuses the default");
                w.TestOnceCancel();
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address), "active cancel did not return to address");
            }
            finally { LocalDocsWindow.Visit = null; w.TestClose(); }
        });
        await Case("local-docs-persistent-choice-uses-only-verified-url", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.TestChoose("YNX Search");
                Assert(SearchChoice.Read(Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json"))?.Engine ==
                    "YNX Search", "local default was not saved");
                int visits = 0;
                string result = "https://example.org/not-in-the-local-index";
                LocalDocsWindow.Visit = dialog =>
                {
                    Assert(dialog.Query == "zoneinfo" && !dialog.Privacy, "input classification failed");
                    visits++;
                    dialog.SelectedUrl = result;
                    return true;
                };
                await w.TestAddress(0, "http://invalid.onion/");
                await w.TestAddress(0, "zoneinfo");
                Assert(visits == 1 && TestHost.NavigatedUrls.Count == 0, "onion or unreviewed URL escaped");
                result = "https://docs.python.org/3/library/zoneinfo.html";
                await w.TestAddress(0, "zoneinfo");
                Assert(visits == 2 && TestHost.NavigatedUrls.Single() == result, "wrong link or a public query was emitted");
                await w.TestAddress(0, "https://example.org/");
                Assert(visits == 2 && TestHost.NavigatedUrls.Last() == "https://example.org/", "typed URL became a query");
            }
            finally { LocalDocsWindow.Visit = null; w.TestClose(); }
        });
        await Case("local-docs-modal-cannot-move-private-click-to-standard-tab", async file =>
        {
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                await w.TestOpen(AddressPolicy.Blank, true);
                w.TestChoose("YNX Search");
                bool shown = false;
                LocalDocsWindow.Visit = dialog =>
                {
                    shown = dialog.Privacy && dialog.Query == "sqlite3";
                    dialog.SelectedUrl = "https://docs.python.org/3/library/sqlite3.html";
                    w.TestShow(0);
                    return true;
                };
                await w.TestAddress(1, "sqlite3");
                Assert(shown && TestHost.NavigatedUrls.Count == 0 && w.TestPrivateCount == 1 &&
                       w.TestEngine == "Bing", "modal confirmation leaked across tabs");
            }
            finally { LocalDocsWindow.Visit = null; w.TestClose(); }
        });
        await Case("once-search-keyboard-draft-unicode-and-default", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestChoose("Yandex");
            string path = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            var saved = File.ReadAllBytes(path);
            const string text = "中文 C++ & 100%";
            w.TestOnceHomeFocus();
            w.TestHomeDraft(text);
            Assert(!w.TestTabKey(Key.K, ModifierKeys.Control | ModifierKeys.Shift) &&
                w.TestTabKey(Key.K, ModifierKeys.Control), "wrong Ctrl+K handling");
            Assert(w.OnceOptions.Children.Select(b => (string)b.Tag!).SequenceEqual(SearchChoice.Engines) &&
                Keyboard.FocusedElement == w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")),
                "not the current engine list or initial focus");
            await w.TestSubmit();
            Assert(TestHost.NavigatedUrls.Count == 0, "chooser submitted a draft");
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            Assert(Keyboard.FocusedElement == w.HomeInput && w.TestEngine == "Yandex" &&
                w.TestOnceEngine == "Google" && w.TestHomeText == text && w.TestAddressText == text &&
                w.OnceHint.Text.Contains("Google") && TestHost.NavigatedUrls.Count == 0,
                "choosing once changed input, focus, default or navigation");
            await w.TestHomeEnter();
            var encoded = Uri.EscapeDataString(text);
            Assert(TestHost.NavigatedUrls.Single() == "https://www.google.com/search?q=" + encoded &&
                w.TestOnceEngine == null, "one-shot target was missing or reused");
            await w.TestAddress(0, text);
            Assert(TestHost.NavigatedUrls.Count == 2 &&
                TestHost.NavigatedUrls.Last() == "https://yandex.com/search/?text=" + encoded &&
                File.ReadAllBytes(path).SequenceEqual(saved), "default did not survive one-shot search");
            w.TestClose();
        });
        await Case("once-search-temporary-template-and-direct-url", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("自定义");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Custom")).Press();
            w.TestOnceTemplate("https://bad.onion/?q={query}");
            Assert(w.TestTabKey(Key.K, ModifierKeys.Control) && w.OnceTemplate.Text == "https://bad.onion/?q={query}" &&
                Keyboard.FocusedElement == w.OnceTemplate, "reopening discarded the template");
            await w.TestSubmit();
            Assert(w.TestOnceEngine == null && TestHost.NavigatedUrls.Count == 0, "invalid template was used");
            w.TestOnceTemplate("https://once.invalid/?term={query}");
            Assert(w.OnceTemplate.Text == "" && w.TestOnceEngine == "Custom", "temporary template not isolated");
            await w.TestSubmit();
            Assert(TestHost.NavigatedUrls.Single() == "https://once.invalid/?term=" + Uri.EscapeDataString("自定义"),
                "wrong temporary template");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            await w.TestAddress(0, "secret%2eonion");
            Assert(TestHost.NavigatedUrls.Count == 1 && w.TestOnceEngine == "Google", "onion leaked or consumed selection");
            await w.TestAddress(0, "www.iana.org/domains/reserved");
            Assert(TestHost.NavigatedUrls.Last() == "https://www.iana.org/domains/reserved" &&
                w.TestOnceEngine == null && w.TestEngine == "Bing", "URL became a search or carried a stale override");
            w.TestClose();
            Assert(!File.Exists(file) && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json")),
                "private temporary search was persisted");
        });
        await Case("once-search-tab-owner-escape-and-retired-command", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("未提交");
            w.TestOnceOpen();
            var old = w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex"));
            old.Press();
            await w.TestOpen(AddressPolicy.Blank, true);
            Assert(w.TestOnceEngine == null && w.TestAddressText == "", "ordinary temporary selection crossed mode");
            w.TestDraft("私密草稿");
            w.TestOnceOpen();
            old.Press();
            Assert(w.TestOnceEngine == null, "late button entered another tab");
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            w.TestShow(0);
            Assert(w.TestOnceEngine == "Yandex" && w.TestAddressText == "未提交", "ordinary draft lost");
            Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) && w.TestOnceEngine == null &&
                w.TestAddressText == "未提交" && !w.TestTabKey(Key.Escape, ModifierKeys.None),
                "Escape changed the draft or was trapped twice");
            w.TestShow(1);
            Assert(w.TestOnceEngine == "Google" && w.TestAddressText == "私密草稿", "private selection was mixed");
            w.TestOnceCancel();
            Assert(w.TestOnceEngine == null && TestHost.NavigatedUrls.Count == 0, "cancel submitted a search");
            w.TestClose();
        });
        foreach (var action in new[] { "ready", "cancel", "stop", "switch", "edit", "choose-default" })
        {
            await Case("once-search-controller-start-" + action, async file =>
            {
                var gate = Gate();
                TestHost.ControllerSteps.Enqueue(() => gate.Task);
                var w = new MainWindow(file);
                var opening = w.TestOpen(AddressPolicy.Blank);
                await Wait(() => TestHost.ControllerCalls == 1);
                w.TestDraft("one attempt");
                w.TestOnceOpen();
                w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
                await w.TestSubmit();
                Assert(TestHost.NavigatedUrls.Count == 0, "unverified controller received a query");
                switch (action)
                {
                    case "cancel": w.TestOnceCancel(); break;
                    case "stop": w.TestStop(); break;
                    case "switch": await w.TestOpen(AddressPolicy.Blank, true); w.TestShow(0); break;
                    case "edit": w.TestDraft("revised"); break;
                    case "choose-default": w.TestChoose("Yandex"); break;
                }
                gate.SetResult();
                await opening;
                Assert(action == "ready" ? TestHost.NavigatedUrls.SequenceEqual(new[]
                    { "https://www.google.com/search?q=one%20attempt" }) : TestHost.NavigatedUrls.Count == 0,
                    "lost or replayed single-use request");
                if (action != "edit") Assert(w.TestOnceEngine == null, "retained a consumed or cancelled engine");
                w.TestClose();
            });
        }
        await Case("once-search-cold-key-before-session-merge", async file =>
        {
            Seed(file, "https://qa.invalid/not-requested");
            var saved = File.ReadAllText(file);
            var recovery = Gate();
            var w = new MainWindow(file);
            w.TestDelayRecovery(recovery.Task);
            var reading = w.TestRestore();
            Assert(w.TestTabKey(Key.K, ModifierKeys.Control) && w.TestCount == 1, "cold Ctrl+K had no local tab");
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")).Press();
            w.TestDraft("未发送");
            recovery.SetResult();
            await reading;
            await w.TestSelect(0);
            Assert(w.TestCount == 2 && w.TestOnceEngine == "Yandex" && w.TestAddressText == "未发送" &&
                TestHost.NavigatedUrls.Count == 0 && File.ReadAllText(file) == saved,
                "session recovery replayed a request, rewrote saved data or replaced an active draft");
            w.TestClose();
        });
        await Case("once-search-failed-controller-requires-explicit-retry", async file =>
        {
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            var opening = w.TestOpen(AddressPolicy.Blank);
            await Wait(() => TestHost.ControllerCalls == 1);
            w.TestDraft("failed launch");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            await w.TestSubmit();
            gate.SetException(new InvalidOperationException("fixture controller failure"));
            await opening;
            Assert(w.TestOnceEngine == "Google" && w.TestAddressText == "failed launch" &&
                TestHost.ControllerCalls == 1 && TestHost.NavigatedUrls.Count == 0, "replayed or silently changed provider");
            await w.TestSubmit();
            Assert(TestHost.NavigatedUrls.Single() == "https://www.google.com/search?q=failed%20launch" &&
                w.TestOnceEngine == null && w.TestEngine == "Bing", "explicit retry changed the intended engine");
            w.TestClose();
        });
        await Case("once-search-unknown-default-and-user-leaving-page", async file =>
        {
            var path = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            File.WriteAllText(path, "unknown");
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Yandex")).Press();
            await w.TestAddress(0, "explicit choice");
            await w.TestAddress(0, "no fallback");
            Assert(TestHost.NavigatedUrls.Single() == "https://yandex.com/search/?text=explicit%20choice" &&
                w.TestEngine == null && File.ReadAllText(path) == "unknown", "provider silently became the default");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            w.TestCore(0).NavigateFromPage("https://qa.invalid/click", true);
            Assert(w.TestOnceEngine == null && TestHost.NavigatedUrls.Count == 2, "page link kept an armed search");
            w.TestClose();
        });
        await Case("engine-list-shortcut-restores-only-its-live-editor", async file =>
        {
            const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
            var w = new MainWindow(file);
            try
            {
                await w.TestOpen(AddressPolicy.Blank);
                w.Address.Focus();
                w.TestDraft("中文草稿");
                Assert(w.TestTabKey(Key.E, combo) && w.Engine.IsDropDownOpen && w.Engine.IsKeyboardFocusWithin,
                    "engine shortcut did not focus the existing dropdown");
                foreach (int width in new[] { 1280, 720, 719, 515, 720 })
                {
                    w.TestChromeWidth(width);
                    Assert(w.Engine.IsKeyboardFocusWithin && w.Engine.IsDropDownOpen &&
                        w.OnceHint.MaxWidth == (width < 720 ? 130 : 300) &&
                        (w.TemplateCaption.Visibility == System.Windows.Visibility.Collapsed) == (width < 720),
                        "toolbar reflow interrupted the dropdown or squeezed its editor");
                }
                w.TestEngineClosed();
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.TestEngine == "Bing" &&
                    w.TestAddressText == "中文草稿" && !File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json")),
                    "dismissing the list changed the setting or took the draft");
                w.TestOnceHomeFocus();
                Assert(w.TestTabKey(Key.E, combo), "home engine shortcut unavailable");
                w.TestPickEngine("YNX Search");
                w.TestEngineClosed();
                Assert(ReferenceEquals(Keyboard.FocusedElement, w.HomeInput) && w.TestHomeText == "中文草稿" &&
                    w.TestEngine == "YNX Search" && TestHost.NavigatedUrls.Count == 0, "home choice submitted or lost the draft");
                w.TestTabKey(Key.E, combo);
                w.NetworkModeButton.Focus();
                w.TestEngineClosed();
                Assert(w.NetworkModeButton.IsKeyboardFocused, "closing the list took focus from a later command");
                w.IsActive = false;
                Assert(!w.TestTabKey(Key.E, combo) && !w.Engine.IsDropDownOpen &&
                    w.NetworkModeButton.IsKeyboardFocused, "inactive shortcut opened a dropdown");
            }
            finally { w.TestClose(); }
        });
        await Case("engine-list-private-start-and-private-choice-preserve-standard-file", async file =>
        {
            const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestChoose("Yandex");
            string path = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            var prior = File.ReadAllBytes(path);
            int calls = TestHost.ControllerCalls;
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var pending = w.TestOpen(AddressPolicy.Blank, true);
            await Wait(() => TestHost.ControllerCalls == calls + 1);
            w.TestTabKey(Key.E, combo);
            w.TestPickEngine("Google");
            bool protectedDuringOpen = !w.Engine.IsDropDownOpen && Equals(w.Engine.SelectedItem, "Yandex") &&
                w.TestEngine == "Yandex" && prior.SequenceEqual(File.ReadAllBytes(path));
            gate.SetResult();
            await pending;
            Assert(protectedDuringOpen && w.TestPrivateCount == 1, "late engine choice persisted to the wrong profile");
            w.TestDraft("无痕草稿");
            Assert(w.TestTabKey(Key.E, combo) && w.Engine.IsDropDownOpen, "private list unavailable");
            w.TestPickEngine("YNX Search");
            w.TestEngineClosed();
            Assert(w.TestEngine == "YNX Search" && w.TestAddressText == "无痕草稿" &&
                TestHost.NavigatedUrls.Count == 0 && prior.SequenceEqual(File.ReadAllBytes(path)), "private selection escaped");
            await w.TestCloseTab();
            Assert(w.TestEngine == "Yandex" && w.TestPrivateCount == 0 &&
                prior.SequenceEqual(File.ReadAllBytes(path)), "private closure changed the ordinary setting");
            w.TestClose();
        });
        await Case("engine-list-respects-once-choice-and-custom-template", async file =>
        {
            const ModifierKeys combo = ModifierKeys.Control | ModifierKeys.Shift;
            var w = new MainWindow(file);
            await w.TestOpen(AddressPolicy.Blank);
            w.TestDraft("保持输入");
            w.TestOnceOpen();
            w.OnceOptions.Children.Single(b => Equals(b.Tag, "Google")).Press();
            Assert(w.TestTabKey(Key.E, combo) && w.TestOnceEngine == "Google" && !w.Engine.IsDropDownOpen,
                "default selector replaced a pending one-shot choice");
            w.TestOnceCancel();
            w.TestTabKey(Key.E, combo);
            w.TestPickEngine("Custom");
            w.TestEngineClosed();
            w.TemplateInput.Text = "未完成的搜索模板";
            Assert(ReferenceEquals(Keyboard.FocusedElement, w.TemplateInput) && w.TestTabKey(Key.E, combo) &&
                !w.Engine.IsDropDownOpen && w.TemplateInput.Text == "未完成的搜索模板", "custom draft was overwritten");
            Assert(w.TestTabKey(Key.Escape, ModifierKeys.None) && w.TemplateInput.Text == "" &&
                ReferenceEquals(Keyboard.FocusedElement, w.Address) && w.TestAddressText == "保持输入" &&
                w.TestEngine == "Bing" && TestHost.NavigatedUrls.Count == 0, "cancel changed provider or navigated");
            w.TestClose();
        });
        await Case("engine-selection-unicode-and-atomic-preferences", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            const string input = "中文测试";
            await w.TestAddress(0, input);
            Assert(TestHost.NavigatedUrls.Single() == "https://www.bing.com/search?q=%E4%B8%AD%E6%96%87%E6%B5%8B%E8%AF%95", "single Chinese word was not a search");
            const string query = "北京 天气 & C++ # 100% 😊";
            const string encoded = "%E5%8C%97%E4%BA%AC%20%E5%A4%A9%E6%B0%94%20%26%20C%2B%2B%20%23%20100%25%20%F0%9F%98%8A";
            var providers = new Dictionary<string, string> {
                ["Bing"] = "https://www.bing.com/search?q=",
                ["Google"] = "https://www.google.com/search?q=",
                ["Yandex"] = "https://yandex.com/search/?text=",
                ["DuckDuckGo"] = "https://duckduckgo.com/?q=",
                ["Custom"] = "https://qa.invalid/find?from=test&text="
            };
            foreach (var (engine, prefix) in providers)
            {
                int count = TestHost.NavigatedUrls.Count;
                w.TestChoose(engine, engine == "Custom" ? prefix + "{query}" : "");
                Assert(count == TestHost.NavigatedUrls.Count, "changing provider triggered a request");
                await w.TestAddress(0, query);
                Assert(TestHost.NavigatedUrls.Last() == prefix + encoded, "query was sent to the wrong engine or encoded twice");
            }
            var saved = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            var setting = File.ReadAllBytes(saved);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestChoose("Google");
            await w.TestAddress(1, "private search");
            Assert(File.ReadAllBytes(saved).SequenceEqual(setting), "private selection changed the ordinary preference");
            w.TestClose();
            var next = new MainWindow(file);
            await next.TestRestore();
            Assert(next.TestEngine == "Custom" && next.TestCount == 1 && next.TestPrivateCount == 0, "search preference or private boundary lost on restart");
            await next.TestAddress(0, input);
            Assert(TestHost.NavigatedUrls.Last().StartsWith(providers["Custom"]), "cold restart discarded custom endpoint");
            next.TestClose();
        });
        await Case("unknown-search-choice-no-silent-fallback", async file =>
        {
            var path = Path.Combine(Path.GetDirectoryName(file)!, "search-engine.json");
            var raw = "{\"Engine\":\"unknown-provider\",\"Template\":\"\"}";
            File.WriteAllText(path, raw);
            var w = new MainWindow(file);
            await w.TestRestore();
            await w.TestAddress(0, "中文");
            Assert(TestHost.NavigatedUrls.Count == 0 && File.ReadAllText(path) == raw, "unknown choice was silently replaced");
            await w.TestAddress(0, "https://qa.invalid/safe");
            Assert(TestHost.NavigatedUrls.Single() == "https://qa.invalid/safe", "direct navigation blocked by unrelated setting");
            w.TestClose();
        });
        await Case("route-and-template-validation", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            foreach (var denied in new[] { "hidden.onion", "https://x.OnIoN.:8443/a", "site:xyz.onion a", "xyz。onion",
                "abc％２ｅonion", "x%252Eonion", "xyz.o\u200Bnion", "xyz．ＯＮＩＯＮ", "x.onion/path 查找",
                "file:///C:/secret.txt", "javascript:alert(1)", "https://user:secret@qa.invalid/private",
                "data:text/html,example", "  ", "mailto:recipient@example.org" })
                await w.TestAddress(0, denied);
            Assert(TestHost.NavigatedUrls.Count == 0, "restricted or malformed input leaked into web navigation");
            foreach (var template in new[] { "http://qa.invalid/?q={query}", "https://{query}.invalid/", "https://qa.invalid/",
                "https://qa.invalid/#{query}", "https://secret@qa.invalid/?q={query}", "https://qa.onion/?q={query}",
                "https://qa.invalid/?q={query}&other={query}", "https://qa.invalid/?q={query}#frag" })
                Assert(!SearchChoice.ValidTemplate(template), "unsafe or ambiguous custom template was accepted");
            await w.TestAddress(0, "www.iana.org/domains/reserved");
            await w.TestAddress(0, "127.0.0.1:8123/start");
            await w.TestAddress(0, "http://[::1]:8123/loopback");
            Assert(TestHost.NavigatedUrls.SequenceEqual(new[] { "https://www.iana.org/domains/reserved",
                "https://127.0.0.1:8123/start", "http://[::1]:8123/loopback" }), "ordinary addresses did not remain direct");
            var core = w.TestCore(0);
            core.NavigateFromPage("https://hidden.onion/", true);
            core.Popup("https://hidden.onion/");
            await Task.Yield();
            Assert(core.ReplayStart(core.Latest, true, "https://hidden.onion/") && w.TestCount == 1 && TestHost.NavigatedUrls.Count == 3, "blocked popup or redirect was accepted");
            w.TestClose();
        });
        await Case("blocked-record-no-request-preserve-others", async file =>
        {
            Seed(file, "https://qa.invalid/kept", "https://old.onion/", "file:///C:/never-open");
            var w = new MainWindow(file);
            await w.TestRestore();
            w.TestClose();
            Assert(TestHost.NavigatedUrls.SequenceEqual(new[]{ "https://qa.invalid/kept" }), "untrusted recovery URL opened");
            Assert(Urls(file).SequenceEqual(new[]{ "https://qa.invalid/kept", "https://old.onion/", "file:///C:/never-open" }), "unopened records were overwritten");
        });
        await Case("live-source-tab-identity-draft-and-close", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/a");
            await w.TestOpen("https://qa.invalid/b");
            var current = w.TestCore(1);
            current.AutoComplete = false;
            current.NavigateFromPage("https://next.invalid/landing", true);
            Assert(w.TestAddressText == "https://next.invalid/landing" && w.TestIdentity.EndsWith("next.invalid"), "address was stale before completion");
            w.TestDraft("我的草稿");
            current.NavigateFromPage("https://arrived.invalid/final", true);
            current.Complete(current.Latest);
            w.TestCore(0).Navigate("https://background.invalid/change");
            Assert(w.TestSelected == 1 && w.TestAddressText == "我的草稿" && w.TestIdentity.EndsWith("arrived.invalid"), "background tab stole focus or replaced a draft");
            w.TestShow(0);
            w.TestShow(1);
            Assert(w.TestAddressText == "我的草稿", "per-tab draft lost on switch");
            await w.TestCloseTab();
            Assert(w.TestSelected == 0 && w.TestAddressText == "https://background.invalid/change", "closed tab still controls address");
            await w.TestCloseTab();
            await w.TestWrites();
            Assert(w.TestCount == 1 && w.TestAddressText == "" && Urls(file).Length == 0, "last closed URL returned in recovery");
            int seen = TestHost.NavigatedUrls.Count;
            w.TestClose();
            await new MainWindow(file).TestRestore();
            Assert(seen == TestHost.NavigatedUrls.Count, "closed tabs were replayed on restart");
        });
        await Case("refused-private-controller-fails-closed", async file =>
        {
            var w = new MainWindow(file);
            await w.TestRestore();
            TestHost.RefusePrivacy = true;
            try { await w.TestOpen("https://qa.invalid/private", true); }
            catch (InvalidOperationException) { }
            Assert(w.TestCount == 1 && TestHost.NavigatedUrls.Count == 0 && !File.Exists(file), "private controller silently fell back");
            w.TestClose();
        });
        await Case("background-private-popup-and-deferred-permission", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/secret", true);
            await w.TestOpen("https://qa.invalid/public");
            var background = w.TestCore(0);
            background.Popup("https://qa.invalid/child");
            await Wait(() => w.TestCount == 3);
            Assert(w.TestPrivateCount == 2 && w.TestCore(2).Profile.IsInPrivateModeEnabled, "popup learned privacy from the active tab");
            Assert(w.TestSelected == 1 && w.TestIdentity.StartsWith("普通网络"), "background private popup stole address focus");
            w.TestShow(2);
            var permission = w.TestCore(2).AskPermission();
            Assert(!permission.Completed, "permission review re-entered the callback");
            await Wait(() => permission.Completed);
            Assert(!permission.SavesInProfile && permission.State == CoreWebView2PermissionState.Allow, "private permission decision persisted or was not reviewed");
            w.TestClose();
            Assert(Urls(file).SequenceEqual(new[] { "https://qa.invalid/public" }), "private popup entered recovery");
        });
        await Case("deferral-cancellation-and-late-completion", async file =>
        {
            var w = new MainWindow(file);
            await w.TestOpen("https://qa.invalid/download");
            var core = w.TestCore(0);
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.No;
            var declined = core.BeginDownload("declined.csv");
            await Wait(() => declined.Completed);
            Assert(declined.Cancel, "declined download continued");
            declined.DownloadOperation.SetState(CoreWebView2DownloadState.Completed);
            System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.Yes;
            var stale = core.BeginDownload("stale.csv");
            await w.TestClear();
            await Wait(() => stale.Completed);
            Assert(stale.Cancel, "late confirmation survived clearing");
            stale.DownloadOperation.SetState(CoreWebView2DownloadState.Completed);
            Assert(!File.Exists(Path.Combine(Path.GetDirectoryName(file)!, "downloads.jsonl")), "declined transfer was recorded");
            w.TestClose();
        });
        await Case("pending-restore-cannot-replace-private-draft", async file =>
        {
            Seed(file, "https://qa.invalid/a", "https://qa.invalid/b");
            var gate = Gate();
            TestHost.ControllerSteps.Enqueue(() => Task.CompletedTask);
            TestHost.ControllerSteps.Enqueue(() => gate.Task);
            var w = new MainWindow(file);
            await w.TestRestore();
            var pending = w.TestSelect(1);
            await Wait(() => TestHost.ControllerCalls == 2);
            await w.TestOpen(AddressPolicy.Blank, true);
            w.TestDraft("secret draft");
            gate.SetResult();
            await pending;
            Assert(w.TestCount == 3 && w.TestSelected == 2 && w.TestIdentity.StartsWith("本机无痕（普通网络）") &&
                   w.TestAddressText == "secret draft" && TestHost.NavigatedUrls.SequenceEqual(new[] { "https://qa.invalid/a" }),
                   "late restoration moved input or sent a background request");
            w.TestClose();
            Assert(!File.ReadAllText(file).Contains("secret draft"), "private draft leaked to recovery");
        });
        await Case("cleared-page-popup-and-ordinary-environment-retry", async file =>
        {
            var w = new MainWindow(file);
            TestHost.EnvironmentSteps.Enqueue(() => Task.FromException(new InvalidOperationException("fixture environment failure")));
            try { await w.TestOpen("https://qa.invalid/failed"); }
            catch (InvalidOperationException) { }
            await w.TestOpen("https://qa.invalid/safe");
            Assert(TestHost.EnvironmentCalls == 2 && w.TestCount == 1, "failed environment poisoned manual retry");
            await w.TestClear();
            w.TestCore(0).Popup("https://qa.invalid/passive", false);
            await Task.Yield();
            Assert(w.TestCount == 1 && !File.Exists(file), "a cleared page silently repopulated recovery through a popup");
            w.TestClose();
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
