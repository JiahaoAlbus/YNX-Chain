using System.Formats.Tar;

namespace YNXBrowser.VM;

// This release accepts the original, uncompressed publisher archive. There is
// no general-purpose unpacker. Tar paths, permissions and executable content
// never become host paths, ACLs or commands.
internal static class OfflineMedia
{
    internal const string Release = "81.19.1.1";
    internal const string Prefix = "YNX-Browser-Linux-Offline-" + Release;
    internal const string Name = Prefix + ".tar";
    internal const long Bytes = 794675200;
    internal const string ArchiveHash = "e5c675caa032d602ab5c30058dccd22a0fbc7f71954fbb1b53d46284cbf07f73";
    internal const string ReleaseHash = "94bd61fdd97a7ff5038d531c947b5fccafd62a7baa6d74d38f3c63d86cf8058a";
    internal const string ManifestHash = "67bc1d97e85dd40d55c8757cc51cfad5a6742c8e679f0e5b050b218b7eb449cc";
    internal const string FolderName = "media-" + Release;

    internal static void Authenticate(Stream archive)
    {
        Guest.Require(archive.Length == Bytes && Guest.Hash(archive) == ArchiveHash,
            "Expected the unmodified " + Name + " archive. No disk was installed.");
    }

    // Both methods below hold the same read-only archive through the whole
    // operation. TarReader returns seekable slices and never buffers a disk.
    internal static void Verify(Stream archive)
    {
        Authenticate(archive);
        ReadLayout(archive, Guest.Verify);
    }

    internal static void Install(Stream archive, Func<string> newStage)
    {
        Authenticate(archive);
        ReadLayout(archive, (release, image, template) =>
        {
            string empty = newStage();
            Copies.New(release, Path.Combine(empty, "release.json"), ReleaseHash);
            Copies.New(image, Path.Combine(empty, "Browser.qcow2"), Guest.Image);
            Copies.New(template, Path.Combine(empty, "EmptyProfiles.qcow2"), Guest.Template);
        });
    }

    // The optional offline regression uses this read-only parser directly to
    // inspect an original tar's small records and headers without copying it.
    internal static void ReadLayout(Stream archive, Action<Stream, Stream, Stream> consume)
    {
        Guest.Require(archive.CanSeek && archive.Length == Bytes, "Unsupported offline media length.");
        archive.Position = 0;
        using var reader = new TarReader(archive, leaveOpen: true);
        Dictionary<string, Stream> selected = new(StringComparer.Ordinal);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        while (reader.GetNextEntry(copyData: false) is { } entry)
        {
            Guest.Require(seen.Count < 64 && entry.Name.StartsWith(Prefix + "/", StringComparison.Ordinal) &&
                          seen.Add(entry.Name) && entry.EntryType is TarEntryType.RegularFile or TarEntryType.Directory,
                          "Unexpected archive entry, link or duplicate.");
            string name = entry.Name[(Prefix.Length + 1)..];
            Guest.Require(!name.Contains('\\') && !name.Contains(':') &&
                          !name.Split('/').Any(p => p is "." or ".."), "Unexpected archive path.");
            long expected = name switch
            {
                "tools/release.json" => 1601,
                "OFFLINE.json" => 1703,
                "payload/Browser.qcow2" => 789905408,
                "payload/EmptyProfiles.qcow2" => 4653056,
                _ => 0
            };
            if (expected == 0) continue;
            Guest.Require(entry.EntryType == TarEntryType.RegularFile && entry.Length == expected &&
                          entry.DataStream is { CanSeek: true }, "Unexpected offline member type or size.");
            selected.Add(name, entry.DataStream!);
        }
        Guest.Require(selected.Count == 4, "Incomplete offline media.");
        var release = selected["tools/release.json"];
        var manifest = selected["OFFLINE.json"];
        var image = selected["payload/Browser.qcow2"];
        var template = selected["payload/EmptyProfiles.qcow2"];
        Guest.Require(Guest.Hash(release) == ReleaseHash && Guest.Hash(manifest) == ManifestHash,
                      "Wrong offline release record.");
        Guest.ValidateReceipt(release);
        using var doc = Guest.Object(manifest);
        var root = doc.RootElement;
        var entries = root.GetProperty("files");
        Guest.Require(root.GetProperty("schema").GetString() == "ynx-linux-offline-v1" &&
                      root.GetProperty("version").GetString() == Release &&
                      root.GetProperty("guestArchitecture").GetString() == "aarch64" &&
                      root.GetProperty("profileSchema").GetInt32() == 1 &&
                      root.GetProperty("personalProfilesIncluded").ValueKind == System.Text.Json.JsonValueKind.False &&
                      root.GetProperty("releaseSHA256").GetString() == ReleaseHash &&
                      entries.GetProperty("tools/release.json").GetString() == ReleaseHash &&
                      entries.GetProperty("payload/Browser.qcow2").GetString() == Guest.Image &&
                      entries.GetProperty("payload/EmptyProfiles.qcow2").GetString() == Guest.Template,
                      "Offline pins do not match this guest.");
        Guest.ValidateHeader(image, true);
        Guest.ValidateHeader(template, false);
        consume(release, image, template);
    }
}
