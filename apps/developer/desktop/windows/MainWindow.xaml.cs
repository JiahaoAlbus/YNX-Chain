using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace YNXDeveloper;

public partial class MainWindow : Window
{
    public const string WorkspaceUrl = "https://developer.ynxweb4.com/";
    readonly AcceptanceOptions? acceptance;
    readonly SemaphoreSlim menuLock = new(1, 1);
    long generation;
    bool ready, closing, closed;
    Mutex? profileLock;
    WindowsLocalWorkbenchSession? localSession;
    WindowsLocalStartupUncertainException? localStartupFailure;
    bool localPresented, localPreparing, localRecoveryLeaving, localRetirementStarted;
    string profilePath = "", geometryPath = "";
    public MainWindow() : this(null) { }
    internal MainWindow(AcceptanceOptions? options)
    {
        acceptance = options;
        InitializeComponent(); Loaded += Start; Closing += Stop;
        if (acceptance != null) Title = $"YNX Developer — QA — {HostPolicy.PackagedSource()}";
        Bind(ApplicationCommands.New, () => FileCommand("new-file"));
        Bind(ApplicationCommands.Open, () => FileCommand("import-project"));
        Bind(ApplicationCommands.Save, () => FileCommand("save"));
        Bind(ApplicationCommands.SelectAll, () => EditCommand("selectAll"));
        Bind(ApplicationCommands.Undo, () => EditCommand("undo"));
        Bind(ApplicationCommands.Redo, () => EditCommand("redo"));
        Bind(ApplicationCommands.Cut, () => EditCommand("cut"));
        Bind(ApplicationCommands.Copy, () => EditCommand("copy"));
        Bind(ApplicationCommands.Paste, () => EditCommand("paste"));
        var export = new RoutedCommand(); Bind(export, () => FileCommand("export-project"));
        InputBindings.Add(new KeyBinding(export, new KeyGesture(Key.S, ModifierKeys.Control | ModifierKeys.Shift)));
    }
    void Bind(ICommand command, Func<Task> action) => CommandBindings.Add(new CommandBinding(command, async (_, e) => { e.Handled = true; await RunMenu(action); }, (_, e) => { e.CanExecute = ready && !closing; e.Handled = true; }));
    async Task RunMenu(Func<Task> action)
    {
        if (!ready || closing || !await menuLock.WaitAsync(0)) return;
        try { await action(); }
        catch (Exception error) { Status.Text = error.Message; if (acceptance == null) MessageBox.Show(this, error.Message, "Command could not complete", MessageBoxButton.OK, MessageBoxImage.Warning); }
        finally { menuLock.Release(); }
    }
    async void Start(object sender, RoutedEventArgs e)
    {
        try
        {
            profilePath = acceptance?.PrepareProfile() ?? await SelectProfile();
            if (profilePath == "") { closed = true; Close(); return; }
            var lockId = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(profilePath).ToUpperInvariant())));
            profileLock = new Mutex(true, "Local\\YNXDeveloper-" + lockId, out var created);
            if (!created) { profileLock.Dispose(); profileLock = null; throw new IOException("This workspace profile is already open. Close that YNX Developer window before reopening it."); }
            geometryPath = Path.Combine(acceptance == null ? ProfileStorage.Root : profilePath, "window.json");
            var geometry = await ProfileStorage.ReadGeometry(geometryPath, SystemParameters.WorkArea);
            if (geometry != null) { Left = geometry.Left; Top = geometry.Top; Width = geometry.Width; Height = geometry.Height; }
            Status.Text = "Starting the workspace browser…";
            var environment = await CoreWebView2Environment.CreateAsync(null, profilePath);
            await Browser.EnsureCoreWebView2Async(environment);
            Browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
            Browser.CoreWebView2.Settings.AreHostObjectsAllowed = false;
            Browser.CoreWebView2.Settings.IsWebMessageEnabled = false;
            Browser.CoreWebView2.WebMessageReceived += LocalWebMessage;
            Browser.CoreWebView2.NavigationStarting += (_, args) =>
            {
                if (localRetirementStarted || localStartupFailure != null) { args.Cancel = true; return; }
                if (HostPolicy.WalletPairNavigation(Browser.CoreWebView2.Source, args.Uri, args.IsUserInitiated)) {
                    args.Cancel = true;
                    try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); }
                    catch { Status.Text = "YNX Wallet could not open. Use the pairing QR on the Wallet sign-in page."; }
                    return;
                }
                if (localSession != null ? !LocalDocument(args.Uri) : !HostPolicy.BrowserDocument(args.Uri)) { args.Cancel = true; Status.Text = "This address cannot open in the current workspace. Saved projects are retained."; return; }
                Browser.CoreWebView2.Settings.IsWebMessageEnabled = localSession != null && LocalDocument(args.Uri);
                generation++; ready = false; LocalRetryDraft.Visibility = Visibility.Collapsed; LocalLeaveDraft.Visibility = Visibility.Collapsed;
                LocalLoadingMessage.Text = "Preparing the local project…";
                Status.Text = "Opening " + new Uri(args.Uri).Host + "…";
            };
            Browser.CoreWebView2.NewWindowRequested += (_, args) => {
                args.Handled = true;
                if (localRetirementStarted || localStartupFailure != null) return;
                if (HostPolicy.WalletPairNavigation(Browser.CoreWebView2.Source, args.Uri, args.IsUserInitiated)) {
                    try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); }
                    catch { Status.Text = "YNX Wallet could not open. Use the pairing QR on the Wallet sign-in page."; }
                }
                else if (args.IsUserInitiated && (localSession != null ? LocalDocument(args.Uri) : HostPolicy.BrowserDocument(args.Uri))) Browser.CoreWebView2.Navigate(args.Uri);
                else Status.Text = "Use a reviewed workspace link to open this page.";
            };
            Browser.CoreWebView2.NavigationCompleted += NavigationCompleted;
            Browser.CoreWebView2.ProcessFailed += (_, _) => { generation++; ready = false; Status.Text = "Workspace browser stopped. Saved profile is retained. Close and reopen to retry."; };
            if (acceptance != null) Browser.CoreWebView2.ScriptDialogOpening += acceptance.ScriptDialog;
            Browser.Source = new Uri(acceptance == null ? WorkspaceUrl + "projects" : WorkspaceUrl);
        }
        catch (Exception error)
        {
            Status.Text = "Startup failed: " + error.Message;
            if (acceptance != null) await FinishAcceptance(error);
            else MessageBox.Show(this, error.Message + "\n\nExisting profile data is retained. Close and reopen to retry.", "Workspace startup failed", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }
    async Task<string> SelectProfile()
    {
        if (Directory.Exists(ProfileStorage.Stable)) return ProfileStorage.Stable;
        var answer = MessageBox.Show(this,
            "Choose how to open this installation.\n\nYes: copy an existing WebView2 profile from an earlier portable installation. Close the earlier app first; its original data will be retained.\nNo: explicitly create a new empty profile. This does not restore previous work.\nCancel: leave all data unchanged.",
            "Workspace profile", MessageBoxButton.YesNoCancel, MessageBoxImage.Question);
        if (answer == MessageBoxResult.Cancel) return "";
        if (answer == MessageBoxResult.Yes)
        {
            var picker = new OpenFolderDialog { Title = "Select the earlier executable’s .WebView2 folder", InitialDirectory = Directory.Exists(ProfileStorage.Legacy) ? ProfileStorage.Legacy : Path.GetDirectoryName(Environment.ProcessPath) ?? "" };
            if (picker.ShowDialog(this) != true) return "";
            Status.Text = "Copying and verifying the previous profile. Original data is retained…";
            await ProfileStorage.CopyLegacy(picker.FolderName, ProfileStorage.Stable);
        }
        else await Task.Run(() => Directory.CreateDirectory(ProfileStorage.Stable));
        return ProfileStorage.Stable;
    }
    async void NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (localRetirementStarted) return;
        var expected = generation;
        try
        {
            if (localSession == null && !localPreparing) { LocalLoadingShield.Visibility = Visibility.Collapsed; Browser.IsEnabled = true; }
            if (!e.IsSuccess) throw new IOException("Workspace navigation failed: " + e.WebErrorStatus);
            if (localSession != null)
            {
                if (!LocalDocument(Browser.CoreWebView2.Source)) throw new IOException("Local workbench origin changed.");
                for (var attempt = 0; attempt < 180; attempt++)
                {
                    AssertDocument(expected);
                    var state = await Evaluate("(async()=>{if(!window.__ynxWindowsWorkbenchClose||!window.__ynxWindowsWorkbenchCommand||!window.__ynxWindowsWorkbenchReady)return 'starting';try{return await window.__ynxWindowsWorkbenchReady()?'ready':'starting'}catch{return 'draft-unavailable'}})()", expected);
                    if (state.ValueKind == JsonValueKind.String && state.GetString() == "draft-unavailable")
                    {
                        Status.Text = "Original draft recovery is unavailable; the local editor remains closed.";
                        LocalLoadingMessage.Text = "Draft recovery is unavailable. Original backups are retained.";
                        LocalRetryDraft.IsEnabled = true; LocalLeaveDraft.IsEnabled = true;
                        LocalRetryDraft.Visibility = Visibility.Visible; LocalLeaveDraft.Visibility = localPresented ? Visibility.Collapsed : Visibility.Visible;
                        return;
                    }
                    if (state.ValueKind == JsonValueKind.String && state.GetString() == "ready") { PresentLocalWorkbench(); return; }
                    await Task.Delay(500);
                }
                throw new TimeoutException("The local workbench did not confirm its original project context.");
            }
            if (!HostPolicy.TrustedDocument(Browser.CoreWebView2.Source)) {
                ready = false;
                Status.Text = "Hosted workspace · " + new Uri(Browser.CoreWebView2.Source).Host;
                CommandManager.InvalidateRequerySuggested();
                return;
            }
            for (var attempt = 0; attempt < 180; attempt++)
            {
                AssertDocument(expected);
                var state = await Host(new { command = "state" });
                if (state.TryGetProperty("state", out var value) && value.GetProperty("workspaceReady").GetBoolean() && (acceptance == null || value.GetProperty("editorReady").GetBoolean()))
                {
                    var identity = await Evaluate("(async()=>{const r=await fetch('/healthz',{cache:'no-store'});if(!r.ok)throw Error('Runtime identity unavailable');return await r.json()})()", expected);
                    var source = identity.GetProperty("sourceCommit").GetString();
                    var schema = state.TryGetProperty("schema", out var contract) ? contract.GetString() : null;
                    // Ordinary installs follow compatible hosted updates. Only acceptance binds
                    // one exact source; otherwise every web release would disable installed File/Edit.
                    if (!HostPolicy.CompatibleWorkspace(schema, source, HostPolicy.RuntimeCheckpoint(), acceptance != null))
                        throw new IOException(acceptance != null ? "Acceptance runtime or workspace contract differs from the packaged checkpoint." : "The hosted workspace contract is incompatible. Update the installer to continue.");
                    ready = true; Status.Text = "Workspace ready · " + source![..12];
                    CommandManager.InvalidateRequerySuggested();
                    if (acceptance != null) { await NativeAcceptance.Run(this, acceptance); await FinishAcceptance(null); }
                    return;
                }
                await Task.Delay(500);
            }
            throw new TimeoutException("The page did not expose a ready editor. Recovery dialogs and saved data have been left intact.");
        }
        catch (Exception error)
        {
            if (expected != generation || closed || localRetirementStarted) return;
            ready = false; Status.Text = error.Message;
            if (localSession != null && !localPresented)
            {
                if (!await RetireUnpresentedLocalSession()) return;
                Browser.CoreWebView2.Navigate(WorkspaceUrl + "projects");
                MessageBox.Show(this, error.Message + "\n\nOriginal project and task records were retained.", "Local project could not open", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
            if (acceptance != null) await FinishAcceptance(error);
        }
    }
    void PresentLocalWorkbench()
    {
        if (localRetirementStarted) return;
        ready = true; localPresented = true; LocalRetryDraft.Visibility = Visibility.Collapsed; LocalLeaveDraft.Visibility = Visibility.Collapsed;
        LocalLoadingShield.Visibility = Visibility.Collapsed; Browser.IsEnabled = true; Status.Text = "Local project ready."; CommandManager.InvalidateRequerySuggested();
    }
    async Task<bool> RetireUnpresentedLocalSession()
    {
        var original = localSession;
        if (original == null || localPresented || localRetirementStarted) return false;
        ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible; localRetirementStarted = true;
        try { await original.DisposeAsync(); }
        catch (Exception error) { Status.Text = "Original project closure is unconfirmed; its data and session are retained: " + error.Message; return false; }
        if (localSession != original) { Status.Text = "Original project closure is unconfirmed; its data and session are retained."; return false; }
        localSession = null; localRetirementStarted = false; return true;
    }
    async void RetryLocalDraft(object sender, RoutedEventArgs e)
    {
        var expected = generation; var original = localSession;
        if (closed || closing || ready || original == null || localRecoveryLeaving) return;
        LocalRetryDraft.IsEnabled = false; LocalLeaveDraft.IsEnabled = false;
        try
        {
            var result = await Evaluate("(async()=>{if(typeof window.__ynxWindowsWorkbenchRetryDraft!=='function')return false;return await window.__ynxWindowsWorkbenchRetryDraft()})()", expected);
            if (closed || expected != generation || localSession != original) return;
            if (result.ValueKind == JsonValueKind.True) PresentLocalWorkbench();
            else Status.Text = "Draft recovery is still unavailable. Original backups are retained.";
        }
        catch (Exception error) { if (!closed && expected == generation && localSession == original) Status.Text = "Draft recovery could not be confirmed: " + error.Message; }
        finally { if (!closed && expected == generation && localSession == original && !ready && !localRecoveryLeaving) { LocalRetryDraft.IsEnabled = true; LocalLeaveDraft.IsEnabled = true; } }
    }
    async void LeaveLocalDraft(object sender, RoutedEventArgs e)
    {
        var expected = generation; var original = localSession;
        if (closed || closing || ready || original == null || localPresented || localRecoveryLeaving) return;
        localRecoveryLeaving = true; LocalRetryDraft.IsEnabled = false; LocalLeaveDraft.IsEnabled = false;
        try
        {
            localRetirementStarted = true; await original.DisposeAsync();
            if (closed || expected != generation || localSession != original) return;
            localSession = null; localRetirementStarted = false; localRecoveryLeaving = false; Browser.CoreWebView2.Navigate(WorkspaceUrl + "projects");
        }
        catch (Exception error) { if (!closed && expected == generation && localSession == original) Status.Text = "Local project closure is unconfirmed; original data is retained: " + error.Message; }
    }
    void AssertDocument(long expected)
    {
        if (closed || Browser.CoreWebView2 == null || expected != generation || (localSession != null ? !LocalDocument(Browser.CoreWebView2.Source) : !HostPolicy.TrustedDocument(Browser.CoreWebView2.Source))) throw new InvalidOperationException("Workspace document changed; command stopped.");
    }
    bool LocalDocument(string? address) => localSession != null && Uri.TryCreate(address, UriKind.Absolute, out var uri) && localSession.Owns(uri);
    void LocalWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        string? message; try { message = args.TryGetWebMessageAsString(); } catch { return; }
        var current = Browser.CoreWebView2?.Source;
        if (!WindowsWorkbenchMessagePolicy.MayOpenFolder(localSession != null && !localPreparing && !localRetirementStarted && localStartupFailure == null,
            ready && localPresented, closing || closed, LocalDocument(args.Source), LocalDocument(current), args.Source, current, message)) return;
        if (WindowsWorkbenchMessagePolicy.TryFolderRequest(message, out var requestId)) OpenLocalFolder(this, new LocalFolderRequestArgs(requestId, args.Source));
    }
    sealed class LocalFolderRequestArgs(string requestId, string source) : RoutedEventArgs
    {
        internal string RequestId { get; } = requestId;
        internal string SourceDocument { get; } = source;
    }
    bool ReplyFolderRequest(RoutedEventArgs args, string status)
    {
        if (args is not LocalFolderRequestArgs request) return true;
        var current = Browser.CoreWebView2?.Source;
        if (!WindowsWorkbenchMessagePolicy.MayOpenFolder(localSession != null && !localPreparing && !localRetirementStarted && localStartupFailure == null,
            ready && localPresented, closing || closed, LocalDocument(request.SourceDocument), LocalDocument(current), request.SourceDocument, current, "ynx-open-folder:" + request.RequestId)) return false;
        try { Browser.CoreWebView2!.PostWebMessageAsJson(JsonSerializer.Serialize(new { action = "folder-picker", requestId = request.RequestId, status })); return true; }
        catch { return false; }
    }
    internal async Task<JsonElement> Evaluate(string expression, long? expectedGeneration = null)
    {
        var expected = expectedGeneration ?? generation; AssertDocument(expected);
        // Evaluates in the main frame only. No arbitrary expression is accepted from web content or native menu payloads.
        var localOrigin = localSession?.Origin.GetLeftPart(UriPartial.Authority);
        var guard = localOrigin == null ? "location.origin!=='https://developer.ynxweb4.com'||!['/','/guest-workspace','/wallet-auth/callback'].includes(location.pathname)" : "location.origin!==" + JsonSerializer.Serialize(localOrigin);
        var guarded = "(async()=>{if(window.top!==window.self||" + guard + ")throw Error('Untrusted document');return await (" + expression + ")})()";
        var result = await Browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression = guarded, awaitPromise = true, returnByValue = true }));
        AssertDocument(expected);
        if (result.Length > HostPolicy.MaxProjectBytes * 8) throw new InvalidDataException("Workspace response too large.");
        using var doc = JsonDocument.Parse(result);
        if (doc.RootElement.TryGetProperty("exceptionDetails", out _)) throw new InvalidOperationException("Workspace command failed; no native fallback was executed.");
        if (!doc.RootElement.GetProperty("result").TryGetProperty("value", out var value)) throw new InvalidDataException("Workspace command returned no acknowledgement.");
        return value.Clone();
    }
    internal async Task<JsonElement> Host(object command)
    {
        return await Evaluate("(window.__ynxDesktopHost ? window.__ynxDesktopHost(" + JsonSerializer.Serialize(command) + ") : {status:'not-ready'})");
    }
    internal static void RequireHandled(JsonElement value)
    {
        if (!value.TryGetProperty("schema", out var schema) || schema.GetString() != HostPolicy.WorkspaceSchema) throw new IOException("Workspace command contract is incompatible.");
        if (value.GetProperty("status").GetString() != "handled") throw new IOException("Workspace did not accept the command: " + value.GetRawText()[..Math.Min(512, value.GetRawText().Length)]);
    }
    internal async Task<JsonElement> FileCommand(string command, string? path = null, string? content = null)
    {
        var expected = generation; AssertDocument(expected);
        if (localSession != null)
        {
            if (command != "save") throw new InvalidOperationException("Use the local workbench to manage this project.");
            await LocalCommand("core.save"); Status.Text = "Saved in the local project.";
            return JsonSerializer.SerializeToElement(new { schema = HostPolicy.WorkspaceSchema, status = "handled" });
        }
        if (command == "save") { var saved = await Host(new { command }); RequireHandled(saved); Status.Text = "Saved to this workspace profile."; return saved; }
        if (command == "new-file")
        {
            path ??= PromptPath();
            if (path == null) return JsonSerializer.SerializeToElement(new { status = "cancelled" });
            if (!HostPolicy.SafeRelativePath(path)) throw new InvalidDataException("Use a safe relative file path (up to 240 characters).");
            AssertDocument(expected); var created = await Host(new { command, path }); RequireHandled(created); return created;
        }
        if (command == "import-project")
        {
            if (content == null)
            {
                var dialog = new OpenFileDialog { Filter = "YNX project JSON (*.json)|*.json", CheckFileExists = true };
                if (dialog.ShowDialog(this) != true) return JsonSerializer.SerializeToElement(new { status = "cancelled" });
                path = dialog.FileName;
                content = await Task.Run(() =>
                {
                    using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                    if (file.Length > HostPolicy.MaxProjectBytes) throw new InvalidDataException("Project import exceeds the size limit.");
                    using var reader = new StreamReader(file, new UTF8Encoding(false, true), false); return reader.ReadToEnd();
                });
            }
            AssertDocument(expected);
            if (Encoding.UTF8.GetByteCount(content) > HostPolicy.MaxProjectBytes) throw new InvalidDataException("Project import exceeds the size limit.");
            var result = await Host(new { command, filename = Path.GetFileName(path ?? "project.json"), content });
            if (result.GetProperty("status").GetString() != "cancelled") RequireHandled(result);
            return result;
        }
        if (command == "export-project")
        {
            var result = await Host(new { command }); RequireHandled(result);
            if (acceptance != null) return result; // QA compares this exact model result; it does not pretend to exercise the picker.
            var dialog = new SaveFileDialog { FileName = Path.GetFileName(result.GetProperty("filename").GetString()), Filter = "YNX project JSON (*.json)|*.json" };
            if (dialog.ShowDialog(this) == true) { AssertDocument(expected); await ProfileStorage.WriteAtomic(dialog.FileName, result.GetProperty("content").GetString()!); }
            return result;
        }
        throw new InvalidOperationException("Unknown file command.");
    }
    string? PromptPath()
    {
        var input = new System.Windows.Controls.TextBox { Margin = new Thickness(16), MinWidth = 320 };
        var button = new System.Windows.Controls.Button { Content = "Create file", IsDefault = true, Margin = new Thickness(16), Padding = new Thickness(10) };
        var panel = new System.Windows.Controls.StackPanel(); panel.Children.Add(input); panel.Children.Add(button);
        var dialog = new Window { Owner = this, Title = "New file — relative path", Content = panel, SizeToContent = SizeToContent.WidthAndHeight, WindowStartupLocation = WindowStartupLocation.CenterOwner, ResizeMode = ResizeMode.NoResize };
        button.Click += (_, _) => dialog.DialogResult = true; dialog.Loaded += (_, _) => input.Focus();
        return dialog.ShowDialog() == true ? input.Text : null;
    }
    internal async Task EditCommand(string command)
    {
        if (!HostPolicy.EditCommand(command)) throw new InvalidOperationException("Unknown edit command.");
        if (localSession != null) { await LocalCommand(command == "selectAll" ? "core.selectAll" : "core." + command); return; }
        var expected = generation; AssertDocument(expected);
        var route = await Evaluate("(()=>{const target=document.activeElement;const route=window.__ynxDesktopEdit?window.__ynxDesktopEdit(" + JsonSerializer.Serialize(command) + "): 'blocked';window.__ynxWindowsEditFocus=route==='native'?target:null;return route})()", expected);
        if (route.GetString() == "handled") return;
        if (route.GetString() != "native") throw new InvalidOperationException("Focus an editable text control to use this command.");
        AssertDocument(expected); Browser.Focus();
        var sameFocus = await Evaluate("Boolean(window.__ynxWindowsEditFocus&&window.__ynxWindowsEditFocus.isConnected&&window.__ynxWindowsEditFocus===document.activeElement)", expected);
        if (sameFocus.ValueKind != JsonValueKind.True) throw new InvalidOperationException("Text focus changed; command stopped.");
        // Exactly one browser keyboard chord; never global SendInput or an execCommand/model fallback.
        var key = command switch { "selectAll" => "A", "undo" => "Z", "redo" => "Y", "cut" => "X", "copy" => "C", "paste" => "V", _ => throw new InvalidOperationException() };
        await Browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "rawKeyDown", modifiers = 2, key = key.ToLowerInvariant(), code = "Key" + key, windowsVirtualKeyCode = (int)key[0] }));
        AssertDocument(expected);
        await Browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "keyUp", modifiers = 2, key = key.ToLowerInvariant(), code = "Key" + key, windowsVirtualKeyCode = (int)key[0] }));
        AssertDocument(expected);
    }
    async void NewFile(object s, RoutedEventArgs e) => await RunMenu(() => FileCommand("new-file"));
    async void OpenProject(object s, RoutedEventArgs e) => await RunMenu(() => FileCommand("import-project"));
    async void OpenLocalFolder(object s, RoutedEventArgs e)
    {
        if (localStartupFailure != null) { Status.Text = "Original project startup cleanup is unconfirmed; its resources are retained."; return; }
        if (localSession != null && !ready) { Status.Text = "Resolve or leave the current draft recovery first."; return; }
        if (closing || Browser.CoreWebView2 == null || !await menuLock.WaitAsync(0)) { ReplyFolderRequest(e, "unavailable"); return; }
        try
        {
            if (!ReplyFolderRequest(e, "accepted")) return;
            var picker = new OpenFolderDialog { Title = "Open local project folder" };
            if (picker.ShowDialog(this) != true) return;
            if (localSession != null) { await ConfirmLocalClose(); ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible; localRetirementStarted = true; await localSession.DisposeAsync(); localSession = null; localRetirementStarted = false; }
            else if (ready) RequireHandled(await FileCommand("save"));
            localPreparing = true; Browser.IsEnabled = false;
            Status.Text = "Preparing the selected local project…";
            var session = await Task.Run(() => WindowsLocalWorkbenchSession.StartAsync(picker.FolderName, CancellationToken.None));
            localSession = session; localPreparing = false; localPresented = false; LocalLoadingShield.Visibility = Visibility.Visible;
            var cookie = Browser.CoreWebView2.CookieManager.CreateCookie(session.CookieName, session.CookieValue, session.CookieDomain, "/");
            cookie.IsHttpOnly = true; cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict; Browser.CoreWebView2.CookieManager.AddOrUpdateCookie(cookie);
            ready = false; Browser.CoreWebView2.Navigate(session.Origin.AbsoluteUri);
        }
        catch (Exception error) {
            localPreparing = false;
            if (error is WindowsLocalStartupUncertainException uncertain)
            {
                localStartupFailure = uncertain; localRetirementStarted = true; ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible;
                Status.Text = "Original project startup cleanup is unconfirmed; its resources are retained: " + uncertain.Message; return;
            }
            if (localSession != null && !localPresented) { if (!await RetireUnpresentedLocalSession()) return; Browser.CoreWebView2.Navigate(WorkspaceUrl + "projects"); }
            else if (localSession != null && ready) { LocalLoadingShield.Visibility = Visibility.Collapsed; Browser.IsEnabled = true; }
            else if (localSession != null) { Status.Text = "Original project closure is unconfirmed; its data and session are retained."; }
            else if (LocalLoadingShield.Visibility == Visibility.Visible) Browser.CoreWebView2.Navigate(WorkspaceUrl + "projects");
            else Browser.IsEnabled = true;
            if (localSession == null || ready) Status.Text = "Local project did not start: " + error.Message;
            MessageBox.Show(this, error.Message + "\n\nOriginal project and task records were retained.", "Local project", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
        finally { menuLock.Release(); }
    }
    async Task LocalCommand(string command)
    {
        var result = await Evaluate("window.__ynxWindowsWorkbenchCommand(" + JsonSerializer.Serialize(command) + "," + JsonSerializer.Serialize(Guid.NewGuid().ToString("D")) + ")");
        if (!result.TryGetProperty("accepted", out var accepted) || accepted.ValueKind != JsonValueKind.True) throw new IOException("The local workbench did not confirm the command.");
    }
    async Task ConfirmLocalClose()
    {
        if (localSession == null) return;
        if (!ready) throw new IOException("The local workbench cannot confirm that unsaved changes are safe to close.");
        var result = await Evaluate("window.__ynxWindowsWorkbenchClose(" + JsonSerializer.Serialize(Guid.NewGuid().ToString("D")) + ")");
        if (result.ValueKind != JsonValueKind.True) throw new IOException("The local workbench did not confirm closing.");
    }
    async void ExportProject(object s, RoutedEventArgs e) => await RunMenu(() => FileCommand("export-project"));
    async void Save(object s, RoutedEventArgs e) => await RunMenu(() => FileCommand("save"));
    async void Edit(object s, RoutedEventArgs e) { if (s is System.Windows.Controls.MenuItem item && item.Tag is string command) await RunMenu(() => EditCommand(command)); }
    async void Reload(object s, RoutedEventArgs e) {
        if (localRetirementStarted || localStartupFailure != null) return;
        if (localSession != null) { await RunMenu(async () => { await ConfirmLocalClose(); Browser.Reload(); }); return; }
        if (ready) await RunMenu(async () => { RequireHandled(await FileCommand("save")); Browser.Reload(); });
        else if (!closing && Browser.CoreWebView2 != null) Browser.Reload();
    }
    async Task NavigateWorkspace(string? destination, int history = 0)
    {
        if (localStartupFailure != null) { Status.Text = "Original project startup cleanup is unconfirmed; its resources are retained."; return; }
        if (closing || Browser.CoreWebView2 == null || !await menuLock.WaitAsync(0)) return;
        try {
            if (localSession != null) {
                if (destination == null) return;
                await ConfirmLocalClose(); ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible; localRetirementStarted = true;
                await localSession.DisposeAsync(); localSession = null; localRetirementStarted = false;
            }
            else if (ready) RequireHandled(await FileCommand("save"));
            if (history < 0 && Browser.CoreWebView2.CanGoBack) Browser.CoreWebView2.GoBack();
            else if (history > 0 && Browser.CoreWebView2.CanGoForward) Browser.CoreWebView2.GoForward();
            else if (destination != null && HostPolicy.BrowserDocument(destination)) Browser.CoreWebView2.Navigate(destination);
        } catch (Exception error) { if (localSession != null && ready) { LocalLoadingShield.Visibility = Visibility.Collapsed; Browser.IsEnabled = true; } Status.Text = error.Message; }
        finally { menuLock.Release(); }
    }
    async void WalletProjects(object s, RoutedEventArgs e) => await NavigateWorkspace(WorkspaceUrl + "projects");
    async void GuestWorkspace(object s, RoutedEventArgs e) => await NavigateWorkspace(WorkspaceUrl + "guest-workspace");
    async void Back(object s, RoutedEventArgs e) => await NavigateWorkspace(null, -1);
    async void Forward(object s, RoutedEventArgs e) => await NavigateWorkspace(null, 1);
    void Exit(object s, RoutedEventArgs e) => Close();
    void CheckUpdates(object s, RoutedEventArgs e) => MessageBox.Show("This Testnet Preview never downloads or installs updates automatically. A production updater must verify an owner-signed manifest and package.", "Update boundary");
    void About(object s, RoutedEventArgs e) => MessageBox.Show($"Windows Testnet Preview.\nVersion: {HostPolicy.PackagedVersion()}\nPackaged source: {HostPolicy.PackagedSource()}\n{(acceptance != null ? "QA profile — not the normal user profile.\n" : "")}Not production signed or released.", "YNX Developer");
    async void Stop(object? sender, CancelEventArgs e)
    {
        if (closed) return;
        if (localStartupFailure != null) { e.Cancel = true; Status.Text = "Original project startup cleanup is unconfirmed; its resources are retained."; return; }
        e.Cancel = true; if (closing) return; closing = true;
        try
        {
            if (localSession != null) { await menuLock.WaitAsync(); try { await ConfirmLocalClose(); ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible; localRetirementStarted = true; await localSession.DisposeAsync(); localSession = null; localRetirementStarted = false; } finally { menuLock.Release(); } }
            else if (ready) { await menuLock.WaitAsync(); try { RequireHandled(await FileCommand("save")); } finally { menuLock.Release(); } }
            var bounds = WindowState == WindowState.Normal ? new Rect(Left, Top, Width, Height) : RestoreBounds;
            if (geometryPath != "") try { await ProfileStorage.WriteAtomic(geometryPath, JsonSerializer.Serialize(new ProfileStorage.Geometry(bounds.Left, bounds.Top, bounds.Width, bounds.Height))); } catch (Exception error) { Status.Text = "Window position was not saved: " + error.Message; }
            if (acceptance != null) { acceptance.Result["normalCloseSaveAcknowledged"] = true; await acceptance.Finish(null); }
            closed = true; Browser.Dispose(); ReleaseProfile(); Close();
        }
        catch (Exception error) { closing = false; Browser.IsEnabled = localSession == null || ready; Status.Text = "Close paused because save was not acknowledged: " + error.Message; }
    }
    async Task FinishAcceptance(Exception? error)
    {
        if (acceptance == null || closed) return;
        if (error == null) { Close(); return; } // Exercise the ordinary Closing/save path on successful QA.
        await acceptance.Finish(error); ready = false; closed = true; Browser.Dispose(); ReleaseProfile();
        Application.Current.Shutdown(7);
    }
    void ReleaseProfile()
    {
        if (profileLock == null) return;
        profileLock.ReleaseMutex(); profileLock.Dispose(); profileLock = null;
    }
    internal async Task InsertText(string text)
    {
        var expected = generation; AssertDocument(expected);
        await Browser.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", JsonSerializer.Serialize(new { text })); AssertDocument(expected);
    }
}
