using System;
using System.IO;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const string DownloadReviewTitle = "保存下载文件";

    // Enumerate only the UI thread of the process launched by this probe.
    // Unlike a menu popup, this WPF window must be owned by the exact main HWND.
    IntPtr DownloadReviewWindow()
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Require(thread != 0 && pid == app!.Id, "DownloadMainWindowLost");
        IntPtr found = IntPtr.Zero;
        int count = 0;
        bool enumerated = EnumThreadWindows(thread, (window, _) =>
        {
            if (Owns(window, (int)pid, DownloadReviewTitle)) { found = window; count++; }
            return true;
        }, IntPtr.Zero);
        Require(enumerated && count <= 1, "AmbiguousDownloadWindow");
        if (count == 0) return IntPtr.Zero;
        Require(ModeWindow(found, thread) && GetWindow(found, 4) == main, "DownloadOwnerMismatch");
        return found;
    }

    bool IsDownloadReview(A root, IntPtr window)
    {
        var info = root.Current;
        return info.ProcessId == app!.Id && info.NativeWindowHandle == window.ToInt64() &&
            info.ControlType == ControlType.Window && info.FrameworkId == "WPF" &&
            info.AutomationId == "DownloadReview" && info.Name == DownloadReviewTitle &&
            info.IsEnabled && !info.IsOffscreen &&
            root.TryGetCurrentPattern(WindowPattern.Pattern, out var pattern) &&
            pattern is WindowPattern modal && modal.Current.IsModal;
    }

    // Never return or log any dialog text. The expected destination was obtained
    // independently from the runner's known folder before navigation.
    A? ReviewedSaveButton(A root)
    {
        A? save = null;
        foreach (var (id, type, expected) in new[] {
            ("DownloadOrigin", ControlType.Text, "www.iana.org"),
            ("DownloadDestination", ControlType.Text, download),
            ("DownloadName", ControlType.Text, CsvName),
            ("DownloadChoose", ControlType.Button, "另存为…"),
            ("DownloadCancel", ControlType.Button, "取消"),
            ("DownloadAccept", ControlType.Button, "保存")
        })
        {
            var matches = root.FindAll(TreeScope.Descendants, new PropertyCondition(A.AutomationIdProperty, id));
            if (matches.Count == 0) return null;
            Require(matches.Count == 1, "AmbiguousDownloadControl_" + id);
            var item = matches[0];
            var info = item.Current;
            Require(info.ProcessId == app!.Id && info.ControlType == type && info.FrameworkId == "WPF" &&
                info.AutomationId == id, "UnexpectedDownloadControl_" + id);
            A? node = item;
            for (int depth = 0; depth < 32 && node != null && !A.Equals(node, root); depth++)
            {
                var ancestor = node.Current;
                Require(ancestor.ProcessId == app!.Id && ancestor.ControlType != ControlType.Document &&
                    ancestor.ControlType != ControlType.Window && ancestor.AutomationId != "WebContent",
                    "UnexpectedDownloadControlParent");
                node = TreeWalker.RawViewWalker.GetParent(node);
            }
            Require(node != null && A.Equals(node, root), "DetachedDownloadControl");
            var bounds = info.BoundingRectangle;
            if (info.IsOffscreen || bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0 ||
                string.IsNullOrEmpty(info.Name)) return null;
            Require(string.Equals(info.Name, expected, StringComparison.Ordinal), "DownloadMismatch_" + id);
            if (type != ControlType.Button) continue;
            if (!info.IsEnabled) return null;
            _ = Pattern<InvokePattern>(item, InvokePattern.Pattern);
            if (id == "DownloadAccept") save = item;
        }
        return save;
    }

    void AcceptDownloadReview(string tab)
    {
        var process = app ?? throw new Rejected("DownloadApplicationMissing");
        long deadline = Math.Min(phaseEnd, watch.ElapsedMilliseconds + 20000);
        IntPtr window = IntPtr.Zero;
        A? review = null, save = null;
        bool invoked = false;
        try
        {
            // WPF may create the HWND before exposing the UIA tree. Pin the
            // first handle and never switch to a replacement during a wait.
            Wait(() =>
            {
                IntPtr current = DownloadReviewWindow();
                if (window == IntPtr.Zero) window = current;
                if (window == IntPtr.Zero) return false;
                Require(current == window, "DownloadWindowChanged");
                var root = A.FromHandle(window);
                if (!IsDownloadReview(root, window)) return false;
                review ??= root;
                Require(A.Equals(review, root), "DownloadPeerReplaced");
                save = ReviewedSaveButton(root);
                return save != null;
            }, "DownloadReviewNotReady", 20000, 80);

            Require(Label("Mode") == OrdinaryMode && SelectedModeTab() == tab, "DownloadTabChanged");
            string folder = DownloadsFolder();
            Regular(folder, true);
            Require(Path.IsPathFullyQualified(download) && Path.Combine(folder, CsvName) == download,
                "DownloadFolderChanged");
            var confirmed = A.FromHandle(window);
            Require(A.Equals(review, confirmed) && IsDownloadReview(confirmed, window), "DownloadReviewChanged");
            var checkedSave = ReviewedSaveButton(confirmed);
            Require(checkedSave != null && A.Equals(checkedSave, save), "DownloadSaveButtonChanged");
            var action = Pattern<InvokePattern>(checkedSave!, InvokePattern.Pattern);
            Require(DownloadReviewWindow() == window && IsDownloadReview(confirmed, window) &&
                Matches(process, Path.Combine(target, "YNXBrowser.exe")), "DownloadOwnerLost");
            MustBeAbsent(download);
            MustBeAbsent(download + ".crdownload");
            Require(!expired && watch.ElapsedMilliseconds < deadline, "DownloadReviewExpired");
            // Invoke exactly once, outside the polling/retry boundary.
            invoked = true;
            action.Invoke();
            Wait(() => !IsWindow(window), "DownloadReviewDidNotClose", 12000);
            Metric("downloadReviewVerified", true);
        }
        finally
        {
            // Only dismiss our verified modal after a failed inspection.
            // An attempted save is terminal even if UIA lost the reply.
            if (!invoked && review != null && !expired && watch.ElapsedMilliseconds < phaseEnd)
            {
                try
                {
                    if (DownloadReviewWindow() == window && Matches(process, Path.Combine(target, "YNXBrowser.exe")) &&
                        A.Equals(review, A.FromHandle(window)) && IsDownloadReview(review, window))
                        PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
                }
                catch (Exception ex) when (ex is Rejected or ElementNotAvailableException or
                    System.Runtime.InteropServices.COMException or InvalidOperationException)
                {
                    // Ownership no longer established. Preserve the original failure.
                }
            }
        }
    }
}
