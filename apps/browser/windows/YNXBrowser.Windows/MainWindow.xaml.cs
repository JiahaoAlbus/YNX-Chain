using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using WebError = Microsoft.Web.WebView2.Core.CoreWebView2WebErrorStatus;
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;

namespace YNXBrowser.Windows;
public partial class MainWindow : Window
{
    record TabState(Guid Id, string Url, string Title, bool Private);
    enum EngineState { Starting, Available, Failed, Deferred, LocalReview }
    sealed class TransferCounter { public int Pending; }
    sealed class RuntimeTab(TabState state)
    {
        public TabState State = state;
        public Uri? LivePage;
        public string? TitleUrl;
        public WebView2? CreatedView;
        public WebView2 View => CreatedView ?? throw new InvalidOperationException("No attached WebView.");
        public Task Startup = Task.CompletedTask;
        // Stored addresses are never live page identity or an instruction
        // to create a background controller for every tab in the session.
        public TabState? Saved;
        public bool ResumeOnSelection;
        public EngineState Engine;
        public bool RendererStopped;
        public readonly TransferCounter Transfers = new();
        public readonly HashSet<Action> PendingWindows = [];
        // One explicitly submitted target, held only while a local Standard tab starts.
        public string? WaitingTarget;
        public string? PickerProfile;
        public TabState? Recovery;
        // A recovery record can outlive a failed/replaced document. Only the
        // successful current navigation is eligible for a window-local undo.
        public ulong? CompletedForReopen;
        public Uri? ReviewAddress;
        public bool CanRecordNavigation = true, ExplicitNavigationRequested, NavigationCanRecord;
        public ulong? NavigationId;
        public ulong? StopRequestedFor;
        public long NavigationGeneration;
        public readonly Dictionary<ulong, long> PendingNavigationGenerations = [];
        public string? Draft;
        public string Status = "就绪";
        public SearchChoice? PrivateSearch;
        // Runtime only. Neither a saved preference nor part of the recovery record.
        public SearchChoice? OnceSearch;
    }

    readonly List<RuntimeTab> all = [];
    readonly ObservableCollection<string> tabTitles = [];
    sealed class TabLabel(Guid id, string title, bool isPrivate) : System.ComponentModel.INotifyPropertyChanged
    {
        public Guid Id { get; } = id;
        public bool IsPrivate { get; } = isPrivate;
        public string Title { get; private set; } = title;
        public bool IsActive { get; private set; }
        public string AutomationId => "Tab_" + Id.ToString("N");
        public string CloseAutomationId => IsActive ? "CloseTab" : "CloseTab_" + Id.ToString("N");
        public string CloseLabel => "关闭标签页 · " + Title;
        public void SetActive(bool value)
        {
            if (IsActive == value) return;
            IsActive = value;
            PropertyChanged?.Invoke(this, new(nameof(IsActive)));
            PropertyChanged?.Invoke(this, new(nameof(CloseAutomationId)));
        }
        public event System.ComponentModel.PropertyChangedEventHandler? PropertyChanged;
        public void Rename(string value)
        {
            if (Title == value) return;
            Title = value;
            PropertyChanged?.Invoke(this, new(nameof(Title)));
            PropertyChanged?.Invoke(this, new(nameof(CloseLabel)));
        }
    }
    readonly ObservableCollection<TabLabel> tabLabels = [];
    Guid? revealedTab;
    int activeLabelIndex = -1;
    bool titlesBound, privateLabelsVisible;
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
    readonly record struct RecoveryEntry(TabState Original, bool Eligible);
    Task<List<RecoveryEntry>?>? initialRecovery;
    RuntimeTab? active;
    sealed record PickerSlot(RuntimeTab Owner, RuntimeTab Tab, long Generation);
    PickerSlot? picker;
    int openingPrivate;
    string? firstPrivateDraft;
    bool refreshing, sessionStarted, restoring, recoverySnapshotReady, clearing, closedWindow, preserveUnreadRecovery;
    bool updatingAddress, updatingEngine, updatingHome;
    long lifecycleGeneration, focusGeneration, networkFocusRequests, tabSelection, privateBlankRequest;
    readonly HashSet<Action> downloadObservers = [];

    // The network menu can keep focus as an InPrivate controller arrives.
    // Editing a verified tab is different: do not even change the tab that
    // owns the shared editors. Track intent, never a copy of the draft.
    long editorIntent;
    bool ChoosingInput => Engine.IsDropDownOpen || Tabs.IsDropDownOpen ||
        CustomPanel.Visibility == Visibility.Visible || onceMenu != null;

    void ClaimEditor()
    {
        editorIntent++;
        focusGeneration++;
    }

    public MainWindow()
    {
        // Overlap file access and JSON validation with WPF/XAML startup.
        // This worker has no UI, runtime, network or persistence capability.
        initialRecovery = BeginRecoveryRead(state);
        InitializeComponent();
#if YNX_WINDOWS_QA
        Title = "YNX Browser · Windows QA 50 · WebView2";
        WalletItem.Visibility = Visibility.Collapsed;
#endif
        Loaded += async (_, _) =>
        {
            FitFirstWindow();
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
        if (Equals(Engine.SelectedItem, Selection?.Engine)) return;
        updatingEngine = true;
        try { Engine.SelectedItem = Selection?.Engine; }
        finally { updatingEngine = false; }
    }

    Guid? engineReturnTab;
    bool engineReturnHome;
    bool WaitingForPrivateEngine => active?.State.Private != true &&
        (openingPrivate != 0 || (active == null && firstPrivateDraft != null));

    // Do not store edits on the last ordinary tab between requesting an
    // InPrivate controller and verifying its profile. With no active tab the
    // existing firstPrivateDraft path can safely retain early input instead.
    const string PrivateEntryPending = "正在验证无痕模式，地址和搜索暂时只读。";
    // A verified controller can become active before its two shared editors
    // have been updated. Keep the old tab's gate closed through that handoff.
    bool privateEditorsPending;
    bool HoldOrdinaryEntry => privateEditorsPending || (openingPrivate != 0 && active?.State.Private == false);

    void UpdateEntryGate()
    {
        if (closedWindow) return;
        bool hold = HoldOrdinaryEntry;
        if (Address.IsReadOnly != hold) Address.IsReadOnly = hold;
        if (HomeInput.IsReadOnly != hold) HomeInput.IsReadOnly = hold;
        if (hold) Security.Text = PrivateEntryPending;
        else if (active != null && Security.Text == PrivateEntryPending)
            Security.Text = Selection == null && active.OnceSearch == null ? UnknownSearch : active.Status;
    }

    void OpenEngineList()
    {
        if (!IsActive || active == null || WaitingForPrivateEngine || FinderIsOpen ||
            BrowserMenu.IsSubmenuOpen || Tabs.IsDropDownOpen || Engine.IsDropDownOpen) return;
        if (CustomPanel.Visibility == Visibility.Visible) { TemplateInput.Focus(); return; }
        if (onceMenu != null || active.OnceSearch != null)
        {
            Security.Text = "请先使用或取消本次搜索引擎，再切换默认引擎。";
            return;
        }
        var owner = active;
        bool home = homeEditor;
        if (!Engine.Focus() || active != owner || !OwnsInput()) return;
        ClaimEditor();
        engineReturnTab = owner.State.Id;
        engineReturnHome = home;
        Engine.IsDropDownOpen = true;
    }

    void EngineListClosed(object? sender, EventArgs e)
    {
        var owner = engineReturnTab;
        engineReturnTab = null;
        if (owner == null || active == null || active.State.Id != owner || !IsActive ||
            WaitingForPrivateEngine || CustomPanel.Visibility == Visibility.Visible ||
            FinderIsOpen || !Engine.IsKeyboardFocusWithin) return;
        ReturnSearchFocus(active, engineReturnHome);
    }

    void EngineChanged(object sender, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (updatingEngine || closedWindow || clearing || Engine.SelectedItem is not string name)
            return;
        if (WaitingForPrivateEngine) { SelectEngine(); return; }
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
        if (WaitingForPrivateEngine) { SelectEngine(); return; }
        ClaimEditor();
        CancelWaiting(active);
        if (active?.State.Private == true)
            active.PrivateSearch = desired;
        else
        {
            try { desired.Write(SearchPath); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
            {
                SelectEngine();
                Security.Text = "未能保存搜索设置，已保留上次的选择。";
                return;
            }
            ordinarySearch = desired;
        }
        SelectEngine();
        CancelCustom(this, new());
        Security.Text = active?.State.Private == true
            ? $"仅此无痕标签 · {desired.Engine} · 未保存到普通设置"
            : $"默认搜索引擎 · {desired.Engine}";
    }

    void EditCustom(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || WaitingForPrivateEngine) return;
        ClaimEditor();
        if (CustomPanel.Visibility == Visibility.Visible)
        {
            if (OwnsInput()) TemplateInput.Focus();
            return;
        }
        CancelWaiting(active);
        TemplateInput.Text = Selection?.Template ?? "";
        CustomPanel.Visibility = Visibility.Visible;
        if (OwnsInput() && TemplateInput.Focus()) TemplateInput.SelectAll();
    }

    void CancelCustom(object sender, RoutedEventArgs e)
    {
        if (CustomPanel.Visibility != Visibility.Collapsed) CustomPanel.Visibility = Visibility.Collapsed;
        if (TemplateInput.Text.Length != 0) TemplateInput.Text = "";
    }

    void DismissCustom(object sender, RoutedEventArgs e)
    {
        if (CustomPanel.Visibility != Visibility.Visible || closedWindow || clearing) return;
        CancelCustom(sender, e);
        if (active != null) ReturnSearchFocus(active, homeEditor);
    }

    void SaveCustom(object sender, RoutedEventArgs e)
    {
        if (CustomPanel.Visibility != Visibility.Visible || closedWindow || clearing || WaitingForPrivateEngine) return;
        string template = TemplateInput.Text.Trim();
        if (!SearchChoice.ValidTemplate(template))
        {
            Security.Text = "请填写 HTTPS 搜索地址，在路径或参数中使用一个 {query}，不要填写账号或密码。";
            return;
        }
        Choose(new("Custom", template));
        if (active != null && CustomPanel.Visibility == Visibility.Collapsed)
            ReturnSearchFocus(active, homeEditor);
    }

    const string UnknownSearch = "Unknown search setting. Choose a provider before searching.";
    sealed record OnceMenu(RuntimeTab Owner, long Generation, bool Home);
    OnceMenu? onceMenu;
    bool homeEditor;

    void RememberSearchField(object sender, RoutedEventArgs e)
    {
        homeEditor = ReferenceEquals(sender, HomeInput);
        // An editor the user entered after opening the guide takes priority.
        if (IsActive && VmHelpPanel.Visibility == Visibility.Visible && active != null &&
            vmGuideOrigin == active.State.Id && (homeEditor || ReferenceEquals(sender, Address)))
            vmGuideReturnTarget = homeEditor ? HomeInput : Address;
    }

    void RenderOnceSearch()
    {
        if (onceMenu != null) return;
        var choice = active?.OnceSearch;
        string hint = choice == null ? "" :
            "本次 · " + (choice.Engine == "Custom" ? "自定义" : choice.Engine) + "    默认设置不变";
        if (OnceHint.Text != hint) OnceHint.Text = hint;
        var visibility = choice == null ? Visibility.Collapsed : Visibility.Visible;
        if (OnceBar.Visibility != visibility) OnceBar.Visibility = visibility;
        if (active != null && Selection == null && (Security.Text == UnknownSearch || Security.Text == active.Status))
            Security.Text = choice == null ? UnknownSearch : active.Status;
    }

    void CloseOnceMenu()
    {
        onceMenu = null;
        OnceOptions.Children.Clear();
        OnceCustom.Visibility = OnceOptions.Visibility = Visibility.Collapsed;
        OnceTemplate.Clear();
    }

    void DropOnceSearch(RuntimeTab tab)
    {
        if (tab.OnceSearch == null && onceMenu?.Owner != tab) return;
        tab.OnceSearch = null;
        if (onceMenu?.Owner == tab) CloseOnceMenu();
        if (active == tab) RenderOnceSearch();
    }

    bool CurrentMenu(OnceMenu menu) =>
        ReferenceEquals(onceMenu, menu) && menu.Owner == active && all.Contains(menu.Owner) &&
        menu.Generation == lifecycleGeneration && !closedWindow && !clearing &&
        (openingPrivate == 0 || menu.Owner.State.Private);

    // Invoke and SelectionItem may reach an inactive WPF window. They may
    // update the tab, but only the current foreground owner may move focus.
    bool OwnsInput()
    {
        if (closedWindow || clearing || !IsActive) return false;
        var window = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        return window != IntPtr.Zero && IsWindowEnabled(window) && GetForegroundWindow() == window;
    }

    void OpenOnceSearch(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || FinderIsOpen) return;
        ClaimEarlyInput(forSearch: true);
        if (active == null || !all.Contains(active) || openingPrivate > 0 && !active.State.Private)
        {
            Security.Text = "请等待当前标签页就绪，再按 Ctrl+K。";
            return;
        }
        if (CustomPanel.Visibility == Visibility.Visible)
        {
            if (OwnsInput()) TemplateInput.Focus();
            Security.Text = "请先保存或取消正在编辑的默认搜索模板。";
            return;
        }
        if (onceMenu is { } current && CurrentMenu(current) && OnceCustom.Visibility == Visibility.Visible)
        {
            if (OwnsInput()) OnceTemplate.Focus(); // Ctrl+K must not erase an unsaved template.
            return;
        }
        // Opening the chooser never resumes a stored address or submits a draft.
        var tab = active;
        CancelWaiting(tab, keepOnce: true);
        ClaimEditor();
        CloseOnceMenu();
        var menu = onceMenu = new OnceMenu(tab, lifecycleGeneration,
            homeEditor && Welcome.Visibility == Visibility.Visible);
        OnceHint.Text = "仅这一次搜索";
        OnceBar.Visibility = OnceOptions.Visibility = Visibility.Visible;
        System.Windows.Controls.Button? focus = null;
        foreach (string name in SearchChoice.Engines)
        {
            var label = name switch { "Custom" => "自定义…", SearchChoice.LocalName => "YNX Search · 本地", _ => name };
            var button = new System.Windows.Controls.Button { Content = label, Tag = name };
            System.Windows.Automation.AutomationProperties.SetAutomationId(button, "SearchOnce" + (name == SearchChoice.LocalName ? "YNXSearch" : name));
            System.Windows.Automation.AutomationProperties.SetName(button, "仅这一次 · " + label);
            button.Click += (_, _) => PickOnceSearch(menu, name);
            OnceOptions.Children.Add(button);
            if (focus == null || name == (tab.OnceSearch ?? Selection)?.Engine) focus = button;
        }
        // An accessibility client can invoke an owned control on an inactive
        // window. Display the choices without taking focus from another app.
        if (focus != null && OwnsInput() && !focus.Focus()) _ = FocusOnceAfterLayout(menu, focus);
    }

    async Task FocusOnceAfterLayout(OnceMenu menu, System.Windows.Controls.Button button)
    {
        var prior = Keyboard.FocusedElement;
        await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Input);
        if (CurrentMenu(menu) && OnceOptions.Visibility == Visibility.Visible && OwnsInput() &&
            !FinderIsOpen && ReferenceEquals(prior, Keyboard.FocusedElement)) button.Focus();
    }

    void PickOnceSearch(OnceMenu menu, string name)
    {
        if (!CurrentMenu(menu) || OnceOptions.Visibility != Visibility.Visible ||
            !SearchChoice.Engines.Contains(name)) return;
        if (name == "Custom")
        {
            OnceOptions.Visibility = Visibility.Collapsed;
            OnceHint.Text = "本次模板 · HTTPS 和 {query}";
            OnceCustom.Visibility = Visibility.Visible;
            OnceTemplate.Text = menu.Owner.OnceSearch?.Engine == "Custom"
                ? menu.Owner.OnceSearch.Template : Selection?.Template ?? "";
            if (OwnsInput())
            {
                OnceTemplate.Focus();
                OnceTemplate.SelectAll();
            }
            return;
        }
        ArmOnceSearch(menu, new SearchChoice(name, ""));
    }

    void ApplyOnceTemplate(object sender, RoutedEventArgs e)
    {
        if (onceMenu is not { } menu || !CurrentMenu(menu) || OnceCustom.Visibility != Visibility.Visible) return;
        var value = OnceTemplate.Text.Trim();
        if (!SearchChoice.ValidTemplate(value))
        {
            OnceHint.Text = "模板无效 · 需 HTTPS 和一个 {query}";
            if (OwnsInput()) OnceTemplate.Focus();
            return;
        }
        ArmOnceSearch(menu, new SearchChoice("Custom", value));
    }

    void OnceTemplateKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        if (!e.IsRepeat) ApplyOnceTemplate(sender, new());
    }

    void ReturnSearchFocus(RuntimeTab tab, bool home)
    {
        if (active != tab || !OwnsInput()) return;
        if (home && Welcome.Visibility == Visibility.Visible) HomeInput.Focus();
        else
        {
            Address.Focus();
            if (tab.Draft == null) Address.SelectAll();
        }
    }

    void ArmOnceSearch(OnceMenu menu, SearchChoice choice)
    {
        if (!CurrentMenu(menu)) return;
        // An offline index has no request template. Every outbound provider
        // still needs a valid HTTPS endpoint before it can be armed.
        if (choice.Engine == SearchChoice.LocalName ? choice.Template.Length != 0 :
            !SearchChoice.ValidTemplate(choice.Endpoint)) return;
        menu.Owner.OnceSearch = choice;
        CloseOnceMenu();
        RenderOnceSearch();
        ReturnSearchFocus(menu.Owner, menu.Home);
    }

    void CancelOnceSearch(object sender, RoutedEventArgs e)
    {
        if (active is not { } tab || closedWindow || clearing || onceMenu == null && tab.OnceSearch == null) return;
        bool home = onceMenu?.Home ?? homeEditor;
        CancelWaiting(tab);
        ReturnSearchFocus(tab, home);
    }

    async Task<CoreWebView2Environment> GetStandardEnvironment()
    {
        // Coalesce simultaneous tab opens without retaining a failed environment.
        // Never use this environment for a private tab or its popup.
        if (ordinaryEnvironment is { } existing)
            return await existing;
#if YNX_WINDOWS_QA
        var folder = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(state)!, "WebView2")).FullName;
#else
        string? folder = null;
#endif
        var pending = ordinaryEnvironment = CoreWebView2Environment.CreateAsync(userDataFolder: folder);
        try { return await pending; }
        catch
        {
            if (ReferenceEquals(ordinaryEnvironment, pending))
                ordinaryEnvironment = null;
            throw;
        }
    }

    // An inactive shortcut launch must not claim the desktop. Offer the
    // initial editor once, only after this very window owns the foreground.
    void OfferFirstAddress(Guid page)
    {
        long generation = lifecycleGeneration, revision = focusGeneration;
        bool Unclaimed() =>
            !closedWindow && !clearing && generation == lifecycleGeneration &&
            !preserveUnreadRecovery && active is { } tab &&
            tab.State.Id == page && !tab.State.Private && tab.State.Url == AddressPolicy.Blank &&
            tab.LivePage == null && tab.Saved == null && tab.WaitingTarget == null &&
            tab.Draft == null && tab.OnceSearch == null && !tab.ExplicitNavigationRequested &&
            focusGeneration == revision && tabSelection == 1 && networkFocusRequests == 0 &&
            privateBlankRequest == 0 && openingPrivate == 0 && !HoldOrdinaryEntry &&
            !FinderIsOpen && !BrowserMenu.IsSubmenuOpen && !Tabs.IsDropDownOpen && !Engine.IsDropDownOpen &&
            VmHelpPanel.Visibility != Visibility.Visible && CustomPanel.Visibility != Visibility.Visible &&
            onceMenu == null && Welcome.Visibility == Visibility.Visible &&
            Address.IsVisible && !Address.IsReadOnly && Address.Text.Length == 0 && HomeInput.Text.Length == 0 &&
            (Keyboard.FocusedElement == null || ReferenceEquals(Keyboard.FocusedElement, this));
        void FocusIfIdle()
        {
            if (Mouse.Captured == null && Mouse.LeftButton == MouseButtonState.Released &&
                Mouse.RightButton == MouseButtonState.Released && OwnsInput()) Address.Focus();
        }
        if (!Unclaimed()) return;
        if (OwnsInput()) { FocusIfIdle(); return; }
        Activated += FirstActivation;
        async void FirstActivation(object? sender, EventArgs args)
        {
            Activated -= FirstActivation;
            bool left = false;
            void Leave(object? s, EventArgs e) => left = true;
            Deactivated += Leave;
            // Let WPF deliver the user's original click or control choice.
            try { await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Input); }
            finally { Deactivated -= Leave; }
            if (!left && Unclaimed() && OwnsInput()) FocusIfIdle();
        }
    }

    RuntimeTab StartStandardTab(bool startup = false)
    {
        // Publish the editable tab synchronously. Address edits received while
        // reading the old session own a new tab, never a saved address.
        var tab = new RuntimeTab(new(Guid.NewGuid(), AddressPolicy.Blank, "New tab", false))
        {
            Status = Starting,
            Draft = active == null && all.Count == 0 && firstPrivateDraft == null && Address.Text.Length != 0 ? Address.Text : null
        };
        all.Add(tab);
        Show(tab.State.Id);
        if (startup) OfferFirstAddress(tab.State.Id);
        else if (IsActive && !VmGuideHasFocus && tab.Draft == null) FocusAddress(this, new());
        tab.Startup = StartLocalTab(tab);
        return tab;
    }

    void ClaimEarlyInput(bool forSearch = false)
    {
        // Restore starts only after the persisted search selection has been
        // resolved. Never route input through an assumed default provider.
        if (active == null && all.Count == 0 && openingPrivate == 0 && firstPrivateDraft == null &&
            restoring && !recoverySnapshotReady &&
            !clearing && !closedWindow && (forSearch || Address.Text.Length != 0))
            StartStandardTab();
    }

    async Task Open(string url, bool privacy, bool startup = false)
    {
        if (closedWindow || clearing)
            return;
        if (!AddressPolicy.CanOpen(url))
        {
            Security.Text = AddressPolicy.HasOnion(url) ? AddressPolicy.OnionWarning : "This address is unavailable in the ordinary browser.";
            return;
        }
        if (!privacy && url == AddressPolicy.Blank)
        {
            await StartStandardTab(startup).Startup;
            return;
        }
        bool modeHadFocus = NetworkModeButton.IsKeyboardFocused;
        long networkRequest = networkFocusRequests;
        long selection = tabSelection;
        bool privateBlank = privacy && url == AddressPolicy.Blank;
        // A background request does not acquire a right to focus when the
        // private controller finishes after the user selects another field.
        bool requestedFocus = privateBlank && OwnsInput();
        long request = privateBlank ? ++privateBlankRequest : 0;
        long editor = editorIntent;
        var id = Guid.NewGuid();
        var runtime = new RuntimeTab(new(id, AddressPolicy.Blank, privacy ? "Private tab" : "New tab", privacy))
        {
            PrivateSearch = privacy ? ordinarySearch : null,
            Status = privacy ? "本机无痕 · 独立临时资料，仍使用普通网络" : "就绪"
        };
        var generation = lifecycleGeneration;
        if (privacy) openingPrivate++;
        try
        {
            try
            {
                if (privacy)
                {
                    UpdateEntryGate();
                    UpdateReopenItem();
                }
                await Attach(runtime, () => !closedWindow && !clearing && generation == lifecycleGeneration);
            }
            catch
            {
                Retire(runtime);
                throw;
            }
            if (runtime.Engine != EngineState.Available)
            {
                Retire(runtime);
                return;
            }
            if (privateBlank && request == privateBlankRequest && firstPrivateDraft != null)
            {
                runtime.Draft = firstPrivateDraft;
                firstPrivateDraft = null;
            }
            all.Add(runtime);
            // The existing InPrivate editor stays writable while another
            // controller is prepared. Keep the verified new tab in the
            // background rather than clearing a chooser or moving a draft.
            if (privateBlank && (request != privateBlankRequest || tabSelection != selection ||
                (active?.State.Private == true && (editor != editorIntent || ChoosingInput))))
            {
                runtime.View.Visibility = Visibility.Collapsed;
                Refresh();
                return;
            }
            Show(id);
        }
        finally
        {
            if (privacy)
            {
                openingPrivate--;
                UpdateEntryGate();
                UpdateReopenItem();
            }
        }
        if (url != AddressPolicy.Blank)
        {
            try { runtime.View.CoreWebView2.Navigate(url); }
            catch
            {
                all.Remove(runtime);
                Retire(runtime);
                if (active == runtime) active = null;
                if (all.Count > 0) Show((active ?? all[^1]).State.Id);
                else Refresh();
                throw;
            }
        }
        // A private controller may complete after the user entered the
        // network menu. Do not move focus back to the address field then.
        else if (requestedFocus && !VmGuideHasFocus && networkRequest == networkFocusRequests &&
            (modeHadFocus || !NetworkModeButton.IsKeyboardFocused) &&
            active == runtime && runtime.Draft == null)
            FocusAddress(this, new());
    }

    const string Starting = "正在启动网页组件，可先输入网址或搜索。";
    const string Preparing = "正在准备网页标签页…";
    const string Paused = "已暂停保存的网址，按 Enter 主动打开。";
    const string Waiting = "网页组件就绪后打开本次提交；编辑或按停止可取消。";
    const string Stopped = "已停止加载。";
    const string UnsupportedScheme = "Only HTTP and HTTPS navigation is available.";

    static WebView2 NewView()
    {
        var view = new WebView2 { Visibility = Visibility.Hidden };
        System.Windows.Automation.AutomationProperties.SetAutomationId(view, "WebContent");
        return view;
    }

    void CancelWaiting(RuntimeTab? tab, bool cancelRestore = true, bool keepOnce = false)
    {
        if (tab == null) return;
        if (tab.State.Id == onionOrigin) WithdrawOnionNotice();
        if (!keepOnce) DropOnceSearch(tab);
        if (cancelRestore && tab.ResumeOnSelection)
        {
            tab.ResumeOnSelection = false;
            SetStatus(tab, Paused);
        }
        if (tab.WaitingTarget == null) return;
        tab.WaitingTarget = null;
        UpdateNavigationButton(tab);
        if (tab.Status == Waiting) SetStatus(tab, tab.Saved == null ? Starting : Paused);
    }

    void ResumeIfSelected(RuntimeTab tab)
    {
        if (!tab.ResumeOnSelection || tab.Saved is not { } saved || tab.Engine != EngineState.Available ||
            tab.State.Private || saved.Private || tab != active || closedWindow || clearing || tab.Draft != null ||
            !pendingRestore.TryGetValue(tab.State.Id, out var pending) || pending != saved) return;
        tab.ResumeOnSelection = false; // consume before callbacks, even if Navigate throws
        if (!AddressPolicy.IsWeb(saved.Url))
        {
            SetStatus(tab, "This saved address is unavailable in the ordinary browser.");
            return;
        }
        SetStatus(tab, "正在加载保存的网页…");
        ExplicitNavigation(tab, () => tab.View.CoreWebView2.Navigate(saved.Url));
    }

    async Task StartLocalTab(RuntimeTab tab)
    {
        // A clear cancels the target but leaves a never-navigated controller usable.
        bool Live() => !closedWindow && (all.Contains(tab) || picker?.Tab == tab);
        // Give WPF a paint/input turn before the synchronous part of the
        // runtime loader. Both creation and callbacks stay on its UI thread.
        await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Background);
        if (!Live()) return;
        if (active != tab && tab.ResumeOnSelection)
        {
            tab.Engine = EngineState.Deferred;
            return;
        }
        try { await Attach(tab, Live); }
        catch
        {
            // A closed tab already retired its controller. Keep a failed tab's draft
            // local and require a new, explicit submit to create another controller.
            if (!Live()) return;
            tab.WaitingTarget = null;
            tab.Engine = EngineState.Failed;
            tab.ResumeOnSelection = false;
            // This tab remains active. A failed controller has received no
            // request. Keep the explicit provider, never the pending target.
            Retire(tab, preserveSearch: active == tab);
            SetStatus(tab, "WebView2 could not start. Check the runtime and press Enter to retry.");
            return;
        }
        if (!Live()) return;
        var target = tab.WaitingTarget;
        tab.WaitingTarget = null;
        UpdateNavigationButton(tab);
        if (tab.Status is Starting or Preparing or Waiting)
        {
            tab.Status = "就绪";
            if (active == tab && Selection != null && (Security.Text is Starting or Preparing or Waiting))
                Security.Text = tab.Status;
        }
        if (target != null && active == tab && !clearing)
            NavigateSubmitted(tab, target);
        else ResumeIfSelected(tab);
    }

    bool ObserveSource(RuntimeTab tab, string source)
    {
        // Reuse only the exact live source of this controller. A submitted
        // address, a stored tab or an earlier redirect cannot supply identity.
        if (tab.State.Url == source) return source == AddressPolicy.Blank || tab.LivePage != null;
        Uri? page = null;
        if (source != AddressPolicy.Blank)
        {
            if (!AddressPolicy.TryWeb(source, out page)) return false;
            tab.Saved = null;
            tab.ReviewAddress = null;
        }
        if (tab.State.Id == onionOrigin) WithdrawOnionNotice();
        tab.LivePage = page;
        // A changed live source retires the previous title, even if a later
        // redirect returns to the old URL. Recovery still points to the last
        // completed document. Never label a pending page with a draft or query.
        tab.TitleUrl = null;
        string fallback = page?.IdnHost ?? (tab.State.Private ? "Private tab" : "New tab");
        tab.State = tab.State with { Url = source, Title = fallback };
        return true;
    }

    // A successful HTTP response can still be followed by window.stop() or
    // a transport failure. Never infer success (or a user action) from HTTP alone.
    static string? NavigationFailure(CoreWebView2NavigationCompletedEventArgs e, bool stopRequested)
    {
        bool success = e.IsSuccess;
        int http;
        try { http = e.HttpStatusCode; }
        catch (NotImplementedException) { http = 0; } // Older WebView2 runtime.
        if (success && http is not (>= 400 and <= 599)) return null;
        var error = success ? WebError.Unknown : e.WebErrorStatus;
        if (error is WebError.OperationCanceled or WebError.ConnectionAborted)
            return stopRequested ? Stopped : error == WebError.OperationCanceled ? "加载已取消。" : "加载已中断。";
        if (error is WebError.CertificateCommonNameIsIncorrect or WebError.CertificateExpired or
            WebError.CertificateRevoked or WebError.CertificateIsInvalid or WebError.ClientCertificateContainsErrors)
            return "证书验证失败，无法建立安全连接。";
        if (http is >= 400 and <= 599)
            return http switch
            {
                401 => "网站要求登录（HTTP 401）。",
                403 => "网站拒绝访问（HTTP 403）。",
                404 => "网页不存在（HTTP 404）。",
                407 => "代理服务器要求身份验证（HTTP 407）。",
                429 => "请求过于频繁（HTTP 429），请稍后重试。",
                >= 500 => $"服务器出错（HTTP {http}），请稍后重试。",
                _ => $"网站未接受请求（HTTP {http}）。"
            };
        return error switch
        {
            WebError.HostNameNotResolved => "无法解析域名，请检查网址和网络连接。",
            WebError.Disconnected => "网络已断开，请检查网络连接。",
            WebError.Timeout => "连接超时，请稍后重试。",
            WebError.ConnectionReset => "连接已重置，请稍后重试。",
            WebError.ServerUnreachable or WebError.CannotConnect => "无法连接到网站，请检查网络连接或稍后重试。",
            WebError.ErrorHttpInvalidServerResponse => "网站返回了无效响应。",
            WebError.RedirectFailed => "网页重定向失败。",
            WebError.ValidAuthenticationCredentialsRequired => "网站要求登录。",
            WebError.ValidProxyAuthenticationRequired => "代理服务器要求身份验证。",
            _ => "导航未完成，请核对网址后再重试。"
        };
    }

    async Task Attach(RuntimeTab runtime, Func<bool> live, CoreWebView2Environment? popupEnvironment = null)
    {
        var privacy = runtime.State.Private;
        var id = runtime.State.Id;
        var folder = privacy ? Path.Combine(Path.GetTempPath(), "ynx-private", id.ToString("N")) : null;
        bool cold = !privacy && popupEnvironment == null && ordinaryEnvironment == null && runtime.Status == Starting;
        // Start the runtime first. Build its WPF host while the async environment
        // request is in flight, after the local UI has had a chance to paint.
        var environment = privacy ? CoreWebView2Environment.CreateAsync(userDataFolder: folder)
            : popupEnvironment == null ? GetStandardEnvironment() : Task.FromResult(popupEnvironment);
        WebView2 view;
        try
        {
            if (cold)
            {
                // Native loader startup and HwndHost creation can both do
                // synchronous work. Service pending input between them while
                // the environment is in flight, without delaying warm tabs.
                await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Background);
                if (!live())
                {
                    try { await environment; } catch { }
                    return;
                }
            }
            view = runtime.CreatedView = NewView();
            ViewHost.Children.Add(view);
        }
        catch
        {
            try { await environment; } catch { }
            throw;
        }
        var env = await environment;
        if (!live()) return;
        if (!privacy && runtime.Status == Starting)
        {
            runtime.Status = Preparing;
            if (active == runtime && Security.Text == Starting) Security.Text = Preparing;
        }
        if (cold)
        {
            // This remains on the STA dispatcher. Give pending edits/Stop/close
            // precedence over entering the synchronous part of controller setup.
            await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Background);
            if (!live()) return;
        }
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
        if (runtime.PickerProfile != null && !PristinePicker(runtime))
            throw new InvalidOperationException("The prepared controller no longer matches its profile.");
        view.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
        view.CoreWebView2.NavigationStarting += (_, e) =>
        {
            if (closedWindow || clearing || !all.Contains(runtime))
            {
                // An unassigned picker controller cannot open any document.
                if (picker?.Tab == runtime) runtime.RendererStopped = true;
                e.Cancel = true;
                return;
            }
            var navigation = e.NavigationId;
            bool redirected = e.IsRedirected;
            bool pending = runtime.PendingNavigationGenerations.TryGetValue(navigation, out var generation);
            // A redirect continues one open request. Never let a stopped,
            // superseded or settled ID reclaim a tab, even to show its warning.
            if ((redirected && !pending) || (pending && (generation != lifecycleGeneration ||
                runtime.NavigationId != navigation || runtime.StopRequestedFor == navigation)))
            {
                e.Cancel = true;
                return;
            }
            runtime.CompletedForReopen = null;
            var requested = e.Uri;
            if (!AddressPolicy.CanOpen(requested))
            {
                e.Cancel = true;
                runtime.ExplicitNavigationRequested = false;
                SetStatus(runtime, AddressPolicy.HasOnion(requested) ? AddressPolicy.OnionWarning : UnsupportedScheme);
                return;
            }
            if (runtime.State.Id == onionOrigin) WithdrawOnionNotice();
            if (!redirected)
            {
                runtime.PendingNavigationGenerations[navigation] = lifecycleGeneration;
                if ((runtime.OnceSearch != null || onceMenu?.Owner == runtime) &&
                    !runtime.ExplicitNavigationRequested && e.IsUserInitiated)
                    DropOnceSearch(runtime);
                CancelPopups(runtime);
                runtime.StopRequestedFor = null;
                runtime.NavigationId = navigation;
                runtime.NavigationGeneration = lifecycleGeneration;
                runtime.NavigationCanRecord = runtime.CanRecordNavigation || runtime.ExplicitNavigationRequested || e.IsUserInitiated;
                runtime.ExplicitNavigationRequested = false;
            }
            SetStatus(runtime, "正在加载…");
        };
        view.CoreWebView2.SourceChanged += (_, _) =>
        {
            // SourceChanged carries no navigation ID. After a renderer failure,
            // wait for a new allowed NavigationStarting before taking its source.
            if (closedWindow || clearing || !all.Contains(runtime) || runtime.NavigationGeneration != lifecycleGeneration ||
                (runtime.RendererStopped && runtime.NavigationId == null))
                return;
            // The live source, never a requested URL or the previous tab's
            // selection, is the visible page identity while resources load.
            var source = view.CoreWebView2.Source;
            if (runtime.State.Url == source || !ObserveSource(runtime, source)) return;
            UpdateTitle(runtime);
            if (active == runtime) Present(runtime);
        };
        view.CoreWebView2.NavigationCompleted += (_, e) =>
        {
            var navigation = e.NavigationId;
            // NavigationId remains the live document identity after completion.
            // Only an outstanding start can publish its terminal result, once.
            if (!runtime.PendingNavigationGenerations.Remove(navigation, out var generation) ||
                generation != lifecycleGeneration || closedWindow || clearing || !all.Contains(runtime) ||
                runtime.NavigationId != navigation || runtime.NavigationGeneration != lifecycleGeneration)
                return;
            var failure = NavigationFailure(e, runtime.StopRequestedFor == navigation);
            runtime.StopRequestedFor = null;
            // A policy-cancelled redirect completes under the original navigation ID.
            if (failure != null && runtime.Status is AddressPolicy.OnionWarning or UnsupportedScheme)
                failure = runtime.Status;
            var source = view.CoreWebView2.Source;
            bool sameSource = runtime.State.Url == source;
            if (!ObserveSource(runtime, source))
            {
                if (failure != null) SetStatus(runtime, failure);
                else UpdateNavigationButton(runtime);
                return;
            }
            bool success = failure == null;
            if (success) runtime.RendererStopped = false;
            var page = runtime.LivePage;
            // On failure WebView2 can still expose the preceding document's title.
            string title = page == null ? (runtime.State.Private ? "Private tab" : "New tab")
                : success ? view.CoreWebView2.DocumentTitle : page.IdnHost;
            if (string.IsNullOrWhiteSpace(title)) title = page!.IdnHost;
            runtime.TitleUrl = success ? page?.AbsoluteUri : null;
            if (runtime.State.Title != title) runtime.State = runtime.State with { Title = title };
            runtime.Status = failure ?? (page == null ? "就绪" : page.Scheme == "https"
                ? "HTTPS · 证书由网页组件校验" : "HTTP · 未加密连接");
            if (success && source != AddressPolicy.Blank && runtime.NavigationCanRecord)
            {
                if (!runtime.State.Private)
                {
                    runtime.Recovery = runtime.State;
                    runtime.CompletedForReopen = navigation;
                    pendingRestore.Remove(runtime.State.Id);
                    if (!recoveryOrder.Contains(runtime.State.Id))
                        recoveryOrder.Add(runtime.State.Id);
                    SaveNavigation(runtime);
                }
                runtime.CanRecordNavigation = true;
            }
            UpdateTitle(runtime);
            if (active != runtime) return;
            // SourceChanged (or selecting this tab) has already presented the
            // live document. Reconcile only completion controls and the editor,
            // including a same-address submit which can normalize the text.
            if (sameSource && page != null && runtime.Engine == EngineState.Available &&
                view.Visibility == Visibility.Visible && Welcome.Visibility == Visibility.Collapsed)
            {
                UpdateNavigationButton(runtime);
                PresentStatusAndEditors(runtime);
            }
            else Present(runtime);
        };
        view.CoreWebView2.ProcessFailed += (_, _) =>
        {
            runtime.RendererStopped = true;
            runtime.CompletedForReopen = null;
            if (closedWindow || !all.Contains(runtime)) return;
            CancelWaiting(runtime);
            runtime.NavigationId = null;
            CancelPopups(runtime);
            SetStatus(runtime, "网页组件已停止，请核对网址后重新打开或刷新。");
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
                if (downloadReviewOpen)
                {
                    SetStatus(runtime, "请先完成当前保存操作，再点一次下载链接。");
                    return;
                }
                bool Live() => !closedWindow && !clearing && all.Contains(runtime) &&
                    !runtime.RendererStopped && started == lifecycleGeneration;
                if (!Live()) return;
                string proposed = e.ResultFilePath;
                string? destination;
                downloadReviewOpen = true;
                try
                {
                    destination = DownloadReviewWindow.Review(this, from, proposed, runtime.State.Private);
                }
                finally { downloadReviewOpen = false; }
                if (destination is null || !Live()) return;
                if (!string.Equals(proposed, destination, StringComparison.Ordinal))
                {
                    if (!DownloadTarget.Fresh(proposed, destination))
                    {
                        SetStatus(runtime, "位置已更改或名称已被占用。请重新选择文件。");
                        return;
                    }
                    e.ResultFilePath = destination;
                }
                if (!Live()) return;
                // Preserve the native WebView2 transfer and its progress, cancel
                // and resume controls. Never replay this request with HttpClient.
                if (!runtime.State.Private)
                    WatchOrdinaryDownload(transfer, runtime, started);
                e.Cancel = false;
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or UriFormatException or ArgumentException or IOException or UnauthorizedAccessException or NotSupportedException)
            { if (!closedWindow && all.Contains(runtime)) SetStatus(runtime, "无法开始下载。请检查保存位置，再试一次。"); }
        };
        view.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true; // never let WebView2 open an unmanaged fallback window
            if (runtime.CanRecordNavigation || e.IsUserInitiated) _ = OpenPopup(runtime, e);
        };
        runtime.Engine = EngineState.Available;
        // The controller needed a measured host during initialization. It can
        // now leave layout while inactive, without detaching or suspending it.
        if (active != runtime && (all.Contains(runtime) || picker?.Tab == runtime))
            view.Visibility = Visibility.Collapsed;
    }

    static void CancelPopups(RuntimeTab tab)
    {
        if (tab.PendingWindows.Count == 0) return;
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
            if (abandoned != null) Retire(abandoned);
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
                privacy ? "Private tab" : "New tab", privacy))
            {
                PrivateSearch = privacy ? source.PrivateSearch : null,
                Status = privacy ? "本机无痕 · 独立临时资料，仍使用普通网络" : "就绪"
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
            // Deliver the requested window to its verified profile, but keep
            // the user's newer keyboard destination and its tab in front.
            if (active == source && focusGeneration == focus && source.Draft == null &&
                !ChoosingInput && !BrowserMenu.IsSubmenuOpen && !FinderIsOpen &&
                !NetworkModeButton.IsKeyboardFocused && !VmGuideHasFocus)
                Show(tab.State.Id);
            else
            {
                tab.View.Visibility = Visibility.Collapsed;
                Refresh();
            }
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

    void Retire(RuntimeTab tab, bool preserveSearch = false)
    {
        if (!preserveSearch) DropOnceSearch(tab);
        if (tab.CreatedView is not { } view) return;
        tab.CreatedView = null;
        ViewHost.Children.Remove(view);
        if (tab.State.Private)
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

    // An explicit open of the tab picker is the only preparation trigger.
    // The slot belongs to no saved tab, has no URL and is never persisted.
    void PickerOpened(object? sender, EventArgs args)
    {
        if (closedWindow || clearing || picker != null || active is not { } owner ||
            owner.Engine != EngineState.Available || owner.RendererStopped || owner.State.Private ||
            ordinaryEnvironment is not { IsCompletedSuccessfully: true } ||
            !all.Any(t => t.Engine == EngineState.Deferred && t.ResumeOnSelection && t.Saved != null))
            return;
        try
        {
            var profile = owner.View.CoreWebView2?.Profile;
            if (profile == null || profile.IsInPrivateModeEnabled) return;
            var name = profile.ProfileName;
            if (string.IsNullOrEmpty(name)) return;
            var blank = new RuntimeTab(new(Guid.NewGuid(), AddressPolicy.Blank, "New tab", false))
            {
                Status = Starting, PickerProfile = name
            };
            picker = new(owner, blank, lifecycleGeneration);
            blank.Startup = StartLocalTab(blank);
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
        { DiscardPicker(); }
    }

    void PickerClosed(object? sender, EventArgs args) => DiscardPicker();

    void DiscardPicker()
    {
        if (picker is not { } old) return;
        picker = null;
        Retire(old.Tab);
    }

    static bool PristinePicker(RuntimeTab tab)
    {
        if (tab.RendererStopped || tab.State.Private || tab.NavigationId != null || tab.LivePage != null ||
            tab.CreatedView == null || string.IsNullOrEmpty(tab.PickerProfile)) return false;
        var core = tab.View.CoreWebView2;
        return core != null && core.Profile is { } profile && !profile.IsInPrivateModeEnabled &&
            profile.ProfileName == tab.PickerProfile && core.Source is "" or AddressPolicy.Blank;
    }

    RuntimeTab SelectFromPicker(RuntimeTab selected)
    {
        if (picker is not { } slot) return selected;
        if (closedWindow || clearing || selected.Engine != EngineState.Deferred || selected.State.Private ||
            !selected.ResumeOnSelection || selected.Saved == null || selected.CreatedView != null ||
            selected.Draft != null || slot.Owner != active || slot.Generation != lifecycleGeneration)
        {
            DiscardPicker();
            return selected;
        }
        var tab = slot.Tab;
        bool valid = false;
        try
        {
            var ownerProfile = slot.Owner.View.CoreWebView2?.Profile;
            valid = ownerProfile != null && !slot.Owner.RendererStopped && !slot.Owner.State.Private && !ownerProfile.IsInPrivateModeEnabled &&
                ownerProfile.ProfileName == tab.PickerProfile && !tab.RendererStopped &&
                (tab.Engine == EngineState.Starting || (tab.Engine == EngineState.Available && PristinePicker(tab)));
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
        { }
        if (!valid)
        {
            DiscardPicker();
            selected.Engine = EngineState.Failed;
            selected.ResumeOnSelection = false;
            selected.Status = "Could not verify the prepared tab. Review the saved address and press Enter to retry.";
            return selected;
        }

        // Claim an already-started controller, including one still in flight.
        // Attach verifies its expected profile before publishing Available.
        // The normal ResumeIfSelected checks still own the only saved request.
        picker = null;
        tab.State = selected.State;
        tab.Saved = selected.Saved;
        tab.ResumeOnSelection = selected.ResumeOnSelection;
        all[all.IndexOf(selected)] = tab;
        return tab;
    }

    void Show(Guid id)
    {
        var item = all.First(x => x.State.Id == id);
        bool switched = active != item;
        bool resetUndo = switched && (item.State.Private || active?.State.Private == true ||
            (active == null && firstPrivateDraft != null));
        if (switched)
        {
            tabSelection++;
            engineReturnTab = null;
            DismissTabFinder();
            item = SelectFromPicker(item);
            focusGeneration++;
            CancelCustom(this, new());
            // An unsubmitted choice belongs to its own tab. A queued request
            // is cancelled when leaving and cannot be replayed on selection.
            if (onceMenu != null) CloseOnceMenu();
            homeEditor = false;
            CancelWaiting(active, cancelRestore: false, keepOnce: active?.WaitingTarget == null);
            if (active?.Engine == EngineState.Available) active.View.Visibility = Visibility.Collapsed;
            if (item.State.Private && HoldOrdinaryEntry) privateEditorsPending = true;
            active = item;
            RenderOnceSearch();
        }
        bool start = item.Engine == EngineState.Deferred && !closedWindow && !clearing;
        if (start)
        {
            item.Engine = EngineState.Starting;
            item.Status = Starting;
        }
        Refresh();
        SelectEngine();
        Present(item);
        if (resetUndo || privateEditorsPending) ResetSharedEditorUndo();
        if (privateEditorsPending && active == item && !closedWindow && !clearing)
        {
            // Refresh runs before Present. Never signal IsReadOnly=false on
            // either field until both have the new text and no old undo stack.
            privateEditorsPending = false;
            UpdateEntryGate();
        }
        if (switched && item.ReviewAddress != null && !clearing && !closedWindow) FocusAddress(this, new());
        if (start) item.Startup = StartLocalTab(item);
        else ResumeIfSelected(item);
    }

    void UpdateNavigationButton(RuntimeTab item)
    {
        if (closedWindow || item != active) return;
        // The latest completed navigation ID is also a document identity. Its
        // membership in the current generation determines whether it is busy.
        var pending = item.WaitingTarget != null ||
            (item.NavigationId is ulong id && item.PendingNavigationGenerations.TryGetValue(id, out var generation) &&
             generation == lifecycleGeneration);
        if (item.ReviewAddress != null) ReviewOpenButton.IsEnabled = !pending;
        var next = pending ? StopButton : ReloadButton;
        var previous = pending ? ReloadButton : StopButton;
        if (next.Visibility == Visibility.Visible && previous.Visibility == Visibility.Collapsed) return;
        bool focused = previous.IsKeyboardFocused;
        previous.Visibility = Visibility.Collapsed;
        next.Visibility = Visibility.Visible;
        if (focused && next.IsVisible && OwnsInput()) next.Focus();
    }

    void Present(RuntimeTab item)
    {
        if (closedWindow || active != item) return;
        UpdateNavigationButton(item);
        ShowPendingDownloads();
        bool blank = item.State.Url == AddressPolicy.Blank;
        var visible = blank ? Visibility.Hidden : Visibility.Visible;
        if (item.Engine == EngineState.Available && item.View.Visibility != visible)
            item.View.Visibility = visible;
        var welcome = blank ? Visibility.Visible : Visibility.Collapsed;
        if (Welcome.Visibility != welcome) Welcome.Visibility = welcome;
        bool review = blank && !item.State.Private && item.ReviewAddress != null;
        if (review || ReviewOpenButton.Visibility != Visibility.Collapsed)
        {
            ReviewOpenButton.Tag = review ? item.State.Id : null;
            ReviewOpenButton.Visibility = review ? Visibility.Visible : Visibility.Collapsed;
            HomeSubmitButton.Visibility = review ? Visibility.Collapsed : Visibility.Visible;
        }
        if (blank)
        {
            string hint = item.State.Private
                ? "无痕仅隔离本机浏览资料，仍使用普通网络；Tor 和 Nym 在独立窗口中使用。"
                : review ? "刚关闭的普通网页。核对网址后按 Enter 或选择“打开网址”。不会重发原表单。"
                : item.Saved != null ? "这是保存的网址。可按停止取消待加载页面，或按 Enter 主动打开。"
                : "";
            if (WelcomeText.Text != hint) WelcomeText.Text = hint;
            WelcomeText.Visibility = hint.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }
        string site = item.LivePage?.IdnHost ?? (review ? "待确认网址" : item.Saved != null ? "已保存的地址" : "新标签页");
        string identity = (item.State.Private ? "本机无痕（普通网络） · " : "普通网络 · ") + site;
        if (Identity.Text != identity) Identity.Text = identity;
        string mode = item.State.Private ? "无痕 · 普通网络" : "普通网络";
        if (ModeLabel.Text != mode) ModeLabel.Text = mode;
        PresentStatusAndEditors(item);
    }

    void PresentStatusAndEditors(RuntimeTab item)
    {
        string status = Selection is null && item.OnceSearch is null
            ? UnknownSearch : item.Status;
        if (HoldOrdinaryEntry) status = PrivateEntryPending;
        if (Security.Text != status) Security.Text = status;
        RenderEditors(item);
    }

    void RenderEditors(RuntimeTab item)
    {
        bool blank = item.State.Url == AddressPolicy.Blank;
        string text = item.Draft ?? item.ReviewAddress?.AbsoluteUri ?? item.Saved?.Url ?? (blank ? "" : item.State.Url);
        if (Address.Text != text)
        {
            updatingAddress = true;
            try { Address.Text = text; }
            finally { updatingAddress = false; }
        }
        SyncHomeInput(blank ? text : "");
    }

    // WPF stores undo and redo on the two shared controls, not in RuntimeTab.
    // Clear both after replacing the text, including equal-valued drafts.
    // Leave ordinary same-tab editing and pre-existing disabled settings alone.
    void ResetSharedEditorUndo()
    {
        if (Address.IsUndoEnabled)
        {
            Address.IsUndoEnabled = false;
            Address.IsUndoEnabled = true;
        }
        if (HomeInput.IsUndoEnabled)
        {
            HomeInput.IsUndoEnabled = false;
            HomeInput.IsUndoEnabled = true;
        }
    }

    void SyncHomeInput(string text)
    {
        if (HomeInput.Text == text) return;
        updatingHome = true;
        try { HomeInput.Text = text; }
        finally { updatingHome = false; }
    }

    void AddressEdited(object s, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (updatingAddress) return;
        ApplyAddressDraft();
    }

    void ApplyAddressDraft()
    {
        if (HoldOrdinaryEntry && active is { } ordinary)
        {
            // Read-only blocks normal typing. Also reject delayed TextChanged
            // and programmatic assignments without mutating the old draft.
            RenderEditors(ordinary);
            Security.Text = PrivateEntryPending;
            return;
        }
        // Input before the first private profile is verified is never a
        // Standard draft. A failed request leaves it only in this window.
        if (active == null && (openingPrivate > 0 || firstPrivateDraft != null))
        {
            firstPrivateDraft = Address.Text.Length == 0 ? null : Address.Text;
            return;
        }
        ClaimEarlyInput();
        if (active == null) return;
        CancelWaiting(active, keepOnce: true);
        ClaimEditor();
        // Editing a pending address retires its confirmation UI immediately.
        // The edited text now belongs solely to this tab's normal draft.
        bool editedReview = active.ReviewAddress is { } review && Address.Text != review.AbsoluteUri;
        if (editedReview)
        {
            active.ReviewAddress = null;
            if (active.Status == ReviewStatus) active.Status = "就绪";
        }
        string original = active.ReviewAddress?.AbsoluteUri ?? active.Saved?.Url ??
            (active.State.Url == AddressPolicy.Blank ? "" : active.State.Url);
        active.Draft = Address.Text == original ? null : Address.Text;
        if (editedReview) { UpdateTitle(active); Present(active); }
        else if (active.State.Url == AddressPolicy.Blank) SyncHomeInput(Address.Text);
    }

    void SetStatus(RuntimeTab item, string status)
    {
        item.Status = status;
        UpdateNavigationButton(item);
        if (HoldOrdinaryEntry) return;
        if (!closedWindow && active == item && Security.Text != status) Security.Text = status;
    }

    void Refresh(bool rebuild = false)
    {
        UpdateEntryGate();
        if (active == null) ShowPendingDownloads();
        refreshing = true;
        try
        {
            // Preserve the ComboBox binding and selection on navigation callbacks.
            if (!titlesBound)
            {
                Tabs.ItemsSource = tabTitles;
                TabStrip.ItemsSource = tabLabels;
                titlesBound = true;
            }
            // Selection alone cannot change every title. Changes to one
            // loaded document are handled by UpdateTitle instead.
            bool showPrivate = active?.State.Private == true;
            if (rebuild || tabTitles.Count != all.Count || showPrivate != privateLabelsVisible)
            {
                privateLabelsVisible = showPrivate;
                while (tabTitles.Count > all.Count) tabTitles.RemoveAt(tabTitles.Count - 1);
                while (tabLabels.Count > all.Count) tabLabels.RemoveAt(tabLabels.Count - 1);
                for (int i = 0; i < all.Count; i++)
                {
                    string title = TabTitle(all[i]);
                    if (i == tabTitles.Count) tabTitles.Add(title);
                    else if (tabTitles[i] != title) tabTitles[i] = title;
                    if (i == tabLabels.Count) tabLabels.Add(new TabLabel(all[i].State.Id, title, all[i].State.Private));
                    else if (tabLabels[i].Id != all[i].State.Id) tabLabels[i] = new TabLabel(all[i].State.Id, title, all[i].State.Private);
                    else tabLabels[i].Rename(title);
                }
            }
            if (Tabs.Tag is not int count || count != all.Count) Tabs.Tag = all.Count;
            int selected = active == null ? -1 : all.IndexOf(active);
            // Refresh only replaces labels in place or trims the tail. A
            // rebuilt strip can contain a new label at the same selected slot.
            if (activeLabelIndex != selected && activeLabelIndex >= 0 && activeLabelIndex < tabLabels.Count)
                tabLabels[activeLabelIndex].SetActive(false);
            if (selected >= 0) tabLabels[selected].SetActive(true);
            activeLabelIndex = selected;
            if (Tabs.SelectedIndex != selected) Tabs.SelectedIndex = selected;
            if (TabStrip.SelectedIndex != selected) TabStrip.SelectedIndex = selected;
            if (active != null && selected >= 0 && revealedTab != active.State.Id)
            {
                revealedTab = active.State.Id;
                TabStrip.ScrollIntoView(tabLabels[selected]);
            }
        }
        finally { refreshing = false; }
        UpdateReopenItem();
        RefreshTabFinder();
    }
    string TabTitle(RuntimeTab tab)
    {
        if (tab.State.Private && active?.State.Private != true)
            return tab.State.Url == AddressPolicy.Blank ? "无痕 · 新标签页" : "无痕标签页";
        if (tab.ReviewAddress is { } review)
            return active?.State.Private == true ? "普通标签页" : "待打开 · " + review.IdnHost;
        string title = tab.State.Url == AddressPolicy.Blank && tab.Saved == null ? "新标签页" : tab.State.Title;
        return tab.State.Private ? "无痕 · " + title : tab.Saved != null ? "已保存 · " + title : title;
    }

    void UpdateTitle(RuntimeTab tab)
    {
        if (active?.State.Private == tab.State.Private) RefreshTabFinder();
        int index = all.IndexOf(tab);
        if (index < 0 || index >= tabTitles.Count) return;
        string title = TabTitle(tab);
        if (tabTitles[index] == title) return;
        refreshing = true;
        try
        {
            tabTitles[index] = title;
            if (index < tabLabels.Count) tabLabels[index].Rename(title);
            int selected = active == null ? -1 : all.IndexOf(active);
            if (Tabs.SelectedIndex != selected) Tabs.SelectedIndex = selected;
            if (TabStrip.SelectedIndex != selected) TabStrip.SelectedIndex = selected;
        }
        finally { refreshing = false; }
    }

    static List<TabState> ReadRecoveryRecords(string data)
    {
        using var document = JsonDocument.Parse(data);
        if (document.RootElement.ValueKind != JsonValueKind.Array)
            throw new JsonException("Unknown recovery format");
        var values = new List<TabState>(document.RootElement.GetArrayLength());
        foreach (var entry in document.RootElement.EnumerateArray())
        {
            // Require exactly four distinct, correctly typed fields, including
            // explicit privacy. Never deserialize unknown records as Standard.
            if (entry.ValueKind != JsonValueKind.Object || entry.EnumerateObject().Count() != 4 ||
                !entry.TryGetProperty("Id", out var id) || id.ValueKind != JsonValueKind.String || !id.TryGetGuid(out var key) ||
                !entry.TryGetProperty("Url", out var url) || url.ValueKind != JsonValueKind.String ||
                !entry.TryGetProperty("Title", out var title) || title.ValueKind != JsonValueKind.String ||
                !entry.TryGetProperty("Private", out var privacy) || privacy.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                throw new JsonException("Unknown recovery record");
            values.Add(new(key, url.GetString()!, title.GetString()!, privacy.GetBoolean()));
        }
        return values;
    }

    static Task<List<RecoveryEntry>?> BeginRecoveryRead(string path) => Task.Run<List<RecoveryEntry>?>(() =>
    {
        try
        {
            // Allow explicit clear or atomic replacement while consuming the
            // original file. The generation check discards a pre-clear read.
            string data;
            using (var input = new StreamReader(new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.Read | FileShare.Delete)))
                data = input.ReadToEnd();
            var values = ReadRecoveryRecords(data);
            var ids = new HashSet<Guid>();
            var entries = new List<RecoveryEntry>(values.Count);
            foreach (var item in values)
            {
                if (item.Id == Guid.Empty || !ids.Add(item.Id) || string.IsNullOrWhiteSpace(item.Url))
                    return null;
                // Compute eligibility for dormant tabs on the existing reader.
                // The dispatcher still owns publication, and the real navigation
                // is independently checked when the user selects a saved page.
                if (!item.Private) entries.Add(new(item, AddressPolicy.CanOpen(item.Url)));
            }
            return entries;
        }
        catch (FileNotFoundException) { return []; }
        catch (DirectoryNotFoundException) { return []; }
        catch (Exception) { return null; } // Unreadable is not an empty session.
    });

    async Task Restore()
    {
        if (sessionStarted || clearing || closedWindow)
            return;
        sessionStarted = true;
        var generation = lifecycleGeneration;
        restoring = true;
        recoverySnapshotReady = false;
        try
        {
            var read = initialRecovery ?? BeginRecoveryRead(state);
            initialRecovery = null;
            var saved = await read;
            if (closedWindow || clearing || generation != lifecycleGeneration) return;
            if (saved == null) throw new JsonException("Unreadable saved session");
            var existing = recoveryOrder.ToHashSet();
            recoveryOrder.InsertRange(0, saved.Select(x => x.Original.Id).Where(id => !existing.Contains(id)));
            foreach (var (value, eligible) in saved)
            {
                pendingRestore[value.Id] = value;
                // Keep blocked/unknown addresses in the recovery file. They
                // never become a startup navigation or a search phrase.
                if (!eligible) continue;
                bool hasAddress = value.Url != AddressPolicy.Blank;
                all.Add(new RuntimeTab(value with { Url = AddressPolicy.Blank })
                {
                    Engine = EngineState.Deferred,
                    Saved = hasAddress ? value : null,
                    ResumeOnSelection = hasAddress
                });
            }
            recoverySnapshotReady = true;
            if (active == null && openingPrivate == 0 && firstPrivateDraft == null && all.Count > 0)
            {
                var first = all[0];
                // A user may type while the existing session is still being read.
                if (Address.Text.Length > 0)
                {
                    first.Draft = Address.Text;
                    first.ResumeOnSelection = false;
                }
                Show(first.State.Id);
                // A restored blank is as editable as a fresh one. The same
                // foreground, pointer, draft and user-focus checks apply.
                if (first.Saved == null) OfferFirstAddress(first.State.Id);
                await first.Startup;
            }
            else if (all.Count > 0)
            {
                Refresh();
                // A user-initiated visit may have committed before the old
                // file arrived. History is already queued once. Persist only
                // the merged snapshot now that the original records are known.
                if (all.Any(t => !t.State.Private && t.Recovery != null))
                    QueueWrite(null, Snapshot());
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
        if (all.Count == 0 && openingPrivate == 0 && firstPrivateDraft == null)
        {
            try
            {
                await BlankTab(false, startup: true);
            }
            catch { Security.Text = "The browser engine could not start. Saved recovery records were kept."; }
        }
        // Restoring alone does not rewrite the original recovery file.
    }
    Task navigationWrites = Task.CompletedTask;
    int queuedWrites;
    bool removedRecovery;

    // Capture immutable ordinary records on the UI thread. A single ordered
    // writer owns the history and recovery paths while pages become interactive.
    // Tab removal joins that order. Clear, app exit and explicit saves drain
    // the chain before changing the same files.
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
        if (ordered.Count < records.Count)
        {
            var included = recoveryOrder.ToHashSet();
            ordered.AddRange(records.Where(x => !included.Contains(x.Key)).Select(x => x.Value));
        }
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
        QueueWrite(tab, Snapshot());
    }

    void QueueWrite(RuntimeTab? source, List<TabState>? records)
    {
        // A null entry updates recovery without appending a history visit.
        // Capture values here. The worker never reads a mutable tab object.
        var entry = source?.State;
        if (entry == null && records == null) return;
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
                bool historySaved = entry == null || WriteRecord(path, "history.jsonl", entry);
                bool snapshotSaved = records == null || WriteSnapshot(path, records);
                return !snapshotSaved ? "The recovery snapshot could not be saved."
                    : !historySaved ? "This activity could not be recorded." : null;
            }
            catch (Exception) { return "This activity could not be saved."; }
            finally { Interlocked.Decrement(ref queuedWrites); }
        });
        navigationWrites = next;
        _ = ReportFailure(next, source, lifecycleGeneration);
    }

    async Task ReportFailure(Task<string?> result, RuntimeTab? source, long generation)
    {
        string? problem = await result;
        if (problem == null || closedWindow || clearing || generation != lifecycleGeneration) return;
        if (source == null) Security.Text = problem;
        else if (all.Contains(source)) SetStatus(source, problem);
    }

    void Save(bool allowEmpty = false)
    {
        DrainNavigationWrites();
        // Also retry a failed last-tab removal on exit. An unreadable file
        // still returns null, even if the in-memory list is empty.
        if (Snapshot(allowEmpty || removedRecovery) is { } records && !WriteSnapshot(state, records) && !closedWindow)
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

    bool FocusReviewedAddress()
    {
        if (closedWindow || clearing || FinderIsOpen || active is not { } tab || tab.ReviewAddress == null ||
            tab.ExplicitNavigationRequested || onceMenu != null || CustomPanel.Visibility == Visibility.Visible ||
            (!ReviewOpenButton.IsEnabled && tab.WaitingTarget == null)) return false;
        if (tab.WaitingTarget != null) CancelWaiting(tab);
        FocusAddress(this, new());
        return true;
    }

    void Back(object s, RoutedEventArgs e)
    {
        if (FocusReviewedAddress()) return;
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
        DiscardPicker();
        if (active is not { } tab) return;
        bool queued = tab.WaitingTarget != null;
        CancelWaiting(tab);
        if (queued) SetStatus(tab, Stopped);
        if (tab.Engine != EngineState.Available) return;
        CancelPopups(tab);
        // Stop can race completion. Mark only this in-flight request; a new
        // navigation or a genuine completion must keep its own outcome.
        if (tab.NavigationId is ulong id && tab.PendingNavigationGenerations.TryGetValue(id, out var generation) &&
            generation == lifecycleGeneration)
            tab.StopRequestedFor = id;
        try { tab.View.CoreWebView2.Stop(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            tab.StopRequestedFor = null;
            SetStatus(tab, "WebView2 is unavailable.");
        }
    }

    async Task BlankTab(bool privacy, bool startup = false)
    {
        DiscardPicker();
        CancelWaiting(active, cancelRestore: privacy, keepOnce: active?.WaitingTarget == null);
        long generation = lifecycleGeneration, selection = tabSelection, request = privateBlankRequest;
        try { await Open(AddressPolicy.Blank, privacy, startup); }
        catch
        {
            if (closedWindow || clearing || generation != lifecycleGeneration ||
                (privacy && (selection != tabSelection || request + 1 != privateBlankRequest))) return;
            Security.Text = privacy && firstPrivateDraft != null
                ? "InPrivate could not start. Your draft is held for the next InPrivate tab in this window."
                : privacy ? "WebView2 could not confirm InPrivate mode. The tab stayed closed."
                : "WebView2 Runtime is required. Install or update it through Microsoft, then retry.";
            if (active == null) WelcomeText.Text = Security.Text;
        }
    }

    async void NewTab(object s, RoutedEventArgs e) => await BlankTab(false);
    async void NewPrivate(object s, RoutedEventArgs e) => await BlankTab(true);

    const int ReopenLimit = 10;
    const string ReviewStatus = "待确认 · 尚未访问";
    readonly List<Uri> closedPages = [];

    bool CanUseCompletedPage(RuntimeTab tab) =>
        !tab.State.Private && tab.Engine == EngineState.Available && !tab.RendererStopped &&
        tab.NavigationId is ulong id && tab.CompletedForReopen == id &&
        tab.NavigationGeneration == lifecycleGeneration && !tab.PendingNavigationGenerations.ContainsKey(id) &&
        !tab.ExplicitNavigationRequested && tab.WaitingTarget == null &&
        ReferenceEquals(tab.Recovery, tab.State) && tab.LivePage is { } page &&
        page.AbsoluteUri == tab.State.Url && tab.TitleUrl == page.AbsoluteUri;

    void RememberClosedPage(RuntimeTab tab)
    {
        if (!CanUseCompletedPage(tab) || tab.LivePage is not { } page) return;

        // Use the existing direct-address gate, including disguised .onion
        // input. A closed page cannot become a query. Never retain a title,
        // renderer, form, draft, engine choice or request body in this list.
        if (!AddressPolicy.TryResolve(page.AbsoluteUri, null, out string target, out _) ||
            target != page.AbsoluteUri) return;
        if (closedPages.Count == ReopenLimit) closedPages.RemoveAt(0);
        closedPages.Add(page);
    }

    string? ReopenUnavailable()
    {
        if (closedWindow || clearing || active == null || active.State.Private ||
            openingPrivate != 0 || firstPrivateDraft != null)
            return "请在普通标签页中恢复关闭的网页。";
        return closedPages.Count == 0 ? "此窗口暂无可恢复的普通网页。" : null;
    }

    void UpdateReopenItem()
    {
        var reason = ReopenUnavailable();
        ReopenItem.IsEnabled = reason == null;
        ReopenItem.ToolTip = reason ?? "仅恢复本窗口的普通网址，确认后再访问。";
    }

    void ReopenClosedTab(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || FinderIsOpen) return;
        if (ReopenUnavailable() is { } reason) { Security.Text = reason; return; }
        if (onceMenu != null || CustomPanel.Visibility == Visibility.Visible || active?.WaitingTarget != null)
        {
            Security.Text = "请先完成或取消当前搜索选择、模板编辑或待打开的请求。";
            return;
        }

        // NavigationCompleted does not identify GET vs POST. Start with a
        // local editable address, outside pendingRestore and the disk snapshot.
        // Even controller creation waits for an explicit user submission.
        bool menu = sender is System.Windows.Controls.MenuItem;
        if (menu) BrowserMenu.IsSubmenuOpen = false;
        DiscardPicker();
        var tab = new RuntimeTab(new(Guid.NewGuid(), AddressPolicy.Blank, "New tab", false))
        {
            Engine = EngineState.LocalReview, ReviewAddress = closedPages[^1], Status = ReviewStatus
        };
        closedPages.RemoveAt(closedPages.Count - 1);
        all.Add(tab);
        Show(tab.State.Id);
        if (menu) _ = FocusAfterReopenMenu(tab, focusGeneration);
    }

    async Task FocusAfterReopenMenu(RuntimeTab owner, long focus)
    {
        // Closing a WPF menu can return focus to the previous tab's control.
        await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Input);
        if (OwnsInput() && !FinderIsOpen && active == owner && !ChoosingInput &&
            focus == focusGeneration && owner.Engine == EngineState.LocalReview && owner.ReviewAddress != null &&
            openingPrivate == 0 && !NetworkModeButton.IsKeyboardFocused && !VmGuideHasFocus &&
            !BrowserMenu.IsSubmenuOpen &&
            !ReferenceEquals(Keyboard.FocusedElement, Address) && !ReferenceEquals(Keyboard.FocusedElement, HomeInput))
            FocusAddress(this, new());
    }

    async void OpenReviewedAddress(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || active is not { } tab || tab.State.Private ||
            tab.ReviewAddress is not { } page || tab.Draft != null || tab.WaitingTarget != null ||
            tab.ExplicitNavigationRequested || Address.Text != page.AbsoluteUri ||
            !ReferenceEquals(sender, ReviewOpenButton) || ReviewOpenButton.Tag is not Guid id ||
            tab.State.Id != id || !ReviewOpenButton.IsEnabled || !ReviewOpenButton.IsVisible) return;
        await SubmitAddress();
    }

    Task CloseActive() => CloseTabById(active?.State.Id);

    async void CloseTabAt(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (sender is System.Windows.Controls.Button { Tag: Guid id })
            await CloseTabById(id);
    }

    async Task CloseTabById(Guid? id)
    {
        if (id == null || clearing || closedWindow) return;
        var tab = all.FirstOrDefault(item => item.State.Id == id);
        if (tab == null) return;
        DiscardPicker();
        bool wasActive = active == tab;
        var index = all.IndexOf(tab);
        RememberClosedPage(tab);
        CancelWaiting(tab);
        CancelPopups(tab);
        all.Remove(tab);
        if (wasActive) active = null;
        bool saved = pendingRestore.Remove(tab.State.Id) || tab.Recovery != null;
        recoveryOrder.Remove(tab.State.Id);
        if (wasActive)
        {
            CancelCustom(this, new());
            updatingAddress = true;
            try { Address.Text = ""; }
            finally { updatingAddress = false; }
            if (tab.State.Private)
            {
                // The replacement profile may take time or fail altogether.
                SyncHomeInput("");
                ResetSharedEditorUndo();
            }
        }
        if (saved && !tab.State.Private)
        {
            removedRecovery = true;
            QueueWrite(null, Snapshot(allowEmpty: true));
        }
        Retire(tab);
        if (!wasActive)
        {
            Refresh(rebuild: true);
            return;
        }
        if (all.Count > 0) Show(all[Math.Min(index, all.Count - 1)].State.Id);
        else
        {
            Refresh();
            Identity.Text = "";
            Welcome.Visibility = Visibility.Visible;
            WelcomeText.Text = "正在打开本机新标签页…";
            // Closing the last InPrivate tab discards it without sending any request.
            await BlankTab(tab.State.Private);
        }
    }

    async void CloseTab(object s, RoutedEventArgs e) => await CloseActive();

    bool downloadReviewOpen;

    void Downloads(object s, RoutedEventArgs e)
    {
        if (active == null) return;
        if (active.State.Url == AddressPolicy.Blank)
        {
            if (active.State.Private) SetStatus(active, "这个无痕新标签页没有下载任务。");
            else ShowDownloads(s, e);
            return;
        }
        try { active.View.CoreWebView2.OpenDefaultDownloadDialog(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or NotImplementedException)
        { SetStatus(active, "无法打开下载面板。按 Ctrl+J 可查看普通模式已完成的下载记录。"); }
    }

    // This is the current tab's unfinished count, including resumable transfers.
    // Never attach a private observer or disclose another tab's activity.
    void ShowPendingDownloads()
    {
        if (closedWindow) return;
        int count = clearing || active == null || active.State.Private ? 0 : active.Transfers.Pending;
        string text = count > 9 ? "9+" : count > 0 ? count.ToString() : "";
        if (TransferCount.Text != text) TransferCount.Text = text;
        var visibility = count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (TransferCount.Visibility != visibility) TransferCount.Visibility = visibility;
    }

    void WatchOrdinaryDownload(CoreWebView2DownloadOperation operation, RuntimeTab owner, long generation)
    {
        var origin = owner.State;
        // A resumable transfer must not keep its closed tab or editor alive.
        var transfers = owner.Transfers;
        void Detach()
        {
            if (!downloadObservers.Remove(Detach)) return;
            transfers.Pending--;
            ShowPendingDownloads();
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
                Security.Text = "文件已下载，但未能保存这条下载记录。";
            }
        }
        downloadObservers.Add(Detach);
        transfers.Pending++;
        ShowPendingDownloads();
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
        var tab = active;
        if (closedWindow || clearing || tab == null) return;
        if (tab.State.Private)
        {
            Security.Text = "无痕标签页不保存书签。";
            return;
        }
        if (!CanUseCompletedPage(tab))
        {
            Security.Text = "请在网页成功打开后再收藏。";
            return;
        }
        try
        {
            var list = new Bookmarks(Path.Combine(Path.GetDirectoryName(state)!, "bookmarks.jsonl"));
            Security.Text = tab.Status + (list.Add(tab.State) ? " · 已保存书签" : " · 已在书签中");
        }
        catch (Exception error) when (IsLibraryError(error)) { Security.Text = "书签没有保存，请检查文件是否可写。"; }
    }

    void ShowBookmarks(object s, RoutedEventArgs e) => ShowRecords("bookmarks.jsonl", "书签", "在新普通标签页打开网址。移除书签不会清除历史记录。");
    void ShowHistory(object s, RoutedEventArgs e) => ShowRecords("history.jsonl", "历史记录", "显示近期普通浏览记录，最多 500 条。在新标签页打开时只访问网址。");
    void ShowDownloads(object s, RoutedEventArgs e) => ShowRecords("downloads.jsonl", "下载记录", "仅显示普通模式已完成的下载，最多 500 条。文件可能已被移动或删除。");

    async void ShowRecords(string file, string title, string boundary)
    {
        if (closedWindow || clearing) return;
        if (active is not { State.Private: false } origin || openingPrivate != 0 || firstPrivateDraft != null)
        {
            Security.Text = "请在普通标签页中查看记录。";
            return;
        }
        long generation = lifecycleGeneration;
        bool Accessible() => !closedWindow && !clearing && generation == lifecycleGeneration &&
            active == origin && !origin.State.Private && openingPrivate == 0 && firstPrivateDraft == null;
        string path = Path.Combine(Path.GetDirectoryName(state)!, file);
        try
        {
            if (file == "history.jsonl") DrainNavigationWrites();
            var bookmarks = file == "bookmarks.jsonl" ? new Bookmarks(path) : null;
            IReadOnlyList<LibraryEntry> recent = [];
            try
            {
                if (bookmarks != null) bookmarks.Load();
                else recent = ReadRecent(path);
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }

            bool TryRemove(LibraryEntry item)
            {
                try { return Accessible() && bookmarks != null && bookmarks.Remove(item); }
                catch (Exception error) when (IsLibraryError(error)) { return false; }
            }
            if (!Accessible()) return;
            var window = new LibraryWindow(this, title, boundary,
                () => bookmarks == null ? recent : bookmarks.Entries, file != "downloads.jsonl",
                bookmarks == null ? null : TryRemove);
            if (window.ShowDialog() != true || window.Selected is not { } selection || !Accessible() ||
                file == "downloads.jsonl" || !(bookmarks == null ? recent : bookmarks.Entries).Contains(selection))
                return;
            // Opening a stored row is an explicit new navigation. Do not restore any request body,
            // change the current draft, pass through search or open an external URL handler.
            if (!AddressPolicy.TryWeb(selection.Url, out var web) || AddressPolicy.HasOnion(selection.Url))
            {
                Security.Text = "这个网址无法通过普通网络打开。";
                return;
            }
            await Open(web.AbsoluteUri, false);
        }
        catch (Exception error) when (IsLibraryError(error)) { Security.Text = "无法读取本地记录，原文件已保留。"; }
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

    void StripChanged(object s, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (!refreshing && TabStrip.SelectedIndex >= 0 && TabStrip.SelectedIndex < all.Count)
            Show(all[TabStrip.SelectedIndex].State.Id);
    }

    async void Home(object s, RoutedEventArgs e)
    {
        if (closedWindow || clearing) return;
        if (HoldOrdinaryEntry || (openingPrivate > 0 && active?.State.Private != true))
        {
            Security.Text = "正在验证无痕模式，请稍候再打开主页。";
            return;
        }
        // A new local tab preserves the existing document, history and forms.
        long networkRequest = networkFocusRequests;
        long selection = tabSelection, request = privateBlankRequest;
        bool privacy = active?.State.Private == true;
        bool requestedFocus = OwnsInput();
        long editor = editorIntent;
        await BlankTab(privacy);
        // Standard Home publishes its address field synchronously. Even a
        // Ctrl+L on that same field, with no text change, owns the next key.
        if (!requestedFocus || !OwnsInput() || editor != editorIntent || ChoosingInput || BrowserMenu.IsSubmenuOpen ||
            (!privacy && !ReferenceEquals(Keyboard.FocusedElement, Address))) return;
        // Tab and accessibility focus can reach Mode without a shortcut or
        // an opened menu. Leave that choice intact when WebView2 finishes.
        if (!NetworkModeButton.IsKeyboardFocused &&
            selection + 1 == tabSelection && (!privacy || request + 1 == privateBlankRequest) &&
            active?.State.Private == privacy &&
            !HoldOrdinaryEntry && networkRequest == networkFocusRequests && !VmGuideHasFocus && !closedWindow && !clearing &&
            active?.State.Url == AddressPolicy.Blank &&
            !FinderIsOpen && active.OnceSearch == null) HomeInput.Focus();
    }

    // A read-only inventory result belongs to this panel opening. Never pass
    // a verified kit or a launch request between inspection and the real picker.
    bool vmPickerInUse;
    // Keep the original local process handle if observation fails. Another
    // menu choice can check that exact process without guessing from a PID.
    (IDisposable Handle, IDisposable Files, Func<string?> ExitStatus)? unconfirmedPicker;

    void ReleasePickerObservation()
    {
        if (unconfirmedPicker is not { } pending) return;
        unconfirmedPicker = null;
        // Drop the observer and its verification holds, never kill a guest.
        try { pending.Handle.Dispose(); }
        finally { pending.Files.Dispose(); }
    }

    CancellationTokenSource? vmCheck;

    void ForgetVmCheck()
    {
        var pending = vmCheck;
        vmCheck = null;
        pending?.Cancel();
        VmCheckResult.Visibility = Visibility.Collapsed;
        VmCheckResult.Text = "";
    }

    async void CheckInstalledVm(object sender, RoutedEventArgs e) => await CheckInstalledVmAsync(sender, e);

    async Task CheckInstalledVmAsync(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || vmCheck != null) return;
        ShowVmGuide(sender, e);
        if (closedWindow || clearing || VmHelpPanel.Visibility != Visibility.Visible) return;
        VmCheckResult.Visibility = Visibility.Visible;
        if (vmPickerInUse)
        {
            VmCheckResult.Text = "启动器正在使用。请在结束后再核验。";
            return;
        }
        if (VmHostIssue(CompanionPlatform) != null)
        {
            VmCheckResult.Text = "当前环境不支持独立窗口，未核验或启动。当前标签的网络保持不变。";
            return;
        }
        using var pending = new CancellationTokenSource();
        vmCheck = pending;
        VmCheckResult.Text = "正在核验已装启动器… 关闭说明可取消。";
        string result;
        try
        {
            var (host, files) = await InspectInstalledLauncherAsync(pending.Token);
            string platform = host switch
            {
                Architecture.X64 => "x64",
                Architecture.Arm64 => "ARM64",
                _ => throw new PlatformNotSupportedException()
            };
            result = $"启动器本次核验通过 · {platform} · {files} 个文件\n未启动。Linux 包、QEMU 和固件需另核验。";
        }
        catch (OperationCanceledException) when (pending.IsCancellationRequested) { return; }
        catch (Exception ex)
        {
            // Never surface exception text, filesystem paths, or user data.
            result = ex switch
            {
                PlatformNotSupportedException => "架构不匹配。请使用对应本机的 x64 或 ARM64 版。",
                DirectoryNotFoundException => "请先完整安装，再从开始菜单打开同版浏览器核验。",
                UnauthorizedAccessException => "没有读取权限。请检查当前用户安装，勿改用管理员。",
                System.ComponentModel.Win32Exception => "Windows 无法读取组件。请检查原安装并保留系统保护。",
                _ => "启动器核验未通过。请检查同版安装，勿混用其他版本。"
            };
        }
        finally
        {
            if (ReferenceEquals(vmCheck, pending)) vmCheck = null;
        }
        if (!pending.IsCancellationRequested && !closedWindow && !clearing &&
            VmHelpPanel.Visibility == Visibility.Visible)
            VmCheckResult.Text = result;
    }

    // Mirror the companion launcher's platform boundary before showing
    // installation directions. Passing this gate never validates a file.
    internal static string? VmHostIssue((Architecture Host, Architecture Process, bool Windows10, bool Windows11) host) =>
        host.Host switch
        {
            Architecture.Arm64 when !host.Windows11 =>
                "此设备的 ARM64 独立窗口需要 Windows 11 ARM64（内部版本 22000 或更高）。请在“设置 → 系统 → 关于”核对系统版本。更换离线包无法解决此问题。",
            Architecture.X64 when !host.Windows10 =>
                "此设备的 x64 独立窗口需要 Windows 10 2004（内部版本 19041 或更高）。请在“设置 → 系统 → 关于”核对系统版本。更换离线包无法解决此问题。",
            Architecture.Arm64 when host.Process != host.Host =>
                "本机为 Windows ARM64，当前浏览器架构不匹配。请保留现有资料，使用已核实的同版 win-arm64 浏览器安装包。",
            Architecture.X64 when host.Process != host.Host =>
                "本机为 Windows x64，当前浏览器架构不匹配。请保留现有资料，使用已核实的同版 win-x64 浏览器安装包。",
            Architecture.X64 or Architecture.Arm64 => null,
            _ => VmUnsupported
        };

    // A read-only command may be invoked on a background window.
    // Showing its instructions does not entitle it to move the keyboard.
    Guid? vmGuideOrigin;
    UIElement? vmGuideReturnTarget;
    bool VmGuideHasFocus => ReferenceEquals(Keyboard.FocusedElement, VmHelpScroll) ||
        ReferenceEquals(Keyboard.FocusedElement, VmHelpClose);

    const string VmGuideTitle = "Tor / Nym 独立虚拟机说明";
    const string VmX64Archive = "YNX-Browser-VM-0.4.3-windows-vm-qa31-win-x64.zip";
    const string VmArm64Archive = "YNX-Browser-VM-0.4.3-windows-vm-qa31-win-arm64.zip";
    const string VmIntro = "本版包含启动器。请在网络菜单选择“打开 Tor / Nym 独立窗口…”。\n"
        + "81.40.1.1 可用原 .deb 或 .tar，二选一。已有 Linux 安装包可直接选用，无需再找另一份。\n\n"
        + "无需另下启动器。以下为可选独立 ZIP 的核对信息。\n\n";
    const string VmX64First = VmIntro + "本机 Windows x64，请选择\n" + VmX64Archive
        + "\n以下仅供 ARM64 系统使用，不能混用\n" + VmArm64Archive;
    const string VmArm64First = VmIntro + "本机 Windows ARM64，请选择\n" + VmArm64Archive
        + "\n以下仅供 x64 系统使用，不能混用\n" + VmX64Archive;
    const string VmUnsupported = "当前 Windows 系统架构不受 VM-QA31 支持。请停止操作，不要改用其他架构的包或绕过系统限制。";
    const string VmReadOnly = "\n\n只读说明。本窗口不会启动虚拟机，也不会传送网址、搜索词或个人资料。";
    const string VmGuide = "\n请按发行方另行提供的 SHA-256 核对同次交付的 VM-QA31 和选用的原包。"
        + "\nPACKAGE.json 是文件清单，不能单独证明发布者身份。不要运行其他目录的同名程序。\n\n"
        + "单用独立 ZIP 时，完整解压后在该目录双击 YNXBrowser.VM.exe · 0.4.3-windows-vm-qa31\n"
        + "新系统明确选择 81.40.1.1，点“继续”。首次导入任选一份，不要解压。\n"
        + "Linux 安装包\nynx-browser-vm-qa_81.40.1.1-1_all.deb\n"
        + "或原离线包\nYNX-Browser-Linux-Offline-81.40.1.1.tar\n"
        + "启动器只读取原包并核验来宾数据，不执行 Debian 安装脚本。核对版本后再确认导入。\n\n"
        + "81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本首次导入只接受对应的原 .tar。使用 81.19 时请区分 81.19.1.1 和 81.19.1.3。\n"
        + "已有 81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1、81.32.1.1、81.31.1.1、81.30.1.1、81.29.1.1、81.28.1.1、81.27.1.1、81.25.1.1、81.24.1.1、81.23.1.1、81.21.1.1 或 81.20.1.1 可按启动器清单明确选择复用，不必重导入或自动升级。\n"
        + "需另备并核验 QEMU 和固件。TCG 软件模拟较慢，明确同意后再启动。\n\n"
        + "在来宾按 Ctrl+Alt+2 选择 Tor、Ctrl+Alt+3 选择 Nym，等待来宾实际验证。原生无痕仍使用普通网络。\n"
        + "结束时在来宾按 Ctrl+Alt+0 返回选择页，点“关闭虚拟机”，再点“关闭”。请等资料盘检查通过。缺少同版包或遇到系统拒绝时停止并联系发行方，不替换或绕过。";

    static string VmGuideFor(Architecture architecture) => architecture switch
    {
        Architecture.X64 => VmX64First + VmReadOnly + VmGuide,
        Architecture.Arm64 => VmArm64First + VmReadOnly + VmGuide,
        _ => VmUnsupported + VmReadOnly
    };

    void ShowVmGuide(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing) return;
        if (VmHelpPanel.Visibility != Visibility.Visible)
        {
            VmHelpTitle.Text = VmGuideTitle;
            var platform = CompanionPlatform;
            VmHelpText.Text = VmHostIssue(platform) is { } reason
                ? reason + VmReadOnly : VmGuideFor(platform.Host);
            VmHelpPanel.Visibility = Visibility.Visible;
            VmHelpScroll.ScrollToTop();
        }
        if (OwnsInput() && !VmGuideHasFocus)
        {
            vmGuideOrigin = active?.State.Id;
            vmGuideReturnTarget = ReferenceEquals(sender, ModeGuideEntry) || NetworkModeButton.IsKeyboardFocused
                ? NetworkModeButton :
                ReferenceEquals(Keyboard.FocusedElement, Address) ? Address :
                ReferenceEquals(Keyboard.FocusedElement, HomeInput) ? HomeInput : null;
            VmHelpScroll.Focus();
        }
    }

    void CloseVmGuide(object sender, RoutedEventArgs e)
    {
        if (VmHelpPanel.Visibility != Visibility.Visible) return;
        bool restore = VmGuideHasFocus && active != null && OwnsInput();
        var target = vmGuideOrigin == active?.State.Id ? vmGuideReturnTarget : null;
        vmGuideOrigin = null;
        vmGuideReturnTarget = null;
        ForgetVmCheck();
        VmHelpPanel.Visibility = Visibility.Collapsed;
        // Cancelling a pending inventory or collapsing the panel can
        // dispatch callbacks. Never restore a stale target across owners.
        if (!restore || !OwnsInput()) return;
        if ((target is not { IsVisible: true } || !target.Focus()) && OwnsInput()) FocusTabContent();
    }

    // One menu invocation, owned by the UI thread. A local modal dialog may
    // briefly cover the owner. Leaving the application permanently withdraws
    // an uncommitted request, even if the user returns before validation ends.
    internal sealed class PendingCompanion
    {
        TaskCompletionSource<bool>? dialog;
        bool consumed;
        internal bool Withdrawn { get; private set; }

        internal void Withdraw(object? sender, EventArgs args)
        {
            if (consumed) return;
            Withdrawn = true;
            dialog?.TrySetResult(false);
        }

        internal Task<bool> WaitForOwner()
        {
            if (consumed || Withdrawn || dialog != null) return Task.FromResult(false);
            dialog = new(TaskCreationOptions.RunContinuationsAsynchronously);
            return dialog.Task;
        }

        internal void OwnerActivated(object? sender, EventArgs args) => dialog?.TrySetResult(!Withdrawn);

        internal bool Take(bool currentForeground)
        {
            if (consumed) return false;
            consumed = true;
            return !Withdrawn && currentForeground && (dialog == null || dialog.Task.IsCompletedSuccessfully);
        }
    }

    void ModeInformation(object s, RoutedEventArgs e)
    {
        if (!OwnsInput()) return;
        if (active == null)
        {
            MessageBox.Show(this, "尚未有已验证的活动标签页。\n\n选择网络菜单中的“打开 Tor / Nym 独立窗口…”使用虚拟机。未就绪的无痕标签不会改为普通标签。\n\n独立 VM-QA31 的使用说明见浏览器菜单，或按 Ctrl+Shift+P。", "当前浏览模式");
            return;
        }
        string explanation = active.State.Private
            ? "当前为无痕标签页。网站数据使用独立的临时本机资料，不写入普通历史、会话或书签。下载文件仍会保留。"
            : "当前为普通网络浏览。普通历史、书签和恢复记录保存在此 Windows QA 资料目录。";
        MessageBox.Show(this, explanation + "\n\nWebView2 标签未提供 Tor 或 Nym，无痕不隐藏 IP，也不等于代理线路。\n\n按 Ctrl+Shift+M 定位网络按钮，按 Enter 展开菜单并选择“打开 Tor / Nym 独立窗口…”。\n81.40.1.1 可用原 .deb 或 .tar，二选一。QEMU 和固件需另备并核验。按 Ctrl+Shift+P 查看文件名和步骤。", "当前浏览模式");
    }

    void HomeEdited(object s, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (updatingHome || Welcome.Visibility != Visibility.Visible || closedWindow || clearing) return;
        if (HoldOrdinaryEntry)
        {
            ApplyAddressDraft();
            return;
        }
        updatingAddress = true;
        try { Address.Text = HomeInput.Text; }
        finally { updatingAddress = false; }
        AddressEdited(s, e);
    }

    async Task SubmitHome()
    {
        if (Welcome.Visibility != Visibility.Visible || closedWindow || clearing) return;
        await SubmitAddress(fromHome: true);
    }

    async void HomeGo(object s, RoutedEventArgs e) => await SubmitHome();

    async void HomeKey(object s, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        if (!e.IsRepeat) await SubmitHome();
    }

    void ShowMenu(object s, RoutedEventArgs e) => BrowserMenu.IsSubmenuOpen = true;

    void FocusAddress(object s, RoutedEventArgs e)
    {
        if (!OwnsInput()) return;
        Address.Focus();
        Address.SelectAll();
    }

    async void AddressKey(object s, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        if (!e.IsRepeat) await SubmitAddress();
    }

    async void Go(object s, RoutedEventArgs e) => await SubmitAddress();

    // The policy also rejects embedded, malformed and encoded onion strings.
    // Only a direct host submitted through a native editor warrants a launcher.
    // Keep just the owner ID, never a copy of the draft or a launch argument.
    Guid? onionOrigin;
    bool onionFromHome;
    PendingCompanion? onionRequest;

    // Inspect only the literal authority. URI normalization or unescaping must
    // not promote disguised text. This is a shape check, not Tor verification.
    static bool LooksLikeOnionHost(string input)
    {
        var value = input.Trim();
        if (value.Contains('\\') || value.Any(char.IsWhiteSpace)) return false;
        if (value.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) value = value[8..];
        else if (value.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) value = value[7..];
        int end = value.AsSpan().IndexOfAny('/', '?', '#');
        var host = end < 0 ? value : value[..end];
        int colon = host.IndexOf(':');
        if (colon >= 0)
        {
            var port = host.AsSpan(colon + 1);
            if (port.Length is < 1 or > 5 || !ushort.TryParse(port, System.Globalization.NumberStyles.None,
                    System.Globalization.CultureInfo.InvariantCulture, out ushort number) || number == 0)
                return false;
            host = host[..colon];
        }
        if (host.EndsWith('.')) host = host[..^1];
        if (host.Length > 253 || !host.EndsWith(".onion", StringComparison.OrdinalIgnoreCase)) return false;
        var labels = host.Split('.');
        var service = labels[^2];
        if (service.Length != 56 || !service.All(c => char.IsAsciiLetter(c) || c is >= '2' and <= '7'))
            return false;
        for (int i = 0; i < labels.Length - 2; i++)
        {
            var part = labels[i];
            if (part.Length is < 1 or > 63 || part[0] == '-' || part[^1] == '-' ||
                part.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-')) return false;
        }
        return true;
    }

    void OfferOnionLauncher(bool fromHome)
    {
        if (active is not { } tab || tab.Draft != Address.Text || tab.ReviewAddress != null ||
            !all.Contains(tab) || openingPrivate != 0 || !LooksLikeOnionHost(tab.Draft)) return;
        onionOrigin = tab.State.Id;
        onionFromHome = fromHome;
        OnionLauncher.IsEnabled = !vmPickerInUse && unconfirmedPicker == null;
        OnionNotice.Visibility = Visibility.Visible;
    }

    void WithdrawOnionNotice()
    {
        if (onionOrigin == null) return;
        onionOrigin = null;
        onionRequest?.Withdraw(this, EventArgs.Empty);
        onionRequest = null;
        onionFromHome = false;
        OnionReturn.Visibility = Visibility.Collapsed;
        HideOnionOffer();
    }

    void HideOnionOffer()
    {
        OnionNotice.Visibility = Visibility.Collapsed;
        if (!closedWindow && !clearing && active != null && Security.Text == AddressPolicy.OnionWarning)
            Security.Text = HoldOrdinaryEntry ? PrivateEntryPending :
                Selection == null && active.OnceSearch == null ? UnknownSearch : active.Status;
    }

    void CloseOnionNotice(object sender, RoutedEventArgs e) => WithdrawOnionNotice();

    bool HasOnionDraft => !closedWindow && !clearing && active is { Draft: not null } tab &&
        tab.State.Id == onionOrigin && all.Contains(tab) && !HoldOrdinaryEntry && openingPrivate == 0 &&
        (!onionFromHome || Welcome.Visibility == Visibility.Visible);

    void ResumeOnionEdit(object sender, RoutedEventArgs e)
    {
        // Never restore text from a snapshot. Only an explicit click can focus
        // the same live editor. User edits (even editing back) retire the offer.
        if (!ReferenceEquals(sender, OnionResume) || OnionReturn.Visibility != Visibility.Visible ||
            !HasOnionDraft || !OnionResume.IsVisible || !OnionResume.IsEnabled || FinderIsOpen ||
            BrowserMenu.IsSubmenuOpen || Tabs.IsDropDownOpen || Engine.IsDropDownOpen) return;
        var editor = onionFromHome ? HomeInput : Address;
        var origin = onionOrigin;
        if (editor.IsVisible && !editor.IsReadOnly && OwnsInput() && editor.Focus() &&
            onionOrigin == origin && OnionReturn.Visibility == Visibility.Visible)
            WithdrawOnionNotice();
    }

    Task SubmitAddress(bool fromHome = false)
    {
        if (closedWindow || clearing) return Task.CompletedTask;
        if (HoldOrdinaryEntry || (openingPrivate > 0 && active?.State.Private != true))
        {
            Security.Text = HoldOrdinaryEntry ? PrivateEntryPending : "正在验证本机无痕模式，请确认标签，就绪后再按 Enter。";
            return Task.CompletedTask;
        }
        if (onceMenu != null)
        {
            OnceHint.Text = OnceCustom.Visibility == Visibility.Visible
                ? "请先应用模板，或按 Esc 取消" : "请选择引擎，或按 Esc 取消";
            return Task.CompletedTask;
        }
        ClaimEarlyInput();
        var review = active?.ReviewAddress;
        if (review != null && (active?.WaitingTarget != null || active?.ExplicitNavigationRequested == true ||
                               Address.Text != review.AbsoluteUri || !ReviewOpenButton.IsEnabled))
            return Task.CompletedTask;
        CancelWaiting(active, keepOnce: true);
        var provider = review == null ? active?.OnceSearch ?? Selection : null;
        if (!AddressPolicy.TryInput(Address.Text, provider, out var target, out var local, out var problem))
        {
            Security.Text = problem;
            if (problem == AddressPolicy.OnionWarning) OfferOnionLauncher(fromHome);
            return Task.CompletedTask;
        }
        if (active == null)
        {
            Security.Text = "Open a tab before navigating. No request was sent.";
            return Task.CompletedTask;
        }
        var tab = Current;
        if (local != null)
        {
            // Consume the one-shot provider together with its text, even on cancel.
            // An extra Enter must not submit a local phrase to the public default.
            long generation = lifecycleGeneration;
            var navigation = tab.NavigationId;
            bool privacy = tab.State.Private;
            if (privacy && (tab.Engine != EngineState.Available || tab.RendererStopped))
            {
                Security.Text = "无痕标签尚未就绪，请稍后再搜索。";
                return Task.CompletedTask;
            }
            DropOnceSearch(tab);
            tab.Draft = null;
            Present(tab);
            var docs = new LocalDocsWindow(this, local, privacy);
            bool picked = docs.ShowDialog() == true;
            // ShowDialog pumps callbacks. A replaced tab, clear, switch or profile
            // change must invalidate the click instead of opening in another tab.
            if (closedWindow || clearing || active != tab || !all.Contains(tab) ||
                generation != lifecycleGeneration || privacy != tab.State.Private ||
                tab.NavigationId != navigation || tab.Draft != null || tab.OnceSearch != null ||
                tab.ReviewAddress != null || tab.WaitingTarget != null || onceMenu != null)
                return Task.CompletedTask;
            if (!picked)
            {
                if (IsActive) Address.Focus();
                return Task.CompletedTask;
            }
            var choice = docs.SelectedUrl;
            if (!LocalDocSearch.IsCatalogUrl(choice) || !AddressPolicy.TryWeb(choice, out var doc))
            {
                SetStatus(tab, "本地文档链接无法核实，未打开网页。");
                return Task.CompletedTask;
            }
            if (tab.RendererStopped || (privacy && tab.Engine != EngineState.Available))
            {
                SetStatus(tab, "原标签页已停止，请重新搜索。");
                return Task.CompletedTask;
            }
            target = doc.AbsoluteUri;
        }
        if (tab.Engine == EngineState.Available)
            NavigateSubmitted(tab, target);
        else if (!tab.State.Private && tab.State.Url == AddressPolicy.Blank)
        {
            tab.WaitingTarget = target;
            SetStatus(tab, Waiting);
            if (tab.Engine is EngineState.Failed or EngineState.LocalReview)
            {
                tab.Engine = EngineState.Starting;
                return tab.Startup = StartLocalTab(tab);
            }
        }
        return Task.CompletedTask;
    }

    void NavigateSubmitted(RuntimeTab tab, string target)
    {
        if (tab.Engine != EngineState.Available || tab != active || clearing || closedWindow) return;
        // Consume before WebView2 callbacks, including a failed dispatch.
        // Direct addresses use AddressPolicy's URL branch and never become queries.
        DropOnceSearch(tab);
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
        DismissTabFinder();
        DiscardPicker();
        CancelWaiting(active); // The confirmation dialog can pump pending UI callbacks.
        if (MessageBox.Show("Clear cookies, cache, normal recovery and site permissions? Downloaded files remain.", "Clear local data", MessageBoxButton.YesNo) != MessageBoxResult.Yes)
            return;
        bool ordinaryPresent = restoring || all.Any(x => !x.State.Private);
        clearing = true;
        ForgetVmCheck();
        lifecycleGeneration++;
        DetachDownloadObservers();
        restoring = false;
        recoverySnapshotReady = false;
        initialRecovery = null;
        removedRecovery = false;
        closedPages.Clear();
        pendingRestore.Clear();
        recoveryOrder.Clear();
        all.RemoveAll(item => item.Engine == EngineState.Deferred);
        foreach (var item in all)
        {
            CancelWaiting(item);
            CancelPopups(item);
            item.Recovery = null;
            item.CompletedForReopen = null;
            if (item.ReviewAddress != null)
            {
                item.ReviewAddress = null;
                item.Status = item.Engine == EngineState.Starting ? Starting : "就绪";
            }
            if (item.Saved != null)
            {
                item.Saved = null;
                item.State = item.State with { Title = "New tab" };
                item.Status = item.Engine == EngineState.Starting ? Starting : "就绪";
            }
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
        Refresh(rebuild: true);
        if (active != null) Present(active);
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
            var incomplete = ordinaryPresent && !available.Any(x => !x.State.Private);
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
        finally { clearing = false; UpdateReopenItem(); }
    }
    sealed record TabFindHit(Guid Id, string Label)
    {
        public string AutomationId => "TabFind_" + Id.ToString("N");
    }
    Guid? finderOwner;
    IInputElement? finderPreviousFocus;

    static string FindLabel(RuntimeTab tab)
    {
        if (tab.ReviewAddress is { } review) return review.IdnHost;
        var page = tab.LivePage;
        string? title = page != null && tab.TitleUrl == page.AbsoluteUri ? tab.State.Title : null;
        if (page == null && tab.Saved is { } saved && AddressPolicy.TryWeb(saved.Url, out var stored))
        {
            page = stored;
            title = saved.Title;
        }
        if (page == null) return "新标签页";
        // Page titles sometimes echo a full URL or submitted search terms.
        // Keep just the host for sensitive locations and URL-shaped titles.
        string host = page.IdnHost;
        if (page.Query.Length != 0 || page.Fragment.Length != 0 || page.UserInfo.Length != 0 ||
            string.IsNullOrWhiteSpace(title) || title.Length > 256 || title.Contains("://", StringComparison.Ordinal) ||
            title.IndexOfAny(['?', '#', '@']) >= 0 ||
            title.Any(c => char.IsControl(c) || char.GetUnicodeCategory(c) == System.Globalization.UnicodeCategory.Format))
            return host;
        title = title.Trim();
        return title.Equals(host, StringComparison.OrdinalIgnoreCase) ? host : title + "  ·  " + host;
    }

    TabFinderWindow? finderWindow;
    bool FinderIsOpen => finderWindow != null;

    async void FindTabs(object sender, RoutedEventArgs e)
    {
        if (closedWindow || clearing || active == null || !all.Contains(active)) return;
        if (sender is System.Windows.Controls.MenuItem)
        {
            var owner = active;
            BrowserMenu.IsSubmenuOpen = false;
            // Menu teardown restores focus to the owner. Show the finder only
            // after that input handoff, while this same tab is still active.
            await System.Windows.Threading.Dispatcher.Yield(System.Windows.Threading.DispatcherPriority.Input);
            if (closedWindow || clearing || active != owner || !IsActive) return;
        }
        if (finderWindow == null)
        {
            finderPreviousFocus = Keyboard.FocusedElement;
            finderOwner = active.State.Id;
            focusGeneration++;
            TabFindInput.Text = "";
            FinderContentHost.Content = null;
            var window = new TabFinderWindow(this, Tabs, TabFindPanel);
            finderWindow = window;
            window.ContentRendered += (_, _) =>
            {
                if (finderWindow == window && window.IsActive) TabFindInput.Focus();
            };
            window.Closed += (_, _) =>
            {
                if (finderWindow != window) return;
                finderWindow = null;
                ForgetTabFinder();
            };
            RefreshTabFinder();
            window.Show();
        }
        if (finderWindow == null) return;
        TabFindInput.Focus();
        TabFindInput.SelectAll();
    }

    void RefreshTabFinder()
    {
        if (!FinderIsOpen) return;
        if (active == null || active.State.Id != finderOwner || closedWindow || clearing)
        {
            DismissTabFinder();
            return;
        }
        string query = TabFindInput.Text.Trim();
        var hits = all.Where(t => t.State.Private == active.State.Private)
                      .Select(t => new TabFindHit(t.State.Id, FindLabel(t)))
                      .Where(hit => hit.Label.Contains(query, StringComparison.OrdinalIgnoreCase)).ToList();
        // A fresh path, query or title can leave the visible list unchanged.
        // Do not disturb the user's scroll position while another tab loads.
        if (TabFindResults.ItemsSource is List<TabFindHit> shown && shown.SequenceEqual(hits)) return;
        Guid? selected = (TabFindResults.SelectedItem as TabFindHit)?.Id;
        TabFindResults.ItemsSource = hits;
        int index = hits.FindIndex(hit => hit.Id == selected);
        TabFindResults.SelectedIndex = index >= 0 ? index : hits.Count > 0 ? 0 : -1;
        if (TabFindResults.SelectedItem is TabFindHit visible) TabFindResults.ScrollIntoView(visible);
        TabFindEmpty.Visibility = hits.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    void TabFindEdited(object sender, System.Windows.Controls.TextChangedEventArgs e) => RefreshTabFinder();

    void ForgetTabFinder()
    {
        finderOwner = null;
        finderPreviousFocus = null;
        TabFindInput.Clear();
        TabFindResults.ItemsSource = null;
    }

    void DismissTabFinder()
    {
        var window = finderWindow;
        if (window == null) return;
        finderWindow = null;
        window.Close();
        ForgetTabFinder();
    }

    void CancelTabFind(object sender, RoutedEventArgs e)
    {
        var original = finderPreviousFocus;
        DismissTabFinder();
        if (original is not UIElement { IsVisible: true } element || !element.Focus()) FocusTabContent();
    }

    void FocusTabContent()
    {
        if (active?.CreatedView is { IsVisible: true } view) view.Focus();
        else if (active?.State.Url == AddressPolicy.Blank) HomeInput.Focus();
        else Address.Focus();
    }

    void SwitchToFoundTab(Guid id)
    {
        if (!FinderIsOpen || active == null || active.State.Id != finderOwner ||
            closedWindow || clearing || !all.Any(t => t.State.Id == id && t.State.Private == active.State.Private) ||
            !TabFindResults.Items.Cast<TabFindHit>().Any(hit => hit.Id == id)) return;
        DismissTabFinder();
        Show(id);
        FocusTabContent();
    }

    void OpenTabFindResult(object sender, RoutedEventArgs e)
    {
        if (sender is System.Windows.Controls.Button { Tag: Guid id }) SwitchToFoundTab(id);
    }

    void TabFinderKey(object sender, KeyEventArgs e)
    {
        if (!FinderIsOpen || Keyboard.Modifiers != ModifierKeys.None) return;
        if (e.Key == Key.Escape)
        {
            CancelTabFind(sender, new());
        }
        else if (e.Key == Key.Enter)
        {
            if (e.OriginalSource is System.Windows.Controls.Button) return;
            if (TabFindResults.SelectedItem is TabFindHit hit) SwitchToFoundTab(hit.Id);
        }
        else if (e.Key is Key.Up or Key.Down)
        {
            int count = TabFindResults.Items.Count;
            if (count > 0)
            {
                int index = Math.Clamp(TabFindResults.SelectedIndex + (e.Key == Key.Up ? -1 : 1), 0, count - 1);
                TabFindResults.SelectedIndex = index;
                TabFindResults.ScrollIntoView(TabFindResults.Items[index]);
            }
        }
        else return;
        e.Handled = true;
    }

    void MoveTab(int direction)
    {
        if (closedWindow || clearing || active == null || all.Count == 0) return;
        int current = all.IndexOf(active);
        if (current < 0) return;
        int next = (current + direction + all.Count) % all.Count;
        if (next != current) Show(all[next].State.Id);
    }

    void PreviousTab(object sender, RoutedEventArgs e) => MoveTab(-1);
    void NextTab(object sender, RoutedEventArgs e) => MoveTab(1);

    bool SelectTabShortcut(Key key, ModifierKeys modifiers)
    {
        if (closedWindow || clearing || active == null || !all.Contains(active)) return false;
        if (key == Key.Tab && (modifiers == ModifierKeys.Control ||
            modifiers == (ModifierKeys.Control | ModifierKeys.Shift)))
        {
            MoveTab(modifiers == ModifierKeys.Control ? 1 : -1);
            return true;
        }
        if (modifiers != ModifierKeys.Control || key < Key.D1 || key > Key.D9) return false;
        int index = key == Key.D9 ? all.Count - 1 : (int)key - (int)Key.D1;
        if (index < all.Count && all[index] != active) Show(all[index].State.Id);
        return true;
    }

    void OnKeyDown(object s, KeyEventArgs e)
    {
        if (closedWindow || clearing) return;
        if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.E)
        {
            // WPF activation can lag a modal dialog or a desktop switch.
            // Check the foreground owner, not the focused WebView child.
            if (!OwnsInput() || FinderIsOpen || BrowserMenu.IsSubmenuOpen || Tabs.IsDropDownOpen) return;
            e.Handled = true;
            if (!e.IsRepeat) OpenEngineList();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Escape &&
            CustomPanel.Visibility == Visibility.Visible && !Engine.IsDropDownOpen &&
            !Tabs.IsDropDownOpen && !BrowserMenu.IsSubmenuOpen && !VmGuideHasFocus)
        {
            e.Handled = true;
            if (!e.IsRepeat) DismissCustom(s, new());
            return;
        }
        // A local shortcut only moves focus. Enter/Space and the normal menu
        // selection remain separate user actions. Never activate this window.
        if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.M)
        {
            if (!OwnsInput() || FinderIsOpen || Tabs.IsDropDownOpen || Engine.IsDropDownOpen ||
                BrowserMenu.IsSubmenuOpen || !NetworkModeButton.IsVisible || !NetworkModeButton.IsEnabled) return;
            e.Handled = true;
            if (!e.IsRepeat && NetworkModeButton.Focus())
            {
                networkFocusRequests++;
                focusGeneration++;
                // A later shortcut in this same tab supersedes the editor
                // that opened the guide. Never carry it to another owner.
                if (VmHelpPanel.Visibility == Visibility.Visible && active != null &&
                    vmGuideOrigin == active.State.Id && NetworkModeButton.IsKeyboardFocused && OwnsInput())
                    vmGuideReturnTarget = NetworkModeButton;
            }
            return;
        }
        if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.T)
        {
            e.Handled = true;
            if (!e.IsRepeat) ReopenClosedTab(s, new());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key is Key.D or Key.H or Key.J ||
            Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.O)
        {
            e.Handled = true;
            if (e.IsRepeat) return;
            if (e.Key == Key.D) Bookmark(s, new());
            else if (e.Key == Key.H) ShowHistory(s, new());
            else if (e.Key == Key.J) ShowDownloads(s, new());
            else ShowBookmarks(s, new());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.K)
        {
            e.Handled = true;
            if (!e.IsRepeat) OpenOnceSearch(s, new());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Escape &&
            VmHelpPanel.Visibility == Visibility.Visible && VmGuideHasFocus &&
            !Engine.IsDropDownOpen && !Tabs.IsDropDownOpen && !BrowserMenu.IsSubmenuOpen)
        {
            e.Handled = true;
            CloseVmGuide(s, new());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Escape && onionOrigin != null &&
            (OnionNotice.Visibility == Visibility.Visible || OnionReturn.Visibility == Visibility.Visible) &&
            !Engine.IsDropDownOpen && !Tabs.IsDropDownOpen && !BrowserMenu.IsSubmenuOpen && !FinderIsOpen)
        {
            e.Handled = true;
            if (!e.IsRepeat) WithdrawOnionNotice();
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Escape &&
            (onceMenu != null || active?.OnceSearch != null) && !Engine.IsDropDownOpen &&
            !Tabs.IsDropDownOpen && !BrowserMenu.IsSubmenuOpen)
        {
            e.Handled = true;
            // Holding Escape to dismiss the notice must not also consume the provider.
            if (!e.IsRepeat) CancelOnceSearch(s, new());
            return;
        }
        if (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.Escape &&
            !Engine.IsDropDownOpen && !Tabs.IsDropDownOpen && !BrowserMenu.IsSubmenuOpen && FocusReviewedAddress())
        {
            e.Handled = true;
            return;
        }
        if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.A)
        {
            FindTabs(s, new());
            e.Handled = true;
            return;
        }
        if (SelectTabShortcut(e.Key, Keyboard.Modifiers)) { e.Handled = true; return; }
        if ((Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.L) ||
            (Keyboard.Modifiers == ModifierKeys.None && e.Key == Key.F6))
        {
            if (OwnsInput())
            {
                ClaimEditor();
                FocusAddress(s, new());
            }
        }
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.T) NewTab(s, new());
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.W) CloseTab(s, new());
        else if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.N) NewPrivate(s, new());
        else if (Keyboard.Modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && e.Key == Key.P) ShowVmGuide(s, new());
        else return;
        e.Handled = true;
    }

    void OnClosing(object? s, System.ComponentModel.CancelEventArgs e)
    {
        if (e.Cancel) return;
        DismissTabFinder();
        closedWindow = true;
        ReleasePickerObservation();
        WithdrawOnionNotice();
        CloseVmGuide(this, new());
        closedPages.Clear();
        UpdateReopenItem();
        DiscardPicker();
        lifecycleGeneration++;
        DetachDownloadObservers();
        Save();
        foreach (var item in all)
        {
            item.ReviewAddress = null;
            item.CompletedForReopen = null;
            CancelWaiting(item);
            CancelPopups(item);
            Retire(item);
        }
    }
}
