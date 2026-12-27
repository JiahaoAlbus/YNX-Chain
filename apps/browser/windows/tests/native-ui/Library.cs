using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    const string BookmarkLog = "bookmarks.jsonl";
    const string BookmarkTitle = "书签", HistoryTitle = "历史记录", DownloadsTitle = "下载记录";
    sealed record LibraryEntry(Guid Id, string Title, string Url);
    sealed record LibraryDialog(IntPtr Window, string Title, A Root);
    LibraryEntry? savedBookmark;

    // Never turn an arbitrary rendered title, history record or filter value
    // into a navigation. The two spelling variants are the entire allowlist.
    static bool LibraryAddress(string url) => url == Iana || url == Iana + "/";
    static string TabToken(Guid id) => "Tab_" + id.ToString("N");

    static LibraryEntry ReferenceEntry(JsonElement row)
    {
        string url = row.GetProperty("Url").GetString()!;
        string title = row.GetProperty("Title").GetString()!;
        Guid id = row.GetProperty("Id").GetGuid();
        Require(!row.GetProperty("Private").GetBoolean() && id != Guid.Empty &&
            LibraryAddress(url) && !string.IsNullOrWhiteSpace(title) && !title.Any(char.IsControl),
            "LibraryEntryNotOrdinaryReference");
        return new(id, title, url);
    }

    // Local guard checks on generated records only. No browser or profile access.
    static void CheckLibrarySelection()
    {
        var id = Guid.NewGuid();
        static JsonElement Example(Guid key, string url, bool privacy) =>
            JsonSerializer.SerializeToElement(new { Id = key, Title = "QA", Url = url, Private = privacy });
        Require(ReferenceEntry(Example(id, Iana, false)) == new LibraryEntry(id, "QA", Iana),
            "LibraryReferenceCheckFailed");
        foreach (var wrong in new[] { Example(id, Iana, true), Example(Guid.Empty, Iana, false),
            Example(id, Csv, false), Example(id, Iana + "?next=other", false), Example(id, Iana + "#fragment", false),
            Example(id, Iana.Replace("www.iana.org", "www.iana.org.invalid"), false) })
        {
            try { _ = ReferenceEntry(wrong); }
            catch (Rejected ex) when (ex.Message == "LibraryEntryNotOrdinaryReference") { continue; }
            throw new Rejected("LibraryAcceptedUnownedTarget");
        }
    }

    LibraryEntry OnlyBookmark()
    {
        var rows = ReadProfileRows(BookmarkLog, 128 * 1024);
        Require(rows is { Length: 1 }, "UnexpectedBookmarkCount");
        return ReferenceEntry(rows![0]);
    }

    LibraryEntry OwnedBookmark()
    {
        var record = savedBookmark ?? throw new Rejected("NoBookmarkCreatedByProbe");
        Require(OnlyBookmark() == record, "BookmarkIdentityChanged");
        return record;
    }

    void CheckLibraryOwner(LibraryDialog dialog)
    {
        Root();
        Require(Owns(dialog.Window, app!.Id, dialog.Title) && GetWindow(dialog.Window, 4) == main &&
            GetWindowThreadProcessId(dialog.Window, out _) == GetWindowThreadProcessId(main, out _) &&
            LibraryIdentity(dialog), "LibraryWindowOwnershipLost");
    }

    bool LibraryIdentity(LibraryDialog dialog) =>
        dialog.Root.Current.ProcessId == app!.Id && dialog.Root.Current.ControlType == ControlType.Window &&
        dialog.Root.Current.NativeWindowHandle == dialog.Window.ToInt64() &&
        dialog.Root.Current.AutomationId == "LibraryWindow" && Name(dialog.Root) == dialog.Title;

    A? LibraryControl(LibraryDialog dialog, string id)
    {
        CheckLibraryOwner(dialog);
        var matches = dialog.Root.FindAll(TreeScope.Descendants,
            new PropertyCondition(A.AutomationIdProperty, id)).Cast<A>().ToArray();
        if (matches.Length == 0) return null;
        Require(matches.Length == 1 && matches[0].Current.ProcessId == app!.Id, "AmbiguousLibraryControl");
        var node = matches[0];
        for (int depth = 0; depth < 32 && node != null; depth++)
        {
            if (A.Equals(node, dialog.Root)) return matches[0];
            Require(node.Current.ControlType != ControlType.Document && node.Current.AutomationId != "WebContent",
                "UnexpectedLibraryDocument");
            node = TreeWalker.RawViewWalker.GetParent(node);
        }
        throw new Rejected("DetachedLibraryControl");
    }

    void LibraryClick(LibraryDialog dialog, string id, string? expectedName = null)
    {
        var button = LibraryControl(dialog, id) ?? throw new Rejected("MissingLibraryButton_" + id);
        var b = button.Current;
        Require(b.ControlType == ControlType.Button && b.IsEnabled && !b.IsOffscreen &&
            (expectedName == null || Name(button) == expectedName) &&
            !b.BoundingRectangle.IsEmpty && b.BoundingRectangle.Width > 0 && b.BoundingRectangle.Height > 0,
            "UnavailableLibraryButton_" + id);
        Pattern<InvokePattern>(button, InvokePattern.Pattern).Invoke();
    }

    void WithLibrary(string title, string entry, Action<LibraryDialog> inspect, bool opensTab = false)
    {
        Root();
        Require(Label("Mode") == OrdinaryMode && OwnWindow(app!, title, false) == IntPtr.Zero,
            "LibraryRequiresOwnedOrdinaryTab");
        if (entry.StartsWith("Home", StringComparison.Ordinal)) Click(entry);
        else
        {
            var menu = Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern);
            menu.Expand();
            var action = Field(entry);
            Require(action.Current.ControlType == ControlType.MenuItem && action.Current.IsEnabled &&
                !action.Current.IsOffscreen && Name(action) == title, "UnavailableLibraryEntry");
            Pattern<InvokePattern>(action, InvokePattern.Pattern).Invoke();
        }
        IntPtr hwnd = IntPtr.Zero;
        Wait(() => (hwnd = OwnWindow(app!, title, false)) != IntPtr.Zero, "LibraryWindowNotShown", 3500, 60);
        // WPF can publish the HWND before its automation peer. Wait for this
        // exact owner and window only. Never search for another app or dialog.
        LibraryDialog? ready = null;
        Wait(() =>
        {
            Root();
            Require(Owns(hwnd, app!.Id, title) && GetWindow(hwnd, 4) == main &&
                GetWindowThreadProcessId(hwnd, out _) == GetWindowThreadProcessId(main, out _),
                "LibraryWindowOwnerMismatch");
            ready = new LibraryDialog(hwnd, title, A.FromHandle(hwnd));
            return LibraryIdentity(ready);
        }, "LibraryAutomationPeerMissing", 2500, 60);
        var dialog = ready!;
        CheckLibraryOwner(dialog);
        bool closing = false;
        try
        {
            Wait(() => LibraryControl(dialog, "LibraryFilter") is { Current.IsOffscreen: false } field &&
                Pattern<ValuePattern>(field, ValuePattern.Pattern).Current.Value == "",
                "LibraryNotReadyOrPrepopulated", 2500, 60);
            inspect(dialog);
            closing = true;
            if (!opensTab) LibraryClick(dialog, "LibraryClose");
            Wait(() => !IsWindow(hwnd), "LibraryNotClosed", 3500, 60);
        }
        finally
        {
            // Release a failed modal only. Never repeat a pending Open/Remove.
            if (!closing && IsWindow(hwnd) && Owns(main, app!.Id, MainTitle) && Owns(hwnd, app.Id, title) &&
                GetWindow(hwnd, 4) == main && dialog.Root.Current.AutomationId == "LibraryWindow")
                PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
        }
    }

    bool LibraryRow(LibraryDialog dialog, string title, string url)
    {
        bool VisibleText(string id, string expected) =>
            LibraryControl(dialog, id) is { Current.IsOffscreen: false } item &&
            item.Current.ControlType == ControlType.Text && Name(item) == expected;
        return VisibleText("LibraryTitle0", title) && VisibleText("LibraryUrl0", url);
    }

    void VerifyBookmarkRow(LibraryDialog dialog, LibraryEntry record)
    {
        Wait(() => LibraryRow(dialog, record.Title, record.Url) && LibraryControl(dialog, "LibraryUrl1") == null,
            "BookmarkNotVisibleOrDuplicated", 3000, 60);
    }

    void CaptureOwnedBookmark(LibraryDialog dialog, LibraryEntry record)
    {
        // Only the first, single-entry native bookmark window. No desktop,
        // WebView, history, downloaded files, URL bar or user-entered text.
        bool SafeWindow()
        {
            CheckLibraryOwner(dialog);
            var fields = Descendants(dialog.Root, ControlType.Edit);
            return dialog.Title == BookmarkTitle && fields.Length == 1 &&
                fields[0].Current.ProcessId == app!.Id && fields[0].Current.AutomationId == "LibraryFilter" &&
                Pattern<ValuePattern>(fields[0], ValuePattern.Pattern).Current.Value == "" &&
                Descendants(dialog.Root, ControlType.Document).Length == 0 &&
                LibraryRow(dialog, record.Title, record.Url) && LibraryControl(dialog, "LibraryUrl1") == null &&
                LibraryAddress(record.Url) && OwnedBookmark() == record;
        }

        if ((record.Title != "IANA-managed Reserved Domains" && record.Title != "www.iana.org") || !SafeWindow())
        {
            Metric("bookmarkCapture", "notEligible");
            return;
        }
        foreach (uint flags in new uint[] { 3, 1 })
        {
            if (!ModeClient(dialog.Window, out var bounds) || bounds.Width < 360 || bounds.Height < 220) break;
            using var image = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
            CheckLibraryOwner(dialog);
            if (!ModePrint(dialog.Window, image, flags)) continue;
            bool Rendered(string id)
            {
                var item = LibraryControl(dialog, id);
                if (item == null) return false;
                var area = item.Current.BoundingRectangle;
                return !area.IsEmpty && ModeInk(image, (int)area.Top - bounds.Top, (int)area.Bottom - bounds.Top);
            }
            if (!Rendered("LibraryTitle0") || !Rendered("LibraryUrl0")) continue;
            Require(SafeWindow(), "BookmarkCaptureContextChanged");
            var file = Path.Combine(output, "library-bookmark.png");
            using (var dest = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                image.Save(dest, ImageFormat.Png);
            Metric("bookmarkCapture", "ownedSingleIanaEntry");
            return;
        }
        Metric("bookmarkCapture", "unavailableOrBlank");
    }

    void AddOwnedBookmark()
    {
        string url = Address(), tab = SelectedModeTab();
        Require(savedBookmark == null && LibraryAddress(url) && Label("Mode") == OrdinaryMode &&
            Label("Identity") == "普通网络 · www.iana.org" && Label("Security").StartsWith("HTTPS", StringComparison.Ordinal),
            "BookmarkRequiresRenderedIana");
        Regular(profile, true);
        MustBeAbsent(Path.Combine(profile, BookmarkLog));
        Click("Bookmark");
        Wait(() => Label("Security").EndsWith(" · 已保存书签", StringComparison.Ordinal),
            "BookmarkSaveNotAcknowledged", 3000, 50);
        WithLibrary(BookmarkTitle, "Bookmarks", dialog =>
        {
            var record = OnlyBookmark();
            Require(TabToken(record.Id) == tab && record.Url == url, "WrongBookmarkSource");
            VerifyBookmarkRow(dialog, record);
            savedBookmark = record;
            CaptureOwnedBookmark(dialog, record);
        });
        Require(SelectedModeTab() == tab && Address() == url, "SavingBookmarkChangedPage");
        Metric("ownedBookmarkVisible", true);
    }

    void CheckDownloadLibrary()
    {
        string tab = SelectedModeTab();
        Require(CompletedDownload(), "DownloadRecordNoLongerAvailable");
        WithLibrary(DownloadsTitle, "DownloadHistory", dialog =>
        {
            Wait(() => LibraryRow(dialog, CsvName, Csv), "CompletedDownloadNotVisible", 3000, 60);
            Require(LibraryControl(dialog, "LibraryOpen0") == null, "UnexpectedDownloadExecutionEntry");
        });
        Regular(download, false);
        Require(SelectedModeTab() == tab && CompletedDownload() && new FileInfo(download).Length is > 512 and < 1048576 &&
            Hash(download) == completedCsvHash, "DownloadChangedByLibrary");
        Metric("downloadLibraryNameUrlAndBytes", true);
    }

    LibraryEntry HistoryReference(LibraryDialog dialog)
    {
        var filter = LibraryControl(dialog, "LibraryFilter") ?? throw new Rejected("MissingHistoryFilter");
        var value = Pattern<ValuePattern>(filter, ValuePattern.Pattern);
        Require(!value.Current.IsReadOnly, "HistoryFilterReadOnly");
        value.SetValue(Iana);
        var history = ReadProfileRows("history.jsonl", 512 * 1024);
        var row = history?.LastOrDefault(x => LibraryAddress(x.GetProperty("Url").GetString()!)) ?? default;
        Require(row.ValueKind == JsonValueKind.Object, "MissingOrdinaryIanaHistory");
        var expected = ReferenceEntry(row);
        Wait(() => value.Current.Value == Iana && LibraryRow(dialog, expected.Title, expected.Url),
            "HistoryReferenceNotVisible", 3000, 60);
        return expected;
    }

    // Run only after restoration and the paired Edge measurements. The
    // already-visible IANA document cannot satisfy this separate new-tab test.
    void VisitLibraryReference(bool bookmark)
    {
        string original = SelectedModeTab();
        Require(TabCountMatches(1) && LibraryAddress(Address()) && Label("Mode") == OrdinaryMode &&
            SnapshotHasIana(soleTab: true), "LibraryVisitRequiresSingleRestoredTab");
        NewBlank();
        string source = "";
        Wait(() => (source = SelectedModeTab()) != original && LocalModeState(OrdinaryMode, source, 2, ""),
            "LibraryBlankTabNotOwned", 3000, 60);
        string expected = "";
        WithLibrary(bookmark ? BookmarkTitle : HistoryTitle, bookmark ? "HomeBookmarks" : "HomeHistory", dialog =>
        {
            var record = bookmark ? OwnedBookmark() : HistoryReference(dialog);
            if (bookmark)
            {
                VerifyBookmarkRow(dialog, record);
                Metric("ownedBookmarkVisibleAfterRestart", true);
            }
            Require(LibraryAddress(record.Url) && LibraryRow(dialog, record.Title, record.Url),
                "LibraryRowChangedBeforeOpening");
            expected = record.Url;
            LibraryClick(dialog, "LibraryOpen0", "在新普通标签页打开 " + record.Url);
        }, opensTab: true);
        string target = "";
        Wait(() => TabCountMatches(3) && (target = SelectedModeTab()) != original && target != source &&
            Label("Mode") == OrdinaryMode, "LibraryDidNotCreateOrdinaryTab", 6000, 60);
        string metric = bookmark ? "bookmark" : "history";
        WaitForIana(metric);
        Wait(() => SelectedModeTab() == target && Address() == expected &&
            ReadProfileRows("state.json", 512 * 1024) is { Length: 2 } rows &&
            rows.All(row => !row.GetProperty("Private").GetBoolean() && LibraryAddress(row.GetProperty("Url").GetString()!)) &&
            rows.Any(row => TabToken(row.GetProperty("Id").GetGuid()) == original) &&
            rows.Any(row => TabToken(row.GetProperty("Id").GetGuid()) == target && row.GetProperty("Url").GetString() == expected), "LibraryNewTabNotCommitted", 4500, 60);
        Click("CloseTab");
        Wait(() => LocalModeState(OrdinaryMode, source, 2, ""), "LibrarySourceTabLost", 4000, 60);
        Click("CloseTab");
        Wait(() => TabCountMatches(1) && SelectedModeTab() == original && LibraryAddress(Address()) &&
            SnapshotHasIana(soleTab: true), "LibraryVisitChangedRestoredTab", 4000, 60);
        Metric(metric + "OpenedAndCommittedInNewTab", true);
    }

    void ClearOwnedBookmark()
    {
        var record = OwnedBookmark();
        WithLibrary(BookmarkTitle, "Bookmarks", dialog =>
        {
            VerifyBookmarkRow(dialog, record);
            LibraryClick(dialog, "LibraryRemove0", "移除书签 " + record.Url);
            Wait(() => LibraryControl(dialog, "LibraryConfirm0") is { Current.IsOffscreen: false } &&
                LibraryControl(dialog, "LibraryCancel0") is { Current.IsOffscreen: false },
                "BookmarkConfirmationMissing", 2500, 60);
            LibraryClick(dialog, "LibraryCancel0", "保留书签");
            Wait(() => LibraryControl(dialog, "LibraryConfirm0") is not { Current.IsOffscreen: false } &&
                LibraryRow(dialog, record.Title, record.Url), "BookmarkCancelDidNotRestoreRow", 2500, 60);
            _ = OwnedBookmark();
            Metric("bookmarkCancelPreservedOwnedRecord", true);
            LibraryClick(dialog, "LibraryRemove0", "移除书签 " + record.Url);
            Wait(() => LibraryControl(dialog, "LibraryConfirm0") is { Current.IsOffscreen: false },
                "BookmarkConfirmationDidNotReopen", 2500, 60);
            // No action on a changed, missing or non-unique record.
            Require(OwnedBookmark() == record && LibraryRow(dialog, record.Title, record.Url) &&
                LibraryControl(dialog, "LibraryUrl1") == null, "BookmarkChangedBeforeConfirmation");
            LibraryClick(dialog, "LibraryConfirm0", "确认移除这条书签");
            Wait(() => LibraryControl(dialog, "LibraryEmpty") is { Current.IsOffscreen: false } empty &&
                Name(empty) == "还没有书签" && LibraryControl(dialog, "LibraryUrl0") == null &&
                LibraryControl(dialog, "LibraryRemove0") == null, "BookmarkListNotEmpty", 3000, 60);
        });
        // Removing the only bookmark writes a zero-byte JSONL file. A missing
        // file or an empty state/history/download snapshot is still a failure.
        Regular(profile, true);
        string path = Path.Combine(profile, BookmarkLog);
        using var input = OpenObservedRecord(path, true, RecordBackoff) ?? throw new Rejected("BookmarkLogMissingAfterRemove");
        Require(input.Length == 0 && input.ReadByte() == -1, "BookmarkRemovalNotPersisted");
        Regular(path, false);
        Metric("onlyOwnedBookmarkRemoved", true);
    }
}
