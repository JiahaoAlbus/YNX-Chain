using System.Text;
using System.Text.Json;

namespace YNXBrowser.VM;

// The sole source of release authority is the catalog compiled into this
// executable. Never read a catalog from an installation, media or an argument.
internal sealed class GuestRelease
{
    const string CatalogDigest = "bfba5033defed83e23d984cc7b9deff1469dc270bacde3441a8b84cc3e8a4728";
    internal string Version { get; }
    internal string Release { get; }
    internal string Prefix => "YNX-Browser-Linux-Offline-" + Release;
    internal string Name => Prefix + ".tar";
    // This is a host wrapper around the same guest, not the guest application Deb.
    internal sealed record DebianInstaller(string Name, long Bytes, string Hash, long DataTarOffset);
    internal DebianInstaller? Installer { get; }
    internal bool AcceptsLength(long size) => size == Bytes || size == Installer?.Bytes;
    internal string Choices => Installer == null ? Name : Installer.Name + " 或 " + Name;

    // Use the chooser's displayed wrapper to select the expected pin. The
    // actual data is independently identified by length and full-file digest.
    internal (long Bytes, string Hash) MediaForPath(string path)
    {
        if (!string.Equals(Path.GetExtension(path), ".deb", StringComparison.OrdinalIgnoreCase))
            return (Bytes, ArchiveHash);
        var deb = Installer ?? throw new InvalidDataException("此版本仅支持对应的原始 .tar 离线包。");
        return (deb.Bytes, deb.Hash);
    }

    // A label can suggest one exact catalog row. Install still measures the
    // complete held file and authenticates the original payload against that row.
    internal static GuestRelease? ArchiveLabel(string path)
    {
        string name = Path.GetFileName(path);
        return All.SingleOrDefault(pin => name.Equals(pin.Name, StringComparison.OrdinalIgnoreCase) ||
            name.Equals(pin.Installer?.Name, StringComparison.OrdinalIgnoreCase));
    }

    internal GuestRelease? OtherArchiveLabel(string path) =>
        ArchiveLabel(path) is { } pin && pin != this ? pin : null;

    // This is an early usability check, not authentication. Renaming a file
    // can never admit it: Install still checks the entire held stream.
    internal void CheckSelection(string path, long bytes)
    {
        string extension = Path.GetExtension(path);
        Guest.Require(extension.Equals(".tar", StringComparison.OrdinalIgnoreCase) ||
                      extension.Equals(".deb", StringComparison.OrdinalIgnoreCase),
                      "请选择原始离线包，不要解压或改动扩展名。");
        if (OtherArchiveLabel(path) is { } other)
            throw new InvalidDataException(
                $"文件名对应 {other.Release}，与所选的 {Release} 不同。尚未核验文件内容。");
        var expected = MediaForPath(path);
        Guest.Require(expected.Bytes == bytes,
                      $"文件大小与该版本不符。需要 {expected.Bytes:N0} 字节，当前为 {bytes:N0} 字节。");
    }

    internal string FolderName => "media-" + Release;
    internal string Image { get; }
    internal string Deb { get; }
    internal string Template { get; }
    internal string ArchiveHash { get; }
    internal string ReleaseHash { get; }
    internal string ManifestHash { get; }
    internal string BuildHash { get; }
    internal long Bytes { get; }
    internal long ImageBytes { get; }
    internal long TemplateBytes { get; }
    internal long RecordBytes { get; }
    internal long ManifestBytes { get; }

    GuestRelease(string key, JsonElement data)
    {
        string Digest(string name)
        {
            var digest = data.GetProperty(name).GetString();
            Guest.Require(digest is { Length: 64 } && digest.All(char.IsAsciiHexDigitLower) &&
                          digest.Distinct().Count() > 1, "Invalid approved digest.");
            return digest!;
        }
        Version = data.GetProperty("guestVersion").GetString() ?? "";
        Release = data.GetProperty("version").GetString() ?? "";
        Guest.Require(key == Release && (Version, Release) is
                      ("81.19", "81.19.1.1" or "81.19.1.3") or ("81.20", "81.20.1.1") or
                      ("81.21", "81.21.1.1") or ("81.23", "81.23.1.1") or
                      ("81.24", "81.24.1.1") or ("81.25", "81.25.1.1") or
                      ("81.27", "81.27.1.1") or
                      ("81.28", "81.28.1.1") or
                      ("81.29", "81.29.1.1") or
                      ("81.30", "81.30.1.1") or
                      ("81.31", "81.31.1.1") or
                      ("81.32", "81.32.1.1") or
                      ("81.33", "81.33.1.1") or
                      ("81.34", "81.34.1.1") or
                      ("81.35", "81.35.1.1") or
                      ("81.36", "81.36.1.1") or
                      ("81.37", "81.37.1.1") or
                      ("81.38", "81.38.1.1") or
                      ("81.39", "81.39.1.1") or
                      ("81.40", "81.40.1.1") &&
                      data.GetProperty("archive").GetString() == Name &&
                      data.GetProperty("guestArchitecture").GetString() == "aarch64" &&
                      data.GetProperty("profileSchema").GetInt32() == 1, "Incompatible reviewed guest.");
        bool hasDebian = data.TryGetProperty("debianInstaller", out var package);
        Guest.Require(hasDebian == (Release is "81.33.1.1" or "81.34.1.1" or "81.35.1.1" or "81.36.1.1" or "81.37.1.1" or "81.38.1.1" or "81.39.1.1" or "81.40.1.1"), "Unexpected Debian installer binding.");
        if (hasDebian)
        {
            Installer = new(package.GetProperty("name").GetString() ?? "",
                package.GetProperty("bytes").GetInt64(), package.GetProperty("sha256").GetString() ?? "",
                package.GetProperty("dataTarOffset").GetInt64());
            Guest.Require(Installer.Name == $"ynx-browser-vm-qa_{Release}-1_all.deb" &&
                          Installer.Hash.Length == 64 && Installer.Hash.All(char.IsAsciiHexDigitLower) &&
                          Installer.Hash.Distinct().Count() > 1 &&
                          Installer.Bytes is > 0 and <= (16L << 30) &&
                          Installer.DataTarOffset is >= 68 and <= 1048576 &&
                          Installer.DataTarOffset < Installer.Bytes &&
                          (Installer.Bytes - Installer.DataTarOffset) % 512 == 0,
                          "Unexpected Debian wrapper layout.");
        }
        Image = Digest("imageSHA256");
        Template = Digest("templateSHA256");
        Deb = Digest("applicationDebSHA256");
        ArchiveHash = Digest("archiveSHA256");
        ReleaseHash = Digest("toolReleaseSHA256");
        ManifestHash = Digest("offlineManifestSHA256");
        BuildHash = Digest("sourceBuildRecordSHA256");
        Bytes = data.GetProperty("bytes").GetInt64();
        ImageBytes = data.GetProperty("imageBytes").GetInt64();
        TemplateBytes = data.GetProperty("templateBytes").GetInt64();
        RecordBytes = data.GetProperty("releaseBytes").GetInt64();
        ManifestBytes = data.GetProperty("offlineManifestBytes").GetInt64();
        if (Installer != null)
            Guest.Require(Installer.Bytes != Bytes && Installer.Hash != ArchiveHash &&
                          Installer.Hash != Deb && Installer.Bytes - Installer.DataTarOffset >
                          ImageBytes + TemplateBytes + RecordBytes + ManifestBytes,
                          "Debian installer does not carry the approved guest.");
        Guest.Require(Template == Guest.Template && TemplateBytes == 4653056 &&
                      Bytes is > 0 and <= (16L << 30) && Bytes % 512 == 0 &&
                      ImageBytes >= 104 && ImageBytes < Bytes &&
                      RecordBytes is > 0 and <= 1048576 && ManifestBytes is > 0 and <= 1048576 &&
                      ImageBytes + TemplateBytes + RecordBytes + ManifestBytes < Bytes,
                      "Incompatible profile seed or offline media sizes.");
    }

    internal static JsonDocument Catalog()
    {
        using var embedded = typeof(GuestRelease).Assembly.GetManifestResourceStream("YNX.VM.Supply")
            ?? throw new InvalidDataException("Missing embedded supply catalog.");
        using var reader = new StreamReader(embedded, Encoding.UTF8);
        using var raw = new MemoryStream(Encoding.UTF8.GetBytes(reader.ReadToEnd().Replace("\r\n", "\n")));
        Guest.Require(Guest.Hash(raw) == CatalogDigest, "Unexpected embedded supply catalog.");
        return Guest.Object(raw);
    }

    static IReadOnlyList<GuestRelease> Load()
    {
        using var doc = Catalog();
        var root = doc.RootElement;
        var items = root.GetProperty("releases").EnumerateObject()
            .Select(property => new GuestRelease(property.Name, property.Value))
            .OrderBy(x => x.Release, StringComparer.Ordinal).ToList();
        Guest.Require(root.GetProperty("schema").GetString() == "ynx-windows-vm-public-inputs-v3" &&
                      items.Count == 21 && items[0].Release == "81.19.1.1" && items[1].Release == "81.19.1.3" &&
                      items[2].Release == "81.20.1.1" && items[3].Release == "81.21.1.1" &&
                      items[4].Release == "81.23.1.1" && items[5].Release == "81.24.1.1" &&
                      items[6].Release == "81.25.1.1" && items[7].Release == "81.27.1.1" &&
                      items[8].Release == "81.28.1.1" &&
                      items[9].Release == "81.29.1.1" &&
                      items[10].Release == "81.30.1.1" &&
                      items[11].Release == "81.31.1.1" &&
                      items[12].Release == "81.32.1.1" &&
                      items[13].Release == "81.33.1.1" &&
                      items[14].Release == "81.34.1.1" &&
                      items[15].Release == "81.35.1.1" &&
                      items[16].Release == "81.36.1.1" &&
                      items[17].Release == "81.37.1.1" &&
                      items[18].Release == "81.38.1.1" &&
                      items[19].Release == "81.39.1.1" &&
                      items[20].Release == "81.40.1.1" &&
                      items[0].ArchiveHash == "e5c675caa032d602ab5c30058dccd22a0fbc7f71954fbb1b53d46284cbf07f73" &&
                      items[^1].Version == root.GetProperty("guest").GetString() &&
                      items.Select(item => item.ArchiveHash).Distinct().Count() == items.Count &&
                      items.GroupBy(item => item.Version).All(group =>
                          group.Select(item => (item.Image, item.Deb, item.BuildHash, item.ImageBytes)).Distinct().Count() == 1) &&
                      items.GroupBy(item => item.Image).All(group => group.Select(x => x.Version).Distinct().Count() == 1) &&
                      items.GroupBy(item => item.Deb).All(group => group.Select(x => x.Version).Distinct().Count() == 1) &&
                      items.GroupBy(item => item.BuildHash).All(group => group.Select(x => x.Version).Distinct().Count() == 1) &&
                      items.Select(item => item.ManifestHash).Distinct().Count() == items.Count &&
                      items.Select(item => item.ReleaseHash).Distinct().Count() == items.Count,
                      "Missing, ambiguous or incompatible reviewed releases.");
        return items.AsReadOnly();
    }

    static readonly Lazy<IReadOnlyList<GuestRelease>> reviewed = new(Load);
    internal static IReadOnlyList<GuestRelease> All => reviewed.Value;
    internal static GuestRelease Default => All[^1];
    static IEnumerable<GuestRelease> Matching(string name) =>
        All.Where(item => item.Release == name || item.Version == name);

    internal static GuestRelease Named(string name)
    {
        var choices = Matching(name).ToArray();
        Guest.Require(choices.Length == 1, "Choose one approved, unambiguous full release number.");
        return choices[0];
    }

    // User intent can narrow the approved set but never add to it.
    internal static GuestRelease? Exact(string? requested)
    {
        if (requested == null) return null;
        return All.SingleOrDefault(item => item.Release == requested)
            ?? throw new InvalidDataException("Select an approved full release number for the archive.");
    }

    internal static GuestRelease IdentifyArchive(long bytes, string hash, GuestRelease? expected)
    {
        var selected = All.SingleOrDefault(item =>
            (item.Bytes == bytes && item.ArchiveHash == hash) ||
            (item.Installer is { } deb && deb.Bytes == bytes && deb.Hash == hash))
            ?? throw new InvalidDataException("Not an approved original archive. No disk was installed.");
        Guest.Require(expected == null || expected == selected,
                      "The selected version does not match this archive. No disk was installed.");
        return selected;
    }

    // More than one host-tool archive can legitimately carry exactly the
    // same guest disk, build record and application. A Linux release record
    // still has to identify its exact packaging revision.
    internal static GuestRelease FromImage(string? digest, string? release = null) =>
        All.FirstOrDefault(x => x.Image == digest && (release == null || x.Release == release)) ??
        throw new InvalidDataException("Unexpected guest image or release.");

    // A detached Mac build or sealed disk does not identify a Linux archive revision.
    internal string? RevisionFor(string receiptHash) => receiptHash == ReleaseHash ? Release : null;

    internal static GuestRelease SelectInstalled(string? requested, Func<GuestRelease, bool> installed)
    {
        var choices = requested == null ? All : Matching(requested);
        var present = choices.Where(installed).ToArray();
        Guest.Require(present.Length != 0, "No matching installed approved guest. No other version was started.");
        Guest.Require(present.Length == 1, "Multiple installations match. Use open --guest with a full release number.");
        return present[0];
    }
}
