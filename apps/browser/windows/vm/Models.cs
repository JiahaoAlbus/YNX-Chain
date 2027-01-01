using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json;

namespace YNXBrowser.VM;

internal enum Operation { Verify, Run, Probe, Desktop, Install, Open }

internal sealed record Options(Operation Mode, string? Record, string? Image, string? Template,
                               string? QemuRoot, string? Code, string? Variables, string? Output,
                               string? Bundle = null, string? GuestVersion = null, string? ExpectedRelease = null)
{
    internal bool Run => Mode is Operation.Run or Operation.Open;
    internal RuntimeReview? ConfirmedRuntime { get; init; }

    internal static Options Parse(string[] args)
    {
        var mode = args.FirstOrDefault() switch
        {
            "verify" => Operation.Verify, "run" => Operation.Run, "probe" => Operation.Probe,
            "desktop" => Operation.Desktop, "install" => Operation.Install, "open" => Operation.Open,
            _ => throw new ArgumentException("Choose verify, install, open, probe, desktop or run.")
        };
        bool diagnostic = mode is Operation.Probe or Operation.Desktop;
        bool runtime = mode is not (Operation.Verify or Operation.Install);
        Dictionary<string, string> paths = new(StringComparer.Ordinal);
        bool emulate = false, checkReopen = false;
        for (int i = 1; i < args.Length; i++)
        {
            string key = args[i];
            if (key == "--allow-tcg" && runtime && !emulate) { emulate = true; continue; }
            if (key == "--check-reopen" && mode == Operation.Desktop && !checkReopen)
            {
                checkReopen = true;
                continue;
            }
            bool valid = key switch
            {
                "--guest" => mode is Operation.Open or Operation.Desktop,
                "--bundle" or "--expect-release" => mode is Operation.Verify or Operation.Install || diagnostic,
                "--record" or "--image" or "--template" => mode is not (Operation.Open or Operation.Install),
                "--qemu-dir" or "--firmware-code" or "--firmware-vars" => runtime,
                "--output" => diagnostic,
                _ => false
            };
            if (!valid || ++i >= args.Length || string.IsNullOrWhiteSpace(args[i]) ||
                args[i].StartsWith("--", StringComparison.Ordinal) || !paths.TryAdd(key, args[i]))
                throw new ArgumentException("Missing, unknown or duplicate option.");
        }
        bool bundle = paths.ContainsKey("--bundle");
        if (paths.ContainsKey("--expect-release") && !bundle)
            throw new ArgumentException("An expected release requires the original archive.");
        int images = new[] { "--record", "--image", "--template" }.Count(paths.ContainsKey);
        if (mode == Operation.Desktop && (paths.ContainsKey("--guest") != checkReopen ||
            checkReopen && (images != 0 || bundle)))
            throw new ArgumentException("Use --check-reopen only with one exact installed --guest and no other media.");
        if ((images != 0 && (images != 3 || bundle)) ||
            (images == 0 && !bundle && !checkReopen && mode is not (Operation.Probe or Operation.Open)))
            throw new ArgumentException("Supply a single complete sealed input set.");
        if (runtime && !emulate)
            throw new ArgumentException("This QA release requires explicit --allow-tcg for slow ARM64 software emulation.");
        if ((runtime && !paths.ContainsKey("--qemu-dir")) ||
            (diagnostic && !paths.ContainsKey("--output")) ||
            paths.ContainsKey("--firmware-code") != paths.ContainsKey("--firmware-vars"))
            throw new ArgumentException("Supply the runtime directory, both or neither firmware files and any required output.");
        if (checkReopen) _ = GuestRelease.Exact(paths["--guest"]);
        return new(mode, paths.GetValueOrDefault("--record"), paths.GetValueOrDefault("--image"),
                   paths.GetValueOrDefault("--template"), paths.GetValueOrDefault("--qemu-dir"),
                   paths.GetValueOrDefault("--firmware-code"), paths.GetValueOrDefault("--firmware-vars"),
                   paths.GetValueOrDefault("--output"), paths.GetValueOrDefault("--bundle"),
                   paths.GetValueOrDefault("--guest"), paths.GetValueOrDefault("--expect-release"));
    }
}

internal static class Guest
{
    // Shared profile schema v1. Guest versions may not substitute another template.
    internal const string Template = "8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b";
    internal const long SystemSize = 12L << 30;
    internal const string Link = "org.ynx.browser.link";
    internal const string ProfileSerial = "YNXPROFILES1";

    internal static void Require(bool ok, string detail)
    {
        if (!ok) throw new InvalidDataException(detail);
    }

    internal static string Hash(Stream file)
    {
        file.Position = 0;
        var digest = Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant();
        file.Position = 0;
        return digest;
    }

    internal static JsonDocument Object(Stream file)
    {
        Require(file.Length is > 0 and <= 1_048_576, "Invalid metadata size.");
        file.Position = 0;
        var doc = JsonDocument.Parse(file, new JsonDocumentOptions { MaxDepth = 24 });
        try { Unique(doc.RootElement); return doc; }
        catch { doc.Dispose(); throw; }

        static void Unique(JsonElement obj)
        {
            Require(obj.ValueKind == JsonValueKind.Object, "Expected an object.");
            var keys = new HashSet<string>(StringComparer.Ordinal);
            foreach (var pair in obj.EnumerateObject())
            {
                Require(keys.Add(pair.Name), "Duplicate metadata key.");
                if (pair.Value.ValueKind == JsonValueKind.Object) Unique(pair.Value);
            }
        }
    }

    internal static GuestRelease ValidateReceipt(Stream receipt)
    {
        using var doc = Object(receipt);
        var root = doc.RootElement;
        var release = GuestRelease.FromImage(root.GetProperty("imageSHA256").GetString(),
            root.TryGetProperty("schema", out _) && root.TryGetProperty("version", out var revision)
                ? revision.GetString() : null);
        if (root.TryGetProperty("debSHA256", out var deb))
        {
            // The publisher's sealed image.json. Paths from it are never used.
            Require(!root.TryGetProperty("applicationDebSHA256", out _) &&
                    !root.TryGetProperty("schema", out _) && deb.GetString() == release.Deb,
                    "Unknown sealed image record.");
            ValidateInfo(root.GetProperty("info"), system: true);
            return release;
        }
        // The same guest is also available as Mac Build.json or the Linux
        // host release.json. Do not import, unpack or execute their tools.
        Require(root.GetProperty("guest").GetString() == release.Version &&
                root.GetProperty("applicationDebSHA256").GetString() == release.Deb &&
                root.GetProperty("templateSHA256").GetString() == release.Template, "Guest provenance mismatch.");
        if (root.TryGetProperty("schema", out var schema))
            Require(schema.GetString() == "ynx-linux-host-v1" &&
                    (!root.TryGetProperty("version", out var version) || version.GetString() == release.Release) &&
                    root.GetProperty("profileSchema").GetInt32() == 1 &&
                    root.GetProperty("guestArchitecture").GetString() == "aarch64", "Unknown Linux guest format.");
        else
            Require(root.GetProperty("launcher").GetString()?.StartsWith(release.Version + ".", StringComparison.Ordinal) == true,
                    "Unknown Build.json version.");
        return release;
    }

    // Verify the actual publisher records even for the detached-disk CLI.
    // The original 81.19 image.json predates the host release manifest and
    // follows its legacy disk-info contract. New sealed records require
    // byte-for-byte identity with the approved Linux publisher receipt.
    internal static GuestRelease AuthenticateRecord(Stream receipt)
    {
        var release = ValidateReceipt(receipt);
        using var doc = Object(receipt);
        var metadata = doc.RootElement;
        if (metadata.TryGetProperty("debSHA256", out _))
            Require((release.Version == "81.19" ||
                     (release.Version == "81.21" || release.Version == "81.23" || release.Version == "81.24" || release.Version == "81.25" || release.Version == "81.27" || release.Version == "81.28" || release.Version == "81.29" || release.Version == "81.30" || release.Version == "81.31" || release.Version == "81.32" || release.Version == "81.33" || release.Version == "81.34" || release.Version == "81.35" || release.Version == "81.36" || release.Version == "81.37" || release.Version == "81.38" || release.Version == "81.39" || release.Version == "81.40") &&
                     Hash(receipt) == release.BuildHash) &&
                    !metadata.TryGetProperty("guest", out _) &&
                    !metadata.TryGetProperty("launcher", out _) && !metadata.TryGetProperty("version", out _),
                    "Use the original approved host release or build record.");
        else
            Require(Hash(receipt) == (metadata.TryGetProperty("schema", out _) ? release.ReleaseHash : release.BuildHash),
                    "The supplied record is not the original reviewed release.");
        return release;
    }

    internal static ulong ValidateHeader(Stream disk, bool system)
    {
        // Refuse external references before even a read-only qemu-img probe
        // can follow them. Incompatibility bit 3 is the zstd compression type.
        Span<byte> header = stackalloc byte[104];
        disk.Position = 0;
        disk.ReadExactly(header);
        disk.Position = 0;
        uint version = BinaryPrimitives.ReadUInt32BigEndian(header[4..]);
        ulong size = BinaryPrimitives.ReadUInt64BigEndian(header[24..]);
        Require(BinaryPrimitives.ReadUInt32BigEndian(header) == 0x514649fb &&
                version is 2 or 3 &&
                BinaryPrimitives.ReadUInt64BigEndian(header[8..]) == 0 &&
                BinaryPrimitives.ReadUInt32BigEndian(header[16..]) == 0 &&
                BinaryPrimitives.ReadUInt32BigEndian(header[32..]) == 0 &&
                BinaryPrimitives.ReadUInt32BigEndian(header[60..]) == 0 &&
                (version == 2 || (BinaryPrimitives.ReadUInt64BigEndian(header[72..]) & ~8UL) == 0) &&
                (system ? size == SystemSize : size > 0),
                "Refusing a non-standalone, encrypted, dirty, damaged or unsupported qcow2 disk.");
        return size;
    }

    internal static void ValidateInfo(JsonElement info, bool system)
    {
        static bool AbsentOrFalse(JsonElement obj, string key) =>
            !obj.TryGetProperty(key, out var flag) || flag.ValueKind == JsonValueKind.False;
        Require(info.GetProperty("format").GetString() == "qcow2" &&
                info.GetProperty("virtual-size").GetInt64() > 0 &&
                (!system || info.GetProperty("virtual-size").GetInt64() == SystemSize) &&
                !info.EnumerateObject().Any(x => x.Name.Contains("backing", StringComparison.OrdinalIgnoreCase)) &&
                !info.TryGetProperty("data-file", out _) &&
                AbsentOrFalse(info, "dirty-flag") && AbsentOrFalse(info, "encrypted"),
                "The disk is not a clean, standalone qcow2.");
        var spec = info.GetProperty("format-specific");
        var data = spec.GetProperty("data");
        Require(spec.GetProperty("type").GetString() == "qcow2" && !data.TryGetProperty("encrypt", out _) &&
                !data.TryGetProperty("data-file", out _) && AbsentOrFalse(data, "corrupt"),
                "External, encrypted or corrupt qcow2 payload.");
    }

    internal static GuestRelease Verify(Stream receipt, Stream image, Stream template, GuestRelease? selected = null)
    {
        var release = AuthenticateRecord(receipt);
        Require(selected == null || selected == release, "Selected guest and installed record disagree.");
        Require(image.Length == release.ImageBytes && Hash(image) == release.Image,
                "The system disk does not match the reviewed guest.");
        Require(template.Length == release.TemplateBytes && Hash(template) == release.Template,
                "The supplied template is not the clean YNX profile disk.");
        ValidateHeader(image, true);
        ValidateHeader(template, false);
        return release;
    }
}
