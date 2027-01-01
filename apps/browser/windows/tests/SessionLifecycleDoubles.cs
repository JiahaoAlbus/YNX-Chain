// Engine/UI doubles only. MainWindow's actual C# handlers and file I/O are compiled unchanged.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace System.Windows
{
    public class RoutedEventArgs : EventArgs
    {
        public bool Handled;
    }
    public enum Visibility { Visible, Hidden, Collapsed }
    public readonly record struct Thickness(double Left, double Top, double Right, double Bottom)
    {
        public Thickness(double all) : this(all, all, all, all) { }
    }
    public readonly record struct Size(double Width, double Height);
    public sealed class SizeChangedEventArgs(double width) : RoutedEventArgs
    {
        public bool WidthChanged => true;
        public Size NewSize { get; } = new(width, 640);
    }
    public class UIElement : Input.IInputElement
    {
        public int Row, Column, ColumnSpan = 1, TabIndex;
        public double MaxWidth;
        public Thickness Margin;
        public virtual bool IsVisible => true;
        public virtual bool Focus() { Input.Keyboard.FocusedElement = this; return true; }
    }
    public enum WindowState { Normal, Minimized, Maximized }
    public sealed class Application
    {
        public static Application Current { get; } = new();
        public event EventHandler? Deactivated;
        public void TestLeave() => Deactivated?.Invoke(this, EventArgs.Empty);
    }
    public class Window
    {
        public event EventHandler? Closed;
        public WindowState WindowState { get; set; }
        public double MinWidth { get; set; } = 560;
        public double MinHeight { get; set; } = 480;
        public event EventHandler<RoutedEventArgs>? Loaded;
        public event EventHandler? Activated;
        public event EventHandler? Deactivated;
        public readonly IntPtr TestHandle = new(17);
        public void TestSetActive(bool active)
        {
            IsActive = active;
            if (active) Activated?.Invoke(this, EventArgs.Empty);
            else Deactivated?.Invoke(this, EventArgs.Empty);
        }
        public bool IsActive = true;
    }
    public enum MessageBoxImage { Warning }
    public enum MessageBoxButton
    {
        OK, YesNo, OKCancel
    }
    public enum MessageBoxResult
    {
        OK, Yes, No, Cancel
    }
    public static class MessageBox
    {
        public static MessageBoxResult Next = MessageBoxResult.Yes;
        public static string LastText = "", LastTitle = "";
        public static int Calls;
        public static Window? LastOwner;
        public static MessageBoxResult Show(Window owner, string text, string title,
            MessageBoxButton buttons = MessageBoxButton.OK, MessageBoxImage icon = MessageBoxImage.Warning) =>
            Record(owner, text, title);
        public static MessageBoxResult Show(string text, string title, MessageBoxButton buttons = MessageBoxButton.OK) =>
            Record(null, text, title);
        static MessageBoxResult Record(Window? owner, string text, string title)
        {
            LastOwner = owner;
            Calls++;
            LastText = text;
            LastTitle = title;
            return Next;
        }
    }
}
namespace System.Windows.Interop
{
    public sealed class WindowInteropHelper(Window owner)
    {
        public IntPtr Handle => owner.TestHandle;
    }
}
namespace System.Windows.Threading
{
    public enum DispatcherPriority { Background, Input }
    public static class Dispatcher
    {
        public static System.Runtime.CompilerServices.YieldAwaitable Yield(DispatcherPriority priority) => Task.Yield();
    }
}
namespace System.Windows.Input
{
    public static class KeyboardNavigation
    {
        public static void SetTabIndex(UIElement element, int index) => element.TabIndex = index;
    }
    public enum Key
    {
        Enter, L, T, N, W, P, Tab, D1, D2, D3, D4, D5, D6, D7, D8, D9, A, Up, Down, Escape, K, D, H, J, O, F6, M, E
    }
    [Flags]
    public enum ModifierKeys
    {
        None = 0, Control = 1, Shift = 2
    }
    public interface IInputElement { }
    public static class Keyboard
    {
        public static ModifierKeys Modifiers;
        public static IInputElement? FocusedElement;
    }
    public enum MouseButtonState { Released, Pressed }
    public static class Mouse
    {
        public static MouseButtonState LeftButton, RightButton;
        public static IInputElement? Captured;
    }
    public class KeyEventArgs : EventArgs
    {
        public Key Key; public bool IsRepeat, Handled; public object? OriginalSource;
    }
}
namespace System.Windows.Automation
{
    public static class AutomationProperties
    {
        public static void SetAutomationId(object view, string id) { }
        public static void SetName(object view, string name) { }
    }
}
namespace System.Windows.Controls
{
    public enum Dock { Left, Top, Right, Bottom }
    public static class DockPanel
    {
        public static void SetDock(YNXBrowser.Windows.FakeGuidePanel panel, Dock side) => panel.Side = side;
    }
    public static class Grid
    {
        public static void SetRow(UIElement element, int row) => element.Row = row;
        public static void SetColumn(UIElement element, int column) => element.Column = column;
        public static void SetColumnSpan(UIElement element, int span) => element.ColumnSpan = span;
    }
    public class TextChangedEventArgs : RoutedEventArgs { }
    public class Button : UIElement
    {
        public object? Tag, Content;
        public bool IsEnabled = true;
        public event EventHandler<RoutedEventArgs>? Click;
        public void Press() => Click?.Invoke(this, new RoutedEventArgs());
        public Visibility Visibility;
        public bool IsKeyboardFocused => ReferenceEquals(Input.Keyboard.FocusedElement, this);
        public override bool IsVisible => Visibility == System.Windows.Visibility.Visible;
    }
    public class MenuItem { }
    public class SelectionChangedEventArgs : RoutedEventArgs
    {
    }
}
namespace Microsoft.Web.WebView2.Core
{
    public enum CoreWebView2PermissionState
    {
        Allow, Deny
    }
    public class CoreWebView2EnvironmentOptions(string arguments)
    {
        public string Arguments = arguments;
    }
    public class CoreWebView2ControllerOptions
    {
        public string ProfileName = "";
        public bool IsInPrivateModeEnabled;
    }
    public class CoreWebView2Environment
    {
        public string UserDataFolder = "";
        public CoreWebView2ControllerOptions CreateCoreWebView2ControllerOptions() => new();
        public static async Task<CoreWebView2Environment> CreateAsync(string? userDataFolder = null, CoreWebView2EnvironmentOptions? options = null)
        {
            TestHost.EnvironmentCalls++;
            if (TestHost.EnvironmentSteps.TryDequeue(out var step))
                await step();
            return new()
            {
                UserDataFolder = Path.Combine(TestHost.Root, "profiles", Guid.NewGuid().ToString())
            };
        }
    }
    public class CoreWebView2Settings
    {
        public bool AreDefaultScriptDialogsEnabled;
    }
    public class CoreWebView2Profile
    {
        public bool IsInPrivateModeEnabled;
        public string ProfileName = "Default";
        public bool Deleted;
        public void Delete() => Deleted = true;
        public async Task ClearBrowsingDataAsync()
        {
            TestHost.ProfileClearCalls++;
            if (TestHost.ClearSteps.TryDequeue(out var step))
                await step();
        }
    }
    public class CoreWebView2NavigationStartingEventArgs : EventArgs
    {
        public string Uri = "";
        ulong id;
        public ulong NavigationId { get { TestHost.NavigationIdReads++; return id; } set { id = value; } }
        public bool IsRedirected, IsUserInitiated, Cancel;
    }
    public enum CoreWebView2WebErrorStatus
    {
        Unknown, CertificateCommonNameIsIncorrect, CertificateExpired, ClientCertificateContainsErrors,
        CertificateRevoked, CertificateIsInvalid, ServerUnreachable, Timeout, ErrorHttpInvalidServerResponse,
        ConnectionAborted, ConnectionReset, Disconnected, CannotConnect, HostNameNotResolved, OperationCanceled,
        RedirectFailed, UnexpectedError, ValidAuthenticationCredentialsRequired, ValidProxyAuthenticationRequired
    }
    public class CoreWebView2NavigationCompletedEventArgs : EventArgs
    {
        ulong id;
        bool success;
        public ulong NavigationId { get { TestHost.NavigationIdReads++; return id; } set { id = value; } }
        public bool IsSuccess { get { TestHost.SuccessReads++; return success; } set { success = value; } }
        public CoreWebView2WebErrorStatus WebErrorStatus { get; init; }
        public int? ResponseCode { get; init; }
        public int HttpStatusCode => ResponseCode ?? throw new NotImplementedException();
    }
    public sealed class Deferral(Action complete) : IDisposable
    {
        public void Dispose() => complete();
    }
    public class ReviewArgs : EventArgs
    {
        public bool Completed;
        public Deferral GetDeferral() => new(() => Completed = true);
    }
    public class PermissionArgs : ReviewArgs
    {
        public bool SavesInProfile = true;
        public string PermissionKind = "", Uri = ""; public CoreWebView2PermissionState State;
    }
    public enum CoreWebView2DownloadState { InProgress, Interrupted, Completed }
    public class CoreWebView2DownloadOperation
    {
        public string Uri = "";
        public string ResultFilePath = "";
        public CoreWebView2DownloadState State;
        public bool CanResume;
        public event EventHandler<object>? StateChanged;
        public void SetState(CoreWebView2DownloadState state, bool canResume = false)
        {
            State = state;
            CanResume = canResume;
            StateChanged?.Invoke(this, EventArgs.Empty);
        }
    }
    public class DownloadArgs : ReviewArgs
    {
        public string ResultFilePath = ""; public bool Cancel; public CoreWebView2DownloadOperation DownloadOperation = new();
    }
    public sealed class CoreWebView2Deferral(Action release) : IDisposable
    {
        public void Dispose() => release();
    }
    public class CoreWebView2NewWindowRequestedEventArgs : EventArgs
    {
        public string Uri = ""; public bool Handled, IsUserInitiated;
        public CoreWebView2? NewWindow;
        public int Deferred, Completed;
        public CoreWebView2Deferral GetDeferral()
        {
            Deferred++;
            return new(() => Completed++);
        }
    }
    public class CoreWebView2
    {
        public CoreWebView2Environment Environment = new();
        public CoreWebView2Settings Settings = new();
        public CoreWebView2Profile Profile = new();
        public string DocumentTitle = "";
        public Uri? CurrentUri;
        public string Source => CurrentUri?.AbsoluteUri ?? "about:blank";
        public event EventHandler<EventArgs>? SourceChanged;
        public void SignalSource() => SourceChanged?.Invoke(this, EventArgs.Empty);
        public void OpenDefaultDownloadDialog() { }
        public PermissionArgs AskPermission()
        {
            var args = new PermissionArgs { Uri = Source };
            PermissionRequested?.Invoke(this, args);
            return args;
        }
        public ulong Latest;
        public bool AutoComplete = true;
        public event EventHandler<CoreWebView2NavigationStartingEventArgs>? NavigationStarting;
        public event EventHandler<CoreWebView2NavigationCompletedEventArgs>? NavigationCompleted;
        public event EventHandler<EventArgs>? ProcessFailed;
        public event EventHandler<PermissionArgs>? PermissionRequested;
        public event EventHandler<DownloadArgs>? DownloadStarting;
        public DownloadArgs BeginDownload(string destination)
        {
            var e = new DownloadArgs { ResultFilePath = destination };
            e.DownloadOperation.Uri = "https://qa.invalid/archive";
            e.DownloadOperation.ResultFilePath = destination;
            DownloadStarting?.Invoke(this, e);
            return e;
        }
        public event EventHandler<CoreWebView2NewWindowRequestedEventArgs>? NewWindowRequested;
        public void Navigate(string url) => NavigateFromPage(url, false);
        public void NavigateFromPage(string url, bool userInitiated)
        {
            var id = ++Latest;
            var args = new CoreWebView2NavigationStartingEventArgs { NavigationId = id, Uri = url, IsUserInitiated = userInitiated };
            NavigationStarting?.Invoke(this, args);
            if (args.Cancel)
                return;
            CurrentUri = new Uri(url);
            DocumentTitle = url;
            SourceChanged?.Invoke(this, EventArgs.Empty);
            TestHost.NavigatedUrls.Add(url);
            if (AutoComplete)
                Complete(id);
        }
        public void Complete(ulong id, bool success = true, CoreWebView2WebErrorStatus error = CoreWebView2WebErrorStatus.Unknown,
            int? http = 0) => NavigationCompleted?.Invoke(this, new()
            { NavigationId = id, IsSuccess = success, WebErrorStatus = error, ResponseCode = http });
        public bool ReplayStart(ulong id, bool redirected = true, string? url = null)
        {
            var args = new CoreWebView2NavigationStartingEventArgs { NavigationId = id, Uri = url ?? Source, IsRedirected = redirected, IsUserInitiated = true };
            NavigationStarting?.Invoke(this, args);
            return args.Cancel;
        }
        public int StopCalls;
        public void Stop()
        {
            StopCalls++;
        } // No claim about native cancellation timing; old callbacks remain injectable.
        public CoreWebView2NewWindowRequestedEventArgs Popup(string url, bool user = true)
        {
            var args = new CoreWebView2NewWindowRequestedEventArgs { Uri = url, IsUserInitiated = user };
            NewWindowRequested?.Invoke(this, args);
            return args;
        }
        public void FailRenderer() => ProcessFailed?.Invoke(this, EventArgs.Empty);
    }
}
namespace Microsoft.Web.WebView2.Wpf
{
    public class WebView2 : System.Windows.UIElement, IDisposable
    {
        public Microsoft.Web.WebView2.Core.CoreWebView2 CoreWebView2 = null!;
        public Uri? Source => CoreWebView2.CurrentUri;
        public bool CanGoBack = true, CanGoForward = true;
        public System.Windows.Visibility Visibility;
        public override bool IsVisible => Visibility == System.Windows.Visibility.Visible;
        public async Task EnsureCoreWebView2Async(Microsoft.Web.WebView2.Core.CoreWebView2Environment environment,
            Microsoft.Web.WebView2.Core.CoreWebView2ControllerOptions? options = null)
        {
            TestHost.ControllerCalls++;
            if (TestHost.ControllerSteps.TryDequeue(out var step))
                await step();
            if (disposed)
            {
                TestHost.RetiredControllers++;
                throw new InvalidOperationException("Retired controller");
            }
            CoreWebView2 = new()
            {
                Environment = environment,
                Profile = new() { IsInPrivateModeEnabled = options?.IsInPrivateModeEnabled == true && !TestHost.RefusePrivacy,
                    ProfileName = options?.ProfileName ?? TestHost.OrdinaryProfile }
            };
        }
        public void Reload() => CoreWebView2.Navigate(Source!.AbsoluteUri);
        public void GoBack() => Reload();
        public void GoForward() => Reload();
        bool disposed;
        public void Dispose() => disposed = true;
    }
}
namespace YNXBrowser.Windows
{
    public class FakeText : System.Windows.UIElement
    {
        public System.Windows.Visibility Visibility;
        bool readOnly;
        public Action? BecameEditable;
        public bool IsReadOnly
        {
            get => readOnly;
            set
            {
                bool unlocking = readOnly && !value;
                readOnly = value;
                if (unlocking) BecameEditable?.Invoke();
            }
        }
        bool undoEnabled = true;
        public int UndoResets;
        public bool IsUndoEnabled
        {
            get => undoEnabled;
            set { if (undoEnabled && !value) UndoResets++; undoEnabled = value; }
        }
        string text = "";
        public string? ToolTip;
        public int Reads, Writes, FocusCalls;
        public string Text { get { Reads++; return text; } set { text = value; Writes++; } }
        public override bool Focus() { FocusCalls++; return base.Focus(); }
        public void Clear() => Text = "";
        public void SelectAll()
        {
        }
    }
    public class FakeGuidePanel : FakeText
    {
        public System.Windows.Controls.Dock Side = System.Windows.Controls.Dock.Right;
        public double Width = 356, Height = double.NaN;
    }
    public class FakeGuideScroll : FakeText
    {
        public int Resets;
        public void ScrollToTop() => Resets++;
    }
    public class FakeSearchOptions
    {
        public System.Windows.Visibility Visibility;
        public List<System.Windows.Controls.Button> Children = [];
    }
    public class FakeTabs : System.Windows.UIElement
    {
        public Action? Focused;
        public override bool Focus()
        {
            bool result = base.Focus();
            if (result) Focused?.Invoke();
            return result;
        }
        public bool IsKeyboardFocusWithin => ReferenceEquals(System.Windows.Input.Keyboard.FocusedElement, this);
        public bool IsDropDownOpen;
        public object? SelectedItem;
        object? tag;
        public int TagWrites;
        public object? Tag { get => tag; set { tag = value; TagWrites++; } }
        public object? ItemsSource { set { SelectedIndex = -1; } }
        public int SelectedIndex = -1;
        public int ScrollRequests;
        public void ScrollIntoView(object item) { ScrollRequests++; }
    }
    internal sealed class LocalDocsWindow
    {
        public static Func<LocalDocsWindow, bool?>? Visit;
        public string Query { get; }
        public bool Privacy { get; }
        public string? SelectedUrl { get; set; }

        public LocalDocsWindow(MainWindow owner, string query, bool privacy)
        {
            Query = query;
            Privacy = privacy;
        }

        public bool? ShowDialog() => Visit?.Invoke(this);
    }

    internal sealed class LibraryWindow
    {
        public static Func<LibraryWindow, bool?>? Visit;
        internal readonly Func<IReadOnlyList<LibraryEntry>> Source;
        internal readonly Func<LibraryEntry, bool>? Remove;
        internal readonly bool CanOpen;
        public LibraryEntry? Selected { get; set; }
        public LibraryWindow(MainWindow owner, string title, string boundary,
            Func<IReadOnlyList<LibraryEntry>> source, bool canOpen, Func<LibraryEntry, bool>? remove)
            => (Source, CanOpen, Remove) = (source, canOpen, remove);
        public bool? ShowDialog() => Visit?.Invoke(this);
    }
    internal sealed class TabFinderWindow(object owner, object anchor, object panel)
    {
        public static int Shown, ClosedCount;
        public bool IsActive { get; private set; }
        public event EventHandler? ContentRendered, Closed;
        public void Show() { IsActive = true; Shown++; ContentRendered?.Invoke(this, EventArgs.Empty); }
        public void Close() { IsActive = false; ClosedCount++; Closed?.Invoke(this, EventArgs.Empty); }
    }
    public class FakeFinderContent { public object? Content; }
    public class FakePopup { public bool IsOpen; }
    public class FakeFindResults
    {
        public System.Collections.IList Items = new List<object>();
        public int SelectedIndex = -1;
        public object? SelectedItem => SelectedIndex >= 0 && SelectedIndex < Items.Count ? Items[SelectedIndex] : null;
        System.Collections.IList? source;
        public System.Collections.IList? ItemsSource
        {
            get => source;
            set { source = value; Items = value ?? new List<object>(); SelectedIndex = -1; }
        }
        public void ScrollIntoView(object item) { }
    }
    // ReopenClosedTab routes real MenuItem senders through its deferred focus path.
    public class FakeMenu : System.Windows.Controls.MenuItem { public bool IsSubmenuOpen, IsEnabled; public string? ToolTip; }
    public class FakeContent
    {
        public List<Microsoft.Web.WebView2.Wpf.WebView2> Children = new();
    }
    public partial class MainWindow
    {
        // Read-only USER32 queries supplied by the real RouteVM partial.
        public bool TestForeground = true, TestEnabled = true;
        // Only the host identity is supplied by the controller harness.
        // The real guide and launch handlers decide whether it is supported.
        public (Architecture Host, Architecture Process, bool Windows10, bool Windows11) CompanionPlatform =
            (RuntimeInformation.OSArchitecture, RuntimeInformation.OSArchitecture, true, true);
        IntPtr GetForegroundWindow() => TestForeground ? TestHandle : IntPtr.Zero;
        bool IsWindowEnabled(IntPtr handle) => handle == TestHandle && TestEnabled;
        public System.Windows.Controls.Button ReloadButton = new();
        public System.Windows.Controls.Button StopButton = new() { Visibility = System.Windows.Visibility.Collapsed };
        public FakeText Security = new(), Address = new(), WelcomeText = new(), Identity = new(), TemplateInput = new(), CustomPanel = new(), Welcome = new(), HomeInput = new(), ModeLabel = new();
        public FakeSearchOptions OnceOptions = new();
        public FakeText OnceHint = new(), OnceTemplate = new(), OnceCustom = new(), OnceBar = new();
        public FakeText TransferCount = new() { Visibility = System.Windows.Visibility.Collapsed };
        public FakeText AddressSurface = new(), PageActions = new(), OnceCaption = new(), DownloadsCaption = new();
        public FakeText TemplateCaption = new();
        public void TestEngineClosed()
        {
            Engine.IsDropDownOpen = false;
            EngineListClosed(Engine, EventArgs.Empty);
        }
        public void TestPickEngine(string name)
        {
            Engine.SelectedItem = name;
            EngineChanged(Engine, new());
        }
        public FakeGuidePanel VmHelpPanel = new() { Visibility = System.Windows.Visibility.Collapsed };
        public FakeText VmHelpTitle = new(), VmHelpText = new();
        public FakeText VmCheckResult = new() { Visibility = System.Windows.Visibility.Collapsed };
        // Only the installed-file worker is substituted. Window state, result
        // presentation and cancellation still run the production controller.
        public Func<System.Threading.CancellationToken, Task<(System.Runtime.InteropServices.Architecture, int)>>
            InspectInstalledLauncherAsync = _ => throw new InvalidOperationException("Unexpected inspection");
        public FakeGuideScroll VmHelpScroll = new();
        public System.Windows.Controls.Button VmHelpClose = new();
        public System.Windows.Controls.Button NetworkModeButton = new();
        public System.Windows.Controls.Button OnionLauncher = new(), OnionResume = new();
        public FakeText OnionReturn = new() { Visibility = System.Windows.Visibility.Collapsed };
        public FakeText OnionNotice = new() { Visibility = System.Windows.Visibility.Collapsed };
        public FakeText CompanionStatus = new() { Visibility = System.Windows.Visibility.Collapsed };
        // No executable, real process or GUI. Keep the launcher's actual click,
        // cancellation and foreground checks on the serial controller context.
        public Task TestVerification = Task.CompletedTask, TestChildExit = Task.CompletedTask;
        public bool TestChildEnded, TestExitUnavailable, TestExitCodeUnavailable;
        public int TestChildCode, TestCodeReads;
        public int TestExitReads, TestChildDisposals, TestPinDisposals;
        public int TestVerifications, TestLaunches;
        public Action? TestBeforeStart;
        public bool TestOwnedModal;
        bool HasOwnedModal(IntPtr owner) => TestOwnedModal;
        async Task<CompanionDouble> TestVerifyCompanion()
        {
            TestVerifications++;
            await TestVerification;
            return new CompanionDouble(this);
        }
        sealed class CompanionDouble(MainWindow owner, bool child = false) : IDisposable
        {
            internal CompanionDouble? Start(Func<bool> take)
            {
                owner.TestBeforeStart?.Invoke();
                if (!take()) return null;
                owner.TestLaunches++;
                return new CompanionDouble(owner, true);
            }
            internal Task WaitForExitAsync() => owner.TestChildExit;
            internal int ExitCode
            {
                get
                {
                    owner.TestCodeReads++;
                    if (owner.TestExitCodeUnavailable) throw new InvalidOperationException("private detail");
                    return owner.TestChildCode;
                }
            }
            internal bool HasExited
            {
                get
                {
                    owner.TestExitReads++;
                    if (owner.TestExitUnavailable) throw new InvalidOperationException("unavailable");
                    return owner.TestChildEnded;
                }
            }
            public void Dispose()
            {
                if (child) owner.TestChildDisposals++;
                else owner.TestPinDisposals++;
            }
        }
        public System.Windows.Controls.MenuItem ModeGuideEntry = new();
        public FakePopup TabFinder = new();
        public FakeFinderContent FinderContentHost = new();
        public object TabFindPanel = new();
        public FakeFindResults TabFindResults = new();
        public FakeText TabFindInput = new(), TabFindEmpty = new();
        public FakeTabs Tabs = new(), Engine = new(), TabStrip = new();
        public FakeContent ViewHost = new();
        public FakeMenu BrowserMenu = new(), ReopenItem = new();
        public System.Windows.Controls.Button HomeSubmitButton = new();
        public System.Windows.Controls.Button ReviewOpenButton = new() { Visibility = System.Windows.Visibility.Collapsed };
        void InitializeComponent()
        {
        }
    }
    public static class WalletRequestBuilder
    {
        public static Uri CreateAuthorizationUri() => throw new Exception("Wallet is outside this fixture");
        public static string ValidateCallback(Uri uri) => throw new Exception("Wallet is outside this fixture");
    }
}
public static class TestHost
{
    public static string Root = "";
    public static Queue<Func<Task>> EnvironmentSteps = new(), ClearSteps = new();
    public static List<string> NavigatedUrls = new();
    public static List<Action> ReleaseActions = new();
    public static List<Task> TrackedTasks = new();
    public static Task Track(Task task)
    {
        TrackedTasks.Add(task);
        return task;
    }
    public static bool RefusePrivacy;
    public static string OrdinaryProfile = "Default";
    public static Queue<Func<Task>> ControllerSteps = new();
    public static int NavigationIdReads, SuccessReads;
    public static int EnvironmentCalls, ControllerCalls, ProfileClearCalls, RetiredControllers;
    public static void Reset(string root)
    {
        Root = root;
        RefusePrivacy = false;
        OrdinaryProfile = "Default";
        NavigationIdReads = SuccessReads = 0;
        ControllerCalls = RetiredControllers = 0;
        ControllerSteps.Clear();
        EnvironmentSteps.Clear();
        ClearSteps.Clear();
        NavigatedUrls.Clear();
        ReleaseActions.Clear();
        TrackedTasks.Clear();
        EnvironmentCalls = 0;
        ProfileClearCalls = 0;
        System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.Yes;
        System.Windows.MessageBox.LastOwner = null;
        System.Windows.MessageBox.LastText = System.Windows.MessageBox.LastTitle = "";
    }
}

namespace YNXBrowser.Windows
{
    internal static class DownloadReviewWindow
    {
        internal static Func<string, string?>? OnShow;
        internal static string? Review(MainWindow owner, string host, string proposed, bool isPrivate)
        {
            if (OnShow != null) return OnShow(proposed);
            return System.Windows.MessageBox.Next == System.Windows.MessageBoxResult.Yes ? proposed : null;
        }
    }
}
