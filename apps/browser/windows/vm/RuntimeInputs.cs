using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;

namespace YNXBrowser.VM;

internal static class RuntimeInputs
{
    static bool Same(string? left, string? right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    // Display-less QMP and the real anonymous HostPulse both require the
    // console build, never qemu-system-aarch64w.exe or a shell wrapper.
    internal static void NativeTool(Stream input, Architecture host)
    {
        input.Position = 0;
        using var pe = new PEReader(input, PEStreamOptions.LeaveOpen);
        var headers = pe.PEHeaders;
        var expected = host switch
        {
            Architecture.Arm64 => Machine.Arm64,
            Architecture.X64 => Machine.Amd64,
            _ => throw new PlatformNotSupportedException()
        };
        Guest.Require(headers.CoffHeader.Machine == expected &&
                      (headers.CoffHeader.Characteristics & Characteristics.Dll) == 0 &&
                      headers.PEHeader?.Magic == PEMagic.PE32Plus && headers.PEHeader.Subsystem == Subsystem.WindowsCui,
                      "Use the console QEMU tools built for this Windows host architecture.");
        input.Position = 0;
    }

    // Only examine the folder the user picked and its conventional bin child.
    internal static string ToolDirectory(string selected, Func<string, bool> exists)
    {
        foreach (var folder in new[] { selected, Path.Combine(selected, "bin") })
        {
            if (exists(Path.Combine(folder, "qemu-system-aarch64.exe")) &&
                exists(Path.Combine(folder, "qemu-img.exe"))) return folder;
        }
        throw new InvalidDataException("所选目录及其 bin 子目录均未找到完整的 QEMU 程序。" +
            "请选择同时包含 qemu-system-aarch64.exe 和 qemu-img.exe 的本机安装目录。");
    }

    internal static IReadOnlyList<(string Code, string Variables)> FirmwarePairs(string bin, Func<string, bool> exists)
    {
        List<string> directories = [bin, Path.Combine(bin, "share"), Path.Combine(bin, "share", "qemu")];
        if (Same(Path.GetFileName(bin), "bin") && Path.GetDirectoryName(bin) is string prefix)
            directories.Add(Path.Combine(prefix, "share", "qemu"));
        List<(string, string)> matches = [];
        foreach (var directory in directories.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var code = Path.Combine(directory, "edk2-aarch64-code.fd");
            if (!exists(code)) continue;
            foreach (var leaf in new[] { "edk2-arm-vars.fd", "edk2-aarch64-vars.fd" })
            {
                var vars = Path.Combine(directory, leaf);
                if (exists(vars)) matches.Add((code, vars));
            }
        }
        return matches;
    }

    internal static (string Code, string Variables) FindPair(string bin, Func<string, bool> exists)
    {
        var matches = FirmwarePairs(bin, exists);
        Guest.Require(matches.Count == 1,
            "Expected one matching EDK2 pair in this QEMU installation. Specify --firmware-code and --firmware-vars explicitly.");
        return matches[0];
    }

    internal static string Firmware(string bin, string code, string variables, long codeLength, long varsLength)
    {
        const long flash = 64L << 20;
        string folder = Path.GetDirectoryName(code)!;
        Guest.Require(codeLength == flash && varsLength == flash &&
                      Same(folder, Path.GetDirectoryName(variables)),
                      "Select two matching 64 MiB Arm pflash files in the same directory.");
        var bootName = Path.GetFileName(code);
        var varsName = Path.GetFileName(variables);
        bool inInstall = Same(folder, bin) ||
                         folder.StartsWith(bin + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        // MSYS2 installs the binaries and firmware into sibling trees of a
        // single prefix. Do not search other prefixes or either host PATH.
        if (Same(Path.GetFileName(bin), "bin") && Path.GetDirectoryName(bin) is string prefix)
            inInstall |= Same(folder, Path.Combine(prefix, "share", "qemu"));
        if (inInstall && Same(bootName, "edk2-aarch64-code.fd"))
        {
            if (Same(varsName, "edk2-arm-vars.fd")) return "edk2-arm";
            if (Same(varsName, "edk2-aarch64-vars.fd")) return "edk2-aarch64";
        }
        // Only an explicit, independently approved public AAVMF pair is
        // supported. Never select enrolled or vendor-specific variables.
        if (Same(bootName, "AAVMF_CODE.fd") && Same(varsName, "AAVMF_VARS.fd"))
            return "AAVMF";
        throw new InvalidDataException("Unsupported firmware names or QEMU installation layout.");
    }

    internal static void NativeArchitecture()
    {
        if (RuntimeInformation.OSArchitecture != RuntimeInformation.ProcessArchitecture ||
            (RuntimeInformation.OSArchitecture == Architecture.Arm64 &&
             !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)))
            throw new InvalidDataException("Use a native x64 launcher on x64 Windows or native ARM64 on Windows 11 ARM64.");
    }
}
