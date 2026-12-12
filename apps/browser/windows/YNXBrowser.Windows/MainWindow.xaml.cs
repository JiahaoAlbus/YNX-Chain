using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;

namespace YNXBrowser.Windows;
public partial class MainWindow:Window {
 record TabState(Guid Id,string Url,string Title,bool Private);
    sealed class RuntimeTab(TabState state, WebView2 view)
    {
        public TabState State = state;
        public readonly WebView2 View = view;
        public TabState? Recovery;
        public bool CanRecordNavigation = true, ExplicitNavigationRequested, NavigationCanRecord;
        public ulong? NavigationId;
        public long NavigationGeneration;
        public readonly Dictionary<ulong, long> PendingNavigationGenerations = [];
    }
 readonly List<RuntimeTab> all=[];
    // Unopened records remain until a matching successful navigation replaces them.
    readonly Dictionary<Guid, TabState> pendingRestore = [];
    readonly List<Guid> recoveryOrder = [];
 readonly string state=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"YNXBrowser","state.json");
 const string SearchUrl="https://search-staging.43.153.202.237.sslip.io";
    bool refreshing, restoring, recoverySnapshotReady, clearing, closedWindow, preserveUnreadRecovery;
    long lifecycleGeneration;
    readonly HashSet<Action> downloadObservers = [];
    public MainWindow()
    {
        InitializeComponent();
        Loaded += async (_, _) =>
        {
            await Restore();
            if (!closedWindow) HandleStartupWalletCallback();
        };
    }
    async Task Open(string url, bool privacy, TabState? restored = null)
    {
        if (closedWindow || clearing)
            return;
        var generation = lifecycleGeneration;
        var id = restored?.Id ?? Guid.NewGuid();
        var folder = privacy ? Path.Combine(Path.GetTempPath(), "ynx-private", id.ToString()) : null;
        var env = await CoreWebView2Environment.CreateAsync(userDataFolder: folder, options: privacy ? new CoreWebView2EnvironmentOptions("--inprivate") : null);
        if (closedWindow || clearing || generation != lifecycleGeneration)
            return;
        var view = new WebView2();
        await view.EnsureCoreWebView2Async(env);
        view.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
        if (closedWindow || clearing || generation != lifecycleGeneration)
        {
            view.Dispose();
            return;
        }
        var runtime = new RuntimeTab(restored ?? new(id, url, privacy ? "Private tab" : "New tab", privacy), view);
        if (restored is null && !privacy)
        {
            runtime.Recovery = runtime.State;
            recoveryOrder.Add(id);
        }
        all.Add(runtime);
        view.CoreWebView2.NavigationStarting += (_, e) =>
        {
            if (closedWindow || clearing)
            {
                e.Cancel = true;
                return;
            }
            if (runtime.PendingNavigationGenerations.TryGetValue(e.NavigationId, out var startedGeneration) && startedGeneration != lifecycleGeneration)
            {
                e.Cancel = true;
                return;
            }
            runtime.PendingNavigationGenerations[e.NavigationId] = lifecycleGeneration;
            if (e.IsRedirected && runtime.NavigationId == e.NavigationId)
                return;
            runtime.NavigationId = e.NavigationId;
            runtime.NavigationGeneration = lifecycleGeneration;
            runtime.NavigationCanRecord = runtime.CanRecordNavigation || runtime.ExplicitNavigationRequested || e.IsUserInitiated;
            runtime.ExplicitNavigationRequested = false;
        };
        view.CoreWebView2.NavigationCompleted += (_, e) =>
        {
            runtime.PendingNavigationGenerations.Remove(e.NavigationId);
            if (closedWindow || runtime.NavigationId != e.NavigationId)
                return;
            runtime.State = runtime.State with
            {
                Url = view.Source?.ToString() ?? runtime.State.Url,
                Title = view.CoreWebView2.DocumentTitle
            };
            Security.Text = view.Source?.Scheme == "https" ? "HTTPS transport · certificate validation handled by Chromium/WebView2; validity does not prove site honesty" : "Not HTTPS · connection is not encrypted";
            if (e.IsSuccess && !clearing && runtime.NavigationGeneration == lifecycleGeneration && runtime.NavigationCanRecord)
            {
                if (!runtime.State.Private)
                    AppendRecord("history.jsonl", runtime.State);
                if (!runtime.State.Private)
                {
                    runtime.Recovery = runtime.State;
                    pendingRestore.Remove(runtime.State.Id);
                    if (!recoveryOrder.Contains(runtime.State.Id))
                        recoveryOrder.Add(runtime.State.Id);
                }
                runtime.CanRecordNavigation = true;
            }
            Refresh();
            Save();
        };
        view.CoreWebView2.ProcessFailed += (_, _) => { Security.Text = "Renderer crashed · reload available; normal tabs recover on restart"; view.Reload(); };
        view.CoreWebView2.PermissionRequested += (_, e) => e.State = MessageBox.Show($"Allow {e.PermissionKind} for exact origin {e.Uri}?", "Site permission", MessageBoxButton.YesNo) == MessageBoxResult.Yes ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        view.CoreWebView2.DownloadStarting += (_, e) =>
        {
            var started = lifecycleGeneration;
            if (closedWindow || clearing ||
                MessageBox.Show($"Download {e.ResultFilePath}?\nPrivate downloads create normal files outside private mode.", "Download review", MessageBoxButton.YesNo) != MessageBoxResult.Yes ||
                closedWindow || clearing || started != lifecycleGeneration)
            {
                e.Cancel = true;
                return;
            }
            if (!runtime.State.Private)
                WatchOrdinaryDownload(e.DownloadOperation, runtime.State, started);
        };
        view.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; _ = Open(e.Uri, runtime.State.Private); };
        view.CoreWebView2.Navigate(url);
        Show(id);
        Save();
    }
 void Show(Guid id){Content.Children.Clear();var item=all.First(x=>x.State.Id==id);Content.Children.Add(item.View);Tabs.SelectedIndex=all.IndexOf(item);Address.Text=item.State.Url;Refresh();}
 void Refresh(){refreshing=true;Tabs.ItemsSource=all.Select(x=>$"{(x.State.Private?"Private · ":"")}{x.State.Title}").ToList();refreshing=false;}
    static List<TabState> ReadRecoveryRecords(string data)
    {
        using var document = JsonDocument.Parse(data);
        if (document.RootElement.ValueKind != JsonValueKind.Array)
            throw new JsonException("Unknown recovery format");
        var expected = new HashSet<string>(StringComparer.Ordinal) { "Id", "Url", "Title", "Private" };
        foreach (var entry in document.RootElement.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object)
                throw new JsonException("Unknown recovery record");
            var fields = entry.EnumerateObject().ToArray();
            if (fields.Length != expected.Count || !expected.SetEquals(fields.Select(x => x.Name)))
                throw new JsonException("Unknown recovery fields");
            var privacy = entry.GetProperty("Private").ValueKind;
            if (privacy != JsonValueKind.True && privacy != JsonValueKind.False)
                throw new JsonException("Unknown recovery privacy");
        }
        return JsonSerializer.Deserialize<List<TabState>>(data, new JsonSerializerOptions { UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow }) ?? throw new JsonException("Unknown recovery format");
    }
    async Task Restore()
    {
        if (restoring || clearing || closedWindow)
            return;
        var generation = lifecycleGeneration;
        restoring = true;
        recoverySnapshotReady = false;
        try
        {
            List<TabState> values;
            try
            {
                values = ReadRecoveryRecords(await File.ReadAllTextAsync(state));
            }
            catch (FileNotFoundException) { values = []; }
            catch (DirectoryNotFoundException) { values = []; }
            if (closedWindow || clearing || generation != lifecycleGeneration)
                return;
            if (values.Any(x => x is null || x.Id == Guid.Empty || string.IsNullOrWhiteSpace(x.Url) || x.Title is null) || values.Select(x => x.Id).Distinct().Count() != values.Count)
                throw new JsonException("Unknown recovery records");
            foreach (var value in values.Where(x => !x.Private))
                pendingRestore[value.Id] = value;
            recoveryOrder.InsertRange(0, values.Where(x => !x.Private && !recoveryOrder.Contains(x.Id)).Select(x => x.Id));
            recoverySnapshotReady = true;
            foreach (var value in values.Where(x => !x.Private))
            {
                if (closedWindow || clearing || generation != lifecycleGeneration)
                    return;
                try
                {
                    await Open(value.Url, false, value);
                }
                catch (Exception) { if (!closedWindow) Security.Text = "Some saved tabs could not open. Their recovery records were kept."; }
            }
        }
        catch (Exception)
        {
            if (!closedWindow && generation == lifecycleGeneration)
            {
                preserveUnreadRecovery = true;
                Security.Text = "Saved tabs could not be read. The original recovery file was kept.";
            }
        }
        finally { if (generation == lifecycleGeneration) restoring = false; }
        if (closedWindow || clearing || generation != lifecycleGeneration)
            return;
        if (all.Count == 0)
        {
            try
            {
                await Open(SearchUrl, false);
            }
            catch { Security.Text = "The browser engine could not start. Saved recovery records were kept."; }
        }
        Save();
    }
    void Save()
    {
        if ((restoring && !recoverySnapshotReady) || clearing || preserveUnreadRecovery)
            return;
        var records = new Dictionary<Guid, TabState>(pendingRestore);
        foreach (var item in all.Where(x => !x.State.Private))
            if (item.Recovery is { } value)
                records[value.Id] = value;
        if (records.Count == 0)
            return;
        var ordered = recoveryOrder.Where(records.ContainsKey).Select(id => records[id]).ToList();
        ordered.AddRange(records.Where(x => !recoveryOrder.Contains(x.Key)).Select(x => x.Value));
        string? temporary = null;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(state)!);
            temporary = state + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(ordered));
            File.Move(temporary, state, true);
        }
        catch { }
        finally { if (temporary is not null) { try { File.Delete(temporary); } catch { } } }
    }
 RuntimeTab Current=>all[Math.Max(0,Tabs.SelectedIndex)];
    void ExplicitNavigation(RuntimeTab runtime, Action action)
    {
        if (closedWindow || clearing)
            return;
        runtime.ExplicitNavigationRequested = true;
        try
        {
            action();
        }
        catch { runtime.ExplicitNavigationRequested = false; Security.Text = "The address could not be opened."; }
    }
    void Back(object s, RoutedEventArgs e)
    {
        if (all.Count == 0)
            return;
        var tab = Current;
        if (tab.View.CanGoBack)
            ExplicitNavigation(tab, tab.View.GoBack);
    }
    void Forward(object s, RoutedEventArgs e)
    {
        if (all.Count == 0)
            return;
        var tab = Current;
        if (tab.View.CanGoForward)
            ExplicitNavigation(tab, tab.View.GoForward);
    }
    void Reload(object s, RoutedEventArgs e)
    {
        if (all.Count == 0)
            return;
        var tab = Current;
        ExplicitNavigation(tab, tab.View.Reload);
    }
    async void NewTab(object s, RoutedEventArgs e) => await Open(SearchUrl, false);
    async void NewPrivate(object s, RoutedEventArgs e)
    {
        MessageBox.Show("Private mode does not save YNX history, recovery, bookmarks or permission decisions. Websites, networks, Windows and downloaded files may retain activity.", "Private boundary");
        await Open(SearchUrl, true);
    }
    void WatchOrdinaryDownload(CoreWebView2DownloadOperation operation, TabState origin, long generation)
    {
        void Detach()
        {
            if (!downloadObservers.Remove(Detach)) return;
            try { operation.StateChanged -= Changed; }
            catch (InvalidOperationException) { } // WebView2 already closed
            catch (System.Runtime.InteropServices.COMException) { }
        }
        void Changed(object? sender, object args)
        {
            if (!downloadObservers.Contains(Detach)) return;
            if (closedWindow || clearing || generation != lifecycleGeneration) { Detach(); return; }
            try
            {
                var status = operation.State;
                if (status == CoreWebView2DownloadState.InProgress ||
                    (status == CoreWebView2DownloadState.Interrupted && operation.CanResume)) return;
                Detach();
                if (status != CoreWebView2DownloadState.Completed) return;
                var name = Path.GetFileName(operation.ResultFilePath);
                var url = operation.Uri;
                if (!string.IsNullOrEmpty(name) && !closedWindow && !clearing && generation == lifecycleGeneration)
                    AppendRecord("downloads.jsonl", origin with { Title = name, Url = url });
            }
            catch (InvalidOperationException) { Detach(); }
            catch (System.Runtime.InteropServices.COMException) { Detach(); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                Security.Text = "Download completed, but its history could not be saved.";
            }
        }
        downloadObservers.Add(Detach);
        try { operation.StateChanged += Changed; }
        catch (InvalidOperationException) { Detach(); return; }
        catch (System.Runtime.InteropServices.COMException) { Detach(); return; }
        Changed(operation, EventArgs.Empty);
    }
    void DetachDownloadObservers()
    {
        foreach (var detach in downloadObservers.ToArray()) detach();
    }
 void AppendRecord(string file,TabState value){Directory.CreateDirectory(Path.GetDirectoryName(state)!);File.AppendAllText(Path.Combine(Path.GetDirectoryName(state)!,file),JsonSerializer.Serialize(value)+Environment.NewLine);}
    void Bookmark(object s, RoutedEventArgs e)
    {
        if (all.Count == 0)
            return;
        if (Current.State.Private)
        {
            Security.Text = "Private pages are not bookmarked without leaving private mode.";
            return;
        }
        AppendRecord("bookmarks.jsonl", Current.State);
    }
 void ShowHistory(object s,RoutedEventArgs e)=>ShowRecords("history.jsonl","History","Private pages never appear here.");
 void ShowDownloads(object s,RoutedEventArgs e)=>ShowRecords("downloads.jsonl","Downloads","Downloaded files remain outside browser data clearing.");
 void ShowRecords(string file,string title,string boundary){var path=Path.Combine(Path.GetDirectoryName(state)!,file);var lines=File.Exists(path)?File.ReadLines(path).Reverse().Take(30):[];MessageBox.Show(boundary+"\n\n"+string.Join("\n",lines),title);}
 void WalletBoundary(object s,RoutedEventArgs e){if(MessageBox.Show("Review requester, callback, ordered scopes, device, network and expiry in YNX Wallet. Browser will construct a device-bound request and never signs, pays or creates a Product Session.","Wallet signing boundary",MessageBoxButton.OKCancel)!=MessageBoxResult.OK)return;try{var uri=WalletRequestBuilder.CreateAuthorizationUri();Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});Security.Text="Device-bound Wallet request opened. Awaiting exact callback; Browser still has no Product Session.";}catch(Exception error){Security.Text="Wallet unavailable: "+error.Message;}}
 void HandleStartupWalletCallback(){var raw=Environment.GetCommandLineArgs().Skip(1).FirstOrDefault(value=>value.StartsWith("ynxbrowser://",StringComparison.OrdinalIgnoreCase));if(raw is null)return;try{Security.Text=WalletRequestBuilder.ValidateCallback(new Uri(raw));}catch(Exception error){Security.Text="Wallet callback rejected: "+error.Message;}}
    void PageAi(object s, RoutedEventArgs e)
    {
        if (all.Count == 0)
            return;
        if (Current.State.Private)
        {
            Security.Text = "AI is unavailable in Private.";
            return;
        }
        MessageBox.Show($"Action: summarize current page\nProvider: unavailable\nModel: default\nContext: {Current.State.Url}\nExcluded: history, other tabs, Wallet identity and private data\nCost: provider-dependent\n\nNo content is sent until provider configuration, permission and central session verification are available.", "Page AI preview");
    }
 void TabChanged(object s,System.Windows.Controls.SelectionChangedEventArgs e){if(!refreshing&&Tabs.SelectedIndex>=0)Show(all[Tabs.SelectedIndex].State.Id);}
    async void AddressKey(object s, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            var value = Address.Text.Trim();
            var target = value.Contains(' ') ? $"{SearchUrl}/?q={Uri.EscapeDataString(value)}" : value.Contains("://") ? value : $"https://{value}";
            if (all.Count == 0)
            {
                try
                {
                    await Open(target, false);
                }
                catch { Security.Text = "The address could not be opened."; }
                return;
            }
            var tab = Current;
            ExplicitNavigation(tab, () => tab.View.CoreWebView2.Navigate(target));
        }
    }
    async void ClearData(object s, RoutedEventArgs e)
    {
        await ClearDataAsync();
    }
    async Task ClearDataAsync()
    {
        if (closedWindow || clearing)
            return;
        if (MessageBox.Show("Clear cookies, cache, normal recovery and site permissions? Downloaded files remain.", "Clear local data", MessageBoxButton.YesNo) != MessageBoxResult.Yes)
            return;
        clearing = true;
        lifecycleGeneration++;
        DetachDownloadObservers();
        restoring = false;
        recoverySnapshotReady = false;
        pendingRestore.Clear();
        recoveryOrder.Clear();
        foreach (var item in all)
        {
            item.Recovery = null;
            item.CanRecordNavigation = false;
            item.ExplicitNavigationRequested = false;
            item.NavigationCanRecord = false;
            item.NavigationId = null;
            try
            {
                item.View.CoreWebView2.Stop();
            }
            catch { }
        }
        preserveUnreadRecovery = true;
        try
        {
            try
            {
                File.Delete(state);
                preserveUnreadRecovery = false;
            }
            catch { Security.Text = "Recovery could not be cleared. The original file was kept."; return; }
            var profiles = all.Select(x => x.View.CoreWebView2.Profile).Distinct().ToArray();
            var incomplete = false;
            foreach (var profile in profiles)
            {
                try
                {
                    await profile.ClearBrowsingDataAsync();
                }
                catch { incomplete = true; }
            }
            if (!closedWindow)
                Security.Text = incomplete ? "Recovery cleared, but some website data could not be cleared." : "Local browser state cleared. Downloaded files remain.";
        }
        finally { clearing = false; }
    }
 void OnKeyDown(object s,KeyEventArgs e){if(Keyboard.Modifiers==ModifierKeys.Control&&e.Key==Key.L){Address.Focus();Address.SelectAll();e.Handled=true;}else if(Keyboard.Modifiers==ModifierKeys.Control&&e.Key==Key.T){NewTab(s,new());e.Handled=true;}else if(Keyboard.Modifiers.HasFlag(ModifierKeys.Control|ModifierKeys.Shift)&&e.Key==Key.N){NewPrivate(s,new());e.Handled=true;}}
    void OnClosing(object? s, System.ComponentModel.CancelEventArgs e)
    {
        if (e.Cancel)
            return;
        closedWindow = true;
        lifecycleGeneration++;
        DetachDownloadObservers();
        Save();
        foreach (var item in all.Where(x => x.State.Private))
        {
            try
            {
                Directory.Delete(item.View.CoreWebView2.Environment.UserDataFolder, true);
            }
            catch { }
        }
    }
}
