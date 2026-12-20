using System.Runtime.InteropServices;
using YNXBrowser.VM;

static partial class Checks
{
    static void OfflineChecks(string? source)
    {
        string[] bundle = ["--bundle", "81.19.tar"];
        string[] tools = ["--allow-tcg", "--qemu-dir", "approved"];
        string[] code = ["--firmware-code", "code", "--firmware-vars", "vars"];
        Assert(Options.Parse(["verify", ..bundle]).Mode == Operation.Verify, "read-only archive verification");
        Assert(Options.Parse(["install", ..bundle]).Mode == Operation.Install, "current-user install");
        Assert(Options.Parse(["open", ..tools]).Run && Options.Parse(["open", ..tools, ..code]).Run,
               "open needs emulation consent and selected local tools");
        Assert(Options.Parse(["desktop", ..bundle, ..tools, "--output", "out"]).Mode == Operation.Desktop,
               "diagnostic import isolated from the ordinary profile");
        Assert(Options.Parse(["probe", ..bundle, ..tools, "--output", "out"]).Bundle == bundle[1],
               "no ambiguous media in paused probe");
        foreach (string[] bad in new string[][] {
            [], ["install"], ["open"], ["open", "--qemu-dir", "qemu"], ["open", "--allow-tcg"],
            ["open", ..tools, ..bundle], ["install", ..tools, ..bundle], ["verify", ..bundle, ..bundle],
            ["verify", ..bundle, "--record", "r", "--image", "i", "--template", "t"],
            ["desktop", ..bundle, ..tools], ["desktop", ..bundle, ..tools, ..code, "--output", "o", "--profile", "p"],
            ["open", ..tools, ..code[..2]], ["open", ..tools, ..code[2..]], ["install", "--output", "out", ..bundle],
            ["install", "--record", "r", "--image", "i", "--template", "t"] })
            Refuse<ArgumentException>(() => Options.Parse(bad), "reject mixed, missing or unsafe startup arguments");

        bool acted = false;
        Refuse<InvalidDataException>(() => OfflineMedia.Install(Bytes("invalid"), () => {
            acted = true; throw new InvalidOperationException();
        }), "bad tar rejected before any private state is touched");
        Assert(!acted, "no output on invalid media");
        Refuse<InvalidDataException>(() => OfflineMedia.Verify(Bytes("invalid")), "no short archive");

        string qemu = Path.GetFullPath("Program Files/QEMU");
        string codeName = "edk2-aarch64-code.fd", varsName = "edk2-arm-vars.fd";
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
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
            Assert(reviewed.Name == expected && reviewed.Hash256.Length == 64 && reviewed.Hash512.Length == 128 &&
                   reviewed.Url.EndsWith("/" + expected, StringComparison.Ordinal), "native installer catalog");
            Refuse<InvalidDataException>(() => reviewed.Check(Bytes("incorrect")), "bad installer");
        }
        Refuse<PlatformNotSupportedException>(() => QemuSupply.Reviewed(Architecture.X86), "no 32-bit download");
        if (source == null) return;
        using var stream = File.OpenRead(source);
        bool visited = false;
        OfflineMedia.ReadLayout(stream, (record, image, template) =>
        {
            Assert(Guest.Hash(record) == OfflineMedia.ReleaseHash, "actual publisher release.json");
            Assert(Guest.ValidateHeader(image, true) == Guest.SystemSize &&
                   Guest.ValidateHeader(template, false) > 0, "actual two qcow2 headers");
            visited = true;
        });
        Assert(visited, "actual offline metadata");
        Console.WriteLine("PASS original metadata and qcow2 headers. Payload hashes not tested by this layout check.");
    }
}
