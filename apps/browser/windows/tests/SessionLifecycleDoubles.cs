// Engine/UI doubles only. MainWindow's actual C# handlers and file I/O are compiled unchanged.
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace System.Windows
{
    public class RoutedEventArgs : EventArgs
    {
    }
    public class Window
    {
        public event EventHandler<RoutedEventArgs>? Loaded;
    }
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
        public static MessageBoxResult Show(string text, string title, MessageBoxButton buttons = MessageBoxButton.OK) => Next;
    }
}
namespace System.Windows.Input
{
    public enum Key
    {
        Enter, L, T, N
    }
    [Flags]
    public enum ModifierKeys
    {
        None = 0, Control = 1, Shift = 2
    }
    public static class Keyboard
    {
        public static ModifierKeys Modifiers;
    }
    public class KeyEventArgs : EventArgs
    {
        public Key Key; public bool Handled;
    }
}
namespace System.Windows.Controls
{
    public class SelectionChangedEventArgs : EventArgs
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
    public class CoreWebView2Environment
    {
        public string UserDataFolder = "";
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
        public async Task ClearBrowsingDataAsync()
        {
            TestHost.ProfileClearCalls++;
            if (TestHost.ClearSteps.TryDequeue(out var step))
                await step();
        }
    }
    public class CoreWebView2NavigationStartingEventArgs : EventArgs
    {
        public ulong NavigationId; public bool IsRedirected, IsUserInitiated, Cancel;
    }
    public class CoreWebView2NavigationCompletedEventArgs : EventArgs
    {
        public ulong NavigationId; public bool IsSuccess;
    }
    public class PermissionArgs : EventArgs
    {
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
    public class DownloadArgs : EventArgs
    {
        public string ResultFilePath = ""; public bool Cancel; public CoreWebView2DownloadOperation DownloadOperation = new();
    }
    public class PopupArgs : EventArgs
    {
        public string Uri = ""; public bool Handled;
    }
    public class CoreWebView2
    {
        public CoreWebView2Environment Environment = new();
        public CoreWebView2Settings Settings = new();
        public CoreWebView2Profile Profile = new();
        public string DocumentTitle = "";
        public Uri? CurrentUri;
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
        public event EventHandler<PopupArgs>? NewWindowRequested;
        public void Navigate(string url) => NavigateFromPage(url, false);
        public void NavigateFromPage(string url, bool userInitiated)
        {
            var id = ++Latest;
            var args = new CoreWebView2NavigationStartingEventArgs { NavigationId = id, IsUserInitiated = userInitiated };
            NavigationStarting?.Invoke(this, args);
            if (args.Cancel)
                return;
            CurrentUri = new Uri(url);
            DocumentTitle = url;
            TestHost.NavigatedUrls.Add(url);
            if (AutoComplete)
                Complete(id);
        }
        public void Complete(ulong id, bool success = true) => NavigationCompleted?.Invoke(this, new() { NavigationId = id, IsSuccess = success });
        public bool ReplayStart(ulong id, bool redirected = true)
        {
            var args = new CoreWebView2NavigationStartingEventArgs { NavigationId = id, IsRedirected = redirected, IsUserInitiated = true };
            NavigationStarting?.Invoke(this, args);
            return args.Cancel;
        }
        public void Stop()
        {
        } // No claim about native cancellation timing; old callbacks remain injectable.
        public void Popup(string url)
        {
            var args = new PopupArgs { Uri = url };
            NewWindowRequested?.Invoke(this, args);
        }
    }
}
namespace Microsoft.Web.WebView2.Wpf
{
    public class WebView2 : IDisposable
    {
        public Microsoft.Web.WebView2.Core.CoreWebView2 CoreWebView2 = null!;
        public Uri? Source => CoreWebView2.CurrentUri;
        public bool CanGoBack = true, CanGoForward = true;
        public Task EnsureCoreWebView2Async(Microsoft.Web.WebView2.Core.CoreWebView2Environment environment)
        {
            CoreWebView2 = new()
            {
                Environment = environment
            };
            return Task.CompletedTask;
        }
        public void Reload() => CoreWebView2.Navigate(Source!.AbsoluteUri);
        public void GoBack() => Reload();
        public void GoForward() => Reload();
        public void Dispose()
        {
        }
    }
}
namespace YNXBrowser.Windows
{
    public class FakeText
    {
        public string Text = ""; public void Focus()
        {
        }
        public void SelectAll()
        {
        }
    }
    public class FakeTabs
    {
        public object? ItemsSource; public int SelectedIndex = -1;
    }
    public class FakeContent
    {
        public List<Microsoft.Web.WebView2.Wpf.WebView2> Children = new();
    }
    public partial class MainWindow
    {
        public FakeText Security = new(), Address = new();
        public FakeTabs Tabs = new();
        public FakeContent Content = new();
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
    public static int EnvironmentCalls, ProfileClearCalls;
    public static void Reset(string root)
    {
        Root = root;
        EnvironmentSteps.Clear();
        ClearSteps.Clear();
        NavigatedUrls.Clear();
        ReleaseActions.Clear();
        TrackedTasks.Clear();
        EnvironmentCalls = 0;
        ProfileClearCalls = 0;
        System.Windows.MessageBox.Next = System.Windows.MessageBoxResult.Yes;
    }
}
