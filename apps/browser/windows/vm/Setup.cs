using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace YNXBrowser.VM;

[SupportedOSPlatform("windows10.0.19041")]
internal static class Setup
{
    internal static string LocalData
    {
        get
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            // Do not combine an empty known folder with a relative media name:
            // that would consult the process working directory on first run.
            Guest.Require(Path.IsPathFullyQualified(local),
                          "Windows 无法定位当前用户的本地应用数据目录。请先检查当前账户是否正常登录。");
            return Storage.Local(local, true);
        }
    }

    internal static string DiagnosticOutput(string destination)
    {
        Guest.Require(Path.IsPathFullyQualified(destination),
                      "Use a new absolute probe output directory.");
        var leaf = Path.GetFileName(destination);
        Guest.Require(leaf.Length is > 0 and <= 96 && leaf.All(c => char.IsAsciiLetterOrDigit(c) ||
                      c is '-' or '_'), "Use a simple new probe folder name.");
        return Storage.Folder(Path.GetDirectoryName(destination)!, leaf, fresh: true);
    }

    // No user profile or active-session marker is accessed by an import.
    // A diagnostic import uses only its own new, private output tree.
    internal static (GuestRelease Pin, string Folder) Install(string path, string? diagnostic = null, GuestRelease? expected = null)
    {
        using var archive = Storage.Input(path);
        if (expected != null)
            Guest.Require(archive.Length == expected.MediaForPath(path).Bytes,
                          "文件格式或版本不匹配。请选与版本对应的原包，勿解压或更改扩展名。");
        // Keep CLI malformed-media failures at the ordinary verification stage.
        // Do not read a full package or create a directory when elevated.
        OfflineMedia.CheckLength(archive, expected);
        Storage.RequireOrdinaryUser();
        // On an explicit normal import the destination volume and required
        // space are already known. Check before hashing the entire medium,
        // without creating a folder or trusting the selected file.
        if (expected != null && diagnostic == null)
            Storage.Resources(LocalData, expected.Bytes, importing: true);
        string? stage = null, target = null;
        var release = OfflineMedia.Install(archive, selected =>
        {
            var root = diagnostic ?? Storage.Folder(LocalData, "YNXBrowserVM");
            target = Path.Combine(root, selected.FolderName);
            Guest.Require(!Path.Exists(target), "This media already exists. Use open to verify and start it. Nothing was replaced.");
            // Space can change during verification. Always check again on
            // the actual target before creating a staging directory.
            Storage.Resources(root, selected.Bytes, importing: diagnostic == null);
            stage = Storage.Folder(root, "import-" + Guid.NewGuid().ToString("N"), fresh: true);
            return stage;
        }, expected);
        // Only a fully checked directory becomes visible. Do not delete a
        // partial import or replace a target published by another process.
        Directory.Move(stage!, target!);
        return (release, Storage.Existing(target!));
    }

    internal static bool Present(GuestRelease pin) =>
        Storage.Present(Path.Combine(LocalData, "YNXBrowserVM", pin.FolderName), true);

    static (string Record, string Image, string Template) MediaPaths(GuestRelease selected, string? isolated = null)
    {
        string media = isolated ?? Storage.Existing(Path.Combine(
            Storage.Existing(Path.Combine(LocalData, "YNXBrowserVM")), selected.FolderName));
        return (Path.Combine(media, "release.json"), Path.Combine(media, "Browser.qcow2"),
                Path.Combine(media, "EmptyProfiles.qcow2"));
    }

    internal static Options Installed(Options options, (GuestRelease Pin, string Folder)? isolated = null)
    {
        var selected = isolated?.Pin ?? GuestRelease.SelectInstalled(options.GuestVersion, Present);
        var media = MediaPaths(selected, isolated?.Folder);
        return options with
        {
            GuestVersion = selected.Release,
            Record = media.Record,
            Image = media.Image,
            Template = media.Template
        };
    }

    // Both checks use the private files of the exact installed version. The
    // picker needs only the record and disk lengths. The explicit read-only
    // command verifies the two disks on the same handles, independently of Open.
    internal static void InspectInputs(GuestRelease pin) => ReadInstalled(pin, verifyDisks: false);
    internal static void CheckInstalled(GuestRelease pin) => ReadInstalled(pin, verifyDisks: true);

    static void ReadInstalled(GuestRelease pin, bool verifyDisks)
    {
        Storage.RequireOrdinaryUser();
        var selected = GuestRelease.SelectInstalled(pin.Release, Present);
        InstalledInputs.Check(pin, MediaPaths(selected), path => Storage.Input(path, true), verifyDisks);
    }

    // No executable discovery through PATH, file associations or download
    // folders. Explicitly selected installation only. Never select AAVMF
    // silently or pair one installation's variables with a different CODE.
    internal static (string Code, string Variables) Firmware(string bin)
    {
        return RuntimeInputs.FindPair(bin, path => Storage.Present(path));
    }

    internal static string CheckedToolDirectory(string selected, bool exact)
    {
        string root = Storage.Local(selected, true);
        Guest.Require(root.Length > 3 && !root.Contains(';'), "请选择本地固定磁盘上的 QEMU 安装目录。");
        // A displayed default is already the directory containing the pair.
        // If its files disappear, do not even inspect replacement children.
        string bin = exact ? root : RuntimeInputs.ToolDirectory(root, path => Storage.Present(path));
        foreach (var leaf in new[] { "qemu-system-aarch64.exe", "qemu-img.exe" })
        {
            using var file = Storage.Input(Path.Combine(bin, leaf));
            try { RuntimeInputs.NativeTool(file, RuntimeInformation.OSArchitecture); }
            catch (Exception error) when (error is BadImageFormatException or InvalidDataException)
            {
                throw new InvalidDataException($"{leaf} 不是适用于本机 {RuntimeInformation.OSArchitecture} 的 Windows 控制台程序。");
            }
        }
        return bin;
    }

    internal static HostRuntime CheckedRuntime(string bin, string codePath, string varsPath)
    {
        using var vm = Storage.Input(Path.Combine(bin, "qemu-system-aarch64.exe"));
        using var img = Storage.Input(Path.Combine(bin, "qemu-img.exe"));
        using var code = Storage.Input(codePath);
        using var variables = Storage.Input(varsPath);
        RuntimeInputs.NativeTool(vm, RuntimeInformation.OSArchitecture);
        RuntimeInputs.NativeTool(img, RuntimeInformation.OSArchitecture);
        RuntimeInputs.Firmware(bin, code.Name, variables.Name, code.Length, variables.Length);
        return new HostRuntime(bin, code.Name, variables.Name, RuntimeReview.Read(vm, img, code, variables));
    }

    static string? ReadPath(string label, string? suggested = null)
    {
        Console.WriteLine(label);
        if (suggested != null) Console.WriteLine("按回车使用 " + suggested);
        Console.Write("> ");
        string? answer = Console.ReadLine()?.Trim();
        if (answer is null or "0") return null;
        if (answer.Length == 0) return suggested;
        if (answer.Length >= 2 && answer[0] == '"' && answer[^1] == '"') return answer[1..^1];
        return answer;
    }

    internal static Options? Interactive()
    {
        RuntimeInputs.NativeArchitecture();
        Console.WriteLine("YNX Browser VM · Windows QA32 · Debian ARM64");
        if (RuntimeInformation.OSArchitecture == Architecture.Arm64)
            Console.WriteLine("Windows 11 ARM64 为实验性支持，需要原生 ARM64 工具。");
        Console.WriteLine("本窗口可安装本地离线包或启动虚拟机。输入 0 退出。");
        var selected = GuestRelease.Default;
        if (GuestRelease.All.Count > 1)
        {
            foreach (var item in GuestRelease.All)
                Console.WriteLine($"  {item.Release}  {(Present(item) ? "已安装，启动前重新核对" : "待导入")}");
            Console.WriteLine("输入要打开或安装的完整发行号。版本共用当前用户的同一资料盘。");
            string? choice = Console.ReadLine()?.Trim();
            if (string.IsNullOrEmpty(choice) || choice == "0") return null;
            selected = GuestRelease.Named(choice);
        }
        if (!Present(selected))
        {
            Console.WriteLine($"首次使用将校验并安装 {selected.Version} 来宾系统和空白模板，保留已有资料。");
            var nearby = Path.Combine(AppContext.BaseDirectory, selected.Name);
            if (!Storage.Present(nearby) && selected.Installer is { } deb)
                nearby = Path.Combine(AppContext.BaseDirectory, deb.Name);
            string? input = ReadPath("请粘贴 " + selected.Choices + " 的完整路径，不用解压。",
                                     Storage.Present(nearby) ? nearby : null);
            if (input == null) return null;
            Console.WriteLine($"正在校验离线包和磁盘，首次导入约需 {1 + selected.Bytes / 1048576} MiB……");
            Install(input, expected: selected);
            Console.WriteLine("来宾已安装。以后直接打开本程序即可。");
        }
        Console.WriteLine("选中的发行号为 " + selected.Release);
        string candidate = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "qemu");
        bool present = Path.IsPathFullyQualified(candidate) &&
                       Storage.Present(Path.Combine(candidate, "qemu-system-aarch64.exe")) &&
                       Storage.Present(Path.Combine(candidate, "qemu-img.exe"));
        Console.WriteLine("请先按 SUPPLY.md 核对原生 QEMU 安装来源及其依赖。本程序不下载软件。");
        if (!present)
        {
            var approved = QemuSupply.Reviewed(RuntimeInformation.OSArchitecture);
            approved.Describe();
            Console.WriteLine("如需核对已有安装包，请在 PowerShell 使用 verify-qemu --installer 加本机完整路径。");
        }
        string? bin = ReadPath("请粘贴已核实的 QEMU 程序目录。仅安装来宾时输入 0。", present ? candidate : null);
        if (bin == null) return null;
        Console.WriteLine("将从以下目录运行 QEMU。请确认你信任这套本机程序及其固件。");
        Console.WriteLine(Storage.Local(bin, true));
        Console.WriteLine("按 1 使用 TCG 软件模拟并启动，其他输入退出。首次启动可能较慢。");
        if (Console.ReadLine()?.Trim() != "1") return null;
        return Options.Parse(["open", "--guest", selected.Release, "--qemu-dir", bin, "--allow-tcg"]);
    }
}
