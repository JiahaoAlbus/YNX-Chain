using System.Runtime.InteropServices;
using System.Text.Json;
using YNXBrowser.VM;

static partial class Checks
{
    // Simulate only the QEMU virt PCI allocation rule relevant here. The
    // root host bridge owns function 0 and unnamed devices take the lowest
    // available slot in declaration order. No VMs or addresses are probed.
    static void CheckPciLayout(string[] args, bool online, bool sealedDisks)
    {
        var taken = new Dictionary<int, string> { [0] = "bridge" };
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] != "-device") continue;
            var value = args[++i].Split(',');
            if (!(value[0].EndsWith("-pci") || value[0] == "qemu-xhci")) continue;
            var address = value.SingleOrDefault(s => s.StartsWith("addr=", StringComparison.Ordinal));
            int slot = address == null ? Enumerable.Range(1, 31).First(s => !taken.ContainsKey(s)) :
                Convert.ToInt32(address[5..], 16);
            if (!taken.TryAdd(slot, value[0])) throw new InvalidDataException("PCI slot conflict at " + slot);
        }
        Assert(taken.GetValueOrDefault(6) == "qemu-xhci", "unchanged USB controller address");
        Assert((taken.GetValueOrDefault(4) == "virtio-net-pci") == online, "NIC keeps 0x04 only when requested");
        Assert((taken.GetValueOrDefault(7) == "virtio-blk-pci") == sealedDisks, "system disk at 0x07");
        if (sealedDisks)
            Assert(taken[1] == "virtio-blk-pci" && taken[2] == "virtio-rng-pci" &&
                   taken[3] == "virtio-gpu-pci", "stable profile, RNG and GPU slots");
    }

    // Read the publisher's actual files through the production verifier.
    // Use the same approved release, including the nested image and template
    // hashes, in both directions. No new VM or user profile is created.
    static void VerifyMediaPair(string release, string debian, string offline)
    {
        var pin = GuestRelease.Named(release);
        var wrapper = pin.Installer ?? throw new InvalidDataException("No Debian wrapper for this guest.");
        foreach (string path in new[] { debian, offline })
        {
            using var stream = File.OpenRead(path);
            var expected = pin.MediaForPath(path);
            Assert(expected.Hash == (path == debian ? wrapper.Hash : pin.ArchiveHash), "expected wrapper");
            Assert(expected.Bytes == stream.Length, "declared wrapper length");
            Assert(OfflineMedia.Verify(stream, pin) == pin, "authenticated offline guest");
            Console.WriteLine($"PASS {release} {Path.GetExtension(path)} {expected.Hash} image={pin.Image} template={pin.Template}");
        }
    }

    static void InstallerChecks()
    {
        var pin = GuestRelease.Named("81.33.1.1");
        var other = GuestRelease.Named("81.32.1.1");
        var package = pin.Installer!;
        pin.CheckSelection("资料 A.DEB", package.Bytes);
        pin.CheckSelection("本机 B.TAR", pin.Bytes);
        Refuse<InvalidDataException>(() => pin.CheckSelection(other.Name, pin.Bytes), "named wrong release despite matching size");
        Refuse<InvalidDataException>(() => pin.CheckSelection("old.deb", pin.Bytes), "renamed tar");
        Refuse<InvalidDataException>(() => pin.CheckSelection("old.tar", package.Bytes), "renamed desktop installer");
        Refuse<InvalidDataException>(() => pin.CheckSelection("wrong.deb.exe", package.Bytes), "an executable is not guest media");
        Refuse<InvalidDataException>(() => pin.CheckSelection(package.Name, package.Bytes - 1), "incomplete installer");
        Assert(GuestRelease.All.Count(item => item.Installer != null) == 8 &&
               package.Bytes == 795146432 && package.DataTarOffset == 10432 &&
               package.Name == "ynx-browser-vm-qa_81.33.1.1-1_all.deb" &&
               package.Hash == "1bb482985d50f156aa028b2a0d67374f1a68542344967dd86d8c2b4e16405755", "original 81.33 desktop wrapper");
        var next = GuestRelease.Named("81.34.1.1");
        var current = next.Installer!;
        Assert(current.Name == "ynx-browser-vm-qa_81.34.1.1-1_all.deb" && current.Bytes == 794890432 &&
               current.DataTarOffset == 10432 && current.Hash == "46b0b2a327611262cf2437b3460abc359e71e7de7ab33604e815b5a083e1df99" &&
               GuestRelease.IdentifyArchive(current.Bytes, current.Hash, next) == next,
               "approved 81.34 desktop installer");
        next.CheckSelection(current.Name, current.Bytes);
        next.CheckSelection(next.Name, next.Bytes);
        Refuse<InvalidDataException>(() => next.CheckSelection(package.Name, current.Bytes), "stale name with matching size");
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(current.Bytes, current.Hash, pin), "new as prior");
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(package.Bytes, package.Hash, next), "prior as new");
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(current.Bytes, next.Deb, next), "inner .deb as desktop");
        var release35 = GuestRelease.Named("81.35.1.1");
        var deb35 = release35.Installer!;
        Assert(deb35.Name == "ynx-browser-vm-qa_81.35.1.1-1_all.deb" && deb35.Bytes == 795545792 &&
               deb35.DataTarOffset == 10432 && deb35.Hash == "6776bcd552feb9d6f4eb97e8389345d210cdf8784e8b144a2faf2e5598e9f8ab" &&
               GuestRelease.IdentifyArchive(deb35.Bytes, deb35.Hash, release35) == release35 &&
               GuestRelease.IdentifyArchive(release35.Bytes, release35.ArchiveHash, release35) == release35,
               "approved 81.35 Debian and tar pair");
        release35.CheckSelection(deb35.Name, deb35.Bytes);
        release35.CheckSelection(release35.Name, release35.Bytes);
        foreach (var previous in new[] { pin, next })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release35.CheckSelection(wrapper.Name, deb35.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release35.CheckSelection(previous.Name, release35.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb35.Bytes, deb35.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release35), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release35), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb35.Bytes, release35.Deb, release35), "inner app as Linux installer");
        var release36 = GuestRelease.Named("81.36.1.1");
        var deb36 = release36.Installer!;
        Assert(deb36.Name == "ynx-browser-vm-qa_81.36.1.1-1_all.deb" && deb36.Bytes == 795146432 &&
               deb36.DataTarOffset == 10432 && deb36.Hash == "af919563a361386e48810291bbdfa3828f28cdc79849f22d0750f8a1e04955c8" &&
               GuestRelease.IdentifyArchive(deb36.Bytes, deb36.Hash, release36) == release36 &&
               GuestRelease.IdentifyArchive(release36.Bytes, release36.ArchiveHash, release36) == release36,
               "approved 81.36 Debian and tar pair");
        release36.CheckSelection(deb36.Name, deb36.Bytes);
        release36.CheckSelection(release36.Name, release36.Bytes);
        foreach (var previous in new[] { pin, next, release35 })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release36.CheckSelection(wrapper.Name, deb36.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release36.CheckSelection(previous.Name, release36.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb36.Bytes, deb36.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release36), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release36), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb36.Bytes, release36.Deb, release36), "inner app as Linux installer");
        var release37 = GuestRelease.Named("81.37.1.1");
        var deb37 = release37.Installer!;
        Assert(deb37.Name == "ynx-browser-vm-qa_81.37.1.1-1_all.deb" && deb37.Bytes == 795279552 &&
               deb37.DataTarOffset == 10432 && deb37.Hash == "1fa793537b3d58535c02d255afc6ce46f0b10b26ceb81b9ed1c9986dfd46cc84" &&
               GuestRelease.IdentifyArchive(deb37.Bytes, deb37.Hash, release37) == release37 &&
               GuestRelease.IdentifyArchive(release37.Bytes, release37.ArchiveHash, release37) == release37,
               "approved 81.37 Debian and tar pair");
        release37.CheckSelection(deb37.Name, deb37.Bytes);
        release37.CheckSelection(release37.Name, release37.Bytes);
        foreach (var previous in new[] { pin, next, release35, release36 })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release37.CheckSelection(wrapper.Name, deb37.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release37.CheckSelection(previous.Name, release37.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb37.Bytes, deb37.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release37), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release37), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb37.Bytes, release37.Deb, release37), "inner app as Linux installer");
        var release38 = GuestRelease.Named("81.38.1.1");
        var deb38 = release38.Installer!;
        Assert(deb38.Name == "ynx-browser-vm-qa_81.38.1.1-1_all.deb" && deb38.Bytes == 794634432 &&
               deb38.DataTarOffset == 10432 && deb38.Hash == "1a155726a53c7ee29dcc50226c9a8f010c2033550b1c20d93c82889a7af46ba5" &&
               GuestRelease.IdentifyArchive(deb38.Bytes, deb38.Hash, release38) == release38 &&
               GuestRelease.IdentifyArchive(release38.Bytes, release38.ArchiveHash, release38) == release38,
               "approved 81.38 Debian and tar pair");
        release38.CheckSelection(deb38.Name, deb38.Bytes);
        release38.CheckSelection(release38.Name, release38.Bytes);
        foreach (var previous in new[] { pin, next, release35, release36, release37 })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release38.CheckSelection(wrapper.Name, deb38.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release38.CheckSelection(previous.Name, release38.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb38.Bytes, deb38.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release38), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release38), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb38.Bytes, release38.Deb, release38), "inner app as Linux installer");
        var release39 = GuestRelease.Named("81.39.1.1");
        var deb39 = release39.Installer!;
        Assert(deb39.Name == "ynx-browser-vm-qa_81.39.1.1-1_all.deb" && deb39.Bytes == 796928192 &&
               deb39.DataTarOffset == 10432 && deb39.Hash == "5455249eb5eff5c6d3707357bd8e8d9649aac53152f6dfc1598beb7df1e59932" &&
               GuestRelease.IdentifyArchive(deb39.Bytes, deb39.Hash, release39) == release39 &&
               GuestRelease.IdentifyArchive(release39.Bytes, release39.ArchiveHash, release39) == release39,
               "approved 81.39 Debian and tar pair");
        release39.CheckSelection(deb39.Name, deb39.Bytes);
        release39.CheckSelection(release39.Name, release39.Bytes);
        foreach (var previous in new[] { pin, next, release35, release36, release37, release38 })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release39.CheckSelection(wrapper.Name, deb39.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release39.CheckSelection(previous.Name, release39.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb39.Bytes, deb39.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release39), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release39), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb39.Bytes, release39.Deb, release39), "inner app as Linux installer");
        var release40 = GuestRelease.Named("81.40.1.1");
        var deb40 = release40.Installer!;
        Assert(deb40.Name == "ynx-browser-vm-qa_81.40.1.1-1_all.deb" && deb40.Bytes == 794368192 &&
               deb40.DataTarOffset == 10432 && deb40.Hash == "dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294" &&
               GuestRelease.IdentifyArchive(deb40.Bytes, deb40.Hash, release40) == release40 &&
               GuestRelease.IdentifyArchive(release40.Bytes, release40.ArchiveHash, release40) == release40,
               "approved 81.40 Debian and tar pair");
        release40.CheckSelection(deb40.Name, deb40.Bytes);
        release40.CheckSelection(release40.Name, release40.Bytes);
        foreach (var previous in new[] { pin, next, release35, release36, release37, release38, release39 })
        {
            var wrapper = previous.Installer!;
            Refuse<InvalidDataException>(() => release40.CheckSelection(wrapper.Name, deb40.Bytes), "older Debian label");
            Refuse<InvalidDataException>(() => release40.CheckSelection(previous.Name, release40.Bytes), "older tar label");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb40.Bytes, deb40.Hash, previous), "new as older");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(wrapper.Bytes, wrapper.Hash, release40), "older as new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(previous.Bytes, previous.ArchiveHash, release40), "older tar as new");
        }
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(deb40.Bytes, release40.Deb, release40), "inner app as Linux installer");
        Assert(pin.MediaForPath("资料 A.DEB") == (package.Bytes, package.Hash) &&
               pin.MediaForPath("资料 B.tar") == (pin.Bytes, pin.ArchiveHash) &&
               package.Bytes != pin.Bytes && package.Hash != pin.Deb &&
               GuestRelease.IdentifyArchive(package.Bytes, package.Hash, null) == pin &&
               GuestRelease.IdentifyArchive(package.Bytes, package.Hash, pin) == pin,
               "same guest, different wrappers and digests");
        Refuse<InvalidDataException>(() => other.MediaForPath("old.deb"), "old release has no desktop installer");
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(package.Bytes, package.Hash, other),
                                     "installer belongs to another release");
        foreach (var hash in new[] { pin.ArchiveHash, pin.Deb, pin.Image, other.ArchiveHash, new string('0', 64) })
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(package.Bytes, hash, pin), "wrong wrapper digest");
        Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(pin.Bytes, package.Hash, pin), "swapped length");
        bool touched = false;
        using var truncated = Bytes("!<arch>\n");
        Refuse<InvalidDataException>(() => OfflineMedia.Install(truncated, _ =>
            { touched = true; return ""; }, pin), "short wrapper");
        Assert(!touched, "invalid wrapper cannot create the publication stage");
    }

    static void ReleaseChecks()
    {
        InstallerChecks();
        var baseRelease = GuestRelease.Named("81.19.1.1");
        Assert(baseRelease.FolderName == "media-81.19.1.1" && baseRelease.Image ==
               "36334c2e03f6a62e43ce8fd774b0591e1fd90dfa61b25b50c4d9ec2d3d6e3702", "original installed base");
        string[] open = ["open", "--qemu-dir", "approved", "--allow-tcg"];
        Assert(Options.Parse([..open, "--guest", baseRelease.Version]).GuestVersion == baseRelease.Version,
               "open specific installed guest");
        Refuse<ArgumentException>(() => Options.Parse([..open, "--guest", "81.19", "--guest", "81.19"]),
                                  "no duplicate selection");
        Refuse<ArgumentException>(() => Options.Parse(["install", "--guest", "81.19", "--bundle", "x"]),
                                  "no user-supplied archive identity");
        foreach (var rejected in new[] { "", "../81.19", "81.19.1.2", "81.19 ", "latest", "unreviewed" })
            Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(rejected, _ => true),
                                          "strict release selection");
        Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(null, _ => false), "no silent unapproved installation");
        foreach (var pin in GuestRelease.All)
        {
            Assert(GuestRelease.Exact(pin.Release) == pin &&
                   GuestRelease.IdentifyArchive(pin.Bytes, pin.ArchiveHash, pin) == pin &&
                   GuestRelease.IdentifyArchive(pin.Bytes, pin.ArchiveHash, null) == pin,
                   "exact approved archive metadata");
            Assert(GuestRelease.FromImage(pin.Image, pin.Release) == pin && pin.Template == Guest.Template,
                   "reviewed image tied to the stable profile schema");
            Assert(GuestRelease.SelectInstalled(null, selected => pin == selected) == pin, "one installed release");
            Assert(GuestRelease.SelectInstalled(pin.Version, selected => selected == pin) == pin, "unique installed shorthand");
            Assert(GuestRelease.SelectInstalled(pin.Release, _ => true) == pin, "explicit release selected");
            Assert(pin.RevisionFor(pin.BuildHash) == null && pin.RevisionFor(pin.ReleaseHash) == pin.Release,
                   "detached records never imply a Linux packaging revision");
            Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(pin.Release, selected => selected != pin),
                                         "no different release substituted");
            var command = Qemu.Arguments("code", "vars", "overlay", "profile", pin);
            var offline = HeadlessProbe.Arguments("code", "vars", "overlay", "profile", pin);
            var oldOrder = command.Select(value => value.Replace(",addr=0x07", "")).ToArray();
            Refuse<InvalidDataException>(() => CheckPciLayout(oldOrder, true, true), "GPU must not occupy NIC slot");
            CheckPciLayout(command, true, true);
            CheckPciLayout(offline, false, true);
            CheckPciLayout(HeadlessProbe.Arguments("code", "vars", null, null), false, false);
            foreach (var arguments in new[] { command, offline })
            {
                Assert(arguments.Contains("YNX Browser VM " + pin.Version), "selected guest window title");
                Assert(arguments.Contains("if=none,id=ynxsystem,format=qcow2,file=overlay") &&
                       arguments.Contains("virtio-blk-pci,drive=ynxsystem,addr=0x07,bootindex=1") &&
                       arguments.Count(value => value.Contains("bootindex=")) == 1 &&
                       !arguments.Contains("-boot") && !arguments.Any(value => value.StartsWith("if=virtio,")),
                       "one explicit local boot priority, no legacy device order");
                Assert(arguments.Contains("virtio-blk-pci,drive=profiles,serial=YNXPROFILES1"),
                       "profile serial does not change when switching");
            }
            var wrong = JsonSerializer.Serialize(new {
                guest = pin.Version, schema = "ynx-linux-host-v1", profileSchema = 1, guestArchitecture = "aarch64",
                version = "mismatch", applicationDebSHA256 = pin.Deb, imageSHA256 = pin.Image,
                templateSHA256 = pin.Template
            });
            Refuse<InvalidDataException>(() => Guest.ValidateReceipt(Bytes(wrong)), "wrong release label");
        }
        Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(null, _ => true),
                                     "coexisting releases require a decision");
        Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled("81.19", _ => true),
                                     "ambiguous installed guest requires a full release number");
        Refuse<InvalidDataException>(() => GuestRelease.Named("81.19"), "ambiguous short name");
        var repack = GuestRelease.Named("81.19.1.3");
        Assert(repack.Image == baseRelease.Image && repack.BuildHash == baseRelease.BuildHash &&
               repack.ReleaseHash != baseRelease.ReleaseHash && repack.FolderName != baseRelease.FolderName &&
               repack.RevisionFor(baseRelease.ReleaseHash) == null, "same guest, independent records and folders");
        var second = GuestRelease.Named("81.20.1.1");
        Assert(GuestRelease.Named("81.20") == second &&
               second.Image == "40ac3456aeeb57f7df9f5bb59ef185f8646b24df9629f348e93edb2d27b5e255" &&
               second.Deb == "3bdbadf0bb7e797d2d9ec1d31c6570bb25903a5ed5f4917bfa8a4d46e6d92614" &&
               second.Bytes == 794767360 && second.Template == baseRelease.Template,
               "81.20 sealed system changed with the same profile seed");
        Assert(GuestRelease.SelectInstalled("81.20", _ => true) == second &&
               GuestRelease.SelectInstalled(null, selected => selected == baseRelease) == baseRelease,
               "new default never silently upgrades an older installation");
        Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled("81.20", selected => selected == baseRelease),
                                     "do not fall back to an installed older guest");
        Refuse<InvalidDataException>(() => GuestRelease.Named("81.20.1.2"), "unreviewed release");
        foreach (var old in new[] { baseRelease, repack })
        {
            Refuse<InvalidDataException>(() => GuestRelease.FromImage(old.Image, second.Release), "no relabeling");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(old.Bytes, old.ArchiveHash, second),
                                         "approved old release cannot replace requested upgrade");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(second.Bytes, old.ArchiveHash, null),
                                         "archive size and hash belong to one release");
            var mix = JsonSerializer.Serialize(new {
                guest = second.Version, schema = "ynx-linux-host-v1", profileSchema = 1, guestArchitecture = "aarch64",
                version = second.Release, applicationDebSHA256 = old.Deb, imageSHA256 = second.Image,
                templateSHA256 = second.Template
            });
            Refuse<InvalidDataException>(() => Guest.ValidateReceipt(Bytes(mix)), "no cross-version deb mixing");
        }
        var fourth = GuestRelease.Named("81.21.1.1");
        var fifth = GuestRelease.Named("81.23.1.1");
        var sixth = GuestRelease.Named("81.24.1.1");
        var seventh = GuestRelease.Named("81.25.1.1");
        var eighth = GuestRelease.Named("81.27.1.1");
        var ninth = GuestRelease.Named("81.28.1.1");
        var tenth = GuestRelease.Named("81.29.1.1");
        var eleventh = GuestRelease.Named("81.30.1.1");
        var twelfth = GuestRelease.Named("81.31.1.1");
        var thirteenth = GuestRelease.Named("81.32.1.1");
        var fourteenth = GuestRelease.Named("81.33.1.1");
        var fifteenth = GuestRelease.Named("81.34.1.1");
        var sixteenth = GuestRelease.Named("81.35.1.1");
        var seventeenth = GuestRelease.Named("81.36.1.1");
        var eighteenth = GuestRelease.Named("81.37.1.1");
        var nineteenth = GuestRelease.Named("81.38.1.1");
        var twentieth = GuestRelease.Named("81.39.1.1");
        var newest = GuestRelease.Named("81.40.1.1");
        Assert(GuestRelease.Default == newest && GuestRelease.Named("81.40") == newest &&
               newest.Version == "81.40" && newest.Template == baseRelease.Template &&
               newest.TemplateBytes == baseRelease.TemplateBytes && newest.FolderName == "media-81.40.1.1",
               "new exact release retains the same profile seed with separate system media");
        // The real 81.27 and 81.32 tar and system disk sizes coincide.
        Assert(eighth.Bytes == thirteenth.Bytes && eighth.ImageBytes == thirteenth.ImageBytes &&
               GuestRelease.IdentifyArchive(thirteenth.Bytes, eighth.ArchiveHash, null) == eighth &&
               GuestRelease.IdentifyArchive(eighth.Bytes, thirteenth.ArchiveHash, null) == thirteenth,
               "same-size media remain distinct by full archive hash");
        bool CoInstalled(GuestRelease candidate) => candidate == eleventh || candidate == twelfth || candidate == thirteenth || candidate == fourteenth || candidate == fifteenth || candidate == sixteenth || candidate == seventeenth || candidate == eighteenth || candidate == nineteenth || candidate == twentieth || candidate == newest;
        Assert(GuestRelease.Named("81.29") == tenth && tenth.FolderName == "media-81.29.1.1" &&
               GuestRelease.Named("81.30") == eleventh && eleventh.FolderName == "media-81.30.1.1" &&
               GuestRelease.Named("81.31") == twelfth && twelfth.FolderName == "media-81.31.1.1" &&
               GuestRelease.Named("81.32") == thirteenth && thirteenth.FolderName == "media-81.32.1.1" &&
               GuestRelease.Named("81.33") == fourteenth && fourteenth.FolderName == "media-81.33.1.1" &&
               GuestRelease.Named("81.34") == fifteenth && fifteenth.FolderName == "media-81.34.1.1" &&
               GuestRelease.Named("81.35") == sixteenth && sixteenth.FolderName == "media-81.35.1.1" &&
               GuestRelease.Named("81.36") == seventeenth && seventeenth.FolderName == "media-81.36.1.1" &&
               GuestRelease.Named("81.37") == eighteenth && eighteenth.FolderName == "media-81.37.1.1" &&
               GuestRelease.Named("81.38") == nineteenth && nineteenth.FolderName == "media-81.38.1.1" &&
               GuestRelease.Named("81.39") == twentieth && twentieth.FolderName == "media-81.39.1.1" &&
               GuestRelease.SelectInstalled(twentieth.Release, CoInstalled) == twentieth &&
               GuestRelease.SelectInstalled(nineteenth.Release, CoInstalled) == nineteenth &&
               GuestRelease.SelectInstalled(eighteenth.Release, CoInstalled) == eighteenth &&
               GuestRelease.SelectInstalled(seventeenth.Release, CoInstalled) == seventeenth &&
               GuestRelease.SelectInstalled(sixteenth.Release, CoInstalled) == sixteenth &&
               GuestRelease.SelectInstalled(fifteenth.Release, CoInstalled) == fifteenth &&
               GuestRelease.SelectInstalled(fourteenth.Release, CoInstalled) == fourteenth &&
               GuestRelease.SelectInstalled(thirteenth.Release, CoInstalled) == thirteenth &&
               GuestRelease.SelectInstalled(eleventh.Release, CoInstalled) == eleventh &&
               GuestRelease.SelectInstalled(twelfth.Release, CoInstalled) == twelfth &&
               GuestRelease.SelectInstalled(newest.Release, CoInstalled) == newest,
               "each installed medium opens independently");
        Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(null, CoInstalled),
                                     "coinstalled versions require an explicit choice");
        foreach (var old in new[] { baseRelease, repack, second, fourth, fifth, sixth, seventh, eighth, ninth, tenth, eleventh, twelfth, thirteenth, fourteenth, fifteenth, sixteenth, seventeenth, eighteenth, nineteenth, twentieth })
        {
            Assert(GuestRelease.SelectInstalled(old.Release, _ => true) == old &&
                   GuestRelease.SelectInstalled(null, selected => selected == old) == old,
                   "all twenty old releases remain independently selectable without automatic replacement");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(newest.Bytes, newest.ArchiveHash, old),
                                         "new archive cannot satisfy an earlier explicit selection");
            Refuse<InvalidDataException>(() => GuestRelease.SelectInstalled(newest.Release, selected => selected == old),
                                         "missing new media cannot fall back to an old installed system");
            Refuse<InvalidDataException>(() => GuestRelease.FromImage(old.Image, newest.Release), "old disk cannot be relabeled new");
            Refuse<InvalidDataException>(() => GuestRelease.IdentifyArchive(old.Bytes, old.ArchiveHash, newest),
                                         "old archive cannot satisfy the explicit new import");
        }
        Assert(ProfileContract.FirstUse(false, false, false), "fresh installation may initialize once");
        foreach (bool marked in new[] { true, false })
            foreach (bool previous in new[] { true, false })
            {
                Assert(!ProfileContract.FirstUse(true, marked, previous), "existing disk never re-seeded");
                if (marked || previous)
                    Refuse<InvalidDataException>(() => ProfileContract.FirstUse(false, marked, previous),
                                                 "missing disk after previous use remains unresolved");
            }
        ProfileContract.Validate(Bytes(JsonSerializer.Serialize(new {
            profileSchema = 1, serial = "YNXPROFILES1", templateSHA256 = Guest.Template
        })));
        Refuse<InvalidDataException>(() => ProfileContract.Validate(Bytes("{}")), "invalid binding preserved");
    }

    static void OfflineChecks(string? source, GuestRelease pin)
    {
        string[] bundle = ["--bundle", "81.19.tar"];
        string[] tools = ["--allow-tcg", "--qemu-dir", "approved"];
        string[] code = ["--firmware-code", "code", "--firmware-vars", "vars"];
        Assert(Options.Parse(["verify", ..bundle]).Mode == Operation.Verify, "read-only archive verification");
        Assert(Options.Parse(["install", ..bundle]).Mode == Operation.Install, "current-user install");
        foreach (var mode in new[] { "install", "verify" })
            foreach (var release in GuestRelease.All)
                Assert(Options.Parse([mode, ..bundle, "--expect-release", release.Release]).ExpectedRelease == release.Release,
                       "explicit expected archive selection " + release.Release);
        Assert(Options.Parse(["desktop", ..bundle, ..tools, "--expect-release", "81.20.1.1", "--output", "out"])
               .ExpectedRelease == "81.20.1.1", "check exact guest before any diagnostic boot");
        foreach (var name in new[] { "81.20", "81.19", "81.21", "81.21.1.2", "81.23", "81.23.1.2", "81.24", "81.24.1.2", "81.26.1.1", "81.40", "81.40.1.2", "../81.40.1.1", "81.39", "81.39.1.2", "../81.39.1.1", "81.38", "81.38.1.2", "../81.38.1.1", "81.37", "81.37.1.2", "../81.37.1.1", "81.36", "81.36.1.2", "../81.36.1.1", "81.35", "81.35.1.2", "../81.35.1.1", "81.34", "81.34.1.2", "../81.34.1.1", "81.33", "81.33.1.2", "../81.33.1.1", "81.32", "81.32.1.2", "../81.32.1.1", "81.31", "81.31.1.2", "../81.31.1.1", "81.30", "81.30.1.2", "../81.30.1.1", "81.29", "81.29.1.2", "../81.29.1.1", "81.28", "81.28.1.2", "../81.28.1.1", "81.27", "81.27.1.2", "81.25", "81.25.1.2", "" })
            Refuse<InvalidDataException>(() => GuestRelease.Exact(name), "no ambiguous or unreviewed import");
        Assert(Options.Parse(["open", ..tools]).Run && Options.Parse(["open", ..tools, ..code]).Run,
               "open needs emulation consent and selected local tools");
        Assert(Options.Parse(["desktop", ..bundle, ..tools, "--output", "out"]).Mode == Operation.Desktop,
               "diagnostic import isolated from the ordinary profile");
        Assert(Options.Parse(["probe", ..bundle, ..tools, "--output", "out"]).Bundle == bundle[1],
               "no ambiguous media in paused probe");
        foreach (string[] bad in new string[][] {
            ["verify", "--record", "r", "--image", "i", "--template", "t", "--expect-release", "81.20.1.1"],
            ["open", ..tools, "--expect-release", "81.20.1.1"],
            ["install", ..bundle, "--expect-release", "81.20.1.1", "--expect-release", "81.19.1.3"],
            ["open", ..tools, "--url", "https://example.invalid/"],
            [], ["install"], ["open"], ["open", "--qemu-dir", "qemu"], ["open", "--allow-tcg"],
            ["open", ..tools, ..bundle], ["install", ..tools, ..bundle], ["verify", ..bundle, ..bundle],
            ["verify", ..bundle, "--record", "r", "--image", "i", "--template", "t"],
            ["desktop", ..bundle, ..tools], ["desktop", ..bundle, ..tools, ..code, "--output", "o", "--profile", "p"],
            ["open", ..tools, ..code[..2]], ["open", ..tools, ..code[2..]], ["install", "--output", "out", ..bundle],
            ["install", "--record", "r", "--image", "i", "--template", "t"] })
            Refuse<ArgumentException>(() => Options.Parse(bad), "reject mixed, missing or unsafe startup arguments");

        bool acted = false;
        Refuse<InvalidDataException>(() => OfflineMedia.Install(Bytes("invalid"), _ => {
            acted = true; throw new InvalidOperationException();
        }), "bad tar rejected before any private state is touched");
        Assert(!acted, "no output on invalid media");
        Refuse<InvalidDataException>(() => OfflineMedia.Verify(Bytes("invalid")), "no short archive");

        string qemu = Path.GetFullPath("Program Files/QEMU");
        string codeName = "edk2-aarch64-code.fd", varsName = "edk2-arm-vars.fd";
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string nested = Path.Combine(qemu, "bin");
        files.Add(Path.Combine(qemu, "qemu-system-aarch64.exe"));
        files.Add(Path.Combine(nested, "qemu-img.exe"));
        Refuse<InvalidDataException>(() => RuntimeInputs.ToolDirectory(qemu, files.Contains),
            "tools from different directories cannot form an installation");
        files.Add(Path.Combine(nested, "qemu-system-aarch64.exe"));
        Assert(RuntimeInputs.ToolDirectory(qemu, files.Contains) == nested, "selected installation root resolves its complete bin child");
        files.Add(Path.Combine(qemu, "qemu-img.exe"));
        Assert(RuntimeInputs.ToolDirectory(qemu, files.Contains) == qemu, "selected complete directory has precedence");
        files.Clear();
        void Add(string path, string name = "edk2-arm-vars.fd")
        {
            files.Add(Path.Combine(path, codeName));
            files.Add(Path.Combine(path, name));
        }
        Refuse<InvalidDataException>(() => RuntimeInputs.FindPair(qemu, files.Contains), "require local EDK2");
        Add(Path.Combine(qemu, "share"));
        var match = RuntimeInputs.FindPair(qemu, files.Contains);
        Assert(match.Code == Path.Combine(qemu, "share", codeName) &&
               match.Variables == Path.Combine(qemu, "share", varsName), "installer EDK2 layout");
        Add(qemu);
        Refuse<InvalidDataException>(() => RuntimeInputs.FindPair(qemu, files.Contains), "ambiguous EDK2");
        Assert(RuntimeInputs.FirmwarePairs(qemu, files.Contains).Count == 2,
               "GUI can request explicit selection when EDK2 is ambiguous");
        files.Clear();
        Add(Path.Combine(qemu, "share", "qemu"), "edk2-aarch64-vars.fd");
        Assert(RuntimeInputs.FindPair(Path.Combine(qemu, "bin"), files.Contains).Variables
            == Path.Combine(qemu, "share", "qemu", "edk2-aarch64-vars.fd"), "new MSYS2 layout");
        files.Add(Path.Combine(qemu, "share", "qemu", varsName));
        Refuse<InvalidDataException>(() => RuntimeInputs.FindPair(qemu, files.Contains), "do not guess variable format");
        foreach (var (arch, expected) in new[] { (Architecture.X64, "qemu-w64-setup-20260811.exe"),
                                                (Architecture.Arm64, "qemu-arm-setup-20260811.exe") })
        {
            var reviewed = QemuSupply.Reviewed(arch);
            Assert(reviewed.Rid == (arch == Architecture.X64 ? "win-x64" : "win-arm64") &&
                   reviewed.Version == "11.1.0", "preparation shows matching host and reviewed source version");
            Assert(reviewed.Name == expected && reviewed.Hash256.Length == 64 && reviewed.Hash512.Length == 128 &&
                   reviewed.Url.EndsWith("/" + expected, StringComparison.Ordinal), "native installer catalog");
            Refuse<InvalidDataException>(() => reviewed.Check(Bytes("incorrect")), "bad installer");
        }
        Refuse<PlatformNotSupportedException>(() => QemuSupply.Reviewed(Architecture.X86), "no 32-bit download");
        if (source == null) return;
        // Name only chooses the expected metadata in this optional header test.
        // Production identifies the bundle by its complete size and SHA-256.
        pin = GuestRelease.All.Single(item => item.BuildHash == pin.BuildHash && item.Name == Path.GetFileName(source));
        using var stream = File.OpenRead(source);
        bool visited = false;
        OfflineMedia.ReadLayout(stream, pin, (record, image, template) =>
        {
            Assert(Guest.Hash(record) == pin.ReleaseHash, "actual publisher release.json");
            Assert(Guest.ValidateHeader(image, true) == Guest.SystemSize &&
                   Guest.ValidateHeader(template, false) > 0, "actual two qcow2 headers");
            visited = true;
        });
        Assert(visited, "actual offline metadata");
        Console.WriteLine("PASS original metadata and qcow2 headers. Payload hashes not tested by this layout check.");
    }
}
