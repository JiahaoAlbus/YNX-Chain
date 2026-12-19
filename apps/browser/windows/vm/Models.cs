using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json;

namespace YNXBrowser.VM;

internal enum Operation { Verify, Run, Probe, Desktop }

internal sealed record Options(Operation Mode, string? Record, string? Image, string? Template,
                               string? QemuRoot, string? Code, string? Variables, string? Output)
{
    internal bool Run => Mode == Operation.Run;

    internal static Options Parse(string[] args)
    {
        var mode = args.FirstOrDefault() switch
        {
            "verify" => Operation.Verify, "run" => Operation.Run, "probe" => Operation.Probe, "desktop" => Operation.Desktop,
            _ => throw new ArgumentException("Choose verify, probe, desktop or run.")
        };
        Dictionary<string, string> paths = new(StringComparer.Ordinal);
        bool emulate = false;
        for (int i = 1; i < args.Length; i++)
        {
            string key = args[i];
            if (key == "--allow-tcg" && mode != Operation.Verify && !emulate) { emulate = true; continue; }
            bool valid = key is "--record" or "--image" or "--template" ||
                         (mode != Operation.Verify && key is "--qemu-dir" or "--firmware-code" or "--firmware-vars") ||
                         ((mode is Operation.Probe or Operation.Desktop) && key == "--output");
            if (!valid || ++i >= args.Length || string.IsNullOrWhiteSpace(args[i]) ||
                args[i].StartsWith("--", StringComparison.Ordinal) || !paths.TryAdd(key, args[i]))
                throw new ArgumentException("Missing, unknown or duplicate option.");
        }
        int images = new[] { "--record", "--image", "--template" }.Count(paths.ContainsKey);
        if (images != 3 && (images != 0 || mode != Operation.Probe))
            throw new ArgumentException("Supply the complete guest input set.");
        if (mode != Operation.Verify && !emulate)
            throw new ArgumentException("This QA release requires explicit --allow-tcg for slow ARM64 software emulation.");
        if (paths.Count - images != (mode == Operation.Verify ? 0 : mode == Operation.Run ? 3 : 4))
            throw new ArgumentException("Supply all required runtime and output paths.");
        return new(mode, paths.GetValueOrDefault("--record"), paths.GetValueOrDefault("--image"),
                   paths.GetValueOrDefault("--template"), paths.GetValueOrDefault("--qemu-dir"),
                   paths.GetValueOrDefault("--firmware-code"), paths.GetValueOrDefault("--firmware-vars"),
                   paths.GetValueOrDefault("--output"));
    }
}

internal static class Guest
{
    // Sealed guest offline-13 + clean profile template. These are release
    // inputs. Never replace them with hashes inferred from an installed disk.
    internal const string Version = "81.17";
    internal const string Image = "0676c79844a84384c7aacd76a9beb77ce950b6133235a468f57e5709e6ea3362";
    internal const string Deb = "e576d93f301c372126c8c47b3e8c8320ab9d5013b47f23fccfc8abd31281f279";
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

    internal static void ValidateReceipt(Stream receipt)
    {
        using var doc = Object(receipt);
        var root = doc.RootElement;
        Require(root.GetProperty("imageSHA256").GetString() == Image, "Unexpected guest image digest.");
        if (root.TryGetProperty("debSHA256", out var deb))
        {
            // The publisher's sealed image.json. Paths from it are never used.
            Require(!root.TryGetProperty("applicationDebSHA256", out _) &&
                    !root.TryGetProperty("schema", out _) && deb.GetString() == Deb,
                    "Unknown sealed image record.");
            ValidateInfo(root.GetProperty("info"), system: true);
            return;
        }
        // The same guest is also available as Mac Build.json or the Linux
        // host release.json. Do not import, unpack or execute their tools.
        Require(root.GetProperty("guest").GetString() == Version &&
                root.GetProperty("applicationDebSHA256").GetString() == Deb &&
                root.GetProperty("templateSHA256").GetString() == Template, "Guest provenance mismatch.");
        if (root.TryGetProperty("schema", out var schema))
            Require(schema.GetString() == "ynx-linux-host-v1" &&
                    root.GetProperty("profileSchema").GetInt32() == 1 &&
                    root.GetProperty("guestArchitecture").GetString() == "aarch64", "Unknown Linux guest format.");
        else
            Require(root.GetProperty("launcher").GetString()?.StartsWith(Version + ".", StringComparison.Ordinal) == true,
                    "Unknown Build.json version.");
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

    internal static void Verify(Stream receipt, Stream image, Stream template)
    {
        ValidateReceipt(receipt);
        Require(Hash(image) == Image, "The system disk does not match the sealed 81.17 guest.");
        Require(Hash(template) == Template, "The supplied template is not the clean YNX profile disk.");
        ValidateHeader(image, true);
        ValidateHeader(template, false);
    }
}
