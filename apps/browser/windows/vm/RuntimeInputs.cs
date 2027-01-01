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

    // Inspect only two named tools in the selected folder or its conventional
    // bin child. A name match never approves a binary or its publisher.
    static string? FindTools(string selected, Func<string, bool> exists, out bool foundSystem)
    {
        foundSystem = false;
        foreach (var folder in new[] { selected, Path.Combine(selected, "bin") })
        {
            if (!exists(Path.Combine(folder, "qemu-system-aarch64.exe"))) continue;
            foundSystem = true;
            if (exists(Path.Combine(folder, "qemu-img.exe"))) return folder;
        }
        return null;
    }

    internal static string ToolDirectory(string selected, Func<string, bool> exists)
    {
        return FindTools(selected, exists, out bool foundSystem) ?? throw new InvalidDataException((foundSystem
            ? "找到 qemu-system-aarch64.exe，但同目录缺少 qemu-img.exe。"
            : "所选目录及其 bin 子目录均未找到 qemu-system-aarch64.exe。") +
            "请选择同时包含两份程序的已核实安装目录。");
    }

    // Advisory metadata for this dialog only. No PATH, registry, working
    // directory, search, file execution or persisted approval. In production
    // Storage.Present checks fixed local storage and rejects redirected paths.
    internal static (string? Bin, string Notice) DefaultInstallation(
        Func<string> programFiles, Func<string, bool> present)
    {
        const string unavailable = "无法确认默认位置。可手动选择已核实的本机安装目录。";
        try
        {
            var prefix = programFiles();
            if (!Path.IsPathFullyQualified(prefix) || prefix.Contains(';') || prefix == Path.GetPathRoot(prefix) ||
                prefix.StartsWith(@"\\", StringComparison.Ordinal) || prefix.StartsWith("//", StringComparison.Ordinal))
                return (null, unavailable);
            string root = Path.Combine(prefix, "qemu");
            var bin = FindTools(root, present, out bool foundSystem);
            if (bin != null) return (bin, "默认位置发现两份程序，尚未核验。\n" + bin);
            return (null, (foundSystem
                ? "默认位置缺少与 qemu-system-aarch64.exe 同目录的 qemu-img.exe。"
                : "默认位置未找到 qemu-system-aarch64.exe。") +
                "\n" + root + " 或其 bin 子目录");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or
            InvalidDataException or System.Security.SecurityException or System.ComponentModel.Win32Exception or
            ArgumentException or NotSupportedException)
        {
            // An inaccessible optional location cannot disable manual choice
            // or read-only guest verification. Never try a different prefix.
            return (null, unavailable);
        }
    }

    // Native file picker guidance only. Firmware() validates the actual pair
    // and its installation on held streams before and after consent.
    internal static string VariablesMask(string code) => Path.GetFileName(code).ToLowerInvariant() switch
    {
        "edk2-aarch64-code.fd" => "edk2-arm-vars.fd;edk2-aarch64-vars.fd",
        "aavmf_code.fd" => "AAVMF_VARS.fd",
        _ => throw new InvalidDataException("CODE 仅支持 edk2-aarch64-code.fd 或 AAVMF_CODE.fd。")
    };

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
                      "请选择同一目录内各 64 MiB 的 ARM64 CODE 与 VARS 文件。");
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
        throw new InvalidDataException("请使用所选 QEMU 安装下的 edk2-aarch64-code.fd 和配套的 edk2-arm-vars.fd 或 edk2-aarch64-vars.fd，或单独核准的 AAVMF_CODE.fd 和 AAVMF_VARS.fd。");
    }

    internal static void NativeArchitecture()
    {
        if (RuntimeInformation.OSArchitecture != RuntimeInformation.ProcessArchitecture ||
            (RuntimeInformation.OSArchitecture == Architecture.Arm64 &&
             !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)))
            throw new InvalidDataException("Use a native x64 launcher on x64 Windows or native ARM64 on Windows 11 ARM64.");
    }
}
