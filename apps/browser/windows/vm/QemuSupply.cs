using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace YNXBrowser.VM;

// Installer identity is part of the signed-off source, not a checksum
// selected by the installer or a JSON file dropped beside the application.
internal sealed record QemuSupply(string Name, string Url, string Hash256, string Hash512, string Rid, string Version)
{
    internal static QemuSupply Reviewed(Architecture arch)
    {
        string rid = arch switch
        {
            Architecture.X64 => "win-x64",
            Architecture.Arm64 => "win-arm64",
            _ => throw new PlatformNotSupportedException()
        };
        using var manifest = GuestRelease.Catalog();
        var source = manifest.RootElement.GetProperty("winget");
        var installer = source.GetProperty("packages").GetProperty(rid)[0];
        return new(installer.GetProperty("name").GetString()!, installer.GetProperty("url").GetString()!,
                   installer.GetProperty("sha256").GetString()!, installer.GetProperty("sha512").GetString()!,
                   rid, source.GetProperty("version").GetString()!);
    }

    internal void Check(Stream installer)
    {
        Guest.Require(installer.Length is > 0 and <= (512L << 20) && Guest.Hash(installer) == Hash256 &&
                      Convert.ToHexString(SHA512.HashData(installer)).Equals(Hash512, StringComparison.OrdinalIgnoreCase),
                      "This file does not match the reviewed " + Name + ". Nothing was installed.");
    }

    internal void Describe()
    {
        Console.WriteLine("本版本已记录的 QEMU 安装包来源（不会自动下载或安装）");
        Console.WriteLine(Url);
        Console.WriteLine("SHA-256 " + Hash256);
        Console.WriteLine("SHA-512 " + Hash512);
        Console.WriteLine("请通过 SUPPLY.md 中的发布方与 WinGet 清单核实来源，沿用 Windows 系统审批。");
    }
}
