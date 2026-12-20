using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using YNXBrowser.VM;

static partial class Checks
{
    static void ProbeChecks()
    {
        string[] probes = ["probe", "--output", "qa", "--qemu-dir", "bin", "--firmware-code", "code",
                           "--firmware-vars", "vars", "--allow-tcg"];
        Assert(Options.Parse(probes).Mode == Operation.Probe, "probe with no guest");
        Assert(Options.Parse([..probes, "--record", "r", "--image", "i", "--template", "t"]).Record == "r",
               "probe with complete frozen guest");
        Refuse<ArgumentException>(() => Options.Parse([..probes, "--template", "t"]), "no partial probe media");
        Refuse<ArgumentException>(() => Options.Parse(probes[..^1]), "probe opt-in");
        Refuse<ArgumentException>(() => Options.Parse([..probes, "--netdev", "user"]), "no network override");
        Refuse<ArgumentException>(() => Options.Parse(["probe", ..probes[3..]]), "probe needs dedicated output");
        Refuse<InvalidDataException>(() => HeadlessProbe.Arguments("code", "vars", "disk", null), "partial media");
        var noDisks = HeadlessProbe.Arguments("code", "vars", null, null);
        var attached = HeadlessProbe.Arguments("code", "vars", "system", "template");
        foreach (string[] command in new[] { noDisks, attached })
        {
            Assert(command.Contains("-S") && command.Contains("-nodefaults") &&
                   command[Array.IndexOf(command, "-qmp") + 1] == "stdio" &&
                   command[Array.IndexOf(command, "-nic") + 1] == "none" &&
                   command[Array.IndexOf(command, "-display") + 1] == "none", "paused, local QMP only");
            Assert(!command.Any(x => x.Contains("usernet") || x.Contains("virtio-net") || x.Contains("socket") ||
                                     x.Contains("hostfwd") || x.Contains("netdev")), "no network device");
            Assert(command.Contains("tcg,thread=multi") && command.Contains("null,id=hoststate"), "TCG and no online signal");
        }
        Assert(noDisks.Count(x => x == "-drive") == 2 && !noDisks.Any(x => x.Contains("qcow2") || x.Contains("bootindex=") || x.Contains("ynxsystem")), "firmware only");
        Assert(attached.Count(x => x == "-drive") == 4 && attached.Contains("virtio-blk-pci,drive=profiles,serial=YNXPROFILES1"),
               "unchanged profile device");

        const long flash = 64L << 20;
        string prefix = Path.GetFullPath("approved");
        var bin = Path.Combine(prefix, "bin");
        var share = Path.Combine(prefix, "share", "qemu");
        string code = Path.Combine(share, "edk2-aarch64-code.fd");
        string vars = Path.Combine(share, "edk2-aarch64-vars.fd");
        Assert(RuntimeInputs.Firmware(bin, code, vars, flash, flash) == "edk2-aarch64", "MSYS2 11.2 sibling");
        Assert(RuntimeInputs.Firmware(prefix, code, Path.Combine(share, "edk2-arm-vars.fd"), flash, flash) == "edk2-arm",
               "installer 11.1");
        Assert(RuntimeInputs.Firmware(bin, Path.Combine(share, "AAVMF_CODE.fd"), Path.Combine(share, "AAVMF_VARS.fd"),
                                      flash, flash) == "AAVMF", "Debian pair");
        Refuse<InvalidDataException>(() => RuntimeInputs.Firmware(bin, code, vars, flash - 1, flash), "firmware geometry");
        Refuse<InvalidDataException>(() => RuntimeInputs.Firmware(bin, code, Path.Combine(bin, Path.GetFileName(vars)), flash, flash),
                                     "cross-prefix variables");
        Refuse<InvalidDataException>(() => RuntimeInputs.Firmware(bin, code, Path.Combine(share, "AAVMF_VARS.fd"), flash, flash),
                                     "mixed firmware");
        Refuse<InvalidDataException>(() => RuntimeInputs.Firmware(Path.Combine(prefix, "other", "bin"), code, vars, flash, flash),
                                     "unrelated MSYS2 prefix");
        Refuse<BadImageFormatException>(() => RuntimeInputs.NativeTool(Bytes("not a PE image"), Architecture.X64),
                                        "reject non-PE tool");
        using (var managed = File.OpenRead(typeof(Checks).Assembly.Location))
            Refuse<InvalidDataException>(() => RuntimeInputs.NativeTool(managed, Architecture.Arm64), "reject managed DLL");
        CheckQmp();
    }

    // Test the protocol parser independently from native process startup.
    // Never report these transcripts as live emulator evidence.
    static void CheckQmp()
    {
        const string status = """{"running":false,"status":"prelaunch"}""";
        const string disks = """
          [{"device":"ynxsystem","inserted":{"drv":"qcow2","ro":false,"image":{"virtual-size":12884901888,"backing-image":{"format":"qcow2","virtual-size":12884901888}}}},{"device":"profiles","inserted":{"drv":"qcow2","ro":false,"image":{"format":"qcow2"}}}]
          """;
        string Messages(bool media, bool quitAck)
        {
            List<string> replies = ["{}", """{"arch":"aarch64"}""", "[{},{},{}]", status, media ? disks : "[]"];
            if (media) replies.Add(status);
            else replies.AddRange(["{}", """{"running":true}""", "{}", """{"running":false}"""]);
            if (quitAck) replies.Add("{}");
            return "{\"QMP\":{}}\n{\"event\":\"RESET\"}\n" +
                   string.Join('\n', replies.Select((msg, i) => "{\"id\":" + (i + 1) + ",\"return\":" + msg + "}")) + "\n";
        }
        string[] Commands(string transcript, bool media)
        {
            using var reader = new StreamReader(Bytes(transcript));
            using var outgoing = new MemoryStream();
            using var sender = new StreamWriter(outgoing, new UTF8Encoding(false), 128, true);
            HeadlessProbe.VerifyProtocol(reader, sender, media, CancellationToken.None).GetAwaiter().GetResult();
            return Encoding.UTF8.GetString(outgoing.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries)
                    .Select(line => { using var d = JsonDocument.Parse(line); return d.RootElement.GetProperty("execute").GetString()!; })
                    .ToArray();
        }
        string[] active = Commands(Messages(false, true), false);
        Assert(active[^1] == "quit" && active.Contains("cont") && active.Contains("stop"), "firmware only runs");
        string sealedOnly = Messages(true, false);
        string[] frozen = Commands(sealedOnly, true);
        Assert(frozen[^1] == "quit" && frozen.Contains("query-block") && !frozen.Contains("cont"),
               "sealed never resumes even if quit reply absent");
        Refuse<InvalidDataException>(() => Commands(sealedOnly.Replace("aarch64", "x86_64"), true), "wrong TCG target");
        Refuse<InvalidDataException>(() => Commands(sealedOnly.Replace("ynxsystem", "virtio0"), true), "legacy or unknown system disk binding");
        Refuse<InvalidDataException>(() => Commands(sealedOnly.Replace("profiles", "other"), true), "missing profile binding");
        Refuse<InvalidDataException>(() => Commands(sealedOnly.Replace("prelaunch", "running"), true), "unexpected resume");
        Refuse<InvalidDataException>(() => Commands(sealedOnly.Replace("12884901888", "1024"), true), "wrong system geometry");
        Refuse<InvalidDataException>(() => Commands("{\"QMP\":{}}\n", false), "EOF before quit");
        Refuse<InvalidDataException>(() => HeadlessProbe.Reply("{\"id\":2,\"return\":{}}", 1), "QMP sequence");
        Refuse<InvalidDataException>(() => HeadlessProbe.Reply("{\"id\":1,\"error\":{}}", 1), "QMP error");
    }
}
