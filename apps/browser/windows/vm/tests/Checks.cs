using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using YNXBrowser.VM;

static partial class Checks
{
    static int assertions;
    static void Assert(bool pass, string tag)
    {
        if (!pass) throw new InvalidOperationException("Check failed: " + tag);
        assertions++;
    }

    static void Refuse<T>(Action test, string tag) where T : Exception
    {
        try { test(); }
        catch (T) { assertions++; return; }
        throw new InvalidOperationException("Expected rejection: " + tag);
    }

    static MemoryStream Bytes(string value) => new(Encoding.UTF8.GetBytes(value));

    static GuestRelease Inputs(string? receipt)
    {
        string[] verify = ["verify", "--record", "r", "--image", "i", "--template", "t"];
        Assert(!Options.Parse(verify).Run, "verify does not run");
        string[] run = ["run", ..verify[1..], "--qemu-dir", "bin", "--firmware-code", "code", "--firmware-vars", "vars"];
        Assert(Options.Parse([..run, "--allow-tcg"]).Run, "TCG explicit opt-in");
        Refuse<ArgumentException>(() => Options.Parse(run), "no silent emulation");
        Refuse<ArgumentException>(() => Options.Parse([..verify, "--record", "other"]), "no duplicate flags");
        Refuse<ArgumentException>(() => Options.Parse([..verify, "--qemu-dir", "x"]), "verify gets no tool");
        Refuse<ArgumentException>(() => Options.Parse([..run, "--allow-tcg", "--extra-args", "x"]), "no arbitrary QEMU args");
        var pin = GuestRelease.Named("81.19.1.1");
        if (receipt != null)
        {
            using var record = File.OpenRead(receipt);
            pin = Guest.AuthenticateRecord(record);
            Assert(Guest.Hash(record) == pin.BuildHash, "matching original publisher receipt only");
        }
        string release = JsonSerializer.Serialize(new {
            schema = "ynx-linux-host-v1", guest = pin.Version, guestArchitecture = "aarch64", profileSchema = 1,
            applicationDebSHA256 = pin.Deb, imageSHA256 = pin.Image, templateSHA256 = pin.Template
        });
        Guest.ValidateReceipt(Bytes(release));
        Refuse<InvalidDataException>(() => Guest.AuthenticateRecord(Bytes(release)),
                                     "partial metadata cannot authorize an image");
        if (receipt != null)
        {
            using var original = File.OpenRead(receipt);
            Refuse<InvalidDataException>(() => Guest.Verify(original, Bytes("invalid"), Bytes("invalid")),
                                         "invalid media with an original approved receipt");
        }
        Guest.ValidateReceipt(Bytes(JsonSerializer.Serialize(new {
            launcher = pin.Version + ".1", guest = pin.Version,
            applicationDebSHA256 = pin.Deb, imageSHA256 = pin.Image, templateSHA256 = pin.Template
        })));
        foreach (string hash in new[] { pin.Deb, pin.Image, pin.Template })
            Refuse<InvalidDataException>(() => Guest.ValidateReceipt(Bytes(release.Replace(hash, "changed"))), "pin");
        Refuse<InvalidDataException>(() => Guest.ValidateReceipt(Bytes(release.Replace("aarch64", "other"))), "guest ABI");
        Refuse<InvalidDataException>(() => Guest.ValidateReceipt(Bytes("{\"x\":0,\"x\":1}")), "duplicate key");
        Refuse<InvalidDataException>(() => Guest.Verify(Bytes(release), Bytes("invalid"), Bytes("invalid")), "payload mismatch");

        byte[] header = new byte[104];
        BinaryPrimitives.WriteUInt32BigEndian(header, 0x514649fb);
        header[7] = 3;
        BinaryPrimitives.WriteInt64BigEndian(header.AsSpan(24), Guest.SystemSize);
        header[79] = 8;
        Guest.ValidateHeader(new MemoryStream(header), true);
        foreach ((int index, byte value) in new (int, byte)[] {
            (0, 0), (7, 4), (15, 1), (19, 1), (31, 1), (35, 1), (63, 1), (79, 1), (79, 2), (79, 4), (79, 16) })
        {
            var modified = (byte[])header.Clone();
            modified[index] = value;
            Refuse<InvalidDataException>(() => Guest.ValidateHeader(new MemoryStream(modified), true), "qcow2 byte " + index);
        }
        Refuse<EndOfStreamException>(() => Guest.ValidateHeader(Bytes("truncated"), false), "truncated qcow2");
        const string info = """{"format":"qcow2","virtual-size":12884901888,"dirty-flag":false,"format-specific":{"type":"qcow2","data":{"corrupt":false}}}""";
        void CheckInfo(string json)
        {
            using var doc = Guest.Object(Bytes(json));
            Guest.ValidateInfo(doc.RootElement, true);
        }
        CheckInfo(info);
        foreach (var revision in new[] { "81.21.1.1", "81.23.1.1", "81.24.1.1", "81.25.1.1", "81.27.1.1", "81.28.1.1", "81.29.1.1", "81.30.1.1", "81.31.1.1", "81.32.1.1", "81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", "81.40.1.1" })
        {
            var latest = GuestRelease.Named(revision);
            using var sealedInfo = JsonDocument.Parse(info);
            string reconstructed = JsonSerializer.Serialize(new {
                imageSHA256 = latest.Image, debSHA256 = latest.Deb, info = sealedInfo.RootElement
            });
            Assert(Guest.ValidateReceipt(Bytes(reconstructed)) == latest, "well-formed seal identifies candidate");
            Refuse<InvalidDataException>(() => Guest.AuthenticateRecord(Bytes(reconstructed)),
                                         "copied hashes without the exact receipt do not authenticate a new seal");
        }
        Refuse<InvalidDataException>(() => CheckInfo(info.Replace("false", "true")), "dirty disk");
        foreach (string key in new[] { "backing-filename", "data-file" })
            Refuse<InvalidDataException>(() => CheckInfo("{\"" + key + "\":\"ref\"," + info[1..]), "external reference");
        return pin;
    }

    static void StorageAndArguments(string output)
    {
        string target = Path.Combine(output, "copy");
        using var input = Bytes("profile copy check");
        string digest = Guest.Hash(input);
        Copies.New(input, target, digest);
        Refuse<IOException>(() => Copies.New(input, target, digest), "no existing profile overwrite");
        Refuse<InvalidDataException>(() => Copies.New(input, target + "-bad", GuestRelease.Default.Image), "wrong staging digest");
        Assert(!File.Exists(target + "-bad") && File.ReadAllText(target) == "profile copy check", "original preserved");
        string[] args = Qemu.Arguments(@"C:\program files\fd", "nvram", "overlay", @"C:\资料,x\profile", GuestRelease.Default);
        Assert(args.Contains("virtio-blk-pci,drive=profiles,serial=YNXPROFILES1"), "private profile serial");
        Assert(args.Contains("virtserialport,bus=ynxbus.0,chardev=hoststate,name=org.ynx.browser.link"), "HostPulse port");
        Assert(args.Contains("stdio,id=hoststate,signal=off"), "anonymous pipe");
        Assert(args.Contains("if=none,id=ynxsystem,format=qcow2,file=overlay") &&
               args.Contains(@"if=none,id=profiles,format=qcow2,file=C:\资料,,x\profile"), "disk order and commas");
        Assert(args.Contains("user,id=usernet,ipv4=on,ipv6=on") && args.Count(x => x == "-netdev") == 1, "single NAT");
        Assert(!args.Any(x => x.Contains("hostfwd") || x.Contains("qmp") || x.Contains("vnc") ||
                              x.Contains("share=") || x.Contains("socket") || x.Contains("fsdev")), "no control or sharing");
        string line = Qemu.Line(@"C:\Program Files\QEMU\app.exe", args);
        Assert(line.StartsWith("\"C:\\Program Files\\QEMU\\app.exe\" ") && line.Contains("资料,,x"), "Unicode arguments");
        Refuse<InvalidDataException>(() => Qemu.Line("app", ["a\" -vnc"]), "quote");
        Refuse<InvalidDataException>(() => Qemu.Line("app", ["x\\"]), "unterminated argument");
        Assert(Qemu.VersionOf("QEMU emulator version 10.2.0 (v10.2.0)", false)
               == Qemu.VersionOf("qemu-img version 10.2.0", true), "matching tools");
        Refuse<InvalidDataException>(() => Qemu.VersionOf("QEMU emulator version 7.2.0", false), "unsupported QEMU");
        var env = Qemu.EnvironmentFor("trusted", "windows", "session");
        Assert(env["PATH"].StartsWith("trusted;") && env["HOME"] == "session" &&
               !env.ContainsKey("QEMU_AUDIO_DRV") && !env.ContainsKey("HTTP_PROXY"), "minimal environment");
    }

    static void Sessions(string output)
    {
        Session Case(string name)
        {
            var root = Directory.CreateDirectory(Path.Combine(output, name));
            return new(root.FullName, root.CreateSubdirectory("run").FullName, GuestRelease.Default);
        }
        var ok = Case("clean");
        ok.Begin();
        Refuse<IOException>(ok.Begin, "one active session");
        ok.Finish(0, () => { });
        Assert(File.Exists(Path.Combine(ok.Scratch, "finished.json")) &&
               !File.Exists(Path.Combine(ok.Root, "Active.json")), "clean closure");
        var blocked = Case("unknown");
        blocked.Begin();
        Refuse<InvalidDataException>(() => blocked.Finish(0, () => throw new InvalidDataException()), "pending check");
        Assert(File.Exists(Path.Combine(blocked.Root, "Active.json")), "preserve unknown session");
        var refused = Case("refused");
        refused.Begin();
        refused.NotStarted(5);
        Assert(File.Exists(Path.Combine(refused.Scratch, "refused.json")) &&
               !File.Exists(Path.Combine(refused.Root, "Active.json")), "known not started");
        var failed = Case("failure");
        failed.Begin();
        failed.Finish(1, () => { });
        Assert(File.Exists(Path.Combine(failed.Scratch, "failed.json")) &&
               File.Exists(Path.Combine(failed.Scratch, "exit.json")), "known failure preserved");
        foreach (var prior in GuestRelease.All.Where(pin => pin != GuestRelease.Default))
        {
            var shared = Directory.CreateDirectory(Path.Combine(output, "shared-" + prior.Release));
            var previous = new Session(shared.FullName, shared.CreateSubdirectory("previous").FullName, prior, prior.Release);
            var next = new Session(shared.FullName, shared.CreateSubdirectory("next").FullName,
                                   GuestRelease.Default, GuestRelease.Default.Release);
            previous.Begin();
            Refuse<IOException>(next.Begin, "new release cannot bypass another release's Active.json");
            previous.Finish(0, () => { });
            next.Begin();
            next.Finish(0, () => { });
            Assert(File.Exists(Path.Combine(previous.Scratch, "finished.json")) &&
                   File.Exists(Path.Combine(next.Scratch, "finished.json")) &&
                   !File.Exists(Path.Combine(shared.FullName, "Active.json")),
                   "explicit version transition only after observed close and profile verification");
        }
        var retained = Directory.CreateDirectory(Path.Combine(output, "shared-unknown"));
        var unconfirmed = new Session(retained.FullName, retained.CreateSubdirectory("unconfirmed").FullName,
                                      GuestRelease.Default, GuestRelease.Default.Release);
        unconfirmed.Begin();
        string marker = Path.Combine(retained.FullName, "Active.json");
        string original = File.ReadAllText(marker);
        Refuse<InvalidDataException>(() => unconfirmed.Finish(0, () => throw new InvalidDataException()),
                                      "profile verification failure remains unresolved across versions");
        var oldVersion = new Session(retained.FullName, retained.CreateSubdirectory("old").FullName,
                                     GuestRelease.All[0], GuestRelease.All[0].Release);
        Refuse<IOException>(oldVersion.Begin, "switching to an older version cannot bypass unresolved new session");
        Assert(File.ReadAllText(marker) == original, "cross-version refusal preserves the original marker");
    }

    static void Pulses(string output)
    {
        Assert(Marshal.SizeOf<ForwardRow>() == 104 && Marshal.OffsetOf<ForwardTable>("First") == 8,
               "Windows route table ABI");
        Assert(Marshal.SizeOf<InterfaceRow>() == 1352 && Marshal.OffsetOf<InterfaceRow>("OperStatus") == 1156,
               "Windows interface table ABI");
        var up = new InterfaceRow { Luid = 52, Index = 3, Type = 6, OperStatus = 1, AdminStatus = 1, MediaConnectState = 1 };
        var row = new ForwardRow { Family = 2, Index = 3, Luid = 52, ValidLifetime = 100 };
        Assert(row.Eligible(up) && (row with { Family = 23 }).Eligible(up), "v4/v6");
        Assert(!(row with { Family = 25 }).Eligible(up) && !(row with { Index = 0 }).Eligible(up) &&
               !(row with { Index = 4 }).Eligible(up) && !(row with { Luid = 53 }).Eligible(up), "adapter mismatch");
        Assert(!(row with { Loopback = 1 }).Eligible(up) && !(row with { PrefixLength = 8 }).Eligible(up) &&
               !(row with { ValidLifetime = 0 }).Eligible(up), "loopback, non-default and expired");
        Assert((row with { Immortal = 1, ValidLifetime = 0 }).Eligible(up), "permanent default");
        Assert(!row.Eligible(up with { Type = 24 }) && !row.Eligible(up with { OperStatus = 2 }) &&
               !row.Eligible(up with { AdminStatus = 2 }) && !row.Eligible(up with { MediaConnectState = 2 }),
               "ignore loopback and unusable interfaces");
        Assert(row.Eligible(up with { Type = 131, MediaConnectState = 0 }),
               "an operational tunnel can have unknown media state");
        var pulse = new HostPulse();
        var frames = new List<object>();
        void Frame(int ms, int revision, bool connected, int generation, bool flag, bool live, int sleep = 0)
        {
            var sample = new PathSample(ms, ms - sleep, revision, connected);
            string frame = Encoding.ASCII.GetString(pulse.Next(sample, false)!);
            Assert(frame == $"YNX1 {frames.Count + 1} {generation} {ms} {(flag ? 1 : 0)}\n", "wire frame " + ms);
            frames.Add(new { frame, guestNowMs = ms, live });
        }
        Frame(10000, 0, true, 1, true, false);
        Frame(10400, 0, true, 1, true, true);
        Frame(10800, 1, true, 2, false, false);
        Frame(11200, 1, true, 2, true, false);
        Frame(11600, 1, true, 2, true, true);
        Assert(pulse.Next(new(12000, 12000, 1, true), true) == null, "one pending heartbeat only");
        Frame(12400, 1, true, 3, false, false);
        Frame(12800, 1, true, 3, true, false);
        Frame(13200, 1, true, 3, true, true);
        Frame(13600, 2, false, 4, false, false);
        Frame(14000, 2, false, 4, false, false);
        Frame(14400, 3, true, 5, false, false);
        Frame(14800, 3, true, 5, true, false);
        Frame(15200, 3, true, 5, true, true);
        Frame(16600, 3, true, 6, false, false, 1000);
        Frame(17000, 3, true, 6, true, false, 1000);
        Frame(17400, 3, true, 6, true, true, 1000);
        Frame(19400, 3, true, 7, false, false, 1000);
        Frame(19800, 3, true, 7, true, false, 1000);
        Frame(20200, 3, true, 7, true, true, 1000);
        Refuse<InvalidDataException>(() => pulse.Next(new(0, 0, 0, true), false), "missing clock");
        using var file = new FileStream(Path.Combine(output, "frames.json"), FileMode.CreateNew, FileAccess.Write);
        JsonSerializer.Serialize(file, frames);
    }

    // Opt-in Windows-only smoke check. Run this test executable itself as
    // the pipe sink. No device, actual guest, browser profile or QEMU needed.
    static int Receive()
    {
        if (!Console.IsInputRedirected || Environment.GetEnvironmentVariable("YNX_PIPE_TEST_PARENT") != null) return 3;
        var work = Task.Run(() =>
        {
            using var reader = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
            for (int seq = 1; seq <= 3; seq++)
                if (!Regex.IsMatch(reader.ReadLine() ?? "", "^YNX1 " + seq + @" [1-9]\d* [1-9]\d* [01]$")) return 4;
            return 0;
        });
        return work.Wait(TimeSpan.FromSeconds(15)) ? work.Result : 5;
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static void NativePipe(string output)
    {
        var executable = Environment.ProcessPath!;
        string[] args = Path.GetFileName(executable).Equals("dotnet.exe", StringComparison.OrdinalIgnoreCase)
            ? [typeof(Checks).Assembly.Location, "--pipe-sink"] : ["--pipe-sink"];
        using var gate = new FileStream(Path.Combine(output, "check.lock"), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
        using var route = new WindowsPath();
        _ = route.Read();
        Assert(route.LastState != "unavailable", "native route observer returned an explicit local state");
        Environment.SetEnvironmentVariable("YNX_PIPE_TEST_PARENT", "parent-only", EnvironmentVariableTarget.Process);
        var env = Qemu.EnvironmentFor(Path.GetDirectoryName(executable)!, Path.GetDirectoryName(Environment.SystemDirectory)!, output);
        var session = new Session(output, output, GuestRelease.Default);
        uint exit = GuestProcess.Run(executable, args, env, session, gate, route);
        session.Finish(exit, () => { });
        Assert(exit == 0, "Windows child pipe and path observation");
    }

    static int Main(string[] args)
    {
        if (args is ["--pipe-sink"]) return Receive();
        if (args is ["--verify-media-pair", var key, var debian, var offline])
        {
            VerifyMediaPair(key, debian, offline);
            return 0;
        }
        if (args is ["--inspect-ppm", var release]) return InspectFrame(release);
        bool windows = args.Contains("--windows-pipe");
        string[] files = args.Where(v => v != "--windows-pipe").ToArray();
        if (files.Length is < 1 or > 3 || !Path.IsPathFullyQualified(files[0]) || Path.Exists(files[0]))
            throw new ArgumentException("Supply a new absolute test directory and optionally the original approved Build.json and matching tar for layout checks.");
        string output = Directory.CreateDirectory(files[0]).FullName;
        var pin = Inputs(files.Length >= 2 ? files[1] : null);
        ReleaseChecks();
        SetupFlowChecks();
        OfflineChecks(files.Length == 3 ? files[2] : null, pin);
        StorageAndArguments(output);
        ProbeChecks();
        DesktopChecks();
        Sessions(output);
        Pulses(output);
        if (windows)
        {
            if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) throw new PlatformNotSupportedException();
            NativePipe(output);
        }
        Console.WriteLine($"PASS {assertions} assertions. Original receipt={files.Length >= 2}. Native pipe={windows}. VM launched=False.");
        return 0;
    }
}
