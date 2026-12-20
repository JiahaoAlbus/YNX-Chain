using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace YNXBrowser.VM;

[SupportedOSPlatform("windows10.0.19041")]
internal static class Setup
{
    static string LocalData => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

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
    internal static string Install(string path, string? diagnostic = null)
    {
        using var archive = Storage.Input(path);
        string? stage = null, target = null;
        OfflineMedia.Install(archive, () =>
        {
            var root = diagnostic ?? Storage.Folder(LocalData, "YNXBrowserVM");
            target = Path.Combine(root, OfflineMedia.FolderName);
            Guest.Require(!Path.Exists(target), "This media already exists. Use open to verify and start it. Nothing was replaced.");
            Storage.Resources(root, OfflineMedia.Bytes);
            stage = Storage.Folder(root, "import-" + Guid.NewGuid().ToString("N"), fresh: true);
            return stage;
        });
        // Only a fully checked directory becomes visible. Do not delete a
        // partial import or replace a target published by another process.
        Directory.Move(stage!, target!);
        return Storage.Existing(target!);
    }

    internal static Options Installed(Options options, string? diagnosticMedia = null)
    {
        string media = diagnosticMedia ?? Storage.Existing(Path.Combine(
            Storage.Existing(Path.Combine(LocalData, "YNXBrowserVM")), OfflineMedia.FolderName));
        return options with
        {
            Record = Path.Combine(media, "release.json"),
            Image = Path.Combine(media, "Browser.qcow2"),
            Template = Path.Combine(media, "EmptyProfiles.qcow2")
        };
    }

    // No executable discovery through PATH, file associations or download
    // folders. Explicitly selected installation only. Never select AAVMF
    // silently or pair one installation's variables with a different CODE.
    internal static (string Code, string Variables) Firmware(string bin)
    {
        return RuntimeInputs.FindPair(bin, path => Storage.Present(path));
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
        Console.WriteLine("YNX Browser VM · Windows QA3 · Debian ARM64 81.19");
        if (RuntimeInformation.OSArchitecture == Architecture.Arm64)
            Console.WriteLine("Windows 11 ARM64 为实验性支持，需要原生 ARM64 工具。");
        Console.WriteLine("本窗口可安装本地离线包或启动虚拟机。输入 0 退出。");
        var existing = Path.Combine(LocalData, "YNXBrowserVM", OfflineMedia.FolderName);
        if (!Storage.Present(existing, true))
        {
            Console.WriteLine("首次使用将校验并安装 81.19 来宾系统和空白模板，保留已有资料。");
            var nearby = Path.Combine(AppContext.BaseDirectory, OfflineMedia.Name);
            string? input = ReadPath("请粘贴 " + OfflineMedia.Name + " 的完整路径，不用解压。",
                                     Storage.Present(nearby) ? nearby : null);
            if (input == null) return null;
            Console.WriteLine("正在校验离线包和磁盘，首次导入需要约 760 MiB……");
            Install(input);
            Console.WriteLine("来宾已安装。以后直接打开本程序即可。");
        }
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
        return Options.Parse(["open", "--qemu-dir", bin, "--allow-tcg"]);
    }
}
