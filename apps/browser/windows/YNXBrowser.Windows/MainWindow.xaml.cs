using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;

namespace YNXBrowser.Windows;
public partial class MainWindow : Window
{
    record TabState(Guid Id, string Url, string Title, bool Private);
    enum EngineState { Starting, Available, Failed }
    sealed class RuntimeTab(TabState state, WebView2 view)
    {
        public TabState State = state;
        public WebView2 View = view;
        public EngineState Engine;
        public bool RendererStopped;
        public readonly HashSet<Action> PendingWindows = [];
        // One explicitly submitted target, held only while a local Standard tab starts.
        public string? WaitingTarget;
        public TabState? Recovery;
        public bool CanRecordNavigation = true, ExplicitNavigationRequested, NavigationCanRecord;
        public ulong? NavigationId;
        public long NavigationGeneration;
        public readonly Dictionary<ulong, long> PendingNavigationGenerations = [];
        public string? Draft;
        public string Status = "Ready";
        public SearchChoice? PrivateSearch;
    }

    readonly List<RuntimeTab> all = [];
    readonly ObservableCollection<string> tabTitles = [];
    bool titlesBound;
    // Unopened records remain until a matching successful navigation replaces them.
    readonly Dictionary<Guid, TabState> pendingRestore = [];
    readonly List<Guid> recoveryOrder = [];
#if YNX_WINDOWS_QA
    readonly string state = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YNXBrowser", "WindowsQA", "state.json");
#else
    readonly string state = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YNXBrowser", "state.json");
#endif
    string SearchPath => Path.Combine(Path.GetDirectoryName(state)!, "search-engine.json");
    SearchChoice? ordinarySearch = SearchChoice.Default;
    SearchChoice? Selection => active?.State.Private == true ? active.PrivateSearch : ordinarySearch;
    Task<CoreWebView2Environment>? ordinaryEnvironment;
    RuntimeTab? active;
    bool refreshing, restoring, recoverySnapshotReady, clearing, closedWindow, preserveUnreadRecovery;
    bool updatingAddress, updatingEngine;
    long lifecycleGeneration, focusGeneration;
    readonly HashSet<Action> downloadObservers = [];

    public MainWindow()
    {
        InitializeComponent();
#if YNX_WINDOWS_QA
        Title = "YNX Browser · Windows QA 3 · WebView2";
        WalletItem.Visibility = Visibility.Collapsed;
#endif
        Loaded += async (_, _) =>
        {
            LoadSearch();
            await Restore();
#if !YNX_WINDOWS_QA
            if (!closedWindow) HandleStartupWalletCallback();
#endif
        };
    }

    void LoadSearch()
    {
        ordinarySearch = SearchChoice.Read(SearchPath);
        Engine.ItemsSource = SearchChoice.Engines;
        SelectEngine();
    }

    void SelectEngine()
    {
        updatingEngine = true;
        try { Engine.SelectedItem = Selection?.Engine; }
        finally { updatingEngine = false; }
    }

    void EngineChanged(object sender, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (updatingEngine || closedWindow || clearing || Engine.SelectedItem is not string name)
            return;
        if (name == "Custom" && string.IsNullOrEmpty(Selection?.Template))
        {
            SelectEngine();
            EditCustom(sender, e);
            return;
        }
        Choose(new(name, Selection?.Template ?? ""));
    }

    void Choose(SearchChoice desired)
    {
        CancelWaiting(active);
        if (active?.State.Private == true)
            active.PrivateSearch = desired;
        else
        {
            try { desired.Write(SearchPath); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
            {
                SelectEngine();
                Security.Text = "The search setting could not be saved. Your previous selection is unchanged.";
                return;
            }
            ordinarySearch = desired;
        }
        SelectEngine();
        CancelCustom(this, new());
        Security.Text = active?.State.Private == true
            ? $"Search in this InPrivate tab · {desired.Engine}. No setting was saved."
            : $"Search engine · {desired.Engine}";
    }

    void EditCustom(object sender, RoutedEventArgs e)
    {
        CancelWaiting(active);
        TemplateInput.Text = Selection?.Template ?? "";
        CustomPanel.Visibility = Visibility.Visible;
        TemplateInput.Focus();
        TemplateInput.SelectAll();
    }

    void CancelCustom(object sender, RoutedEventArgs e)
    {
        CustomPanel.Visibility = Visibility.Collapsed;
        TemplateInput.Text = "";
    }

    void SaveCustom(object sender, RoutedEventArgs e)
    {
        string template = TemplateInput.Text.Trim();
        if (!SearchChoice.ValidTemplate(template))
        {
            Security.Text = "Supply an HTTPS search URL with one {query} in its path or query and no credentials.";
            return;
        }
        Choose(new("Custom", template));
    }

    async Task<CoreWebView2Environment> GetStandardEnvironment()
    {
        // Coalesce simultaneous tab opens without retaining a failed environment.
        // Never use this environment for a private tab or its popup.
        if (ordinaryEnvironment is { IsCompletedSuccessfully: true } ready)
            return ready.Result;
#if YNX_WINDOWS_QA
        var folder = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(state)!, "WebView2")).FullName;
#else
        string? folder = null;
#endif
        var pending = ordinaryEnvironment ??= CoreWebView2Environment.CreateAsync(userDataFolder: folder);
        try { return await pending; }
        catch
        {
            if (ReferenceEquals(ordinaryEnvironment, pending))
                ordinaryEnvironment = null;
            throw;
        }
    }

    async Task Open(string url, bool privacy, TabState? restored = null)
    {
        if (closedWindow || clearing)
            return;
        if (!AddressPolicy.CanOpen(url))
        {
            Security.Text = AddressPolicy.HasOnion(url) ? AddressPolicy.OnionWarning : "This address is unavailable in the ordinary browser.";
            return;
        }
        var id = restored?.Id ?? Guid.NewGuid();
        var runtime = new RuntimeTab(restored ?? new(id, AddressPolicy.Blank, privacy ? "Private tab" : "New tab", privacy), NewView())
        {
            PrivateSearch = privacy ? ordinarySearch : null,
            Status = privacy ? "InPrivate · separate local profile, ordinary Internet connection" : "Ready"
        };
        if (!privacy && restored == null && url == AddressPolicy.Blank)
        {
            // Publish a real, editable local tab before WebView2's first awaited call.
            // Never show a private tab or a restored page before validating its profile.
            all.Add(runtime);
            runtime.Status = Starting;
            Show(id);
            FocusAddress(this, new());
            await StartLocalTab(runtime);
            return;
        }
        var generation = lifecycleGeneration;
        var view = runtime.View;
        try
        {
            await Attach(runtime, () => !closedWindow && !clearing && generation == lifecycleGeneration);
            if (runtime.Engine != EngineState.Available)
            {
                RetireView(view, privacy);
                return;
            }
        }
        catch
        {
            RetireView(view, privacy);
            throw;
        }
        all.Add(runtime);
        // A delayed restore must never take focus from a draft or a private
        // tab the user has already opened. Keep later restored views attached.
        if (restored != null && active != null) Refresh();
        else Show(id);
        if (url != AddressPolicy.Blank)
        {
            try { view.CoreWebView2.Navigate(url); }
            catch
            {
                all.Remove(runtime);
                RetireView(view, privacy);
                if (active == runtime) active = null;
                if (all.Count > 0) Show((active ?? all[^1]).State.Id);
                else Refresh();
                throw;
            }
        }
        else if (active == runtime)
            FocusAddress(this, new());
    }

    const string Starting = "Starting WebView2… You can type now.";
    const string Waiting = "Opening when WebView2 is ready… Edit or press Stop to cancel.";

    static WebView2 NewView()
    {
        var view = new WebView2 { Visibility = Visibility.Hidden };
        System.Windows.Automation.AutomationProperties.SetAutomationId(view, "WebContent");
        return view;
    }

    void CancelWaiting(RuntimeTab? tab)
    {
        if (tab?.WaitingTarget == null) return;
        tab.WaitingTarget = null;
        if (tab.Status == Waiting) SetStatus(tab, Starting);
    }

    async Task StartLocalTab(RuntimeTab tab)
    {
        // A clear cancels the target but leaves a never-navigated controller usable.
        bool Live() => !closedWindow && all.Contains(tab);
        // Give WPF a paint/input turn before the synchronous part of the
        // runtime loader. Both creation and callbacks stay on its UI thread.
        await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Background);
        if (!Live()) return;
        try { await Attach(tab, Live); }
        catch
        {
            // A closed tab already retired its controller. Keep a failed tab's draft
            // local and require a new, explicit submit to create another controller.
            if (!Live()) return;
            tab.WaitingTarget = null;
            tab.Engine = EngineState.Failed;
            RetireView(tab.View, false);
            SetStatus(tab, "WebView2 could not start. Check the runtime and press Enter to retry.");
            return;
        }
        if (!Live()) return;
        var target = tab.WaitingTarget;
        tab.WaitingTarget = null;
        if (tab.Status is Starting or Waiting)
        {
            tab.Status = "Ready";
            if (active == tab && Selection != null && (Security.Text is Starting or Waiting))
                Security.Text = tab.Status;
        }
        if (target != null && active == tab && !clearing)
            NavigateSubmitted(tab, target);
    }

    async Task Attach(RuntimeTab runtime, Func<bool> live, CoreWebView2Environment? popupEnvironment = null)
    {
        var privacy = runtime.State.Private;
        var id = runtime.State.Id;
        var view = runtime.View;
        var folder = privacy ? Path.Combine(Path.GetTempPath(), "ynx-private", id.ToString("N")) : null;
        var env = privacy ? await CoreWebView2Environment.CreateAsync(userDataFolder: folder)
            : popupEnvironment ?? await GetStandardEnvironment();
        if (!live()) return;
        ViewHost.Children.Add(view);
        if (privacy)
        {
            var options = env.CreateCoreWebView2ControllerOptions();
            options.ProfileName = "YNXPrivate" + id.ToString("N");
            options.IsInPrivateModeEnabled = true;
            await view.EnsureCoreWebView2Async(env, options);
        }
        else
            await view.EnsureCoreWebView2Async(env);
        if (!live()) return;
        if (view.CoreWebView2.Profile.IsInPrivateModeEnabled != privacy)
            throw new InvalidOperationException("The requested WebView2 privacy mode is unavailable.");
        view.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
        view.CoreWebView2.NavigationStarting += (_, e) =>
        {
            if (closedWindow || clearing || !all.Contains(runtime))
            {
                e.Cancel = true;
                return;
            }
            if (!AddressPolicy.CanOpen(e.Uri))
            {
                e.Cancel = true;
                runtime.ExplicitNavigationRequested = false;
                SetStatus(runtime, AddressPolicy.HasOnion(e.Uri) ? AddressPolicy.OnionWarning : "Only HTTP and HTTPS navigation is available.");
                return;
            }
            if (runtime.PendingNavigationGenerations.TryGetValue(e.NavigationId, out var startedGeneration) && startedGeneration != lifecycleGeneration)
            {
                e.Cancel = true;
                return;
            }
            runtime.PendingNavigationGenerations[e.NavigationId] = lifecycleGeneration;
            if (!e.IsRedirected || runtime.NavigationId != e.NavigationId)
            {
                CancelPopups(runtime);
                runtime.NavigationId = e.NavigationId;
                runtime.NavigationGeneration = lifecycleGeneration;
                runtime.NavigationCanRecord = runtime.CanRecordNavigation || runtime.ExplicitNavigationRequested || e.IsUserInitiated;
                runtime.ExplicitNavigationRequested = false;
            }
            SetStatus(runtime, "Loading…");
        };
        view.CoreWebView2.SourceChanged += (_, _) =>
        {
            if (closedWindow || clearing || !all.Contains(runtime) || runtime.NavigationGeneration != lifecycleGeneration)
                return;
            // The live source, never a requested URL or the previous tab's
            // selection, is the visible page identity while resources load.
            var source = view.CoreWebView2.Source;
            if (!AddressPolicy.CanOpen(source))
                return;
            runtime.State = runtime.State with { Url = source };
            if (active == runtime)
                Present(runtime);
        };
        view.CoreWebView2.NavigationCompleted += (_, e) =>
        {
            runtime.PendingNavigationGenerations.Remove(e.NavigationId);
            if (closedWindow || clearing || !all.Contains(runtime) || runtime.NavigationId != e.NavigationId ||
                runtime.NavigationGeneration != lifecycleGeneration)
                return;
            var source = view.CoreWebView2.Source;
            if (!AddressPolicy.CanOpen(source))
                return;
            if (e.IsSuccess) runtime.RendererStopped = false;
            string title = view.CoreWebView2.DocumentTitle;
            runtime.State = runtime.State with
            {
                Url = source,
                Title = source == AddressPolicy.Blank ? (runtime.State.Private ? "Private tab" : "New tab") :
                        string.IsNullOrWhiteSpace(title) ? new Uri(source).IdnHost : title
            };
            SetStatus(runtime, !e.IsSuccess ? "Navigation did not complete. Check the address before retrying."
                : source == AddressPolicy.Blank ? "Ready" : new Uri(source).Scheme == "https"
                ? "HTTPS · certificate checks by WebView2" : "HTTP · unencrypted connection");
            if (e.IsSuccess && source != AddressPolicy.Blank && runtime.NavigationCanRecord)
            {
                if (!runtime.State.Private)
                {
                    runtime.Recovery = runtime.State;
                    pendingRestore.Remove(runtime.State.Id);
                    if (!recoveryOrder.Contains(runtime.State.Id))
                        recoveryOrder.Add(runtime.State.Id);
                    SaveNavigation(runtime);
                }
                runtime.CanRecordNavigation = true;
            }
            UpdateTitle(runtime);
            if (active == runtime) Present(runtime);
        };
        view.CoreWebView2.ProcessFailed += (_, _) =>
        {
            runtime.RendererStopped = true;
            if (closedWindow || !all.Contains(runtime)) return;
            runtime.NavigationId = null;
            CancelPopups(runtime);
            SetStatus(runtime, "WebView2 stopped. Reopen this tab or reload after reviewing the address.");
        };
        view.CoreWebView2.PermissionRequested += async (_, e) =>
        {
            using var deferral = e.GetDeferral();
            var started = lifecycleGeneration;
            e.State = CoreWebView2PermissionState.Deny;
            await Task.Yield(); // never enter a modal loop on the WebView2 callback stack
            if (closedWindow || clearing || active != runtime || started != lifecycleGeneration) return;
            try
            {
                if (runtime.State.Private) e.SavesInProfile = false;
                if (MessageBox.Show($"Allow {e.PermissionKind} for {e.Uri}?", "Site permission", MessageBoxButton.YesNo) == MessageBoxResult.Yes &&
                    !closedWindow && !clearing && active == runtime && started == lifecycleGeneration)
                    e.State = CoreWebView2PermissionState.Allow;
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
            { SetStatus(runtime, "This permission is unavailable."); }
        };
        view.CoreWebView2.DownloadStarting += async (_, e) =>
        {
            using var deferral = e.GetDeferral();
            var started = lifecycleGeneration;
            e.Cancel = true;
            await Task.Yield();
            if (closedWindow || clearing || !all.Contains(runtime) || started != lifecycleGeneration)
                return;
            try
            {
                var transfer = e.DownloadOperation;
                var from = Uri.TryCreate(transfer.Uri, UriKind.Absolute, out var location) ? location.IdnHost : "";
                if (AddressPolicy.HasOnion(from)) return;
                string notice = runtime.State.Private ? "\nInPrivate downloads create files outside the browser." : "";
                if (MessageBox.Show($"Download from {from}?\n{e.ResultFilePath}{notice}", "Download review", MessageBoxButton.YesNo) != MessageBoxResult.Yes ||
                    closedWindow || clearing || !all.Contains(runtime) || started != lifecycleGeneration)
                    return;
                // Preserve the native WebView2 transfer and its progress, cancel
                // and resume controls. Never replay this request with HttpClient.
                if (!runtime.State.Private)
                    WatchOrdinaryDownload(transfer, runtime.State, started);
                e.Cancel = false;
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or UriFormatException)
            { SetStatus(runtime, "The transfer is unavailable."); }
        };
        view.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true; // never let WebView2 open an unmanaged fallback window
            if (runtime.CanRecordNavigation || e.IsUserInitiated) _ = OpenPopup(runtime, e);
        };
        runtime.Engine = EngineState.Available;
    }

    static void CancelPopups(RuntimeTab tab)
    {
        foreach (var cancel in tab.PendingWindows.ToArray()) cancel();
    }

    async Task OpenPopup(RuntimeTab source, CoreWebView2NewWindowRequestedEventArgs request)
    {
        long generation = lifecycleGeneration, focus = focusGeneration;
        bool privacy = source.State.Private;
        using var cancelled = new CancellationTokenSource();
        CoreWebView2Deferral? held = null;
        RuntimeTab? preparing = null;
        bool Live() => !cancelled.IsCancellationRequested && !closedWindow && !clearing &&
            generation == lifecycleGeneration && all.Contains(source) && !source.RendererStopped &&
            source.Engine == EngineState.Available;
        void Finish()
        {
            source.PendingWindows.Remove(Abort);
            var deferral = held;
            held = null;
            try { deferral?.Dispose(); }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
            { if (Live()) SetStatus(source, "The page could not finish opening its window."); }
            var abandoned = preparing;
            preparing = null;
            if (abandoned != null) RetireView(abandoned.View, privacy);
        }
        void Abort()
        {
            cancelled.Cancel();
            Finish();
        }

        try
        {
            if (!Live()) return;
            string url = request.Uri;
            if (!AddressPolicy.CanOpen(url))
            {
                SetStatus(source, AddressPolicy.HasOnion(url) ? AddressPolicy.OnionWarning : "The popup address is unavailable.");
                return;
            }
            held = request.GetDeferral();
            source.PendingWindows.Add(Abort);
            await Task.Yield();
            if (!Live()) return;
            var opener = source.View.CoreWebView2;
            if (opener.Profile.IsInPrivateModeEnabled != privacy)
                throw new InvalidOperationException("The opening tab's profile changed.");
            var tab = preparing = new RuntimeTab(new(Guid.NewGuid(), AddressPolicy.Blank,
                privacy ? "Private tab" : "New tab", privacy), NewView())
            {
                PrivateSearch = privacy ? source.PrivateSearch : null,
                Status = privacy ? "InPrivate · separate local profile, ordinary Internet connection" : "Ready"
            };
            async Task Prepare()
            {
                try { await Attach(tab, Live, privacy ? null : opener.Environment); }
                catch when (!Live()) { } // initialization finished after its owner retired the view
            }
            await Prepare().WaitAsync(TimeSpan.FromSeconds(20), cancelled.Token);
            if (!Live() || tab.Engine != EngineState.Available || tab.RendererStopped) return;
            var next = tab.View.CoreWebView2;
            if (opener.Profile.IsInPrivateModeEnabled != privacy || next.Profile.IsInPrivateModeEnabled != privacy)
                throw new InvalidOperationException("The linked window's profile changed.");
            if (!privacy)
            {
                // Preserve the actual target=_blank/window.open request, opener
                // proxy and redirect chain. Never reconstruct it from request.Uri.
                if (next.Profile.ProfileName != opener.Profile.ProfileName)
                    throw new InvalidOperationException("The linked window has a different profile.");
                request.NewWindow = next;
            }
            all.Add(tab);
            try
            {
                // Private popups retain their dedicated, separately disposable
                // profile. WebView2 forbids assigning it to another profile.
                if (privacy && url != AddressPolicy.Blank) next.Navigate(url);
            }
            catch { all.Remove(tab); throw; }
            preparing = null;
            if (active == source && focusGeneration == focus && source.Draft == null)
                Show(tab.State.Id);
            else Refresh();
        }
        catch (Exception)
        {
            if (Live()) SetStatus(source, "The requested popup could not be opened in this profile.");
        }
        finally
        {
            bool published = preparing == null && held != null;
            if (!published) cancelled.Cancel();
            Finish();
        }
    }

    void RetireView(WebView2 view, bool privacy)
    {
        ViewHost.Children.Remove(view);
        if (privacy)
        {
            try
            {
                var profile = view.CoreWebView2?.Profile;
                if (profile?.IsInPrivateModeEnabled == true) profile.Delete();
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
            { if (!closedWindow) Security.Text = "WebView2 could not remove the temporary private profile."; }
        }
        try { view.Dispose(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException) { }
    }

    void Show(Guid id)
    {
        var item = all.First(x => x.State.Id == id);
        if (active != item)
        {
            focusGeneration++;
            CancelCustom(this, new());
            CancelWaiting(active);
            if (active != null && active.Engine != EngineState.Failed) active.View.Visibility = Visibility.Hidden;
            active = item;
        }
        Refresh();
        SelectEngine();
        Present(item);
    }

    void Present(RuntimeTab item)
    {
        if (closedWindow || active != item) return;
        bool blank = item.State.Url == AddressPolicy.Blank;
        if (item.Engine == EngineState.Available)
            item.View.Visibility = blank ? Visibility.Hidden : Visibility.Visible;
        Welcome.Visibility = blank ? Visibility.Visible : Visibility.Collapsed;
        WelcomeText.Text = item.State.Private
            ? "InPrivate uses a separate local profile. It does not route traffic through Tor or Nym."
            : "Type a web address or search phrase above. A new tab sends no search request.";
        string site = blank ? "New tab" : new Uri(item.State.Url).IdnHost;
        Identity.Text = (item.State.Private ? "InPrivate · " : "Standard · ") + site;
        Security.Text = Selection is null ? "Unknown search setting. Choose a provider before searching." : item.Status;
        string text = item.Draft ?? (blank ? "" : item.State.Url);
        if (Address.Text == text) return;
        updatingAddress = true;
        try { Address.Text = text; }
        finally { updatingAddress = false; }
    }

    void AddressEdited(object s, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (updatingAddress || active == null) return;
        CancelWaiting(active);
        focusGeneration++;
        string original = active.State.Url == AddressPolicy.Blank ? "" : active.State.Url;
        active.Draft = Address.Text == original ? null : Address.Text;
    }

    void SetStatus(RuntimeTab item, string status)
    {
        item.Status = status;
        if (!closedWindow && active == item) Security.Text = status;
    }

    void Refresh()
    {
        refreshing = true;
        try
        {
            // Preserve the ComboBox binding and selection on navigation callbacks.
            if (!titlesBound) { Tabs.ItemsSource = tabTitles; titlesBound = true; }
            while (tabTitles.Count > all.Count) tabTitles.RemoveAt(tabTitles.Count - 1);
            for (int i = 0; i < all.Count; i++)
            {
                var state = all[i].State;
                string title = state.Private ? "InPrivate · " + state.Title : state.Title;
                if (i == tabTitles.Count) tabTitles.Add(title);
                else if (tabTitles[i] != title) tabTitles[i] = title;
            }
            int selected = active == null ? -1 : all.IndexOf(active);
            if (Tabs.SelectedIndex != selected) Tabs.SelectedIndex = selected;
        }
        finally { refreshing = false; }
    }
    void UpdateTitle(RuntimeTab tab)
    {
        int index = all.IndexOf(tab);
        if (index < 0 || index >= tabTitles.Count) return;
        string title = tab.State.Private ? "InPrivate · " + tab.State.Title : tab.State.Title;
        if (tabTitles[index] == title) return;
        refreshing = true;
        try
        {
            tabTitles[index] = title;
            int selected = active == null ? -1 : all.IndexOf(active);
            if (Tabs.SelectedIndex != selected) Tabs.SelectedIndex = selected;
        }
        finally { refreshing = false; }
    }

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
                await BlankTab(false);
            }
            catch { Security.Text = "The browser engine could not start. Saved recovery records were kept."; }
        }
        Save();
    }
    Task navigationWrites = Task.CompletedTask;
    int queuedWrites;

    // Capture immutable ordinary records on the UI thread. A single ordered
    // writer owns the history and recovery paths while pages become interactive.
    // Clear, close and explicit saves drain it before changing the same files.
    List<TabState>? Snapshot(bool allowEmpty = false)
    {
        if ((restoring && !recoverySnapshotReady) || clearing || preserveUnreadRecovery)
            return null;
        var records = new Dictionary<Guid, TabState>(pendingRestore);
        foreach (var item in all.Where(x => !x.State.Private))
            if (item.Recovery is { } value)
                records[value.Id] = value;
        if (records.Count == 0 && !allowEmpty) return null;
        var ordered = recoveryOrder.Where(records.ContainsKey).Select(id => records[id]).ToList();
        ordered.AddRange(records.Where(x => !recoveryOrder.Contains(x.Key)).Select(x => x.Value));
        return ordered;
    }

    static bool WriteSnapshot(string path, List<TabState> records)
    {
        string? temporary = null;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(records));
            File.Move(temporary, path, true);
            return true;
        }
        catch { return false; }
        finally { if (temporary is not null) { try { File.Delete(temporary); } catch { } } }
    }

    void DrainNavigationWrites() => navigationWrites.GetAwaiter().GetResult();

    void SaveNavigation(RuntimeTab tab)
    {
        var entry = tab.State;
        if (entry.Private || entry.Url == AddressPolicy.Blank || clearing || closedWindow) return;
        var records = Snapshot();
        string path = state;
        if (Volatile.Read(ref queuedWrites) >= 16) DrainNavigationWrites();
        var prior = navigationWrites;
        Interlocked.Increment(ref queuedWrites);
        var next = Task.Run(async () =>
        {
            try
            {
                // Never await the UI dispatcher from a writer. The UI can
                // synchronously drain this chain if the user closes or clears.
                await prior.ConfigureAwait(false);
                bool historySaved = WriteRecord(path, "history.jsonl", entry);
                bool snapshotSaved = records == null || WriteSnapshot(path, records);
                return !snapshotSaved ? "The recovery snapshot could not be saved."
                    : !historySaved ? "This activity could not be recorded." : null;
            }
            catch (Exception) { return "This activity could not be saved."; }
            finally { Interlocked.Decrement(ref queuedWrites); }
        });
        navigationWrites = next;
        _ = ReportFailure(next, tab, lifecycleGeneration);
    }

    async Task ReportFailure(Task<string?> result, RuntimeTab source, long generation)
    {
        string? problem = await result;
        if (problem != null && !closedWindow && !clearing && generation == lifecycleGeneration && all.Contains(source))
            SetStatus(source, problem);
    }

    void Save(bool allowEmpty = false)
    {
        DrainNavigationWrites();
        if (Snapshot(allowEmpty) is { } records && !WriteSnapshot(state, records) && !closedWindow)
            Security.Text = "The recovery snapshot could not be saved.";
    }
    RuntimeTab Current => active ?? throw new InvalidOperationException("No active tab.");

    void ExplicitNavigation(RuntimeTab runtime, Action action)
    {
        if (closedWindow || clearing || !all.Contains(runtime))
            return;
        runtime.ExplicitNavigationRequested = true;
        try { action(); }
        catch
        {
            runtime.ExplicitNavigationRequested = false;
            SetStatus(runtime, "The address could not be opened.");
        }
    }

    void Back(object s, RoutedEventArgs e)
    {
        CancelWaiting(active);
        if (active?.Engine == EngineState.Available && active.View.CanGoBack)
            ExplicitNavigation(active, active.View.GoBack);
    }

    void Forward(object s, RoutedEventArgs e)
    {
        CancelWaiting(active);
        if (active?.Engine == EngineState.Available && active.View.CanGoForward)
            ExplicitNavigation(active, active.View.GoForward);
    }

    void Reload(object s, RoutedEventArgs e)
    {
        CancelWaiting(active);
        if (active?.Engine == EngineState.Available && active.State.Url != AddressPolicy.Blank)
            ExplicitNavigation(active, active.View.Reload);
    }

    void Stop(object s, RoutedEventArgs e)
    {
        if (active == null) return;
        CancelWaiting(active);
        if (active.Engine != EngineState.Available) return;
        CancelPopups(active);
        try { active.View.CoreWebView2.Stop(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        { SetStatus(active, "WebView2 is unavailable."); }
    }

    async Task BlankTab(bool privacy)
    {
        CancelWaiting(active);
        try { await Open(AddressPolicy.Blank, privacy); }
        catch
        {
            Security.Text = privacy ? "WebView2 could not confirm InPrivate mode. The tab stayed closed."
                : "WebView2 Runtime is required. Install or update it through Microsoft, then retry.";
            if (active == null) WelcomeText.Text = Security.Text;
        }
    }

    async void NewTab(object s, RoutedEventArgs e) => await BlankTab(false);
    async void NewPrivate(object s, RoutedEventArgs e) => await BlankTab(true);

    async Task CloseActive()
    {
        if (active == null || clearing || closedWindow) return;
        var tab = active;
        var index = all.IndexOf(tab);
        CancelWaiting(tab);
        CancelPopups(tab);
        all.Remove(tab);
        active = null;
        pendingRestore.Remove(tab.State.Id);
        recoveryOrder.Remove(tab.State.Id);
        CancelCustom(this, new());
        updatingAddress = true;
        try { Address.Text = ""; }
        finally { updatingAddress = false; }
        if (!tab.State.Private) Save(allowEmpty: true);
        if (tab.Engine != EngineState.Failed) RetireView(tab.View, tab.State.Private);
        if (all.Count > 0) Show(all[Math.Min(index, all.Count - 1)].State.Id);
        else
        {
            Refresh();
            Identity.Text = "";
            Welcome.Visibility = Visibility.Visible;
            WelcomeText.Text = "Opening a local tab…";
            // Closing the last InPrivate tab discards it without sending any request.
            await BlankTab(tab.State.Private);
        }
    }

    async void CloseTab(object s, RoutedEventArgs e) => await CloseActive();

    void Downloads(object s, RoutedEventArgs e)
    {
        if (active == null) return;
        if (active.State.Url == AddressPolicy.Blank)
        {
            if (active.State.Private) SetStatus(active, "No transfers are open in this new InPrivate tab.");
            else ShowDownloads(s, e);
            return;
        }
        try { active.View.CoreWebView2.OpenDefaultDownloadDialog(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
        { SetStatus(active, "The transfer panel is unavailable. Completed ordinary downloads are listed in Menu."); }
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
    static bool WriteRecord(string path, string file, TabState value)
    {
        if (value.Private || value.Url == AddressPolicy.Blank) return false;
        try
        {
            var folder = Path.GetDirectoryName(path)!;
            Directory.CreateDirectory(folder);
            File.AppendAllText(Path.Combine(folder, file), JsonSerializer.Serialize(value) + Environment.NewLine);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or
            System.Security.SecurityException or NotSupportedException or JsonException) { return false; }
    }

    void AppendRecord(string file, TabState value)
    {
        if (!value.Private && value.Url != AddressPolicy.Blank && !WriteRecord(state, file, value))
            Security.Text = "This activity could not be recorded.";
    }

    void Bookmark(object s, RoutedEventArgs e)
    {
        if (active == null || active.State.Url == AddressPolicy.Blank)
            return;
        if (Current.State.Private)
        {
            Security.Text = "Private pages are not bookmarked without leaving private mode.";
            return;
        }
        AppendRecord("bookmarks.jsonl", Current.State);
    }

    void ShowHistory(object s, RoutedEventArgs e) => ShowRecords("history.jsonl", "History", "Private pages never appear here.");
    void ShowDownloads(object s, RoutedEventArgs e) => ShowRecords("downloads.jsonl", "Downloads", "Downloaded files remain outside browser data clearing.");

    void ShowRecords(string file, string title, string boundary)
    {
        if (active?.State.Private == true)
        {
            Security.Text = "Open a Standard tab to view ordinary activity.";
            return;
        }
        try
        {
            if (file == "history.jsonl") DrainNavigationWrites();
            var path = Path.Combine(Path.GetDirectoryName(state)!, file);
            var rows = File.Exists(path) ? File.ReadLines(path).TakeLast(30).Reverse() : [];
            var entries = new List<string>();
            foreach (var row in rows)
            {
                try
                {
                    var record = ReadRecoveryRecords("[" + row + "]").Single();
                    if (!record.Private) entries.Add(record.Title + "\n" + record.Url);
                }
                catch (Exception error) when (error is JsonException or InvalidOperationException) { }
            }
            MessageBox.Show(boundary + "\n\n" + (entries.Count == 0 ? "No recent entries." : string.Join("\n\n", entries)), title);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { Security.Text = "These local entries could not be read."; }
    }

    void WalletBoundary(object s, RoutedEventArgs e)
    {
#if YNX_WINDOWS_QA
        Security.Text = "Wallet authorization is disabled in this QA build.";
#else
        if (active?.State.Private == true) { Security.Text = "Wallet is unavailable in InPrivate."; return; }
        if (MessageBox.Show("Review requester, callback, ordered scopes, device, network and expiry in YNX Wallet. Browser will construct a device-bound request and never signs, pays or creates a Product Session.","Wallet signing boundary",MessageBoxButton.OKCancel)!=MessageBoxResult.OK)return;try{var uri=WalletRequestBuilder.CreateAuthorizationUri();Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});Security.Text="Device-bound Wallet request opened. Awaiting exact callback; Browser still has no Product Session.";}catch(Exception error){Security.Text="Wallet unavailable: "+error.Message;}
#endif
    }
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
    void TabChanged(object s, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (!refreshing && Tabs.SelectedIndex >= 0 && Tabs.SelectedIndex < all.Count)
            Show(all[Tabs.SelectedIndex].State.Id);
    }

    void FocusAddress(object s, RoutedEventArgs e)
    {
        Address.Focus();
        Address.SelectAll();
    }

    async void AddressKey(object s, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        await SubmitAddress();
    }

    async void Go(object s, RoutedEventArgs e) => await SubmitAddress();

    Task SubmitAddress()
    {
        if (closedWindow || clearing) return Task.CompletedTask;
        CancelWaiting(active);
        if (!AddressPolicy.TryResolve(Address.Text, Selection, out var target, out var problem))
        {
            Security.Text = problem;
            return Task.CompletedTask;
        }
        if (active == null)
        {
            Security.Text = "Open a tab before navigating. No request was sent.";
            return Task.CompletedTask;
        }
        var tab = Current;
        if (tab.Engine == EngineState.Available)
            NavigateSubmitted(tab, target);
        else if (!tab.State.Private && tab.State.Url == AddressPolicy.Blank)
        {
            tab.WaitingTarget = target;
            SetStatus(tab, Waiting);
            if (tab.Engine == EngineState.Failed)
            {
                tab.View = NewView();
                tab.Engine = EngineState.Starting;
                return StartLocalTab(tab);
            }
        }
        return Task.CompletedTask;
    }

    void NavigateSubmitted(RuntimeTab tab, string target)
    {
        if (tab.Engine != EngineState.Available || tab != active || clearing || closedWindow) return;
        tab.Draft = null;
        ExplicitNavigation(tab, () => tab.View.CoreWebView2.Navigate(target));
    }

    async void ClearData(object s, RoutedEventArgs e)
    {
        await ClearDataAsync();
    }
    async Task ClearDataAsync()
    {
        if (closedWindow || clearing)
            return;
        CancelWaiting(active); // The confirmation dialog can pump pending UI callbacks.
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
            CancelWaiting(item);
            CancelPopups(item);
            item.Recovery = null;
            item.CanRecordNavigation = false;
            item.ExplicitNavigationRequested = false;
            item.NavigationCanRecord = false;
            item.NavigationId = null;
            if (item.Engine != EngineState.Available) continue;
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
                DrainNavigationWrites();
                File.Delete(state);
                preserveUnreadRecovery = false;
            }
            catch { Security.Text = "Recovery could not be cleared. The original file was kept."; return; }
            var available = all.Where(x => x.Engine == EngineState.Available).ToArray();
            var profiles = available.Select(x => x.View.CoreWebView2.Profile).Distinct().ToArray();
            // All ordinary tabs use one profile. If it is still starting and no
            // ordinary controller can clear it yet, do not claim a complete clear.
            var incomplete = all.Any(x => !x.State.Private) && !available.Any(x => !x.State.Private);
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
    void OnKeyDown(object s, KeyEventArgs e)
    {
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.L) FocusAddress(s, new());
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.T) NewTab(s, new());
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.W) CloseTab(s, new());
        else if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.N) NewPrivate(s, new());
        else return;
        e.Handled = true;
    }

    void OnClosing(object? s, System.ComponentModel.CancelEventArgs e)
    {
        if (e.Cancel) return;
        closedWindow = true;
        lifecycleGeneration++;
        DetachDownloadObservers();
        Save();
        foreach (var item in all)
        {
            CancelWaiting(item);
            CancelPopups(item);
            if (item.Engine != EngineState.Failed) RetireView(item.View, item.State.Private);
        }
    }
}
