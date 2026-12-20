using System.Formats.Tar;

namespace YNXBrowser.VM;

// This release accepts the original, uncompressed publisher archive. There is
// no general-purpose unpacker. Tar paths, permissions and executable content
// never become host paths, ACLs or commands.
internal static class OfflineMedia
{
    internal static GuestRelease Authenticate(Stream archive, GuestRelease? expected = null)
    {
        // Reject a wrong-sized archive before a full read, then authenticate
        // the held stream before creating any import or touching user storage.
        long size = archive.Length;
        Guest.Require(expected != null ? size == expected.Bytes : GuestRelease.All.Any(item => item.Bytes == size),
                      "Unexpected archive length. No disk was installed.");
        return GuestRelease.IdentifyArchive(size, Guest.Hash(archive), expected);
    }

    // Both operations hold the same read-only archive through the whole
    // operation. TarReader returns seekable slices and never buffers a disk.
    internal static GuestRelease Verify(Stream archive, GuestRelease? expected = null)
    {
        var selected = Authenticate(archive, expected);
        ReadLayout(archive, selected, (record, image, template) => Guest.Verify(record, image, template, selected));
        return selected;
    }

    internal static GuestRelease Install(Stream archive, Func<GuestRelease, string> newStage, GuestRelease? expected = null)
    {
        var selected = Authenticate(archive, expected);
        ReadLayout(archive, selected, (record, image, template) =>
        {
            string empty = newStage(selected);
            Copies.New(record, Path.Combine(empty, "release.json"), selected.ReleaseHash);
            Copies.New(image, Path.Combine(empty, "Browser.qcow2"), selected.Image);
            Copies.New(template, Path.Combine(empty, "EmptyProfiles.qcow2"), selected.Template);
        });
        return selected;
    }

    // The optional offline regression uses this read-only parser directly to
    // inspect an original tar's small records and headers without copying it.
    internal static void ReadLayout(Stream archive, GuestRelease pin, Action<Stream, Stream, Stream> consume)
    {
        Guest.Require(archive.CanSeek && archive.Length == pin.Bytes, "Unsupported offline media length.");
        archive.Position = 0;
        using var reader = new TarReader(archive, leaveOpen: true);
        Dictionary<string, Stream> selected = new(StringComparer.Ordinal);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        while (reader.GetNextEntry(copyData: false) is { } entry)
        {
            Guest.Require(seen.Count < 64 && entry.Name.StartsWith(pin.Prefix + "/", StringComparison.Ordinal) &&
                          seen.Add(entry.Name) && entry.EntryType is TarEntryType.RegularFile or TarEntryType.Directory,
                          "Unexpected archive entry, link or duplicate.");
            string name = entry.Name[(pin.Prefix.Length + 1)..];
            Guest.Require(!name.Contains('\\') && !name.Contains(':') &&
                          !name.Split('/').Any(p => p is "." or ".."), "Unexpected archive path.");
            long expected = name switch
            {
                "tools/release.json" => pin.RecordBytes,
                "OFFLINE.json" => pin.ManifestBytes,
                "payload/Browser.qcow2" => pin.ImageBytes,
                "payload/EmptyProfiles.qcow2" => pin.TemplateBytes,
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
        Guest.Require(Guest.Hash(release) == pin.ReleaseHash && Guest.Hash(manifest) == pin.ManifestHash,
                      "Wrong offline release record.");
        Guest.Require(Guest.AuthenticateRecord(release) == pin, "Mismatched release identity.");
        using var source = Guest.Object(release);
        Guest.Require(source.RootElement.GetProperty("sourceBuildRecordSHA256").GetString() == pin.BuildHash,
                      "Offline package does not reference the approved build.");
        using var doc = Guest.Object(manifest);
        var root = doc.RootElement;
        var entries = root.GetProperty("files");
        Guest.Require(root.GetProperty("schema").GetString() == "ynx-linux-offline-v1" &&
                      root.GetProperty("version").GetString() == pin.Release &&
                      root.GetProperty("guestArchitecture").GetString() == "aarch64" &&
                      root.GetProperty("profileSchema").GetInt32() == 1 &&
                      root.GetProperty("personalProfilesIncluded").ValueKind == System.Text.Json.JsonValueKind.False &&
                      root.GetProperty("releaseSHA256").GetString() == pin.ReleaseHash &&
                      entries.GetProperty("tools/release.json").GetString() == pin.ReleaseHash &&
                      entries.GetProperty("payload/Browser.qcow2").GetString() == pin.Image &&
                      entries.GetProperty("payload/EmptyProfiles.qcow2").GetString() == pin.Template,
                      "Offline pins do not match this guest.");
        Guest.ValidateHeader(image, true);
        Guest.ValidateHeader(template, false);
        consume(release, image, template);
    }
}
