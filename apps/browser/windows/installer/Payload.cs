using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace YNXBrowser.Setup;

internal sealed record Entry(string Path, long Bytes, string SHA256);
internal sealed record Payload(string Version, string Rid, Entry[] Files)
{
    public const string ExpectedVersion = "0.4.3-windows-qa42";
    // Keep the old QA folders and shortcuts intact. These names are derived
    // from the accepted edition and RID only, never from a path in the ZIP.
    internal string InstallName => ExpectedVersion + "-" + Rid;
    internal string ShortcutName => "YNX Browser Windows QA 42 (" + Rid + ").lnk";

    // Windows on ARM can run an x64 setup, but the installed RouteVM pair
    // must match the host. Check both before reading or staging any payload.
    internal static string NativeRid(Architecture system, Architecture process)
    {
        static string Name(Architecture value) => value switch
        {
            Architecture.Arm64 => "ARM64",
            Architecture.X64 => "x64",
            _ => value.ToString()
        };

        string rid = system switch
        {
            Architecture.Arm64 => "win-arm64",
            Architecture.X64 => "win-x64",
            _ => throw new PlatformNotSupportedException(
                $"当前 Windows 架构为 {Name(system)}。本版仅支持 x64 和 ARM64。请联系发行方确认适用版本。")
        };
        if (process != system)
            throw new PlatformNotSupportedException(
                $"当前 Windows 为 {Name(system)}，安装器为 {Name(process)}。随包启动器需要与系统架构一致。\n" +
                "没有更改已安装版本、快捷方式或浏览资料。\n\n" +
                $"请向发行方获取 YNX-Browser-{ExpectedVersion}-{rid}.zip。\n" +
                "核对 SHA-256 后完整解压到新文件夹，再运行其中的 Install-YNXBrowserQA.exe。");
        return rid;
    }

    const string RoutePrefix = "RouteVM/";
    // Same fixed .NET 8.0.34 set as the standalone VM QA26 kit on both RIDs.
    const int RouteFileCount = 191;
    static readonly string[] RouteRequired =
    [
        "YNXBrowser.VM.exe", "YNXBrowser.VM.dll", "YNXBrowser.VM.deps.json", "YNXBrowser.VM.runtimeconfig.json",
        "createdump.exe", "coreclr.dll", "hostfxr.dll", "hostpolicy.dll", "LICENSE.TXT",
        "THIRD-PARTY-NOTICES.TXT", "README.md", "SUPPLY.md", "supply.json"
    ];

    static bool Reserved(string part)
    {
        string stem = part.Split('.')[0].ToUpperInvariant();
        return stem is "CON" or "PRN" or "AUX" or "NUL" ||
               (stem.Length == 4 && (stem[..3] is "COM" or "LPT") && char.IsAsciiDigit(stem[3]));
    }

    public static Payload Read(Stream manifest, string rid)
    {
        var data = JsonSerializer.Deserialize<Payload>(manifest, new JsonSerializerOptions
        {
            UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
        });
        if (data == null || data.Version != ExpectedVersion || data.Rid != rid ||
            rid is not ("win-x64" or "win-arm64") || data.Files == null || data.Files.Length is 0 or > 2000)
            throw new InvalidDataException("This is not the expected Windows QA payload.");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var launch = new HashSet<string>(StringComparer.Ordinal);
        foreach (var f in data.Files)
        {
            if (f == null || string.IsNullOrEmpty(f.Path) || f.Path.Length > 190 || f.Path.Split('/').Any(part =>
                part.Length == 0 || part.StartsWith('.') || part.EndsWith('.') || Reserved(part) ||
                part.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('.' or '-' or '_'))) ||
                !names.Add(f.Path) || f.Bytes < 0 || f.SHA256 == null || f.SHA256.Length != 64 ||
                !f.SHA256.All(char.IsAsciiHexDigit))
                throw new InvalidDataException("The installer manifest contains an invalid entry.");
            if (f.Path.Split('/')[0].Equals("RouteVM", StringComparison.OrdinalIgnoreCase))
            {
                if (!f.Path.StartsWith(RoutePrefix, StringComparison.Ordinal))
                    throw new InvalidDataException("The VM directory name is invalid.");
                string name = f.Path[RoutePrefix.Length..];
                if (name.Contains('/') || name.Contains("..") ||
                    !(RouteRequired.Contains(name) || name.EndsWith(".dll", StringComparison.Ordinal)) || !launch.Add(name))
                    throw new InvalidDataException("Unexpected VM launcher file.");
            }
        }
        foreach (string required in new[] { "YNXBrowser.exe", "YNXBrowser.dll", "WebView2Loader.dll", "coreclr.dll" })
            if (!names.Contains(required)) throw new InvalidDataException("The application is incomplete.");
        if (launch.Count != RouteFileCount || !RouteRequired.All(launch.Contains))
            throw new InvalidDataException("The matching VM launcher is incomplete.");
        return data;
    }

    public static void CheckDirectory(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("A redirected file or directory was encountered.");
    }

    static string Resolve(string root, string name, bool create)
    {
        CheckDirectory(root);
        var parts = name.Split('/');
        var path = root;
        foreach (string part in parts[..^1])
        {
            path = Path.Combine(path, part);
            if (create) Directory.CreateDirectory(path);
            CheckDirectory(path);
        }
        return Path.Combine(path, parts[^1]);
    }

    void CheckRouteFolder(string root)
    {
        CheckDirectory(root);
        string folder = Path.Combine(root, "RouteVM");
        CheckDirectory(folder);
        var expected = Files.Where(f => f.Path.StartsWith(RoutePrefix, StringComparison.Ordinal))
                            .Select(f => f.Path[RoutePrefix.Length..]).ToHashSet(StringComparer.Ordinal);
        foreach (var path in Directory.EnumerateFileSystemEntries(folder))
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Offline)) != 0 ||
                !expected.Remove(Path.GetFileName(path)))
                throw new InvalidDataException("The VM launcher directory contains an unapproved entry.");
        }
        if (expected.Count != 0) throw new InvalidDataException("Missing VM launcher files.");
    }

    static void Verify(string path, Entry entry)
    {
        CheckDirectory(path);
        using var stream = File.OpenRead(path);
        if (stream.Length != entry.Bytes ||
            !Convert.ToHexString(SHA256.HashData(stream)).Equals(entry.SHA256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("File verification failed: " + entry.Path);
    }

    public void VerifyInstalled(string target)
    {
        CheckRouteFolder(target);
        foreach (var f in Files) Verify(Resolve(target, f.Path, false), f);
    }

    internal static void RequireVacant(string path)
    {
        // A directory named *.lnk also blocks the shortcut, and a regular
        // file can occupy the installation path. Propagate inaccessible paths.
        try { _ = File.GetAttributes(path); }
        catch (FileNotFoundException) { return; }
        catch (DirectoryNotFoundException) { return; }
        throw new IOException("An existing item occupies this installation or shortcut path. It was not changed.\n" + path);
    }

    internal static void CheckNewInstallation(string target, string shortcut)
    {
        RequireVacant(target);
        RequireVacant(shortcut);
    }

    public void InstallFiles(string source, string parent, string target)
    {
        if (Directory.Exists(target) || File.Exists(target))
            throw new IOException("The destination already exists. No update was performed.");
        CheckRouteFolder(source);
        Directory.CreateDirectory(parent);
        CheckDirectory(parent);
        string staging = Path.Combine(parent, ".installing-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        CheckDirectory(staging);
        foreach (var f in Files)
        {
            string input = Resolve(source, f.Path, false);
            CheckDirectory(input);
            string output = Resolve(staging, f.Path, true);
            using var from = new FileStream(input, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (from.Length != f.Bytes) throw new InvalidDataException("Incorrect file length: " + f.Path);
            File.Copy(input, output, overwrite: false);
            Verify(output, f);
        }
        CheckRouteFolder(staging);
        // Same-volume rename, no overwrite. Only manifest files are installed.
        Directory.Move(staging, target);
    }
}
