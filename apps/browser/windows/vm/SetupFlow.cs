using System.Runtime.InteropServices;

namespace YNXBrowser.VM;

// One graphical launch only. No on-disk trust list, command-line override or
// inference of vendor approval from the user's local file hashes.
internal sealed record RuntimeReview(string SystemTool, string DiskTool, string Code, string Variables)
{
    internal static RuntimeReview Read(Stream system, Stream disk, Stream code, Stream variables)
    {
        var review = new RuntimeReview(Guest.Hash(system), Guest.Hash(disk), Guest.Hash(code), Guest.Hash(variables));
        Guest.Require(review.Code != review.Variables, "CODE 和 VARS 内容相同，请重新核对配对的固件。");
        return review;
    }

    internal RuntimeReview Recheck(Stream system, Stream disk, string codeHash, string varsHash)
    {
        // Publish only the new observation made under the launcher's held
        // handles. Never issue a receipt from a selection-time digest alone.
        var measured = new RuntimeReview(Guest.Hash(system), Guest.Hash(disk), codeHash, varsHash);
        Guest.Require(this == measured, "QEMU 或固件在确认后发生变化。本次未启动，请重新核对来源和文件。");
        return measured;
    }
}

internal sealed record HostRuntime(string Bin, string Code, string Variables, RuntimeReview Review);
// One successful graphical session, scoped to the post-shutdown dialog.
// Carry neither a runnable command nor any previous permission to start.
internal sealed record CompletedLaunch(GuestRelease Release, HostRuntime Runtime)
{
    internal static CompletedLaunch AfterExit(Options opened, int exit)
    {
        if (exit != 0 || opened.Mode != Operation.Open || opened.GuestVersion == null ||
            opened.QemuRoot == null || opened.Code == null || opened.Variables == null || opened.ConfirmedRuntime == null ||
            opened.Record != null || opened.Image != null || opened.Template != null ||
            opened.Bundle != null || opened.Output != null || opened.ExpectedRelease != null)
            throw new InvalidDataException("本次会话未正常完成，不能复用启动选择。");
        return new(GuestRelease.Exact(opened.GuestVersion)!,
                   new HostRuntime(opened.QemuRoot, opened.Code, opened.Variables, opened.ConfirmedRuntime));
    }
}

internal enum SessionAction { Exit, Versions, ReviewSame }

internal sealed record SetupChoice(string Release, bool Installed)
{
    // Discovery is advisory. A denied directory is never an empty slot.
    internal string? DirectoryIssue { get; private init; }
    internal bool Unavailable => DirectoryIssue != null;
    internal string Label => Release + "  ·  " + (Unavailable ? "目录不可用，仅可核验原包" :
        Installed ? "发现目录，待核验" : "需要导入");

    internal static SetupChoice Discover(GuestRelease pin, Func<GuestRelease, bool> present)
    {
        try { return new(pin.Release, present(pin)); }
        catch (Exception error) when (error is UnauthorizedAccessException or InvalidDataException or IOException)
        {
            // A failed probe must not hide other releases or disclose paths.
            // An explicit open still needs a successful, fresh presence check.
            return new(pin.Release, false)
            {
                DirectoryIssue = error switch
                {
                    UnauthorizedAccessException => "当前账户没有读取权限",
                    InvalidDataException => "路径未通过本机目录检查",
                    _ => "目录暂时无法读取"
                }
            };
        }
    }
}
internal enum ReleaseAction { Open = 1, VerifyOnly = 2, ImportOriginal = 3 }
internal sealed record ReleaseRequest(string Release, ReleaseAction Action, string? Original = null)
{
    // A deliberate file-first choice can narrow, never override, a version
    // that is already selected. No guessing from sizes shared by releases.
    internal static ReleaseRequest FromOriginal(string path, long length, string? selected)
    {
        var pin = GuestRelease.ArchiveLabel(path) ??
            throw new InvalidDataException("未识别原文件名。若文件已改名，请按完整版本号选择后点「继续」。");
        Guest.Require(selected == null || selected == pin.Release,
            $"文件名对应 {pin.Release}，与已选的 {selected} 不同。请核对版本后重新选择。");
        pin.CheckSelection(path, length);
        return new(pin.Release, ReleaseAction.ImportOriginal, path);
    }
}
// Cancelling the native picker still ends the request. Only an explicit
// Back command, which cannot carry a file, may revisit the version list.
internal abstract record ArchiveChoice
{
    internal sealed record Back(int? CatalogPage = null) : ArchiveChoice;
    internal sealed record UseFile(string Path) : ArchiveChoice;
}
internal enum RuntimeRequest { Exit, CheckInstaller, SelectInstallation, CheckInstalled }

// Keep the original reviewed radio IDs, even in a filtered list. No row is
// preselected and an ID from a hidden page cannot advance the setup flow.
internal sealed record ReleaseRow(int Id, SetupChoice Choice)
{
    // Limit native dialog height even when several generations are installed.
    // A page number narrows the reviewed list; it is never used as a radio ID.
    internal const int PageSize = 6;
    internal static int Pages(IReadOnlyList<SetupChoice> choices) =>
        choices.Count == 0 ? 0 : 1 + (choices.Count - 1) / PageSize;

    internal static ReleaseRow[] ForPage(IReadOnlyList<SetupChoice> choices, bool showAll, int page = 0)
    {
        if (page < 0 || (showAll ? page >= Pages(choices) : page != 0))
            throw new ArgumentOutOfRangeException(nameof(page));
        var rows = choices.Select((item, index) => new ReleaseRow(checked(1000 + index), item));
        if (showAll) return rows.Reverse().Skip(checked(page * PageSize)).Take(PageSize).ToArray();
        var current = GuestRelease.Default.Release;
        return rows.Reverse().Where(row => row.Choice.Installed || row.Choice.Release == current)
            .OrderByDescending(row => row.Choice.Release == current).Take(3)
            .OrderByDescending(row => row.Choice.Installed).ToArray();
    }

    internal static string? Selected(IEnumerable<ReleaseRow> page, int id) =>
        page.SingleOrDefault(row => row.Id == id)?.Choice.Release;
}

// Dialogs collect intent only. The compiled catalog and original install/open
// operations remain the authority; no path or UI label can approve a release.
internal interface ISetupDialogs
{
    ReleaseRequest? ChooseRelease(IReadOnlyList<SetupChoice> choices, int? catalogPage);
    ArchiveChoice? ChooseArchive(GuestRelease release, bool verifyOnly);
    void VerifyArchive(GuestRelease release, string path);
    bool ConfirmImport(GuestRelease release, string archive);
    void Import(GuestRelease release, Action install);
    (RuntimeRequest Action, string? SelectedBin) PrepareRuntime(GuestRelease release, bool imported, QemuSupply source);
    void CheckInstalled(GuestRelease release);
    void InspectInputs(GuestRelease release);
    void CheckInstaller(QemuSupply source);
    HostRuntime? ChooseRuntime(string? selectedBin);
    HostRuntime ReviewRuntime(string bin, string code, string variables);
    bool ConfirmStart(GuestRelease release, HostRuntime runtime);
}

internal static class SetupFlow
{
    // One launcher process can show several independent decisions. Zero also
    // means an ordinary cancellation or a read-only check, never proof of boot.
    // Keep any earlier failure even when a later chooser returns null.
    internal static int RunDialogs(Func<CompletedLaunch?, Options?> choose, Func<Options, int> start,
                                   Func<Exception, string> explain,
                                   Func<CompletedLaunch?, string, SessionAction> again)
    {
        int status = 0;
        CompletedLaunch? requested = null;
        while (true)
        {
            CompletedLaunch? completed = null;
            string message;
            try
            {
                var previous = requested;
                requested = null; // consume the explicit reopen, including failure or cancellation
                var selected = choose(previous);
                if (selected == null) return status;
                // Start returns only after QEMU exit and profile verification.
                completed = CompletedLaunch.AfterExit(selected, start(selected));
                message = "虚拟机已退出，资料盘完整性检查通过。";
                if (status != 0) message += "\n本次会话已结束。启动器会保留此前未完成操作的错误状态。";
            }
            catch (Exception error)
            {
                status = 1;
                message = explain(error);
            }
            switch (again(completed, message))
            {
                case SessionAction.ReviewSame when completed != null: requested = completed; break;
                case SessionAction.Versions: break;
                default: return status;
            }
        }
    }

    internal static Options? Prepare(ISetupDialogs ui, Func<GuestRelease, bool> present,
                                     Action<string, GuestRelease> install, Action<string>? phase = null)
    {
        GuestRelease selected;
        bool imported = false;
        int? catalogPage = null;
        while (true)
        {
            phase?.Invoke("graphical version selection");
            var choices = GuestRelease.All.Select(pin => SetupChoice.Discover(pin, present)).ToArray();
            var requested = ui.ChooseRelease(choices, catalogPage);
            if (requested == null) return null;
            selected = GuestRelease.Exact(requested.Release)
                ?? throw new InvalidDataException("Choose an approved full release number.");
            bool verifyOnly = requested.Action switch
            {
                ReleaseAction.Open when requested.Original == null => false,
                ReleaseAction.VerifyOnly when requested.Original == null => true,
                ReleaseAction.ImportOriginal when requested.Original != null &&
                    GuestRelease.ArchiveLabel(requested.Original) == selected => false,
                _ => throw new InvalidDataException("Unknown release action. Nothing was started.")
            };
            // A read-only request always refers to the chosen original, even
            // if this version already has a local installation. It can neither
            // re-import it nor advance to QEMU preparation or launch consent.
            if (!verifyOnly)
            {
                // Never reinterpret a blocked row as a request to import, even
                // if that directory changes while the chooser is open.
                var shown = choices.Single(item => item.Release == selected.Release);
                if (shown.DirectoryIssue is { } reason)
                    throw new InvalidDataException(
                        $"{selected.Release} 的本机目录（{selected.FolderName}）不可用。{reason}。未导入或启动。\n" +
                        "请保留原资料，核对当前 Windows 账户、本机目录及读取权限。不要改用管理员运行。\n" +
                        "返回版本选择后可点「仅核验原包…」，或明确选择其他可用版本。");
                // Do not reinterpret “open” as a fresh import, or the reverse,
                // if another copy publishes or moves a directory while this dialog is open.
                bool installed = present(selected);
                if (shown.Installed != installed)
                {
                    string change = installed ? "刚出现了本机目录" : "已找不到刚才显示的目录";
                    throw new InvalidDataException(
                        $"{selected.Release} {change}。本次没有导入或启动。\n" +
                        "请保留原资料，核对已完成的导入和当前账户，再重新选择版本。");
                }
                if (installed)
                {
                    Guest.Require(requested.Original == null, "已有本机目录。未重复导入，也未改为打开已安装版本。");
                    break;
                }
            }
            phase?.Invoke(verifyOnly ? "read-only archive selection" : "original archive selection");
            // Do not open a second picker or silently prefer a file beside the
            // executable. This path is valid only for the explicit import above.
            var choice = requested.Original is { } chosen
                ? new ArchiveChoice.UseFile(chosen) : ui.ChooseArchive(selected, verifyOnly);
            if (choice == null) return null;
            if (choice is ArchiveChoice.Back back)
            {
                // Discard the old action and selection. At most reopen a page,
                // including when the next request will be verification only.
                catalogPage = back.CatalogPage;
                continue;
            }
            if (choice is not ArchiveChoice.UseFile file || string.IsNullOrWhiteSpace(file.Path))
                throw new InvalidDataException("未选择有效的离线包。本次未导入。");
            string archive = file.Path;
            if (verifyOnly)
            {
                phase?.Invoke("read-only archive verification");
                ui.VerifyArchive(selected, archive);
                return null;
            }
            phase?.Invoke("original archive import consent");
            if (!ui.ConfirmImport(selected, archive)) return null;
            // A second launcher may have published this release while the file
            // picker or consent dialog was open. Don't turn that into an open
            // request or hash the whole package again. Publication still uses
            // the no-replace check and directory move after authentication.
            if (present(selected))
                throw new InvalidDataException(
                    $"{selected.Release} 已出现本机目录，未重复导入或启动。\n" +
                    "请保留原包。返回版本选择后，选中该版本并点「继续」可核验已导入版本。");
            phase?.Invoke("offline archive verification and import");
            ui.Import(selected, () => install(archive, selected));
            Guest.Require(present(selected), "Import did not publish the selected media. Nothing was started.");
            imported = true;
            break;
        }
        phase?.Invoke("local QEMU preparation");
        var source = QemuSupply.Reviewed(RuntimeInformation.OSArchitecture);
        var request = ui.PrepareRuntime(selected, imported, source);
        switch (request.Action)
        {
            case RuntimeRequest.CheckInstalled:
                phase?.Invoke("read-only installed guest verification");
                Guest.Require(present(selected), "本机已找不到所选版本。未导入或启动其他系统。");
                ui.CheckInstalled(selected);
                return null; // Read-only checks cannot grant launch consent.
            case RuntimeRequest.CheckInstaller:
                // An installer digest can never authorize an installation,
                // firmware or a guest start. End this request in all cases.
                phase?.Invoke("QEMU installer digest");
                ui.CheckInstaller(source);
                return null;
            case RuntimeRequest.SelectInstallation:
                // A release directory is a hint in the picker, never proof that
                // the three immutable files are present or even the right size.
                Inspect(ui, selected, present, phase);
                break;
            case RuntimeRequest.Exit:
                return null;
            default:
                throw new InvalidDataException("Unknown QEMU preparation choice. Nothing was started.");
        }
        phase?.Invoke("local QEMU and firmware selection");
        var runtime = ui.ChooseRuntime(request.SelectedBin);
        return runtime == null ? null : Confirm(ui, selected, runtime, phase);
    }

    static void Inspect(ISetupDialogs ui, GuestRelease selected, Func<GuestRelease, bool> present,
                        Action<string>? phase)
    {
        phase?.Invoke("installed media availability");
        Guest.Require(present(selected),
            "找不到已选版本的导入目录。请核对 Windows 账户和原目录，现有资料不会被覆盖。");
        ui.InspectInputs(selected);
    }

    // Called only by the explicit, non-default post-shutdown action. Missing
    // inputs cannot turn a reopen into an import or a search for other tools.
    internal static Options? ReviewSame(ISetupDialogs ui, CompletedLaunch previous,
                                        Func<GuestRelease, bool> present, Action<string>? phase = null)
    {
        var selected = previous.Release;
        Inspect(ui, selected, present, phase);
        phase?.Invoke("local QEMU and firmware selection");
        var prior = previous.Runtime;
        var now = ui.ReviewRuntime(prior.Bin, prior.Code, prior.Variables);
        Guest.Require(now == prior, "上次使用的 QEMU 或固件已变化。本次未启动，请返回版本选择并重新核对程序与固件。");
        Guest.Require(present(selected), "上次打开的版本已不可用。未导入或启动其他版本。");
        return Confirm(ui, selected, now, phase);
    }

    static Options? Confirm(ISetupDialogs ui, GuestRelease selected, HostRuntime runtime, Action<string>? phase)
    {
        phase?.Invoke("explicit TCG consent");
        if (!ui.ConfirmStart(selected, runtime)) return null;
        // Same parser and exact release selection as the audited CLI. No shell.
        return Options.Parse(["open", "--guest", selected.Release, "--qemu-dir", runtime.Bin,
                              "--firmware-code", runtime.Code, "--firmware-vars", runtime.Variables, "--allow-tcg"])
            with { ConfirmedRuntime = runtime.Review };
    }
}

// Low-cost early diagnostic for a partially restored installation. Do not
// inspect the writable profile, import, or cache any decision. Open still
// rechecks each full stream under its normal held file handles after consent.
internal static class InstalledInputs
{
    internal static void Check(GuestRelease pin, (string Record, string Image, string Template) files,
                               Func<string, Stream> open, bool verifyDisks)
    {
        Stream CheckFile(string path, string label, long size, string? digest = null)
        {
            InvalidDataException Unavailable(string reason, Exception? error = null) => new(
                $"{pin.Release} 的{label}（{Path.GetFileName(path)}）{reason}。\n" +
                $"请核对本机 {pin.FolderName} 目录和原件，保留资料。恢复后选择同一版本，再点「核验已导入版本」。" +
                "\n此检查不会覆盖文件或启动系统。", error);

            Stream opened;
            try { opened = open(path); }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
            {
                throw Unavailable("缺失", error);
            }
            catch (Exception error) when (error is InvalidDataException or UnauthorizedAccessException)
            {
                throw Unavailable("未通过本机路径或权限检查", error);
            }
            catch (IOException error) { throw Unavailable("无法打开", error); }
            try
            {
                if (opened.Length != size) throw Unavailable("大小与所选版本不符");
                if (digest != null && Guest.Hash(opened) != digest) throw Unavailable("摘要与所选版本不符");
                return opened;
            }
            catch
            {
                opened.Dispose();
                throw;
            }
        }

        using var image = CheckFile(files.Image, "系统盘", pin.ImageBytes);
        using var template = CheckFile(files.Template, "空白资料盘模板", pin.TemplateBytes);
        using var record = CheckFile(files.Record, "发行记录", pin.RecordBytes, pin.ReleaseHash);
        if (verifyDisks) Guest.Verify(record, image, template, pin);
    }
}

// Only the native dialog's current page can supply an explicit pair. These
// are paths under the selected installation, not prevalidated firmware.
internal sealed record FirmwareRow(int Id, string Code, string Variables)
{
    internal const int PageSize = 4;

    internal static FirmwareRow[] Page(IReadOnlyList<(string Code, string Variables)> pairs, int page)
    {
        if (pairs.Count == 0 || page < 0 || page > (pairs.Count - 1) / PageSize)
            throw new ArgumentOutOfRangeException(nameof(page));
        return pairs.Select((pair, i) => new FirmwareRow(checked(2100 + i), pair.Code, pair.Variables))
                    .Skip(page * PageSize).Take(PageSize).ToArray();
    }

    internal string Label(string bin)
    {
        var directory = Path.GetRelativePath(bin, Path.GetDirectoryName(Code)!);
        if (directory == ".") directory = "程序目录";
        if (directory == Path.Combine("..", "share", "qemu")) directory = "上级的 " + Path.Combine("share", "qemu");
        return directory + "  ·  " + Path.GetFileName(Variables);
    }

    internal static FirmwareRow? Selected(IEnumerable<FirmwareRow> page, int id) =>
        page.SingleOrDefault(row => row.Id == id);
}

internal static class SelectionIssue
{
    // Only sharing and byte-range locks in the read-only pickers. Access denied,
    // disk errors and any failure during verification/import end the request.
    internal static bool Busy(Exception error) => error is IOException &&
        (error.HResult == unchecked((int)0x80070020) || error.HResult == unchecked((int)0x80070021));

    internal static bool CanReselect(Exception error) =>
        error is InvalidDataException or FileNotFoundException or DirectoryNotFoundException || Busy(error);

    internal static string Describe(Exception error, string item, string missing) =>
        Busy(error) ? item + "正被占用或锁定。请等文件写入或复制完成后重新选择，或取消本次操作。" :
        error is InvalidDataException ? error.Message : missing;
}

internal enum ArchiveRecovery { Cancel, ChooseFile, Versions }

internal static class ArchivePicker
{
    internal static ArchiveChoice? Select(GuestRelease pin, string? nearby, Func<string?> browse,
        Func<string, (string Name, long Length)> inspect, Func<string, ArchiveRecovery> recover)
    {
        while (true)
        {
            string? path = nearby ?? browse();
            if (path == null) return null;
            string? checkedName = null;
            try
            {
                var file = inspect(path);
                checkedName = file.Name;
                pin.CheckSelection(file.Name, file.Length);
                return new ArchiveChoice.UseFile(file.Name);
            }
            catch (Exception error) when (SelectionIssue.CanReselect(error))
            {
                string reason = SelectionIssue.Describe(error, "所选离线包",
                    "请选择本机固定磁盘上可读取的原文件，不要选择快捷方式、云端占位文件或网络位置。");
                int? page = null;
                if (checkedName != null && pin.OtherArchiveLabel(checkedName) is { } other)
                {
                    // Only a page locator in the same reverse order as ForPage.
                    // Never reuse this file or preselect the suggested version.
                    page = GuestRelease.All.Reverse().TakeWhile(item => item != other).Count() / ReleaseRow.PageSize;
                    reason += $"\n点「返回版本选择」查看第 {page + 1} 页。请按原包来源核实版本后重新选择。";
                }
                switch (recover(reason))
                {
                    case ArchiveRecovery.Versions: return new ArchiveChoice.Back(page);
                    case ArchiveRecovery.ChooseFile: nearby = null; break;
                    default: return null;
                }
            }
        }
    }
}

internal enum RuntimeRecovery { Cancel, ChooseFolder, ChooseFirmware }

internal static class RuntimePicker
{
    // Explicit retries are confined to this picker. Preserve at most the
    // resolved installation directory, never a file digest or launch consent.
    internal static HostRuntime? Select(Func<string?> chooseFolder, Func<string, string> checkFolder,
        Func<string, (string Code, string Variables)?> chooseFirmware,
        Func<string, string, string, HostRuntime> review,
        Func<Exception, string?, RuntimeRecovery> recover, string? selectedBin = null)
    {
        // Only the explicit default-folder button supplies a resolved path.
        // It gets the same fresh checks as a firmware retry. A stale hint must
        // never silently switch from the displayed root to a different bin.
        string? keep = selectedBin;
        while (true)
        {
            string? selected = keep ?? chooseFolder();
            if (selected == null) return null;
            string? bin = null;
            try
            {
                string checkedBin = checkFolder(selected);
                // If the original tools vanished, do not fall through to a
                // different bin child on a firmware-only retry.
                Guest.Require(keep == null || string.Equals(keep, checkedBin, StringComparison.OrdinalIgnoreCase),
                              "原程序目录已变化。请重新选择已核实的 QEMU 安装。");
                bin = checkedBin;
                var pair = chooseFirmware(bin);
                if (pair == null) return null;
                return review(bin, pair.Value.Code, pair.Value.Variables);
            }
            catch (Exception error) when (SelectionIssue.CanReselect(error))
            {
                switch (recover(error, bin))
                {
                    case RuntimeRecovery.ChooseFirmware when bin != null: keep = bin; break;
                    case RuntimeRecovery.ChooseFolder: keep = null; break;
                    case RuntimeRecovery.Cancel: return null;
                    default: throw new InvalidDataException("无效的重选请求。未启动。", error);
                }
            }
        }
    }
}
