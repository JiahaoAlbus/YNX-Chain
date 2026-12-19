using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text.Json;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
namespace YNXBrowser.VM;

internal static class Program
{
    const string Help = """
        YNX Browser VM · Windows QA2 · Debian ARM64 81.17
        self-check
        verify --record FILE --image QCOW2 --template QCOW2
        probe --output NEW_DIR --allow-tcg --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
            [--record FILE --image QCOW2 --template QCOW2]
        desktop --output NEW_DIR --record FILE --image QCOW2 --template QCOW2 --allow-tcg
            --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
        run --record FILE --image QCOW2 --template QCOW2 --allow-tcg
            --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
        Use absolute local paths and your previously verified QEMU installation.
        Requires qemu-system-aarch64.exe, qemu-img.exe, SDL, user networking and
        a matching EDK2 or approved AAVMF pair. No downloads.
        TCG software emulation may be slow on both x64 and ARM64.
        Ctrl+Alt+0 -> 关闭虚拟机   Ctrl+Alt+2 -> Tor   Ctrl+Alt+3 -> Nym
        """;
    static string phase = "arguments";

    static int Main(string[] args)
    {
        if (args is ["--help"]) { Console.WriteLine(Help); return 0; }
        try
        {
            bool self = args is ["self-check"];
            var options = self ? null : Options.Parse(args);
            if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041) ||
                RuntimeInformation.ProcessArchitecture is not (Architecture.X64 or Architecture.Arm64))
                throw new PlatformNotSupportedException();
            if (self) return SelfCheck();
            return Execute(options!);
        }
        catch (Exception e)
        {
            string reason = e switch
            {
                ArgumentException when phase == "arguments" => e.Message + Environment.NewLine + Help,
                InvalidDataException or TimeoutException => e.Message,
                PlatformNotSupportedException => "Requires 64-bit Windows 10 2004 or later.",
                UnauthorizedAccessException => "Check local ownership and permissions. Do not run as administrator.",
                Win32Exception native => "Windows error " + native.NativeErrorCode,
                JsonException or KeyNotFoundException => "Input metadata was missing or invalid.",
                IOException => "Local file or device unavailable. Check permissions, storage and other sessions.",
                _ => e.GetType().Name
            };
            Console.Error.WriteLine($"YNX VM stopped during {phase}. {reason}");
            return phase == "arguments" ? 2 : 1;
        }
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static int SelfCheck()
    {
        phase = "installed launcher self-check";
        RuntimeInputs.NativeArchitecture();
        using var own = Storage.Input(Environment.ProcessPath!);
        RuntimeInputs.NativeTool(own, RuntimeInformation.OSArchitecture);
        using var observer = new WindowsPath();
        var frame = new HostPulse().Next(observer.Read(), false);
        Guest.Require(frame is { Length: > 0 and <= 96 } && frame[^1] == 10, "No native host pulse.");
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            schema = "ynx-windows-vm-self-v1", guest = Guest.Version,
            architecture = RuntimeInformation.OSArchitecture.ToString(), launcherSHA256 = Guest.Hash(own),
            nativePathObservation = true, launchedQemu = false, networkRequested = false
        }));
        return 0;
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static int Execute(Options options)
    {
        phase = "sealed input verification";
        using var receipt = options.Record == null ? null : Storage.Input(options.Record);
        using var image = options.Image == null ? null : Storage.Input(options.Image);
        using var template = options.Template == null ? null : Storage.Input(options.Template);
        if (receipt != null && image != null && template != null)
        {
            Guest.Verify(receipt, image, template);
            Console.WriteLine("Debian ARM64 81.17 系统盘和新资料盘模板的 SHA-256 校验通过。");
        }
        else Guest.Require(options.Mode == Operation.Probe, "All sealed inputs are required.");
        if (options.Mode == Operation.Verify) return 0;

        phase = "local QEMU and EDK2 inputs";
        string bin = Storage.Local(options.QemuRoot!, true);
        Guest.Require(bin.Length > 3 && !bin.Contains(';'), "Select the installed QEMU program directory.");
        using var vm = Storage.Input(Path.Combine(bin, "qemu-system-aarch64.exe"));
        using var img = Storage.Input(Path.Combine(bin, "qemu-img.exe"));
        using var code = Storage.Input(options.Code!);
        using var variables = Storage.Input(options.Variables!);
        RuntimeInputs.NativeArchitecture();
        RuntimeInputs.NativeTool(vm, RuntimeInformation.OSArchitecture);
        RuntimeInputs.NativeTool(img, RuntimeInformation.OSArchitecture);
        string firmware = RuntimeInputs.Firmware(bin, code.Name, variables.Name, code.Length, variables.Length);
        var codeHash = Guest.Hash(code);
        var varsHash = Guest.Hash(variables);
        Guest.Require(codeHash != varsHash, "EDK2 code and writable variables must differ.");

        if (options.Mode is Operation.Probe or Operation.Desktop)
        {
            phase = "disconnected TCG and optional sealed input checks";
            string destination = options.Output!;
            Guest.Require(Path.IsPathFullyQualified(destination) && !Path.Exists(destination),
                          "Use a new absolute probe output directory.");
            var leaf = Path.GetFileName(destination);
            Guest.Require(leaf.Length is > 0 and <= 96 && leaf.All(c => char.IsAsciiLetterOrDigit(c) ||
                          c is '-' or '_'), "Use a simple new probe folder name.");
            string test = Storage.Folder(Path.GetDirectoryName(destination)!, leaf, fresh: true);
            var minimal = Qemu.EnvironmentFor(bin, Path.GetDirectoryName(Environment.SystemDirectory)!, test);
            var hostVersion = Qemu.Capabilities(vm.Name, img.Name, minimal);
            var tools = new {
                version = hostVersion.ToString(), host = RuntimeInformation.OSArchitecture.ToString(),
                vmSHA256 = Guest.Hash(vm), imgSHA256 = Guest.Hash(img),
                firmware, firmwareCodeSHA256 = codeHash, firmwareVarsSHA256 = varsHash
            };
            Session.Receipt(Path.Combine(test, "tools.json"), tools);
            using var checkedInputs = new DiskLease(test, test);
            HeadlessProbe.Execute(vm.Name, img.Name, test, minimal, checkedInputs.Resolve(code, codeHash, ".fd"),
                                  variables, varsHash, checkedInputs, image, template, options.Mode == Operation.Desktop);
            return 0;
        }
        if (image == null || template == null || receipt == null)
            throw new InvalidDataException("Real guest inputs required.");

        phase = "private session storage";
        var root = Storage.Folder(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YNXBrowserVM");
        using var gate = Storage.Lock(root);
        string profiles = Path.Combine(root, "Profiles-v1.qcow2");
        bool first = !Path.Exists(profiles);
        Storage.Resources(root, variables.Length + (first ? template.Length : 0));
        string run = "run-" + Guid.NewGuid().ToString("N");
        string scratch = Storage.Folder(Storage.Folder(root, "sessions"), run, fresh: true);
        string nvram = Path.Combine(scratch, "Variables.fd");
        string overlay = Path.Combine(scratch, "Session.qcow2");
        var env = Qemu.EnvironmentFor(bin, Path.GetDirectoryName(Environment.SystemDirectory)!, scratch);

        phase = "QEMU capability checks";
        var version = Qemu.Capabilities(vm.Name, img.Name, env);
        Console.WriteLine($"QEMU {version} · ARM64 TCG 软件模拟，首次启动可能较慢。");
        phase = "read-only disk checks";
        using var diskLease = new DiskLease(root, scratch);
        var system = diskLease.Resolve(image, Guest.Image, ".qcow2");
        var blank = diskLease.Resolve(template, Guest.Template, ".qcow2");
        var uefi = diskLease.Resolve(code, codeHash, ".fd");
        Storage.Resources(root, variables.Length + (first ? template.Length : 0));
        Qemu.VerifyDisk(img.Name, system, true, env);
        Qemu.VerifyDisk(img.Name, blank, false, env);
        if (first) Copies.New(template, profiles, Guest.Template);
        void CheckProfiles()
        {
            using var file = Storage.Input(profiles, privateFile: true);
            Guest.Require(Guest.ValidateHeader(file, false) == Guest.ValidateHeader(template, false),
                          "The existing profile does not match the sealed profile geometry. It has been preserved.");
            Qemu.VerifyDisk(img.Name, file.Name, false, env);
        }
        CheckProfiles();
        phase = "private system overlay";
        Copies.New(variables, nvram, varsHash);
        Qemu.CreateOverlay(img.Name, system, overlay, env);
        string Name(string path) => DiskNames.Argument(scratch, path);
        var args = Qemu.Arguments(Name(uefi), Name(nvram), Name(overlay), Name(profiles));
        Qemu.Line(vm.Name, args);

        phase = "HostPulse startup";
        using var path = new WindowsPath();
        _ = path.Read();
        Session.Receipt(Path.Combine(scratch, "inputs.json"), new
        {
            guest = Guest.Version, imageSHA256 = Guest.Image, applicationDebSHA256 = Guest.Deb,
            templateSHA256 = Guest.Template, profileSchema = 1, recordSHA256 = Guest.Hash(receipt),
            qemuVersion = version.ToString(), qemuSHA256 = Guest.Hash(vm), imageToolSHA256 = Guest.Hash(img),
            firmware, firmwareCodeSHA256 = codeHash, firmwareVarsSHA256 = varsHash, acceleration = "tcg",
            networkProof = "local route observation only"
        });
        Storage.Resources(root, 0);
        var session = new Session(root, scratch);
        phase = "virtual machine session";
        Console.WriteLine("请保留本窗口。进入虚拟机后按 Ctrl+Alt+2 打开 Tor，Ctrl+Alt+3 打开 Nym。");
        Console.WriteLine("连接状态以虚拟机内的实际检查为准。结束时按 Ctrl+Alt+0，选择关闭虚拟机。");
        uint exit = GuestProcess.Run(vm.Name, args, env, session, gate, path);
        phase = "profile verification after exit";
        session.Finish(exit, CheckProfiles);
        Guest.Require(exit == 0, "QEMU exited abnormally. The session and profile are preserved for review.");
        Console.WriteLine("虚拟机已退出，资料盘完整性检查通过。");
        return 0;
    }
}
