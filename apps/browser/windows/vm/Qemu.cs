using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.RegularExpressions;

namespace YNXBrowser.VM;

internal static class Qemu
{
    internal static string[] Arguments(string code, string variables, string overlay, string profiles, GuestRelease release)
    {
        static string Drive(string file) => file.Replace(",", ",,", StringComparison.Ordinal);
        return [
            "-name", "YNX Browser VM " + release.Version, "-no-user-config", "-nodefaults",
            "-machine", "virt,highmem=on", "-accel", "tcg,thread=multi", "-cpu", "max",
            "-m", "2460", "-smp", "3", "-no-reboot",
            "-drive", "if=pflash,format=raw,readonly=on,file=" + Drive(code),
            "-drive", "if=pflash,format=raw,file=" + Drive(variables),
            // Name the local overlay explicitly. Device enumeration order is
            // not a boot order. Keep the OS in its existing 0x07 slot.
            // An automatically placed OS would push the GPU onto NIC 0x04.
            "-drive", "if=none,id=ynxsystem,format=qcow2,file=" + Drive(overlay),
            "-device", "virtio-blk-pci,drive=ynxsystem,addr=0x07,bootindex=1",
            "-drive", "if=none,id=profiles,format=qcow2,file=" + Drive(profiles),
            "-device", "virtio-blk-pci,drive=profiles,serial=" + Guest.ProfileSerial,
            "-device", "virtio-rng-pci", "-device", "virtio-gpu-pci,xres=1440,yres=900",
            "-device", "qemu-xhci,addr=0x06", "-device", "usb-kbd", "-device", "usb-tablet",
            "-netdev", "user,id=usernet,ipv4=on,ipv6=on",
            // Local UEFI disk boot only. An optional PXE ROM is not part
            // of the guest. A missing efi-virtio.rom otherwise aborts startup.
            "-device", "virtio-net-pci,netdev=usernet,addr=0x04,romfile=",
            "-device", "virtio-serial-pci,id=ynxbus",
            "-chardev", "stdio,id=hoststate,signal=off",
            "-device", "virtserialport,bus=ynxbus.0,chardev=hoststate,name=" + Guest.Link,
            "-display", "sdl,gl=off,window-close=off,grab-mod=rctrl",
            "-serial", "none", "-monitor", "none"
        ];
    }

    // No shell. Paths have been checked by Local() and end in file names.
    internal static string Line(string app, IEnumerable<string> arguments)
    {
        string result = string.Join(" ", arguments.Prepend(app).Select(value =>
        {
            Guest.Require(value.Length > 0 && !value.EndsWith('\\') &&
                          !value.Any(c => c == '"' || char.IsControl(c)), "Unsupported command argument.");
            return '"' + value + '"';
        }));
        Guest.Require(result.Length < 32767, "Windows process argument limit exceeded.");
        return result;
    }

    internal static Version VersionOf(string response, bool imageTool)
    {
        var prefix = imageTool ? "qemu-img version " : "QEMU emulator version ";
        var match = Regex.Match(response, @"^" + Regex.Escape(prefix) + @"([0-9]+\.[0-9]+\.[0-9]+)(?:\s|$|-)",
                                RegexOptions.Multiline | RegexOptions.CultureInvariant);
        if (!match.Success || !Version.TryParse(match.Groups[1].Value, out var version) ||
            version < new Version(8, 2, 0)) throw new InvalidDataException("Expected QEMU 8.2 or newer.");
        return version;
    }

    internal static SortedDictionary<string, string> EnvironmentFor(string bin, string windows, string scratch)
    {
        return new(StringComparer.OrdinalIgnoreCase)
        {
            ["SystemRoot"] = windows, ["WINDIR"] = windows, ["PATH"] = bin + ";" + Path.Combine(windows, "System32"),
            ["TEMP"] = scratch, ["TMP"] = scratch, ["USERPROFILE"] = scratch, ["HOME"] = scratch,
            ["LOCALAPPDATA"] = scratch, ["APPDATA"] = scratch, ["LANG"] = "C", ["LC_ALL"] = "C"
        };
    }

    // Only version/help, read-only checks and creation of the new session's
    // private overlay use this code. The actual guest never enters this path.
    [SupportedOSPlatform("windows10.0.19041")]
    static string Probe(string executable, string phase, SortedDictionary<string, string> environment,
                        int seconds, params string[] args)
    {
        var start = new ProcessStartInfo(executable)
        {
            CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = environment["TEMP"],
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        start.Environment.Clear();
        foreach (var pair in environment) start.Environment[pair.Key] = pair.Value;
        foreach (var arg in args) start.ArgumentList.Add(arg);
        using var child = Process.Start(start) ?? throw new IOException("Could not start " + phase);
        child.StandardInput.Close();
        var output = child.StandardOutput.ReadToEndAsync();
        var errors = child.StandardError.ReadToEndAsync();
        if (!child.WaitForExit(checked(seconds * 1000)))
        {
            // Only our own preflight helper. There is no running guest here.
            if (!child.HasExited) child.Kill();
            if (!child.WaitForExit(5000)) throw new TimeoutException(phase + " exit remains unknown.");
            throw new TimeoutException(phase + " exceeded its deadline.");
        }
        if (!Task.WaitAll([output, errors], 5000))
            throw new TimeoutException(phase + " output did not close.");
        Guest.Require(child.ExitCode == 0, phase + " failed. No repair or fallback was attempted.");
        Guest.Require(output.Result.Length + errors.Result.Length < 1_048_576, "Oversize response from " + phase);
        if (args[0] == "info") return output.Result;
        return output.Result + "\n" + errors.Result;
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static Version Capabilities(string vm, string img, SortedDictionary<string, string> env)
    {
        var version = VersionOf(Probe(vm, "QEMU version", env, 20, "--version"), false);
        Guest.Require(version == VersionOf(Probe(img, "qemu-img version", env, 20, "--version"), true),
                      "QEMU and qemu-img versions differ.");
        foreach (var (option, feature) in new[] { ("-accel", "tcg"), ("-display", "sdl"), ("-netdev", "user") })
        {
            string response = Probe(vm, "QEMU " + option, env, 20, option, "help");
            Guest.Require(response.Split('\n').Any(line => line.Trim().Split(' ', '\t')[0] == feature),
                          "The selected QEMU lacks " + feature + " support.");
        }
        return version;
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static void VerifyDisk(string img, string path, bool system, SortedDictionary<string, string> env)
    {
        var name = DiskNames.Argument(env["TEMP"], path);
        var output = Probe(img, "qemu-img info", env, 30, "info", "--output=json", "-f", "qcow2", name);
        using var info = Guest.Object(new MemoryStream(Encoding.UTF8.GetBytes(output)));
        Guest.ValidateInfo(info.RootElement, system);
        Probe(img, "qemu-img check", env, 120, "check", "-q", "-f", "qcow2", name);
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static void CreateOverlay(string img, string basis, string overlay, SortedDictionary<string, string> env)
    {
        Guest.Require(!Path.Exists(overlay), "A fresh session overlay is required.");
        string home = env["TEMP"];
        Guest.Require(string.Equals(Path.GetDirectoryName(overlay), home, StringComparison.OrdinalIgnoreCase),
                      "The overlay must be in this new session.");
        var local = DiskNames.Argument(home, overlay);
        Probe(img, "qemu-img create", env, 30, "create", "-q", "-f", "qcow2", "-F", "qcow2",
              "-b", DiskNames.Argument(home, basis), local);
        using var check = Storage.Input(overlay, true);
        var output = Probe(img, "overlay info", env, 30, "info", "--output=json", "-f", "qcow2", local);
        using var doc = Guest.Object(new MemoryStream(Encoding.UTF8.GetBytes(output)));
        var root = doc.RootElement;
        Guest.Require(root.GetProperty("format").GetString() == "qcow2" &&
                      root.GetProperty("backing-filename-format").GetString() == "qcow2" &&
                      root.GetProperty("virtual-size").GetInt64() == Guest.SystemSize &&
                      string.Equals(Path.GetFullPath(root.GetProperty("backing-filename").GetString()!, home),
                                    basis, StringComparison.OrdinalIgnoreCase), "Overlay does not reference the sealed system.");
    }
}
