using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text.Json;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
namespace YNXBrowser.VM;

internal static class Program
{
    const string Help = """
        YNX Browser VM · Windows QA29 · Debian ARM64
        Double-click or use gui for native file/folder dialogs. No automatic downloads.
        gui
        self-check
        qemu-source
        verify-qemu --installer LOCAL_FILE
        verify --bundle ORIGINAL_MEDIA [--expect-release FULL_VERSION]
        install --bundle ORIGINAL_MEDIA [--expect-release FULL_VERSION]
        open [--guest VERSION] --qemu-dir DIR --allow-tcg [--firmware-code FILE --firmware-vars FILE]
        desktop|probe --bundle ORIGINAL_MEDIA [--expect-release FULL_VERSION] --output NEW_DIR --qemu-dir DIR --allow-tcg
            [--firmware-code FILE --firmware-vars FILE]
        verify --record FILE --image QCOW2 --template QCOW2
        probe --output NEW_DIR --allow-tcg --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
            [--record FILE --image QCOW2 --template QCOW2]
        desktop --output NEW_DIR --record FILE --image QCOW2 --template QCOW2 --allow-tcg
            --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
        run --record FILE --image QCOW2 --template QCOW2 --allow-tcg
            --qemu-dir DIR --firmware-code FILE --firmware-vars FILE
        ORIGINAL_MEDIA is a reviewed .tar, or the original Linux desktop .deb for 81.33.1.1, 81.34.1.1, 81.35.1.1, 81.36.1.1, 81.37.1.1, 81.38.1.1, 81.39.1.1 or 81.40.1.1.
        Use absolute local paths and your previously verified QEMU installation.
        Requires qemu-system-aarch64.exe, qemu-img.exe, SDL, user networking and
        a matching EDK2 or approved AAVMF pair. No downloads.
        TCG software emulation may be slow on both x64 and ARM64.
        Ctrl+Alt+0 -> 返回选择页，选择关闭虚拟机   Ctrl+Alt+2 -> Tor   Ctrl+Alt+3 -> Nym
        """;
    static string phase = "arguments";

    [STAThread]
    static int Main(string[] args)
    {
        if (args is ["--help"]) { Console.WriteLine(Help); return 0; }
        bool interactive = args.Length == 0 || args is ["gui"];
        try
        {
            bool self = args is ["self-check"];
            bool supply = args is ["qemu-source"] or ["verify-qemu", "--installer", _];
            var options = self || interactive || supply ? null : Options.Parse(args);
            if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041) ||
                RuntimeInformation.ProcessArchitecture is not (Architecture.X64 or Architecture.Arm64))
                throw new PlatformNotSupportedException();
            if (self) return SelfCheck();
            if (supply)
            {
                phase = "QEMU installer digest";
                RuntimeInputs.NativeArchitecture();
                var reviewed = QemuSupply.Reviewed(RuntimeInformation.OSArchitecture);
                if (args.Length == 1) reviewed.Describe();
                else
                {
                    using var file = Storage.Input(args[2]);
                    reviewed.Check(file);
                    Console.WriteLine(reviewed.Name + " SHA-256 / SHA-512 OK");
                    Console.WriteLine("仅确认原文件摘要。请继续按 Windows 正常流程审核并安装。");
                }
                return 0;
            }
            if (interactive) return Graphical();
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
            if (interactive)
            {
                Console.WriteLine("请查看上面的原因和 SUPPLY.md。按回车退出。");
                Console.ReadLine();
            }
            return phase == "arguments" ? 2 : 1;
        }
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static int Graphical()
    {
        RuntimeInputs.NativeArchitecture();
        var dialogs = new NativeSetupDialogs();
        CompletedLaunch? requested = null;
        while (true)
        {
            CompletedLaunch? completed = null;
            string message;
            try
            {
                phase = "local application data";
                _ = Setup.LocalData;
                phase = "graphical version selection";
                var same = requested;
                requested = null; // consume once, including cancellation and failure
                var selected = same == null
                    ? SetupFlow.Prepare(dialogs, Setup.Present, (path, expected) =>
                      {
                          Setup.Install(path, expected: expected);
                      }, step => phase = step)
                    : SetupFlow.ReviewSame(dialogs, same, Setup.Present, step => phase = step);
                if (selected == null) return 0;
                Console.WriteLine("已明确同意本次 TCG 启动。请保留本启动器窗口，在来宾按 Ctrl+Alt+0 返回选择页，再点“关闭虚拟机”并确认。");
                // Execute returns only after QEMU exit and the profile check.
                // A failed, cancelled or unresolved session offers no shortcut.
                int exit = Execute(selected);
                completed = CompletedLaunch.AfterExit(selected, exit);
                message = "虚拟机已退出，资料盘完整性检查通过。";
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"YNX VM stopped during {phase}. {error.GetType().Name}");
                string detail = error switch
                {
                    InvalidDataException or TimeoutException => error.Message,
                    UnauthorizedAccessException when phase is "original archive selection" or
                        "read-only archive selection" or "read-only archive verification" =>
                        "当前无法读取所选离线包。请保留原件，以未提权的普通 Windows 账户核对文件与目录的读取权限。",
                    UnauthorizedAccessException when phase == "local QEMU and firmware selection" =>
                        "请以未提权的普通 Windows 账户核对 QEMU 和固件的读取权限。已导入的系统会保留。",
                    IOException when phase == "read-only archive verification" && SelectionIssue.Busy(error) =>
                        "原包正被占用或锁定，只读核验未完成。本次未导入或启动，请等待写入结束后重新选择。",
                    IOException when phase is "original archive selection" or "read-only archive selection" or
                        "read-only archive verification" =>
                        "未能读取原包，请保留文件并检查本机磁盘和原件。本次未导入或启动。",
                    IOException when phase == "local QEMU and firmware selection" =>
                        "未能读取 QEMU 或固件，请检查本机磁盘和原件。已导入的系统会保留。",
                    UnauthorizedAccessException => "请使用未提权的普通 Windows 用户，核对本机目录权限，不要改用管理员启动。",
                    Win32Exception native => "Windows 错误 " + native.NativeErrorCode,
                    COMException native => "Windows 界面对话框错误 0x" + native.HResult.ToString("X8"),
                    IOException => "本地文件、磁盘或会话不可用。请保留现场，确认旧会话已正常退出。",
                    _ => error.GetType().Name
                };
                message = "阶段：" + phase + "\n" + detail +
                    "\n\n未自动重试或切换版本。固件配对、QEMU 来源及会话恢复说明见随包 SUPPLY.md / README.md。";
            }
            switch (NativeSetupDialogs.Again(completed, message))
            {
                case SessionAction.ReviewSame when completed != null: requested = completed; break;
                case SessionAction.Versions: requested = null; break;
                default: return completed == null ? 1 : 0;
            }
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
            schema = "ynx-windows-vm-self-v1", guest = GuestRelease.Default.Version,
            supportedGuests = GuestRelease.All.Select(pin => pin.Version).Distinct().ToArray(),
            supportedReleases = GuestRelease.All.Select(pin => pin.Release).ToArray(),
            localRouteState = observer.LastState,
            architecture = RuntimeInformation.OSArchitecture.ToString(), launcherSHA256 = Guest.Hash(own),
            nativePathObservation = true, launchedQemu = false, networkRequested = false
        }));
        return 0;
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static int Execute(Options options)
    {
        // Refuse elevation before reading a large guest or invoking any tools.
        // The same check remains in place on private directories and files.
        if (options.Run) Storage.RequireOrdinaryUser();
        string? diagnostic = null;
        bool installed = options.Mode == Operation.Open || options.Bundle != null;
        if (options.Bundle != null)
        {
            phase = "offline archive verification";
            var expected = GuestRelease.Exact(options.ExpectedRelease);
            if (options.Mode == Operation.Verify)
            {
                using var archive = Storage.Input(options.Bundle);
                var verified = OfflineMedia.Verify(archive, expected);
                Console.WriteLine($"{verified.Release} 离线包、系统盘和空资料盘已通过核对，未写入磁盘或运行 QEMU。");
                return 0;
            }
            RuntimeInputs.NativeArchitecture();
            if (options.Mode == Operation.Install)
            {
                var imported = Setup.Install(options.Bundle, expected: expected);
                Console.WriteLine($"{imported.Pin.Release} 来宾系统已安装，保留原有资料。双击本程序或使用 open 启动。");
                return 0;
            }
            Guest.Require(options.Mode is Operation.Desktop or Operation.Probe, "Invalid diagnostic mode.");
            diagnostic = Setup.DiagnosticOutput(options.Output!);
            options = Setup.Installed(options, Setup.Install(options.Bundle, diagnostic, expected));
        }
        else if (options.Mode == Operation.Open)
        {
            phase = "installed media";
            options = Setup.Installed(options);
        }
        phase = "sealed input verification";
        using var receipt = options.Record == null ? null : Storage.Input(options.Record, installed);
        using var image = options.Image == null ? null : Storage.Input(options.Image, installed);
        using var template = options.Template == null ? null : Storage.Input(options.Template, installed);
        var selected = installed ? GuestRelease.Named(options.GuestVersion!) : null;
        GuestRelease? release = null;
        string? revision = null;
        void CheckSealed()
        {
            phase = "sealed input verification";
            if (selected != null)
                Guest.Require(receipt != null && Guest.Hash(receipt) == selected.ReleaseHash, "Installed record changed.");
            if (receipt != null && image != null && template != null)
            {
                release = Guest.Verify(receipt, image, template, selected);
                revision = release.RevisionFor(Guest.Hash(receipt));
                Console.WriteLine($"Debian ARM64 {release.Version} 系统盘和新资料盘模板的 SHA-256 校验通过。");
            }
            else Guest.Require(options.Mode == Operation.Probe, "All sealed inputs are required.");
        }
        if (options.ConfirmedRuntime == null) CheckSealed();
        else Guest.Require(options.Mode == Operation.Open, "Unexpected graphical operation.");
        if (options.Mode == Operation.Verify) return 0;

        phase = "local QEMU and EDK2 inputs";
        string bin = Storage.Local(options.QemuRoot!, true);
        Guest.Require(bin.Length > 3 && !bin.Contains(';'), "Select the installed QEMU program directory.");
        using var vm = Storage.Input(Path.Combine(bin, "qemu-system-aarch64.exe"));
        using var img = Storage.Input(Path.Combine(bin, "qemu-img.exe"));
        var (codePath, varsPath) = options.Code == null ? Setup.Firmware(bin) : (options.Code, options.Variables!);
        using var code = Storage.Input(codePath);
        using var variables = Storage.Input(varsPath);
        RuntimeInputs.NativeArchitecture();
        RuntimeInputs.NativeTool(vm, RuntimeInformation.OSArchitecture);
        RuntimeInputs.NativeTool(img, RuntimeInformation.OSArchitecture);
        string firmware = RuntimeInputs.Firmware(bin, code.Name, variables.Name, code.Length, variables.Length);
        string codeHash = "", varsHash = "";
        RuntimeReview? heldReview = null;
        void CheckRuntime()
        {
            phase = "local QEMU and EDK2 inputs";
            codeHash = Guest.Hash(code);
            varsHash = Guest.Hash(variables);
            Guest.Require(codeHash != varsHash, "EDK2 code and writable variables must differ.");
            // Recheck the GUI decision on the four streams held open through
            // use, before any QEMU or profile action.
            heldReview = options.ConfirmedRuntime?.Recheck(vm, img, codeHash, varsHash);
        }
        if (options.ConfirmedRuntime != null)
            NativeSetupDialogs.WaitForWork("正在复核启动文件",
                "正在核对已导入的系统盘、空模板、QEMU 和固件。核对完成后才会按本次确认继续启动。",
                () => { CheckSealed(); CheckRuntime(); });
        else CheckRuntime();

        if (options.Mode is Operation.Probe or Operation.Desktop)
        {
            phase = "disconnected TCG and optional sealed input checks";
            string test = diagnostic ?? Setup.DiagnosticOutput(options.Output!);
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
                                  variables, varsHash, checkedInputs, image, template, release, revision, options.Mode == Operation.Desktop);
            return 0;
        }
        if (image == null || template == null || receipt == null || release == null)
            throw new InvalidDataException("Real guest inputs required.");

        phase = "private session storage";
        var root = Storage.Folder(Setup.LocalData, "YNXBrowserVM");
        using var gate = Storage.Lock(root);
        string profiles = Path.Combine(root, "Profiles-v1.qcow2");
        bool first = ProfileContract.BeforeOpen(root, profiles);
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
        var system = diskLease.Resolve(image, release.Image, ".qcow2");
        var blank = diskLease.Resolve(template, release.Template, ".qcow2");
        var uefi = diskLease.Resolve(code, codeHash, ".fd");
        Storage.Resources(root, variables.Length + (first ? template.Length : 0));
        Qemu.VerifyDisk(img.Name, system, true, env);
        Qemu.VerifyDisk(img.Name, blank, false, env);
        if (first) Copies.New(template, profiles, release.Template);
        void CheckProfiles()
        {
            using var file = Storage.Input(profiles, privateFile: true);
            Guest.Require(Guest.ValidateHeader(file, false) == Guest.ValidateHeader(template, false),
                          "The existing profile does not match the sealed profile geometry. It has been preserved.");
            Qemu.VerifyDisk(img.Name, file.Name, false, env);
        }
        CheckProfiles();
        ProfileContract.Remember(root);
        phase = "private system overlay";
        Copies.New(variables, nvram, varsHash);
        Qemu.CreateOverlay(img.Name, system, overlay, env);
        string Name(string path) => DiskNames.Argument(scratch, path);
        var args = Qemu.Arguments(Name(uefi), Name(nvram), Name(overlay), Name(profiles), release);
        Qemu.Line(vm.Name, args);

        phase = "HostPulse startup";
        using var path = new WindowsPath();
        _ = path.Read();
        Session.Receipt(Path.Combine(scratch, "inputs.json"), new
        {
            guest = release.Version, guestRelease = revision, imageSHA256 = release.Image, applicationDebSHA256 = release.Deb,
            templateSHA256 = release.Template, profileSchema = 1, systemBootIndex = 1, systemPciSlot = 7, recordSHA256 = Guest.Hash(receipt),
            // Graphical launches already measured these exact FileShare.Read
            // streams after consent. They remain held throughout the session.
            qemuVersion = version.ToString(), qemuSHA256 = heldReview?.SystemTool ?? Guest.Hash(vm),
            imageToolSHA256 = heldReview?.DiskTool ?? Guest.Hash(img),
            firmware, firmwareCodeSHA256 = codeHash, firmwareVarsSHA256 = varsHash, acceleration = "tcg",
            networkProof = "local route observation only"
        });
        Storage.Resources(root, 0);
        var session = new Session(root, scratch, release, revision);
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
