using System.Runtime.InteropServices;
using YNXBrowser.VM;

static partial class Checks
{
    sealed class SetupDialogs : ISetupDialogs
    {
        internal static readonly RuntimeReview Files = SampleReview();
        internal RuntimeReview Review => Files;
        internal string? Release = "81.40.1.1", Archive = @"D:\资料, 原包\81.40.1.1.tar", Qemu = @"C:\Program Files\QEMU, 本机";
        internal string Code = @"D:\审核的固件\AAVMF_CODE.fd", Variables = @"D:\审核的固件\AAVMF_VARS.fd";
        internal HostRuntime? ConsentedRuntime;
        internal RuntimeRequest Next = RuntimeRequest.SelectInstallation;
        internal string? SelectedBin;
        internal QemuSupply? ShownSource;
        internal bool? Fresh;
        internal int InstallerChecks, InstalledChecks, InputChecks, Reviews;
        internal Func<string, string, string, HostRuntime>? ReviewAgain;
        internal Action<GuestRelease>? OnInspect;
        internal Action<GuestRelease>? OnInstalled;
        internal bool BadInstaller;
        internal bool ImportAccepted = true, StartAccepted = true;
        internal int Selections, Archives, ImportPrompts, Imports, Folders, Consents;
        internal Action<SetupDialogs>? OnBack;
        internal ArchiveChoice.Back Back = new();
        internal readonly List<int?> Pages = [];
        internal IReadOnlyList<SetupChoice>? Choices;
        internal ReleaseAction Requested = ReleaseAction.Open;
        internal ReleaseRequest? FileRequest;
        internal int VerificationRequests;
        internal Action<GuestRelease, string>? OnVerify;
        public ReleaseRequest? ChooseRelease(IReadOnlyList<SetupChoice> choices, int? catalogPage)
        {
            Pages.Add(catalogPage);
            Selections++;
            Choices = choices;
            return FileRequest ?? (Release == null ? null : new ReleaseRequest(Release, Requested));
        }
        public void VerifyArchive(GuestRelease release, string path)
        {
            VerificationRequests++;
            Assert(Requested == ReleaseAction.VerifyOnly && release.Release == Release && path == Archive,
                   "read-only check uses current exact release and file");
            OnVerify?.Invoke(release, path);
        }
        public ArchiveChoice? ChooseArchive(GuestRelease release, bool verifyOnly)
        {
            Assert(verifyOnly == (Requested == ReleaseAction.VerifyOnly), "picker reflects the requested action");
            Archives++;
            if (OnBack is { } change)
            {
                OnBack = null;
                change(this);
                return Back;
            }
            return Archive == null ? null : new ArchiveChoice.UseFile(Archive);
        }
        public bool ConfirmImport(GuestRelease release, string archive)
        {
            ImportPrompts++;
            Assert(release.Release == Release && archive == Archive, "confirm only the current selection");
            return ImportAccepted;
        }
        public void Import(GuestRelease release, Action install) { Imports++; install(); }
        public (RuntimeRequest Action, string? SelectedBin) PrepareRuntime(
            GuestRelease release, bool imported, QemuSupply source)
        {
            Assert(release.Release == Release, "preparation refers to exactly the selected guest");
            Fresh = imported;
            ShownSource = source;
            return (Next, SelectedBin);
        }
        public void InspectInputs(GuestRelease pin)
        {
            Assert(pin.Release == Release, "inspect only the selected guest before collecting runtime paths");
            InputChecks++;
            OnInspect?.Invoke(pin);
        }
        public void CheckInstalled(GuestRelease pin)
        {
            Assert(pin.Release == Release, "check exactly the selected installed guest");
            InstalledChecks++;
            OnInstalled?.Invoke(pin);
        }
        public void CheckInstaller(QemuSupply source)
        {
            InstallerChecks++;
            Assert(ReferenceEquals(source, ShownSource), "the displayed source stays bound to the check");
            if (!BadInstaller) return; // A dismissed picker grants no digest.
            using var invalid = Bytes("unreviewed installer");
            source.Check(invalid);
        }
        public HostRuntime? ChooseRuntime(string? selectedBin)
        {
            if (selectedBin == null) Folders++;
            string? bin = selectedBin ?? Qemu;
            return bin == null ? null : new(bin, Code, Variables, Review);
        }
        public HostRuntime ReviewRuntime(string bin, string code, string variables)
        {
            Reviews++;
            return ReviewAgain?.Invoke(bin, code, variables)
                ?? throw new InvalidOperationException("unexpected previous selection");
        }
        public bool ConfirmStart(GuestRelease release, HostRuntime runtime)
        {
            Consents++;
            ConsentedRuntime = runtime;
            return StartAccepted;
        }
    }

    static RuntimeReview SampleReview()
    {
        using var system = Bytes("local system tool");
        using var disk = Bytes("local image tool");
        using var code = Bytes("local code");
        using var vars = Bytes("local variables");
        var review = RuntimeReview.Read(system, disk, code, vars);
        var observed = review.Recheck(system, disk, Guest.Hash(code), Guest.Hash(vars));
        Assert(observed == review && !ReferenceEquals(observed, review),
               "session records use a new observation on held streams, never the selection object");
        Assert(new[] { system, disk, code, vars }.All(file => file.Position == 0),
               "reading the decision leaves held streams available to the next check");
        return review;
    }

    static void CheckRuntimeDecision(RuntimeReview review)
    {
        using var system = Bytes("local system tool");
        using var disk = Bytes("local image tool");
        using var changed = Bytes("changed after consent");
        Refuse<InvalidDataException>(() => RuntimeReview.Read(system, disk, changed, changed),
                                     "reject same CODE and VARS before consent");
        Refuse<InvalidDataException>(() => review.Recheck(changed, disk, review.Code, review.Variables), "changed VM");
        Refuse<InvalidDataException>(() => review.Recheck(system, changed, review.Code, review.Variables), "changed disk tool");
        Refuse<InvalidDataException>(() => review.Recheck(system, disk, Guest.Hash(changed), review.Variables), "changed CODE");
        Refuse<InvalidDataException>(() => review.Recheck(system, disk, review.Code, Guest.Hash(changed)), "changed VARS");
    }

    static void GraphicalExitChecks(Options opened)
    {
        static string Explain(Exception error) => error is IOException or InvalidDataException
            ? "failed" : throw new InvalidOperationException("unexpected controller failure", error);

        int calls = 0;
        Assert(SetupFlow.RunDialogs(_ => null, _ => ++calls, Explain, (_, _) => throw new InvalidOperationException())
            == 0 && calls == 0, "ordinary dismissal or read-only return never launches the VM");

        foreach (var stage in new[] { "choose", "run", "profile" })
        {
            int choices = 0, starts = 0, reports = 0;
            int result = SetupFlow.RunDialogs(previous =>
            {
                Assert(previous == null, "no reopen request from a failed run");
                if (++choices != 1) return null; // explicit return to version chooser, then cancel
                if (stage == "choose") throw new IOException("selection");
                return opened;
            }, _ =>
            {
                starts++;
                if (stage == "profile") throw new InvalidDataException("profile");
                return 1;
            }, Explain, (previous, text) =>
            {
                reports++;
                Assert(previous == null && text == "failed", "failed session cannot offer same-version launch");
                return SessionAction.Versions;
            });
            Assert(result == 1 && choices == 2 && starts == (stage == "choose" ? 0 : 1) && reports == 1,
                "returning to the picker and cancelling must not erase " + stage + " failure");
        }

        int chosen = 0, launched = 0;
        var ui = new SetupDialogs { Release = opened.GuestVersion,
            ReviewAgain = (bin, code, vars) => new HostRuntime(bin, code, vars, SampleReview()) };
        int reopened = SetupFlow.RunDialogs(previous =>
        {
            if (++chosen == 1) return opened;
            Assert(chosen == 2 && previous != null, "only one explicit same-version restart");
            return SetupFlow.ReviewSame(ui, previous!, _ => true);
        }, current =>
        {
            Assert(current == opened && (launched == 0 || !ReferenceEquals(current, opened)),
                "same release with a fresh confirmed selection");
            launched++;
            return 0;
        }, Explain, (previous, _) =>
        {
            Assert(previous != null, "clean session should offer an explicit reopen");
            return launched == 1 ? SessionAction.ReviewSame : SessionAction.Exit;
        });
        Assert(reopened == 0 && launched == 2 && chosen == 2 && ui.Consents == 1 && ui.Reviews == 1,
            "no extra run or stale approval on a clean reopen");

        int attempts = 0;
        int recovered = SetupFlow.RunDialogs(_ => opened, _ => ++attempts == 1 ? 1 : 0,
            Explain, (previous, message) =>
            {
                if (previous == null) return SessionAction.Versions;
                Assert(message.Contains("此前"), "show the earlier failure separately from this clean exit");
                return SessionAction.Exit;
            });
        Assert(recovered == 1 && attempts == 2, "a later user-authorized success preserves the original failure");
    }

    static void ReopenChecks(Options opened)
    {
        Refuse<InvalidDataException>(() => CompletedLaunch.AfterExit(opened, 1), "failed exit");
        foreach (var invalid in new[] {
            opened with { ConfirmedRuntime = null }, opened with { Bundle = "old bundle" },
            opened with { Mode = Operation.Desktop }, opened with { GuestVersion = "81.40" },
            opened with { GuestVersion = null }, opened with { Code = null }, opened with { Variables = null }
        })
            Refuse<InvalidDataException>(() => CompletedLaunch.AfterExit(invalid, 0),
                                         "not a successful approved graphical open");
        var previous = CompletedLaunch.AfterExit(opened, 0);
        var chosen = previous.Runtime;
        var fresh = chosen with { Review = SampleReview() };
        bool Present(GuestRelease pin)
        {
            Assert(pin == previous.Release, "only this exact guest is probed");
            return true;
        }
        var ui = new SetupDialogs { Release = opened.GuestVersion, ReviewAgain = (bin, code, vars) =>
        {
            Assert(bin == chosen.Bin && code == chosen.Code && vars == chosen.Variables,
                   "only the explicitly chosen directory and files, including manual AAVMF");
            return fresh;
        }};
        var phases = new List<string>();
        var next = SetupFlow.ReviewSame(ui, previous, Present, phases.Add)!;
        Assert(phases.SequenceEqual(new[] { "installed media availability",
                   "local QEMU and firmware selection", "explicit TCG consent" }) &&
               ui.InputChecks == 1 && ui.Reviews == 1 && ui.Consents == 1 &&
               next == opened && !ReferenceEquals(next, opened) &&
               ReferenceEquals(next.ConfirmedRuntime, fresh.Review) &&
               ReferenceEquals(ui.ConsentedRuntime, fresh), "new consent and new observation for the same identity");
        ui.StartAccepted = false;
        Assert(SetupFlow.ReviewSame(ui, previous, Present) == null && ui.Consents == 2,
               "cancel does not start or pick another tool");
        ui.StartAccepted = true;
        Refuse<InvalidDataException>(() => SetupFlow.ReviewSame(ui, previous, _ => false),
                                     "absent installation never becomes an import");
        Assert(ui.Reviews == 2, "missing media stops before reviewing tools");
        int probes = 0;
        Refuse<InvalidDataException>(() => SetupFlow.ReviewSame(ui, previous, _ => ++probes == 1),
                                     "a vanished guest is not approved");
        foreach (var mismatch in new[] {
            chosen with { Bin = chosen.Bin + @"\bin" }, chosen with { Code = "different-code" },
            chosen with { Variables = "different-vars" },
            chosen with { Review = chosen.Review with { SystemTool = "different" } },
            chosen with { Review = chosen.Review with { DiskTool = "different" } },
            chosen with { Review = chosen.Review with { Code = "different" } },
            chosen with { Review = chosen.Review with { Variables = "different" } }
        })
        {
            ui.ReviewAgain = (_, _, _) => mismatch;
            Refuse<InvalidDataException>(() => SetupFlow.ReviewSame(ui, previous, Present),
                                         "any changed runtime path or digest stops before consent");
        }
        ui.ReviewAgain = (_, _, _) => throw new FileNotFoundException();
        Refuse<FileNotFoundException>(() => SetupFlow.ReviewSame(ui, previous, Present),
                                       "no firmware fallback after a missing file");
        Assert(ui.Consents == 2 && ui.Selections == 0 && ui.Archives == 0 &&
               ui.Imports == 0 && ui.Folders == 0 && ui.InstallerChecks == 0,
               "no silent fallback, import, installer check or consent after a refused reopen");
    }

    static void ArchiveBackChecks()
    {
        var previous = GuestRelease.Named("81.33.1.1");
        static void NoImport(string path, GuestRelease pin) => throw new InvalidOperationException("unexpected import");
        foreach (string stage in new[] { "version", "file", "consent" })
        {
            var cancelled = new SetupDialogs { OnBack = ui => {
                ui.Release = stage == "version" ? null : previous.Release;
                ui.Archive = stage == "file" ? null : previous.Name;
                ui.ImportAccepted = false;
            } };
            Assert(SetupFlow.Prepare(cancelled, _ => false, NoImport) == null &&
                   cancelled.Selections == 2 && cancelled.Archives == (stage == "version" ? 1 : 2) &&
                   cancelled.ImportPrompts == (stage == "consent" ? 1 : 0) &&
                   cancelled.Imports == 0 && cancelled.Folders == 0 && cancelled.Consents == 0,
                   "cancel after returning to versions: " + stage);
        }
        bool installed = false;
        var back = new SetupDialogs { OnBack = ui => {
            ui.Release = previous.Release;
            ui.Archive = previous.Installer!.Name;
        } };
        var result = SetupFlow.Prepare(back, pin => installed && pin == previous, (path, pin) =>
        {
            Assert(!installed && pin == previous && path == previous.Installer!.Name, "no stale file or version");
            installed = true;
        });
        Assert(result?.GuestVersion == previous.Release && back.Selections == 2 && back.Archives == 2 &&
               back.ImportPrompts == 1 && back.Imports == 1 && back.Consents == 1,
               "the explicitly reselected release gets its own file and consents");
        installed = false;
        var existing = new SetupDialogs { StartAccepted = false, OnBack = ui => {
            ui.Release = previous.Release;
            installed = true;
        } };
        Assert(SetupFlow.Prepare(existing, pin => installed && pin == previous, NoImport) == null &&
               existing.Choices!.Single(c => c.Release == previous.Release).Installed &&
               existing.Archives == 1 && existing.ImportPrompts == 0 && existing.Fresh == false &&
               existing.Folders == 1 && existing.Consents == 1,
               "return refreshes installed versions and never carries startup consent");
        var invalid = new SetupDialogs { OnBack = ui => ui.Release = "81.33" };
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(invalid, _ => false, NoImport),
                                    "return cannot shorten a reviewed version");
        Assert(invalid.Archives == 1 && invalid.ImportPrompts == 0 && invalid.Folders == 0,
               "invalid reselection stops before revisiting the archive");
    }

    static void OriginalImportChecks()
    {
        static void NoImport(string _, GuestRelease __) => throw new InvalidOperationException("unexpected import");
        foreach (var pin in GuestRelease.All)
        {
            var names = new List<string> { pin.Name };
            if (pin.Installer != null) names.Add(pin.Installer.Name);
            foreach (var name in names)
            {
                string path = Path.GetFullPath(Path.Combine("本机 原包,1", name));
                long bytes = pin.MediaForPath(path).Bytes;
                var request = ReleaseRequest.FromOriginal(path, bytes, null);
                Assert(request == new ReleaseRequest(pin.Release, ReleaseAction.ImportOriginal, path) &&
                       ReleaseRequest.FromOriginal(path, bytes, pin.Release) == request,
                       "the complete file label identifies one catalog revision without replacing an existing choice");
                Refuse<InvalidDataException>(() => ReleaseRequest.FromOriginal(path, bytes - 1, null),
                    "refuse wrong length before consent");
                var other = GuestRelease.All.First(item => item != pin);
                Refuse<InvalidDataException>(() => ReleaseRequest.FromOriginal(path, bytes, other.Release),
                    "a selected version is never silently changed");
                var ui = new SetupDialogs { Release = pin.Release, Archive = path, FileRequest = request,
                    ImportAccepted = false, Next = RuntimeRequest.Exit };
                Assert(SetupFlow.Prepare(ui, _ => false, NoImport) == null && ui.ImportPrompts == 1 &&
                    ui.Archives == 0 && ui.Imports == 0 && ui.ShownSource == null && ui.Consents == 0,
                    "the actual file reaches confirmation once and cancellation never launches tools");
                ui.ImportAccepted = true;
                bool installed = false;
                Assert(SetupFlow.Prepare(ui, p => installed && p == pin, (file, expected) =>
                    {
                        Assert(!installed && file == path && expected == pin && ui.ImportPrompts == 2,
                            "fully verify the explicitly confirmed original against that exact row");
                        installed = true;
                    }) == null && installed && ui.Imports == 1 && ui.Fresh == true && ui.Archives == 0 &&
                    ui.Folders == 0 && ui.InputChecks == 0 && ui.Consents == 0,
                    "import and exit never grants a runtime choice or automatic start");
            }
        }
        var current = GuestRelease.Default;
        var deb = current.Installer!;
        Refuse<InvalidDataException>(() => ReleaseRequest.FromOriginal("renamed.deb", deb.Bytes, null),
            "length alone is not a version hint");
        var direct = ReleaseRequest.FromOriginal(deb.Name, deb.Bytes, null);
        foreach (var invalid in new[] { direct with { Action = ReleaseAction.VerifyOnly },
            direct with { Action = ReleaseAction.Open }, direct with { Original = null },
            direct with { Release = GuestRelease.All.First(pin => pin != current).Release } })
        {
            var ui = new SetupDialogs { FileRequest = invalid };
            Refuse<InvalidDataException>(() => SetupFlow.Prepare(ui, _ => false, NoImport), "invalid file intent");
            Assert(ui.Archives == 0 && ui.ImportPrompts == 0 && ui.VerificationRequests == 0 && ui.Consents == 0,
                "a mismatched intent cannot open another picker, verify, import or start");
        }
        foreach (int appears in new[] { 1, 2, 3 })
        {
            int reads = 0;
            var ui = new SetupDialogs { FileRequest = direct, Release = current.Release, Archive = deb.Name };
            Refuse<InvalidDataException>(() => SetupFlow.Prepare(ui,
                pin => pin == current && ++reads >= appears, NoImport), "reject existing or concurrently published version");
            Assert(ui.ImportPrompts == (appears == 3 ? 1 : 0) && ui.Imports == 0 &&
                   ui.ShownSource == null && ui.Archives == 0 && ui.Consents == 0,
                   "a prior or concurrent installation cannot become an implicit open");
        }
    }

    static void VerifyOnlyChecks()
    {
        static void NoImport(string _, GuestRelease pin) => throw new InvalidOperationException("unexpected import");
        static bool NoSetup(SetupDialogs ui) => ui.ImportPrompts == 0 && ui.Imports == 0 &&
            ui.InputChecks == 0 && ui.Folders == 0 && ui.InstallerChecks == 0 && ui.Consents == 0 && ui.ShownSource == null;
        foreach (var pin in GuestRelease.All)
        foreach (bool present in new[] { false, true })
        foreach (string archive in pin.Installer == null ? new[] { pin.Name } : new[] { pin.Name, pin.Installer.Name })
        {
            var probe = new SetupDialogs { Requested = ReleaseAction.VerifyOnly, Release = pin.Release, Archive = archive };
            var phases = new List<string>();
            var result = SetupFlow.Prepare(probe, x => x == pin && present, NoImport, phases.Add);
            Assert(result == null && probe.VerificationRequests == 1 && probe.Archives == 1 &&
                   probe.Selections == 1 && NoSetup(probe) &&
                   phases.SequenceEqual(new[] { "graphical version selection", "read-only archive selection",
                                                "read-only archive verification" }),
                   "separate read-only action never imports or launches " + pin.Release);
        }
        foreach (string? selection in new string?[] { null, "   " })
        {
            var cancel = new SetupDialogs { Requested = ReleaseAction.VerifyOnly, Archive = selection };
            if (selection == null)
                Assert(SetupFlow.Prepare(cancel, _ => true, NoImport) == null, "cancel read-only picker");
            else
                Refuse<InvalidDataException>(() => SetupFlow.Prepare(cancel, _ => true, NoImport), "empty path");
            Assert(NoSetup(cancel) && cancel.VerificationRequests == 0, "empty selection cannot authorize a check or launch");
        }
        var failed = new SetupDialogs
        {
            Requested = ReleaseAction.VerifyOnly,
            OnVerify = (pin, path) => { using var invalid = Bytes("not an approved archive"); OfflineMedia.Verify(invalid, pin); }
        };
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(failed, _ => true, NoImport), "failed media check is not success");
        Assert(failed.VerificationRequests == 1 && NoSetup(failed), "failed check cannot fall through to installed version");
        var back = new SetupDialogs { Requested = ReleaseAction.VerifyOnly, OnBack = ui =>
        {
            ui.Release = "81.33.1.1";
            ui.Archive = GuestRelease.Named(ui.Release).Installer!.Name;
        }};
        Assert(SetupFlow.Prepare(back, _ => true, NoImport) == null && NoSetup(back) &&
               back.Selections == 2 && back.Archives == 2 && back.VerificationRequests == 1,
               "reselect a different exact release; forget the previous read-only file");
        foreach (ReleaseAction action in new[] { default, (ReleaseAction)999 })
        {
            var invalidAction = new SetupDialogs { Requested = action };
            Refuse<InvalidDataException>(() => SetupFlow.Prepare(invalidAction, _ => true, NoImport), "reject unknown release action");
            Assert(invalidAction.Archives == 0 && invalidAction.VerificationRequests == 0 && NoSetup(invalidAction),
                   "unknown action cannot launch an installed release");
        }
    }

    static void ChangedDirectoryChecks()
    {
        foreach (var pin in GuestRelease.All)
        foreach (var wasInstalled in new[] { false, true })
        {
            // Only the selected row changes, between displaying the list and Continue.
            int reads = 0;
            bool Presence(GuestRelease tested) => tested == pin && (++reads == 1 ? wasInstalled : !wasInstalled);
            var ui = new SetupDialogs { Release = pin.Release, Archive = pin.Name,
                ImportAccepted = false, Next = RuntimeRequest.Exit };
            InvalidDataException? refused = null;
            try { SetupFlow.Prepare(ui, Presence, (_, _) => throw new InvalidOperationException("unexpected import")); }
            catch (InvalidDataException error) { refused = error; }
            Assert(refused != null && refused.Message.Contains(pin.Release) && refused.Message.Contains("重新选择") &&
                   reads == 2 && ui.Selections == 1 && ui.Archives == 0 && ui.ImportPrompts == 0 &&
                   ui.Imports == 0 && ui.ShownSource == null && ui.Folders == 0 && ui.Consents == 0,
                   "a changed directory must not turn a request into another action: " + pin.Release);

            // The separate verify-only command does not depend on an import directory.
            reads = 0;
            var verify = new SetupDialogs { Release = pin.Release, Archive = pin.Name, Requested = ReleaseAction.VerifyOnly };
            Assert(SetupFlow.Prepare(verify, Presence, (_, _) => throw new InvalidOperationException("unexpected import")) == null &&
                   reads == 1 && verify.VerificationRequests == 1 && verify.Imports == 0 && verify.ShownSource == null,
                   "only verify the explicitly selected original");
        }
    }

    static void ConcurrentImportChecks()
    {
        // The user can leave the confirmation visible while a different
        // launcher publishes a verified copy of this exact version.
        foreach (var pin in GuestRelease.All)
        foreach (var path in pin.Installer is { } deb ? new[] { deb.Name, pin.Name } : new[] { pin.Name })
        {
            var ui = new SetupDialogs { Release = pin.Release, Archive = path, Next = RuntimeRequest.Exit };
            int requests = 0;
            bool Published(GuestRelease tested) => tested == pin && ui.ImportPrompts != 0;
            InvalidDataException? conflict = null;
            try { SetupFlow.Prepare(ui, Published, (_, _) => requests++); }
            catch (InvalidDataException error) { conflict = error; }
            Assert(conflict != null && conflict.Message.Contains(pin.Release) &&
                   ui.ImportPrompts == 1 && ui.Imports == 0 && requests == 0 && ui.ShownSource == null &&
                   ui.Consents == 0, "another launcher published before " + path + " could be imported");
        }
    }

    static void ImportCapacityChecks()
    {
        const long margin = 3L << 30;
        static long UnexpectedDiskRead() => throw new InvalidOperationException("unexpected disk query");
        foreach (var pin in GuestRelease.All)
        {
            long total = checked(margin + pin.Bytes);
            int reads = 0;
            long AtLimit() { reads++; return total; }
            string expectedMiB = ((total + (1L << 20) - 1) >> 20).ToString("N0");
            string notice = StorageBudget.ImportNotice(pin);
            Assert(notice.Contains(pin.FolderName) && notice.Contains(expectedMiB + " MiB") &&
                   notice.Contains("%LOCALAPPDATA%") && notice.Contains("3 GiB"),
                   "show destination and rounded-up import space for " + pin.Release);
            StorageBudget.Check(margin, AtLimit, pin.Bytes, importing: true);
            Assert(reads == 1, "exact import threshold accepted");
            try
            {
                StorageBudget.Check(margin - 1, UnexpectedDiskRead, pin.Bytes, importing: true);
                throw new InvalidOperationException("insufficient RAM accepted");
            }
            catch (InvalidDataException error)
            {
                Assert(error.Message.Contains("内存") && error.Message.Contains("1 MiB"), "RAM shortfall");
            }
            // A successful first check cannot authorize a later write after
            // available space changes, even if the wrapper itself was smaller.
            try
            {
                StorageBudget.Check(margin, () => total - 1, pin.Bytes, importing: true);
                throw new InvalidOperationException("insufficient import space accepted");
            }
            catch (InvalidDataException error)
            {
                Assert(error.Message.Contains("%LOCALAPPDATA%") && error.Message.Contains("1 MiB") &&
                       error.Message.Contains(expectedMiB + " MiB"), "target volume shortfall");
            }
        }
        Refuse<IOException>(() => StorageBudget.Check(margin, () => throw new IOException(), 0, true),
                            "unknown capacity fails closed");
        Refuse<OverflowException>(() => StorageBudget.Check(margin, UnexpectedDiskRead, long.MaxValue, true),
                                  "overflow cannot lower the storage threshold");
        StorageBudget.Check(margin, () => margin, 0, importing: false);
        Refuse<InvalidDataException>(() => StorageBudget.Check(margin - 1, UnexpectedDiskRead, 0, false),
                                     "existing unmodified runtime memory floor");
        Refuse<InvalidDataException>(() => StorageBudget.Check(margin, () => margin - 1, 0, false),
                                     "existing unmodified runtime disk floor");
    }

    static void InstalledCheckFlow()
    {
        static void NoImport(string _, GuestRelease __) => throw new InvalidOperationException("unexpected import");
        static bool NoRuntime(SetupDialogs ui) => ui.InputChecks == 0 && ui.Folders == 0 && ui.Consents == 0 &&
            ui.InstallerChecks == 0 && ui.VerificationRequests == 0 && ui.ConsentedRuntime == null;
        foreach (var pin in GuestRelease.All)
        {
            var existing = new SetupDialogs { Release = pin.Release, Next = RuntimeRequest.CheckInstalled };
            var phases = new List<string>();
            Assert(SetupFlow.Prepare(existing, _ => true, NoImport, phases.Add) == null &&
                   existing.InstalledChecks == 1 && existing.Archives == 0 && existing.Imports == 0 &&
                   existing.Fresh == false && NoRuntime(existing) && phases.Last() == "read-only installed guest verification",
                   "each exact installed release can be verified without archive, tool selection or launch");
        }
        bool present = false;
        var fresh = new SetupDialogs { Next = RuntimeRequest.CheckInstalled };
        Assert(SetupFlow.Prepare(fresh, pin => present && pin == GuestRelease.Default,
                   (_, pin) => present = pin == GuestRelease.Default) == null &&
               fresh.Imports == 1 && fresh.Fresh == true && fresh.InstalledChecks == 1 && NoRuntime(fresh),
               "verify a newly published installation and stop");
        // The directory can disappear while an ordinary user is reading the
        // QEMU prerequisites. Never select tools or collect consent in that case.
        var removed = new SetupDialogs();
        bool stillPresent = true;
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(removed, _ => stillPresent, NoImport,
            phase => { if (phase == "local QEMU preparation") stillPresent = false; }),
            "vanished installed guest must stop before QEMU selection");
        Assert(NoRuntime(removed) && removed.Archives == 0 && removed.Imports == 0,
               "no reimport or TCG consent on a vanished guest");
        var missing = new SetupDialogs { Next = RuntimeRequest.CheckInstalled };
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(missing, pin => present && pin == GuestRelease.Default,
            NoImport, stage => { if (stage == "read-only installed guest verification") present = false; }),
            "selected installation vanished after the picker");
        Assert(missing.InstalledChecks == 0 && NoRuntime(missing), "missing installation cannot start anything");
        var failed = new SetupDialogs { Next = RuntimeRequest.CheckInstalled, OnInstalled = pin =>
            { using var record = Bytes("[]"); Guest.Verify(record, Stream.Null, Stream.Null, pin); } };
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(failed, _ => true, NoImport),
            "failed installation verification cannot grant startup");
        Assert(failed.InstalledChecks == 1 && NoRuntime(failed), "verification failure cannot fall through");
        fresh.Next = RuntimeRequest.SelectInstallation;
        fresh.StartAccepted = false;
        Assert(SetupFlow.Prepare(fresh, _ => true, NoImport) == null && fresh.Consents == 1 &&
               fresh.Folders == 1 && fresh.Imports == 1 && fresh.InstalledChecks == 1,
               "check does not cache consent or request another import on the following open");
    }

    // No actual qcow2 image or mock release digest is needed for the negative
    // paths. A length-only disk must not be read as part of the early check.
    sealed class UnreadDisk(long size) : MemoryStream
    {
        public override long Length => size;
        public override int Read(byte[] buffer, int offset, int count) => throw new InvalidOperationException("disk read");
        public override int Read(Span<byte> buffer) => throw new InvalidOperationException("disk read");
    }

    static void InstalledInputsChecks()
    {
        var pin = GuestRelease.Default;
        var files = (Record: "release.json", Image: "Browser.qcow2", Template: "EmptyProfiles.qcow2");
        void Reject(string suspect, Func<Stream> invalid, string reason, bool verifyDisks)
        {
            var streams = new List<Stream>();
            Stream Open(string file)
            {
                Stream stream = file == suspect ? invalid() :
                    file == files.Image ? new UnreadDisk(pin.ImageBytes) :
                    file == files.Template ? new UnreadDisk(pin.TemplateBytes) :
                    throw new InvalidOperationException("unrequested file");
                streams.Add(stream);
                return stream;
            }
            try { InstalledInputs.Check(pin, files, Open, verifyDisks); }
            catch (InvalidDataException error)
            {
                Assert(error.Message.Contains(suspect) && error.Message.Contains(reason) &&
                       error.Message.Contains(pin.FolderName) && !error.Message.Contains("hidden path"),
                       "exact installed file and failure class, no host exception content");
                Assert(streams.All(stream => !stream.CanRead), "close every inspected stream on refusal");
                return;
            }
            throw new InvalidOperationException("accepted unusable " + suspect);
        }
        foreach (bool full in new[] { false, true })
        {
            foreach (var name in new[] { files.Image, files.Template, files.Record })
            {
                Reject(name, () => throw new FileNotFoundException("hidden path"), "缺失", full);
                Reject(name, () => throw new UnauthorizedAccessException("hidden path"), "权限", full);
                Reject(name, () => throw new IOException("hidden path"), "无法打开", full);
                Reject(name, () => new MemoryStream(), "大小", full);
            }
            Reject(files.Record, () => new MemoryStream(new byte[checked((int)pin.RecordBytes)]), "摘要", full);
        }
        var ui = new SetupDialogs { OnInspect = _ => throw new InvalidDataException("partial import") };
        void NeverImport(string _, GuestRelease __) => throw new InvalidOperationException("unexpected import");
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(ui, _ => true, NeverImport), "preflight blocks unusable guest");
        Assert(ui.InputChecks == 1 && ui.Folders == 0 && ui.Archives == 0 && ui.Consents == 0,
               "partial installation cannot prompt for a runtime or consent");
        ui.OnInspect = null;
        Assert(SetupFlow.Prepare(ui, _ => true, NeverImport)?.GuestVersion == pin.Release &&
               ui.InputChecks == 2 && ui.Archives == 0 && ui.Folders == 1 && ui.Consents == 1,
               "explicit open after restoration checks inputs again without asking for original media");
    }

    static void SelectionRecoveryChecks()
    {
        var current = GuestRelease.Default;
        var rows = GuestRelease.All.Select(pin => new SetupChoice(pin.Release, false)).ToArray();
        static string UnexpectedBrowse() => throw new InvalidOperationException("unexpected browse");
        static ArchiveRecovery UnexpectedRecovery(string _) => throw new InvalidOperationException("unexpected recovery");
        // Only the explicit back button can carry a page, never a path or a release.
        foreach (var other in GuestRelease.All)
        {
            var selected = current == other ? GuestRelease.All[0] : current;
            foreach (var label in new[] { other.Name, other.Installer?.Name }.OfType<string>())
            {
                string notice = "";
                var back = ArchivePicker.Select(selected, label.ToUpperInvariant(), UnexpectedBrowse,
                    path => (path, selected.Bytes), reason => { notice = reason; return ArchiveRecovery.Versions; });
                Assert(back is ArchiveChoice.Back { CatalogPage: int page } &&
                    notice.Contains(selected.Release) && notice.Contains(other.Release) && notice.Contains("尚未核验") &&
                    notice.Contains($"第 {page + 1} 页") &&
                    ReleaseRow.ForPage(rows, true, page).Any(row => row.Choice.Release == other.Release),
                    "a mismatched approved label only helps locate the right page, even for equal lengths");
            }
        }
        var first = GuestRelease.All[0];
        var mismatch = ArchivePicker.Select(current, first.Name, UnexpectedBrowse,
            path => (path, first.Bytes), _ => ArchiveRecovery.Versions);
        var change = new SetupDialogs { Back = (ArchiveChoice.Back)mismatch!, OnBack = ui => ui.Release = null };
        Assert(SetupFlow.Prepare(change, _ => false, (_, _) => throw new Exception("unexpected import")) == null &&
            change.Pages.SequenceEqual(new int?[] { null, ReleaseRow.Pages(rows) - 1 }) &&
            change.Archives == 1 && change.ImportPrompts == 0 && change.Folders == 0 && change.Consents == 0,
            "back shows the matching page and cancelling there drops the file and intent");
        Assert(ArchivePicker.Select(current, "unknown.tar", UnexpectedBrowse, path => (path, 1),
            _ => ArchiveRecovery.Versions) is ArchiveChoice.Back { CatalogPage: null },
            "an arbitrary label or size cannot suggest a version");
        Refuse<UnauthorizedAccessException>(() => ArchivePicker.Select(current, first.Name, UnexpectedBrowse,
            _ => throw new UnauthorizedAccessException(), UnexpectedRecovery), "access denied ends archive selection");
        Refuse<IOException>(() => ArchivePicker.Select(current, first.Name, UnexpectedBrowse,
            _ => throw new IOException(), UnexpectedRecovery), "generic IO cannot be mistaken for a busy file");
        Refuse<IOException>(() => RuntimePicker.Select(() => "checked", _ => throw new IOException(),
            _ => null, (_, _, _) => throw new Exception(), (_, _) => throw new Exception("unexpected retry")),
            "unknown tool error stays terminal");

        foreach (var code in new[] { unchecked((int)0x80070020), unchecked((int)0x80070021) })
        {
            IOException Busy() => new("unreported-file", code);
            int picked = 0, opened = 0, prompts = 0;
            var replacement = ArchivePicker.Select(current, current.Name, () => { picked++; return current.Installer!.Name; },
                path => { opened++; return path == current.Name ? throw Busy() : (path, current.Installer!.Bytes); },
                reason => {
                    Assert(++prompts == 1 && picked == 0 && reason.Contains("占用") && !reason.Contains("unreported-file"),
                           "a busy file is described without raw errors before the user elects to browse");
                    return ArchiveRecovery.ChooseFile;
                });
            Assert(replacement == new ArchiveChoice.UseFile(current.Installer!.Name) &&
                   opened == 2 && picked == 1 && prompts == 1, "only the hand-picked replacement was returned");
            Assert(ArchivePicker.Select(current, first.Name, UnexpectedBrowse, _ => throw Busy(),
                _ => ArchiveRecovery.Cancel) == null, "busy selection can be cancelled without another read");
            int checkedBins = 0, pairs = 0, reviews = 0;
            var runtime = RuntimePicker.Select(() => "tools", bin => { checkedBins++; return bin; },
                _ => (++pairs == 1 ? "old" : "fresh", "vars"),
                (bin, codePath, vars) => ++reviews == 1 ? throw Busy() : new(bin, codePath, vars, SetupDialogs.Files),
                (error, bin) => {
                    Assert(bin == "tools" && SelectionIssue.Busy(error) && reviews == 1, "known lock in review");
                    return RuntimeRecovery.ChooseFirmware;
                });
            Assert(checkedBins == 2 && pairs == 2 && reviews == 2 && runtime?.Code == "fresh",
                   "explicit firmware recovery does all checks again");
            var verify = new SetupDialogs { Requested = ReleaseAction.VerifyOnly, OnVerify = (_, _) => throw Busy() };
            Refuse<IOException>(() => SetupFlow.Prepare(verify, _ => false, (_, _) => throw new Exception()),
                "a lock after file selection ends the read-only verification");
            Assert(verify.Selections == 1 && verify.VerificationRequests == 1 && verify.Imports == 0 &&
                   verify.Folders == 0, "no second request or fallback after a verification failure");
            var import = new SetupDialogs();
            Refuse<IOException>(() => SetupFlow.Prepare(import, _ => false, (_, _) => throw Busy()),
                "never retry a write after import consent");
            Assert(import.Imports == 1 && import.Selections == 1 && import.Folders == 0 && import.Consents == 0,
                   "busy import did not return to the picker or launch");
        }
    }

    static void DefaultInstallationChecks()
    {
        string prefix = Path.GetFullPath("本机, Program Files"), root = Path.Combine(prefix, "qemu");
        string nested = Path.Combine(root, "bin");
        const string system = "qemu-system-aarch64.exe", image = "qemu-img.exe";
        var files = new HashSet<string>();
        var reads = new List<string>();
        bool Exists(string path)
        {
            Assert((Path.GetDirectoryName(path) == root || Path.GetDirectoryName(path) == nested) &&
                   (Path.GetFileName(path) == system || Path.GetFileName(path) == image), "default lookup is limited to the known pair");
            reads.Add(path);
            return files.Contains(path);
        }
        (string? Bin, string Notice) Offer() => RuntimeInputs.DefaultInstallation(() => prefix, Exists);
        foreach (string invalid in new[] { "", "relative", prefix + ";other", Path.GetPathRoot(prefix)!, @"\\remote\share" })
            Assert(RuntimeInputs.DefaultInstallation(() => invalid, Exists).Bin == null && reads.Count == 0,
                   "a missing or unsuitable known folder cannot fall back to the working directory");
        foreach (Exception error in new Exception[] { new InvalidDataException("private detail"),
                   new UnauthorizedAccessException("private detail"), new IOException("private detail") })
        {
            int calls = 0;
            var blocked = RuntimeInputs.DefaultInstallation(() => prefix, _ => { calls++; throw error; });
            Assert(blocked.Bin == null && calls == 1 && !blocked.Notice.Contains("private detail"),
                   "do not search through a blocked location or grant a choice");
        }
        var empty = Offer();
        Assert(empty.Bin == null && empty.Notice.Contains(system), "missing QEMU has actionable guidance");
        files.Add(Path.Combine(root, system));
        files.Add(Path.Combine(nested, image));
        var partial = Offer();
        Assert(partial.Bin == null && partial.Notice.Contains(image), "never combine separate folders");
        files.Add(Path.Combine(nested, system));
        Assert(Offer().Bin == nested, "a complete bin pair can be offered");
        files.Add(Path.Combine(root, image));
        reads.Clear();
        var offered = Offer();
        Assert(offered.Bin == root && offered.Notice.Contains(root) && offered.Notice.Contains("尚未核验") &&
            reads.SequenceEqual(new[] { Path.Combine(root, system), Path.Combine(root, image) }),
            "display the precise default, stop looking and do not claim approval");

        static string? NoBrowse() => throw new InvalidOperationException("manual browse without request");
        static RuntimeRecovery NoRecovery(Exception _, string? __) => throw new InvalidOperationException("unexpected retry");
        var steps = new List<string>();
        var runtime = RuntimePicker.Select(NoBrowse,
            selected => { steps.Add("tools"); return RuntimeInputs.ToolDirectory(selected, Exists); },
            bin => { steps.Add("pair"); return ("code", "vars"); },
            (bin, code, vars) => { steps.Add("review"); return new(bin, code, vars, SetupDialogs.Files); },
            NoRecovery, offered.Bin);
        Assert(runtime?.Bin == root && steps.SequenceEqual(new[] { "tools", "pair", "review" }),
            "default choice only replaces browsing, never PE, firmware or digest checks");

        files.Remove(Path.Combine(root, system));
        int changed = 0;
        Assert(RuntimePicker.Select(NoBrowse, selected => RuntimeInputs.ToolDirectory(selected, Exists),
            _ => throw new Exception("unexpected firmware"), (_, _, _) => throw new Exception("unexpected review"),
            (error, bin) => { Assert(error is InvalidDataException && bin == null, "a stale offer cannot select bin");
                changed++; return RuntimeRecovery.Cancel; }, offered.Bin) == null && changed == 1,
            "a suggested root changing to another folder requires an explicit new selection");
        Refuse<UnauthorizedAccessException>(() => RuntimePicker.Select(NoBrowse, _ => throw new UnauthorizedAccessException(),
            _ => null, (_, _, _) => throw new Exception(), NoRecovery, offered.Bin),
            "access denial after a choice must stop the request");

        static void NoImport(string _, GuestRelease __) => throw new InvalidOperationException("unexpected import");
        var ui = new SetupDialogs { SelectedBin = nested, StartAccepted = false };
        Assert(SetupFlow.Prepare(ui, _ => true, NoImport) == null && ui.Folders == 0 &&
               ui.InputChecks == 1 && ui.Consents == 1 && ui.ConsentedRuntime?.Bin == nested,
               "even the default path needs a fresh guest check and explicit TCG consent");
        ui.StartAccepted = true;
        var result = SetupFlow.Prepare(ui, _ => true, NoImport);
        Assert(result?.QemuRoot == nested && result.ConfirmedRuntime == ui.Review && result.Mode == Operation.Open &&
               ui.Consents == 2 && ui.InputChecks == 2, "the explicit path reaches the verified Open operation");
        ui.SelectedBin = null;
        Assert(SetupFlow.Prepare(ui, _ => true, NoImport)?.QemuRoot == ui.Qemu && ui.Folders == 1,
               "no previous suggestion carries into a manual request");
    }

    static void RuntimePickerChecks()
    {
        string bin = Path.GetFullPath("程序, QEMU/bin");
        foreach (string missing in new[] { "qemu-system-aarch64.exe", "qemu-img.exe" })
        {
            try
            {
                RuntimeInputs.ToolDirectory(bin, path => Path.GetFileName(path) != missing);
                throw new InvalidOperationException("accepted missing tool");
            }
            catch (InvalidDataException error) { Assert(error.Message.Contains(missing), "identify missing tool"); }
        }
        Assert(RuntimeInputs.VariablesMask(Path.Combine(bin, "EDK2-aarch64-code.fd")) ==
               "edk2-arm-vars.fd;edk2-aarch64-vars.fd" &&
               RuntimeInputs.VariablesMask("AAVMF_CODE.fd") == "AAVMF_VARS.fd", "match the manual VARS filter");
        Refuse<InvalidDataException>(() => RuntimeInputs.VariablesMask("unknown.fd"), "unsupported CODE file");
        var pairs = RuntimeInputs.FirmwarePairs(bin, _ => true);
        var first = FirmwareRow.Page(pairs, 0);
        var second = FirmwareRow.Page(pairs, 1);
        Assert(first.Length == 4 && second.Length == 4 && first.Concat(second)
               .Select(row => row.Label(bin)).Distinct().Count() == pairs.Count,
               "every EDK2 directory and VARS alternative gets an unambiguous row");
        Assert(FirmwareRow.Selected(first, 0) == null && FirmwareRow.Selected(second, first[0].Id) == null &&
               FirmwareRow.Selected(first, second[0].Id) == null, "no default or stale page selection");
        foreach (var row in first.Concat(second))
        {
            var page = first.Contains(row) ? first : second;
            var chosen = FirmwareRow.Selected(page, row.Id);
            Assert(chosen == row && pairs.Contains((row.Code, row.Variables)) &&
                   RuntimeInputs.Firmware(bin, row.Code, row.Variables, 64L << 20, 64L << 20).StartsWith("edk2-"),
                   "a selected pair is passed intact and remains subject to existing firmware rules");
        }
        Refuse<ArgumentOutOfRangeException>(() => FirmwareRow.Page(pairs, 2), "no third page");
        Refuse<ArgumentOutOfRangeException>(() => FirmwareRow.Page([], 0), "no empty selection");
        Refuse<InvalidDataException>(() => RuntimeInputs.FindPair(bin, _ => true), "ambiguous CLI still fails");

        int folders = 0, checks = 0, choices = 0, reviews = 0, recoveries = 0;
        string Pick() { folders++; return Path.GetDirectoryName(bin)!; }
        string Check(string directory)
        {
            Assert(directory == (checks++ == 0 ? Path.GetDirectoryName(bin) : bin),
                   "the retry must recheck precisely the previously resolved bin");
            return bin;
        }
        HostRuntime Review(string root, string code, string vars)
        {
            if (++reviews == 1) throw new FileNotFoundException();
            return new(root, code, vars, SetupDialogs.Files);
        }
        var accepted = RuntimePicker.Select(Pick, Check, root => pairs[choices++], Review, (error, root) =>
        {
            Assert(error is FileNotFoundException && root == bin && ++recoveries == 1, "only explicit firmware recovery");
            return RuntimeRecovery.ChooseFirmware;
        });
        Assert(accepted == new HostRuntime(bin, pairs[1].Code, pairs[1].Variables, SetupDialogs.Files) &&
               folders == 1 && checks == 2 && choices == 2 && reviews == 2 && recoveries == 1,
               "a lost file needs a fresh explicit pair and review, without repicking the folder");
        static RuntimeRecovery Unexpected(Exception _, string? __) => throw new InvalidOperationException("unexpected recovery");
        Assert(RuntimePicker.Select(() => null, Check, _ => pairs[0], Review, Unexpected) == null &&
               RuntimePicker.Select(() => bin, value => value, _ => null, Review, Unexpected) == null && reviews == 2,
               "cancelling either picker ends the request");
        Refuse<UnauthorizedAccessException>(() => RuntimePicker.Select(Pick, _ => throw new UnauthorizedAccessException(),
               _ => pairs[0], Review, Unexpected), "no automatic retry after access denial");
        Refuse<InvalidDataException>(() => RuntimePicker.Select(Pick, _ => throw new InvalidDataException(), _ => pairs[0],
               Review, (_, _) => RuntimeRecovery.ChooseFirmware), "cannot skip unresolved installation");
        checks = choices = recoveries = 0;
        Assert(RuntimePicker.Select(() => bin, path => checks++ == 0 ? path : Path.Combine(path, "bin"),
            _ => { choices++; throw new InvalidDataException(); }, Review, (_, root) =>
            {
                Assert(root == (recoveries == 0 ? bin : null), "a changed installation loses the old selection");
                return recoveries++ == 0 ? RuntimeRecovery.ChooseFirmware : RuntimeRecovery.Cancel;
            }) == null && checks == 2 && choices == 1 && recoveries == 2 && reviews == 2,
            "no switch to a nested replacement and no review after cancellation");
        folders = 0;
        var replaced = RuntimePicker.Select(() => ++folders == 1 ? "incomplete" : bin,
            root => root == bin ? root : throw new DirectoryNotFoundException(),
            _ => pairs[0], Review, (_, root) => root == null ? RuntimeRecovery.ChooseFolder : RuntimeRecovery.Cancel);
        Assert(replaced?.Bin == bin && folders == 2 && reviews == 3, "explicitly select a different tool directory");
    }

    static void UnavailableDirectoryChecks(GuestRelease old)
    {
        var current = GuestRelease.Default;
        static void NoImport(string _, GuestRelease __) => throw new InvalidOperationException("unexpected import");
        static bool Untouched(SetupDialogs ui) => ui.Archives == 0 && ui.ImportPrompts == 0 &&
            ui.Imports == 0 && ui.ShownSource == null && ui.Folders == 0 && ui.Consents == 0;
        foreach (Exception problem in new Exception[] {
            new UnauthorizedAccessException("locked directory"), new InvalidDataException("redirected directory"),
            new IOException("offline directory") })
        {
            bool BlockedOld(GuestRelease pin) => pin == old ? throw problem : false;
            var verify = new SetupDialogs { Requested = ReleaseAction.VerifyOnly, Archive = current.Installer!.Name };
            Assert(SetupFlow.Prepare(verify, BlockedOld, NoImport) == null && verify.VerificationRequests == 1 &&
                verify.Selections == 1 && verify.Archives == 1 && verify.Imports == 0 && verify.ShownSource == null &&
                verify.Folders == 0 && verify.Consents == 0, "unrelated directory must not block an explicit original check");
            var unavailable = verify.Choices!.Single(c => c.Release == old.Release);
            Assert(!unavailable.Installed && unavailable.Unavailable &&
                unavailable.Label == old.Release + "  ·  目录不可用，仅可核验原包" &&
                verify.Choices!.Single(c => c.Release == current.Release).Label == current.Release + "  ·  需要导入",
                "a denied, offline or redirected folder cannot appear empty or installed");

            var blocked = new SetupDialogs { Release = old.Release };
            int reads = 0;
            bool Changed(GuestRelease pin) => pin == old && ++reads == 1 ? throw problem : false;
            string? notice = null;
            try { SetupFlow.Prepare(blocked, Changed, NoImport); }
            catch (InvalidDataException error) { notice = error.Message; }
            string reason = problem switch
            {
                UnauthorizedAccessException => "当前账户没有读取权限",
                InvalidDataException => "路径未通过本机目录检查",
                _ => "目录暂时无法读取"
            };
            Assert(notice != null && notice.Contains(old.FolderName) && notice.Contains(reason) &&
                !notice.Contains(problem.Message), "blocked selection reports the release and safe reason only");
            Assert(reads == 1 && Untouched(blocked), "no second lookup or access after a blocked choice");
            var same = new SetupDialogs { Release = old.Release, Requested = ReleaseAction.VerifyOnly, Archive = old.Name };
            Assert(SetupFlow.Prepare(same, BlockedOld, NoImport) == null && same.VerificationRequests == 1 &&
                same.ImportPrompts == 0 && same.ShownSource == null, "only the explicitly selected original is verified");
            var cancelled = new SetupDialogs { Release = null };
            Assert(SetupFlow.Prepare(cancelled, BlockedOld, NoImport) == null && Untouched(cancelled),
                "exiting a partial directory list does not open a package or launch");
            var late = new SetupDialogs();
            int selectedChecks = 0;
            bool LateDenial(GuestRelease pin) => pin == current && ++selectedChecks == 2 ? throw problem : false;
            Exception? rejection = null;
            try { SetupFlow.Prepare(late, LateDenial, NoImport); }
            catch (Exception error) { rejection = error; }
            Assert(ReferenceEquals(rejection, problem) && selectedChecks == 2 && Untouched(late),
                "a fresh directory error after selection remains a real failure");
        }

        bool installed = false;
        bool Available(GuestRelease pin) => pin == old ? throw new UnauthorizedAccessException() :
            pin == current && installed;
        var fresh = new SetupDialogs { Archive = current.Installer!.Name, Next = RuntimeRequest.Exit };
        Assert(SetupFlow.Prepare(fresh, Available, (file, pin) => {
            Assert(file == current.Installer!.Name && pin == current && !installed, "only the selected Debian original");
            installed = true;
        }) == null && installed && fresh.Imports == 1 && fresh.ImportPrompts == 1 && fresh.Consents == 0 &&
            fresh.Folders == 0, "an unrelated folder does not block explicit import followed by exit");
        var reopened = new SetupDialogs();
        Assert(SetupFlow.Prepare(reopened, Available, NoImport)?.GuestVersion == current.Release &&
            reopened.Choices!.Single(c => c.Release == current.Release).Label == current.Release + "  ·  发现目录，待核验" &&
            reopened.Archives == 0 && reopened.Folders == 1 && reopened.InputChecks == 1 && reopened.Consents == 1,
            "a healthy local selection still requires its own inputs and launch consent");
        var existing = new SetupDialogs { Release = old.Release, Next = RuntimeRequest.CheckInstalled };
        Assert(SetupFlow.Prepare(existing, pin => pin == current ? throw new IOException() : pin == old, NoImport) == null &&
            existing.InstalledChecks == 1 && existing.Consents == 0 &&
            ReleaseRow.ForPage(existing.Choices!, false).Any(r => r.Choice.Release == current.Release && r.Choice.Unavailable),
            "an older installed system is still selectable and the denied current version remains visible");
        var fatal = new SetupDialogs();
        Refuse<InvalidOperationException>(() => SetupFlow.Prepare(fatal, _ => throw new InvalidOperationException(), NoImport),
            "unexpected discovery failures are not directory hints");
        Assert(fatal.Selections == 0 && Untouched(fatal), "unexpected errors stop before any choice");
    }

    static void SetupFlowChecks()
    {
        int before = assertions;
        UnavailableDirectoryChecks(GuestRelease.Named("81.33.1.1"));
        UnavailableDirectoryChecks(GuestRelease.Named("81.37.1.1"));
        UnavailableDirectoryChecks(GuestRelease.Named("81.38.1.1"));
        UnavailableDirectoryChecks(GuestRelease.Named("81.39.1.1"));
        ArchiveBackChecks();
        OriginalImportChecks();
        VerifyOnlyChecks();
        InstalledCheckFlow();
        ChangedDirectoryChecks();
        ConcurrentImportChecks();
        ImportCapacityChecks();
        InstalledInputsChecks();
        SelectionRecoveryChecks();
        DefaultInstallationChecks();
        RuntimePickerChecks();
        Assert(Marshal.SizeOf<NativeTaskConfig>() == 160 && Marshal.SizeOf<NativeTaskButton>() == 12 &&
               Marshal.OffsetOf<NativeTaskConfig>(nameof(NativeTaskConfig.Callback)).ToInt32() == 140 &&
               Marshal.OffsetOf<NativeTaskButton>(nameof(NativeTaskButton.Text)).ToInt32() == 4,
               "official 64-bit TaskDialog packed ABI, no native call");
        var latest = GuestRelease.Exact("81.40.1.1")!;
        var clean = GuestRelease.All.Select(pin => new SetupChoice(pin.Release, false)).ToArray();
        var quick = ReleaseRow.ForPage(clean, false);
        Assert(quick.Length == 1 && quick[0].Choice.Release == latest.Release &&
               quick[0].Id == 999 + clean.Length, "first launch shows latest, keeping the reviewed ID");
        Assert(ReleaseRow.Selected(quick, 0) == null && ReleaseRow.Selected(quick, 1000) == null,
               "neither a missing nor a hidden selection advances");
        foreach (var (previous, id) in new[] { ("81.29.1.1", 1009), ("81.30.1.1", 1010), ("81.31.1.1", 1011), ("81.32.1.1", 1012), ("81.33.1.1", 1013), ("81.34.1.1", 1014), ("81.35.1.1", 1015), ("81.36.1.1", 1016), ("81.37.1.1", 1017), ("81.38.1.1", 1018), ("81.39.1.1", 1019) })
        {
            var installedBefore = clean.Select(c => c with { Installed = c.Release == previous }).ToArray();
            var upgrade = ReleaseRow.ForPage(installedBefore, false);
            Assert(upgrade.Length == 2 && ReleaseRow.Selected(upgrade, id) == previous &&
                   upgrade[0].Id == id && ReleaseRow.Selected(upgrade, 1020) == latest.Release,
                   "existing guest stays first and the new medium requires explicit selection: " + previous);
            Assert(ReleaseRow.Selected(quick, id) == null, "a stale row cannot select the new import");
        }
        var some = clean.Select((c, i) => c with { Installed = i < 2 }).ToArray();
        var common = ReleaseRow.ForPage(some, false);
        Assert(common.Select(row => row.Id).SequenceEqual(new[] { 1001, 1000, quick[0].Id }) &&
               ReleaseRow.Selected(common, 1000) == some[0].Release, "prefer installed media without changing IDs");
        var older = clean.Select(c => c with { Installed = c.Release != latest.Release }).ToArray();
        Assert(ReleaseRow.ForPage(older, false).Last().Choice.Release == latest.Release,
               "new package remains visible with several older installations");
        int pages = ReleaseRow.Pages(some);
        var lastPage = ReleaseRow.ForPage(some, true, pages - 1);
        Assert(pages == 4 && lastPage.Length == 3 && ReleaseRow.Selected(lastPage, 1002) == "81.20.1.1" &&
               ReleaseRow.Selected(lastPage, 1001) == "81.19.1.3" &&
               ReleaseRow.Selected(lastPage, 1000) == "81.19.1.1" &&
               ReleaseRow.Selected(lastPage, 1017) == null && ReleaseRow.Selected(lastPage, 1018) == null &&
               ReleaseRow.Selected(lastPage, 1019) == null &&
               ReleaseRow.Selected(lastPage, 1020) == null,
               "page four retains the three oldest releases without accepting stale radio IDs");
        var full = Enumerable.Range(0, pages).SelectMany(i =>
        {
            var page = ReleaseRow.ForPage(some, true, i);
            Assert(page.Length is > 0 and <= 6 && ReleaseRow.Selected(page, 0) == null, "bounded catalog page");
            foreach (var id in Enumerable.Range(1000, some.Length).Except(page.Select(row => row.Id)))
                Assert(ReleaseRow.Selected(page, id) == null, "another page cannot advance a request");
            return page;
        }).ToArray();
        Assert(full.Select(row => row.Id).SequenceEqual(Enumerable.Range(1000, some.Length).Reverse()),
               "newest to oldest, one row per reviewed version");
        Refuse<ArgumentOutOfRangeException>(() => ReleaseRow.ForPage(some, true, -1), "negative page");
        Refuse<ArgumentOutOfRangeException>(() => ReleaseRow.ForPage(some, true, pages), "past last page");
        Refuse<ArgumentOutOfRangeException>(() => ReleaseRow.ForPage(some, false, 1), "stale common page");
        Assert(full.Length == some.Length && full.All(row => ReleaseRow.Selected(full, row.Id) ==
               some[row.Id - 1000].Release), "all reviewed guest versions remain individually selectable");
        var many = clean.Select(c => c with { Installed = true }).ToArray();
        Assert(ReleaseRow.ForPage(many, false).Length == 3, "compact first page");
        var installed = new HashSet<string>();
        var ui = new SetupDialogs();
        int imports = 0;
        bool Present(GuestRelease pin) => installed.Contains(pin.Release);
        void Install(string archive, GuestRelease expected)
        {
            Assert(archive == ui.Archive && expected == latest, "exact archive path and embedded selected pin reach original import adapter");
            installed.Add(expected.Release);
            imports++;
        }
        var phases = new List<string>();
        var first = SetupFlow.Prepare(ui, Present, Install, phases.Add)!;
        Assert(phases.SequenceEqual(new[] { "graphical version selection", "original archive selection",
            "original archive import consent", "offline archive verification and import",
            "local QEMU preparation", "installed media availability", "local QEMU and firmware selection",
            "explicit TCG consent" }),
            "GUI reports the actual failing stage without recording paths");
        Assert(ui.Fresh == true && ui.ShownSource == QemuSupply.Reviewed(RuntimeInformation.OSArchitecture) &&
               ui.InstallerChecks == 0, "fresh import offers the reviewed local host supply without automatic access");
        Assert(first.Mode == Operation.Open && first.GuestVersion == latest.Release && first.Run &&
               first.QemuRoot == ui.Qemu && first.Record == null && first.Bundle == null &&
               ui.Imports == 1 && ui.Consents == 1 && imports == 1,
               "first GUI intent imports once then uses normal explicit Open/TCG options without shell path changes");
        Assert(first.Code == ui.Code && first.Variables == ui.Variables &&
               ui.ConsentedRuntime == new HostRuntime(first.QemuRoot!, first.Code!, first.Variables!, ui.Review) &&
               ReferenceEquals(first.ConfirmedRuntime, ui.Review) &&
               ReferenceEquals((first with { Record = "release.json" }).ConfirmedRuntime, ui.Review),
               "exact runtime including explicitly selected approved AAVMF paths is displayed and passed to Open");
        CheckRuntimeDecision(first.ConfirmedRuntime!);
        GraphicalExitChecks(first);
        ReopenChecks(first);
        ReopenChecks(first with { GuestVersion = "81.19.1.3" });
        Assert(ui.Choices!.Select(choice => choice.Release).SequenceEqual(GuestRelease.All.Select(pin => pin.Release)) &&
               !ui.Choices!.Any(choice => choice.Installed), "only compiled approved exact releases enter chooser");
        var again = SetupFlow.Prepare(ui, Present, Install)!;
        Assert(ui.Fresh == false, "a discovered installation is not reported as a new import");
        Assert(again.GuestVersion == latest.Release && ui.Archives == 1 && ui.Imports == 1 &&
               ui.Consents == 2 && ui.Choices!.Single(choice => choice.Release == latest.Release).Installed,
               "existing media reused without reimport, fresh launch still requires consent");

        var review = new SetupDialogs { Next = RuntimeRequest.CheckInstaller };
        bool availableForReview = false;
        bool Local(GuestRelease release) => availableForReview && release == latest;
        void Publish(string _, GuestRelease release)
        {
            Assert(!availableForReview && release == latest, "review must never reimport existing media");
            availableForReview = true;
        }
        Assert(SetupFlow.Prepare(review, Local, Publish) == null && review.Fresh == true &&
               review.InstallerChecks == 1 && review.InputChecks == 0 && review.Folders == 0 && review.Consents == 0 && availableForReview,
               "cancelling the local installer picker leaves only the original authorized import");
        review.BadInstaller = true;
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(review, Local, Publish),
            "a wrong local installer cannot continue to QEMU");
        Assert(review.Fresh == false && review.InstallerChecks == 2 && review.Imports == 1 &&
               review.Folders == 0 && review.Consents == 0, "failed digest grants no launch path or automatic retry");
        review.Next = RuntimeRequest.Exit;
        Assert(SetupFlow.Prepare(review, Local, Publish) == null && review.InstallerChecks == 2 &&
               review.InputChecks == 0 && review.Folders == 0 && review.Consents == 0, "preparation exit never opens a file or directory");
        review.Next = (RuntimeRequest)999;
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(review, Local, Publish),
            "an unsupported preparation action is not directory selection");
        review.Next = RuntimeRequest.SelectInstallation;
        Assert(SetupFlow.Prepare(review, Local, Publish)?.GuestVersion == latest.Release &&
               review.Imports == 1 && review.Folders == 1 && review.Consents == 1 && review.InstallerChecks == 2,
               "returning to imported media requires a new explicit directory and TCG consent");

        // A cancelled upgrade must not restart either the existing or the newly imported system.
        var olderMedia = GuestRelease.Named("81.30.1.1");
        var alsoInstalled = GuestRelease.Named("81.31.1.1");
        var prior = GuestRelease.Named("81.32.1.1");
        var paired = GuestRelease.Named("81.33.1.1");
        var previousMedia = GuestRelease.Named("81.34.1.1");
        var reviewed35 = GuestRelease.Named("81.35.1.1");
        var reviewed36 = GuestRelease.Named("81.36.1.1");
        var reviewed37 = GuestRelease.Named("81.37.1.1");
        var reviewed38 = GuestRelease.Named("81.38.1.1");
        var reviewed39 = GuestRelease.Named("81.39.1.1");
        var media = new HashSet<string> { olderMedia.Release, alsoInstalled.Release, prior.Release, paired.Release, previousMedia.Release, reviewed35.Release, reviewed36.Release, reviewed37.Release, reviewed38.Release, reviewed39.Release };
        bool Available(GuestRelease pin) => media.Contains(pin.Release);
        void ImportUpgrade(string archive, GuestRelease pin)
        {
            Assert(pin == latest && media.Add(pin.Release), "upgrade imports only the explicitly selected 81.40 media once");
        }
        var upgradeUi = new SetupDialogs { ImportAccepted = false };
        Assert(SetupFlow.Prepare(upgradeUi, Available, ImportUpgrade) == null &&
               media.SetEquals([olderMedia.Release, alsoInstalled.Release, prior.Release, paired.Release, previousMedia.Release, reviewed35.Release, reviewed36.Release, reviewed37.Release, reviewed38.Release, reviewed39.Release]) && upgradeUi.Folders == 0 && upgradeUi.Consents == 0,
               "cancelling import retains 81.30, 81.31, 81.32, 81.33, 81.34, 81.35, 81.36, 81.37, 81.38 and 81.39 without switching or prompting for an older system");
        upgradeUi.ImportAccepted = true;
        upgradeUi.StartAccepted = false;
        Assert(SetupFlow.Prepare(upgradeUi, Available, ImportUpgrade) == null &&
               media.SetEquals([olderMedia.Release, alsoInstalled.Release, prior.Release, paired.Release, previousMedia.Release, reviewed35.Release, reviewed36.Release, reviewed37.Release, reviewed38.Release, reviewed39.Release, latest.Release]) && upgradeUi.Imports == 1 && upgradeUi.Consents == 1,
               "cancelling emulation keeps all verified installations and launches none");
        upgradeUi.StartAccepted = true;
        foreach (var explicitMedia in new[] { latest, reviewed39, reviewed38, reviewed37, reviewed36, reviewed35, previousMedia, paired, prior, alsoInstalled, olderMedia })
        {
            upgradeUi.Release = explicitMedia.Release;
            var reopened = SetupFlow.Prepare(upgradeUi, Available, ImportUpgrade);
            Assert(reopened?.GuestVersion == explicitMedia.Release && upgradeUi.Imports == 1 && upgradeUi.Archives == 2,
                   "each coinstalled version can be selected explicitly without reading another tar");
        }
        Assert(upgradeUi.Consents == 12, "each reopen needs its own TCG consent after cancellation");

        foreach (string stage in new[] { "version", "archive", "import", "folder", "tcg" })
        {
            var stop = new SetupDialogs();
            if (stage == "version") stop.Release = null;
            if (stage == "archive") stop.Archive = null;
            if (stage == "import") stop.ImportAccepted = false;
            if (stage == "folder") stop.Qemu = null;
            if (stage == "tcg") stop.StartAccepted = false;
            int writes = 0;
            var state = new HashSet<string>();
            var result = SetupFlow.Prepare(stop, pin => state.Contains(pin.Release), (path, pin) => { writes++; state.Add(pin.Release); });
            Assert(result == null && stop.Selections == 1, "explicit cancel at " + stage + " never reopens the chooser or launches");
            Assert(stop.Consents == (stage == "tcg" ? 1 : 0), "no launch prompt for an incomplete selection: " + stage);
            Assert(writes == (stage is "folder" or "tcg" ? 1 : 0), "cancel preserves already authorized import only at " + stage);
        }
        foreach (string unknown in new[] {
            "81.40", "81.40.1.2", "../81.40.1.1",
            "81.39", "81.39.1.2", "../81.39.1.1",
            "81.38", "81.38.1.2", "../81.38.1.1",
            "81.37", "81.37.1.2", "../81.37.1.1",
            "81.36", "81.36.1.2", "../81.36.1.1",
            "81.35", "81.35.1.2", "../81.35.1.1",
            "81.34", "81.34.1.2", "../81.34.1.1",
            "81.33", "81.33.1.2", "../81.33.1.1",
            "81.32", "81.32.1.2", "../81.32.1.1",
            "81.31", "81.31.1.2", "../81.31.1.1",
            "", "81.19", "latest", "81.20.1.2", "81.21", "81.21.1.2", "../81.21.1.1",
            "81.23", "81.23.1.2", "../81.23.1.1", "81.24", "81.24.1.2", "../81.24.1.1", "81.26.1.1", "81.30", "81.30.1.2", "../81.30.1.1", "81.29", "81.29.1.2", "../81.29.1.1", "81.28", "81.28.1.2", "../81.28.1.1", "81.27", "81.27.1.2", "81.25", "81.25.1.2", "../81.25.1.1"
        })
        {
            var bad = new SetupDialogs { Release = unknown };
            Refuse<InvalidDataException>(() => SetupFlow.Prepare(bad, _ => false, (_, _) =>
                throw new InvalidOperationException("unexpected write")), "GUI cannot add/shorten a release authority");
            Assert(bad.Archives == 0 && bad.Folders == 0 && bad.Consents == 0, "unknown release stops before file selection or launch consent");
        }
        foreach (string release in GuestRelease.All.Where(pin => pin.Release != latest.Release).Select(pin => pin.Release))
        {
            var old = new SetupDialogs { Release = release };
            var chosen = SetupFlow.Prepare(old, _ => true, (_, _) => throw new Exception("no reimport"))!;
            Assert(chosen.GuestVersion == release && old.Archives == 0 && old.Imports == 0,
                   "explicit old installed system is preserved without automatic upgrade: " + release);
        }

        var failed = new SetupDialogs();
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(failed, _ => false, (_, _) =>
            throw new InvalidDataException("controlled import refusal")), "failed original validation propagates");
        Assert(failed.Folders == 0 && failed.Consents == 0, "failed import cannot continue to QEMU selection or consent");
        var unpublished = new SetupDialogs();
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(unpublished, _ => false, (_, _) => { }),
                                      "successful UI return without published media is not an installation");
        Assert(unpublished.Folders == 0, "unpublished media cannot start");
        int selectedReads = 0;
        bool published = false;
        var raced = new SetupDialogs();
        Refuse<InvalidDataException>(() => SetupFlow.Prepare(raced,
            pin => pin == latest && (++selectedReads == 1 || published), (_, _) => published = true),
            "do not repurpose the first request when its installed directory disappears");
        Assert(selectedReads == 2 && raced.Selections == 1 && raced.Archives == 0 && raced.ImportPrompts == 0 &&
               raced.Imports == 0 && !published && raced.ShownSource == null,
               "no import or runtime selection from a stale version list");
        // The user returns to the list and explicitly selects the now missing version.
        SetupFlow.Prepare(raced, pin => pin == latest && (++selectedReads == 1 || published), (_, _) => published = true);
        Assert(raced.Selections == 2 && raced.Archives == 1 && raced.ImportPrompts == 1 &&
               raced.Fresh == true && raced.Consents == 1, "fresh selection and both consents required");
        Assert(raced.Imports == 1 && published, "the displayed installed label cannot bypass a fresh presence check");
        Console.WriteLine($"PASS GUI preparation {assertions - before} assertions. Native dialogs=False. VM launched=False.");
    }
}
