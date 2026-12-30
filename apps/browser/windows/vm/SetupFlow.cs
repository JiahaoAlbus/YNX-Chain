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

    internal void Recheck(Stream system, Stream disk, string codeHash, string varsHash)
    {
        Guest.Require(Code == codeHash && Variables == varsHash &&
                      SystemTool == Guest.Hash(system) && DiskTool == Guest.Hash(disk),
                      "QEMU 或固件在确认后发生变化。本次未启动，请重新核对来源和文件。");
    }
}

internal sealed record HostRuntime(string Bin, string Code, string Variables, RuntimeReview Review);
internal sealed record SetupChoice(string Release, bool Installed);
internal enum RuntimeRequest { Exit, CheckInstaller, SelectInstallation }

// Keep the original reviewed radio IDs, even in a filtered list. No row is
// preselected and an ID from a hidden page cannot advance the setup flow.
internal sealed record ReleaseRow(int Id, SetupChoice Choice)
{
    internal static ReleaseRow[] ForPage(IReadOnlyList<SetupChoice> choices, bool showAll)
    {
        var rows = choices.Select((item, index) => new ReleaseRow(checked(1000 + index), item));
        if (showAll) return rows.Reverse().ToArray();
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
    string? ChooseRelease(IReadOnlyList<SetupChoice> choices);
    string? ChooseArchive(GuestRelease release);
    bool ConfirmImport(GuestRelease release, string archive);
    void Import(GuestRelease release, Action install);
    RuntimeRequest PrepareRuntime(GuestRelease release, bool imported, QemuSupply source);
    void CheckInstaller(QemuSupply source);
    HostRuntime? ChooseRuntime();
    bool ConfirmStart(GuestRelease release, HostRuntime runtime);
}

internal static class SetupFlow
{
    internal static Options? Prepare(ISetupDialogs ui, Func<GuestRelease, bool> present,
                                     Action<string, GuestRelease> install, Action<string>? phase = null)
    {
        phase?.Invoke("graphical version selection");
        var choices = GuestRelease.All.Select(pin => new SetupChoice(pin.Release, present(pin))).ToArray();
        string? requested = ui.ChooseRelease(choices);
        if (requested == null) return null;
        var selected = GuestRelease.Exact(requested)
            ?? throw new InvalidDataException("Choose an approved full release number.");
        // Recheck after selection; a displayed status is never installation authority.
        bool imported = false;
        if (!present(selected))
        {
            phase?.Invoke("original archive selection");
            string? archive = ui.ChooseArchive(selected);
            if (archive == null) return null;
            phase?.Invoke("original archive import consent");
            if (!ui.ConfirmImport(selected, archive)) return null;
            phase?.Invoke("offline archive verification and import");
            ui.Import(selected, () => install(archive, selected));
            Guest.Require(present(selected), "Import did not publish the selected media. Nothing was started.");
            imported = true;
        }
        phase?.Invoke("local QEMU preparation");
        var source = QemuSupply.Reviewed(RuntimeInformation.OSArchitecture);
        switch (ui.PrepareRuntime(selected, imported, source))
        {
            case RuntimeRequest.CheckInstaller:
                // An installer digest can never authorize an installation,
                // firmware or a guest start. End this request in all cases.
                phase?.Invoke("QEMU installer digest");
                ui.CheckInstaller(source);
                return null;
            case RuntimeRequest.SelectInstallation:
                break;
            case RuntimeRequest.Exit:
                return null;
            default:
                throw new InvalidDataException("Unknown QEMU preparation choice. Nothing was started.");
        }
        phase?.Invoke("local QEMU and firmware selection");
        var runtime = ui.ChooseRuntime();
        if (runtime == null) return null;
        phase?.Invoke("explicit TCG consent");
        if (!ui.ConfirmStart(selected, runtime)) return null;
        // Same parser and exact release selection as the audited CLI. No shell.
        return Options.Parse(["open", "--guest", selected.Release, "--qemu-dir", runtime.Bin,
                              "--firmware-code", runtime.Code, "--firmware-vars", runtime.Variables, "--allow-tcg"])
            with { ConfirmedRuntime = runtime.Review };
    }
}
