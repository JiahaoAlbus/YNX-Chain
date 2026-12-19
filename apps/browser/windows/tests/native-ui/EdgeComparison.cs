using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
using Microsoft.Win32;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    Process? edge;
    IntPtr edgeHwnd;
    string edgeExe = "";
    const int ComparePollMs = 40;

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

    static string EdgeExecutable()
    {
        // Never let an enforced default profile override this disposable directory.
        const string policy = @"SOFTWARE\Policies\Microsoft\Edge";
        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            using var settings = hive.OpenSubKey(policy);
            Require(settings?.GetValue("UserDataDir") == null, "EdgeProfilePolicyPresent");
        }
        foreach (var folder in new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles })
        {
            var root = Environment.GetFolderPath(folder);
            if (!Path.IsPathFullyQualified(root) || root.StartsWith(@"\\")) continue;
            string exe = Path.Combine(root, "Microsoft", "Edge", "Application", "msedge.exe");
            if (!File.Exists(exe)) continue;
            Regular(exe, false);
            Require(FileVersionInfo.GetVersionInfo(exe).CompanyName == "Microsoft Corporation", "UnexpectedEdgePublisher");
            return exe;
        }
        throw new Rejected("EdgeStableNotInstalled");
    }

    bool IsComparisonWindow(IntPtr window)
    {
        var process = edge;
        if (process == null || window == IntPtr.Zero || !IsWindowVisible(window) ||
            !Matches(process, edgeExe) || GetWindowThreadProcessId(window, out uint pid) == 0 ||
            pid != process.Id) return false;
        var name = new StringBuilder(96);
        return GetClassName(window, name, name.Capacity) > 0 && name.ToString() == "Chrome_WidgetWin_1";
    }

    void CloseComparisonWindow()
    {
        // This is the exact window whose title contained this run's nonce. Never
        // enumerate the desktop, shut down other Edge processes or delete profiles.
        try
        {
            var window = edgeHwnd;
            if (IsComparisonWindow(window)) PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
        }
        catch (InvalidOperationException) { }
    }

    A ComparisonRoot(bool baseline)
    {
        if (!baseline) return Root();
        Require(!expired && IsComparisonWindow(edgeHwnd), "OwnedEdgeWindowUnavailable");
        var root = A.FromHandle(edgeHwnd);
        Require(root.Current.ProcessId == edge!.Id && root.Current.NativeWindowHandle == edgeHwnd.ToInt32(),
                "WrongEdgeWindow");
        return root;
    }

    void LaunchEdge(TimingOrigin origin)
    {
        string temp = Env("RUNNER_TEMP");
        Require(Path.IsPathFullyQualified(temp) && !temp.StartsWith(@"\\"), "RunnerTempRequired");
        temp = Path.GetFullPath(temp);
        Regular(temp, true);
        string dir = Path.Combine(temp, "ynx-timing-" + Guid.NewGuid().ToString("N"));
        Require(!dir.StartsWith(output + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
                !dir.StartsWith(bundle + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase),
                "EdgeProfileMustBeOutsideArtifacts");
        MustBeAbsent(dir);
        Directory.CreateDirectory(dir);
        Regular(dir, true);
        edgeExe = EdgeExecutable();
        Metric("edgeProductVersion", FileVersionInfo.GetVersionInfo(edgeExe).ProductVersion ?? "unknown");
        var start = new ProcessStartInfo(edgeExe) { UseShellExecute = false, WorkingDirectory = dir };
        start.ArgumentList.Add("--user-data-dir=" + dir);
        start.ArgumentList.Add("--no-first-run");
        start.ArgumentList.Add("--no-default-browser-check");
        start.ArgumentList.Add("--new-window");
        start.ArgumentList.Add("--window-size=1240,830");
        start.ArgumentList.Add(origin.Url);
        var before = DateTime.UtcNow;
        edge = Process.Start(start) ?? throw new Rejected("EdgeLaunchFailed");
        Require(Matches(edge, edgeExe) && edge.StartTime.ToUniversalTime() >= before.AddSeconds(-1), "UnexpectedEdgeProcess");
        Wait(() =>
        {
            Require(Matches(edge, edgeExe), "EdgeLaunchNotOwned");
            edge.Refresh();
            foreach (ProcessThread thread in edge.Threads)
            {
                EnumThreadWindows((uint)thread.Id, (hwnd, _) =>
                {
                    if (!IsComparisonWindow(hwnd)) return true;
                    var title = new StringBuilder(512);
                    GetWindowText(hwnd, title, title.Capacity);
                    if (!title.ToString().Contains(origin.Title, StringComparison.Ordinal)) return true;
                    edgeHwnd = hwnd;
                    return false;
                }, IntPtr.Zero);
                if (edgeHwnd != IntPtr.Zero) return true;
            }
            return false;
        }, "OwnedEdgeStartPageUnavailable", 20000);
        // Check path presence only. Never read Edge settings, history or cookies.
        Wait(() => File.Exists(Path.Combine(dir, "Local State")) && Directory.Exists(Path.Combine(dir, "Default")),
             "IsolatedEdgeProfileUnconfirmed", 6000);
        Regular(Path.Combine(dir, "Local State"), false);
        Regular(Path.Combine(dir, "Default"), true);
        Metric("isolatedEdgeProfileObserved", true);
    }

    // Neither browser may substitute a web control for a native toolbar button,
    // or a hidden frame/previous document for the current top-level document.
    static bool Within(A node, A root, int documents)
    {
        A? current = node;
        for (int i = 0; i < 96 && current != null; i++)
        {
            if (A.Equals(current, root)) return documents == 0;
            if (current.Current.ControlType == ControlType.Window) return false;
            if (current.Current.ControlType == ControlType.Document && --documents < 0) return false;
            current = TreeWalker.RawViewWalker.GetParent(current);
        }
        return false;
    }

    static A[] Content(A root) => Descendants(root, ControlType.Document)
        .Where(x => !x.Current.IsOffscreen && !x.Current.BoundingRectangle.IsEmpty && Within(x, root, 1))
        .Take(2).ToArray();

    A? EdgeTool(ControlType type, Func<string, bool> match)
    {
        var root = ComparisonRoot(true);
        var matches = Descendants(root, type).Where(x => x.Current.ProcessId == edge!.Id &&
            x.Current.IsEnabled && !x.Current.IsOffscreen && match(Name(x)) && Within(x, root, 0)).Take(2).ToArray();
        Require(matches.Length <= 1, "AmbiguousNativeEdgeControl");
        return matches.SingleOrDefault();
    }

    static string? ExposedUrl(A element)
    {
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out var pattern) &&
            ((ValuePattern)pattern).Current.Value is { Length: > 0 } value) return value;
        try
        {
            var legacy = AutomationProperty.LookupById(30093); // UIA_LegacyIAccessibleValuePropertyId
            return legacy == null ? null : element.GetCurrentPropertyValue(legacy, true) as string;
        }
        catch (Exception e) when (e is ArgumentException or NotSupportedException) { return null; }
    }

    bool VerifyEdgeUrl(string key)
    {
        var document = Content(ComparisonRoot(true));
        if (document.Length != 1) return false;
        var url = ExposedUrl(document[0]);
        if (!string.IsNullOrWhiteSpace(url) && Uri.TryCreate(url, UriKind.Absolute, out _))
        {
            Require(ExactIana(url), "EdgeDocumentDestinationMismatch");
            Metric(key + "AddressSource", "document");
            return true;
        }
        var field = EdgeTool(ControlType.Edit, s => s.StartsWith("Address and search", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("地址和搜索", StringComparison.Ordinal));
        if (field == null) return false;
        string address = ExposedUrl(field) ?? "";
        // The unfocused omnibox may hide the scheme. Read it in the focused
        // native field. Do not type, invoke suggestions or assume HTTPS.
        if (!ExactIana(address) && !field.Current.HasKeyboardFocus)
        {
            field.SetFocus();
            return false;
        }
        if (!ExactIana(address)) return false;
        Metric(key + "AddressSource", "nativeOmnibox");
        return true;
    }

    A? StartLink(bool baseline, TimingOrigin origin)
    {
        Require(origin.Healthy, "TimingSourceUnavailable");
        var root = ComparisonRoot(baseline);
        var docs = Content(root);
        if (docs.Length != 1 || Name(docs[0]) != origin.Title) return null;
        if (!baseline && (Address() != origin.Url || Label("Identity") != "Standard · 127.0.0.1")) return null;
        var links = Descendants(docs[0], ControlType.Hyperlink);
        if (links.Length != 1 || Name(links[0]) != origin.Link) return null;
        A anchor = links[0];
        if (!Within(anchor, root, 1) || anchor.Current.IsOffscreen || !anchor.Current.IsEnabled ||
            !anchor.Current.BoundingRectangle.IntersectsWith(docs[0].Current.BoundingRectangle)) return null;
        // The nonce-bearing generated page has one fixed, script-free href.
        // An explicitly different destination is always grounds for refusal.
        var exposed = ExposedUrl(anchor);
        if (!string.IsNullOrWhiteSpace(exposed)) Require(exposed == Iana, "UnexpectedTimingAnchor");
        return anchor;
    }

    void ReturnToStart(bool baseline, TimingOrigin origin)
    {
        if (!baseline) Click("Back");
        else
        {
            A? back = null;
            Wait(() => (back = EdgeTool(ControlType.Button, s => s is "Back" or "后退" ||
                    s.StartsWith("Back (", StringComparison.Ordinal) || s.StartsWith("后退 (", StringComparison.Ordinal))) != null,
                "NativeBackUnavailable", 4000);
            var action = Pattern<InvokePattern>(back!, InvokePattern.Pattern);
            Require(Within(back!, ComparisonRoot(true), 0), "DetachedEdgeBack");
            action.Invoke();
        }
        Wait(() => StartLink(baseline, origin) != null, "ReturnToTimingPageFailed", 6500);
    }

    long TimedVisit(bool baseline, TimingOrigin origin, string key)
    {
        Metric("comparisonLastStage", key);
        Wait(() => StartLink(baseline, origin) != null, "TimingAnchorUnavailable", 8000);
        IntPtr window = baseline ? edgeHwnd : main;
        var foreground = GetForegroundWindow();
        // Do not identify unrelated windows. A headless session can return
        // zero. Leave activation to Windows and keep the foreground gate.
        Metric(key + "FocusAtStart", foreground == window ? "target" :
            foreground == IntPtr.Zero ? "none" : foreground == main || foreground == edgeHwnd ? "peer" : "external");
        if (foreground != window && (foreground == main || foreground == edgeHwnd))
        {
            ComparisonRoot(baseline);
            Metric(key + "ActivationAccepted", SetForegroundWindow(window));
        }
        var link = StartLink(baseline, origin) ?? throw new Rejected("TimingAnchorChanged");
        if (link.Current.IsKeyboardFocusable) link.SetFocus();
        var finalLink = StartLink(baseline, origin) ?? throw new Rejected("TimingAnchorChanged");
        var invoke = Pattern<InvokePattern>(finalLink, InvokePattern.Pattern);
        bool focused = GetForegroundWindow() == window;
        Metric(key + "Foreground", focused);
        long start = Stopwatch.GetTimestamp();
        invoke.Invoke(); // One action only. Wait probes below are read-only.
        long returned = Stopwatch.GetTimestamp();
        int observations = 0;
        long probeTicks = 0, treeTicks = 0, lastProbe = 0;
        Wait(() =>
        {
            observations++;
            lastProbe = Stopwatch.GetTimestamp();
            try
            {
                var docs = Content(ComparisonRoot(baseline));
                treeTicks += Stopwatch.GetTimestamp() - lastProbe;
                if (docs.Length != 1) return false;
                string body = Body(docs[0]);
                string text = Name(docs[0]) + "\n" + body;
                RejectChallenge(text);
                return text.Contains("IANA-managed Reserved Domains", StringComparison.OrdinalIgnoreCase) &&
                    body.Contains("example.org", StringComparison.OrdinalIgnoreCase) &&
                    body.Contains("RFC 2606", StringComparison.OrdinalIgnoreCase);
            }
            finally { probeTicks += Stopwatch.GetTimestamp() - lastProbe; }
        }, "ComparisonDocumentNotObserved", 13000, ComparePollMs);
        long finished = Stopwatch.GetTimestamp();
        long elapsed = (long)Math.Round(Stopwatch.GetElapsedTime(start, finished).TotalMilliseconds);
        // These include accessibility IPC and may overlap rendering. Do not
        // subtract them from the paired observation to manufacture a speedup.
        static double Ms(long ticks) => Math.Round(Stopwatch.GetElapsedTime(0, ticks).TotalMilliseconds, 1);
        Metric(key + "InvokeMs", Ms(returned - start));
        Metric(key + "ProbeWorkMs", Ms(probeTicks));
        Metric(key + "TreeWorkMs", Ms(treeTicks));
        Metric(key + "FinalProbeBeginMs", Ms(lastProbe - start));
        Metric(key + "FinalProbeWorkMs", Ms(finished - lastProbe));
        bool stayedFocused = focused && GetForegroundWindow() == window;
        Metric(key + "FocusAtBothEndpoints", stayedFocused);
        if (!baseline)
            Wait(() => ExactIana(Address()) && Label("Identity") == "Standard · www.iana.org" &&
                 Label("Security").StartsWith("HTTPS", StringComparison.Ordinal), "ComparisonStandardUrlUnconfirmed", 6500);
        else
            Wait(() => VerifyEdgeUrl(key), "ComparisonEdgeUrlUnconfirmed", 6500);
        Metric(key + "Observations", observations);
        Metric(key + "Ms", elapsed);
        if (!stayedFocused) equalForeground = false;
        return elapsed;
    }

    bool equalForeground = true;
    void CompareEdge()
    {
        Require(Env("YNX_WINDOWS_QA_EDGE_COMPARE") == "1" && Env("YNX_WINDOWS_QA_DISPOSABLE") == "1" &&
            Env("GITHUB_ACTIONS") == "true" && Env("RUNNER_ENVIRONMENT") == "github-hosted" && Env("RUNNER_OS") == "Windows",
            "DisposableComparisonRequired");
        Require(ExactIana(Address()) && Label("Identity") == "Standard · www.iana.org", "NoStandardBaseline");
        using var origin = new TimingOrigin();
        Metric("comparisonMethod", "realIanaLinkInvokeToVisibleUiaContent");
        Metric("comparisonWarmOrder", "YNX,Edge,Edge,YNX");
        Metric("comparisonPollMs", ComparePollMs);
        NewBlank();
        try
        {
            Submit(origin.Url);
            Wait(() => StartLink(false, origin) != null, "StandardTimingPageUnavailable", 12000);
            LaunchEdge(origin);
            // The restarted app already saw this origin. Warm both browsers
            // with the very same action and exclude both from the two pairs.
            TimedVisit(true, origin, "edgeWarmup");
            ReturnToStart(true, origin);
            TimedVisit(false, origin, "standardWarmup");
            ReturnToStart(false, origin);
            equalForeground = true;
            long a1 = TimedVisit(false, origin, "standardWarm1");
            ReturnToStart(false, origin);
            long b1 = TimedVisit(true, origin, "edgeWarm1");
            ReturnToStart(true, origin);
            long b2 = TimedVisit(true, origin, "edgeWarm2");
            long a2 = TimedVisit(false, origin, "standardWarm2");
            Metric("comparisonForegroundAtAllEndpoints", equalForeground);
            if (equalForeground)
            {
                Metric("pairedMeanStandardMs", (a1 + a2) / 2d);
                Metric("pairedMeanEdgeMs", (b1 + b2) / 2d);
                Metric("pairedMeanDifferenceMs", (a1 + a2 - b1 - b2) / 2d);
            }
            Metric("comparisonLastStage", "verifiedBothPairs");
        }
        finally
        {
            CloseComparisonWindow();
            if (!expired && edgeHwnd != IntPtr.Zero)
                Wait(() => !IsComparisonWindow(edgeHwnd), "ComparisonWindowNotClosed", 4500);
            edgeHwnd = IntPtr.Zero;
            edge?.Dispose();
            edge = null;
            if (!expired && (Address() == origin.Url || ExactIana(Address())) &&
                Label("Identity").StartsWith("Standard · ", StringComparison.Ordinal))
            {
                Click("CloseTab");
                Wait(() => ExactIana(Address()) && Label("Identity") == "Standard · www.iana.org",
                    "RestoredReferenceTabUnavailable", 4500);
                Wait(() => SnapshotHasIana(soleTab: true), "RemovedComparisonTabStillRecoverable", 4000, 50);
            }
        }
    }
}
