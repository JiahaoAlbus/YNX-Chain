using System.Formats.Tar;

namespace YNXBrowser.VM;

// This release accepts two pinned wrappers for the same guest. There is
// no general-purpose unpacker. Tar paths, permissions and executable content
// never become host paths, ACLs or commands.
internal static class OfflineMedia
{
    internal static void CheckLength(Stream archive, GuestRelease? expected)
    {
        // Reject a wrong-sized archive before a full read, then authenticate
        // the held stream before creating any import or touching user storage.
        long size = archive.Length;
        Guest.Require(archive.CanSeek &&
                      (expected != null ? expected.AcceptsLength(size) : GuestRelease.All.Any(item => item.AcceptsLength(size))),
                      "Unexpected archive length. No disk was installed.");
    }

    internal static GuestRelease Authenticate(Stream archive, GuestRelease? expected = null)
    {
        CheckLength(archive, expected);
        return GuestRelease.IdentifyArchive(archive.Length, Guest.Hash(archive), expected);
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

    // The optional regression can inspect the small records and headers without
    // copying a guest. The installation entry points above always authenticate
    // the complete held file first. Never unpack a .deb or run a control script.
    internal static void ReadLayout(Stream archive, GuestRelease pin, Action<Stream, Stream, Stream> consume)
    {
        Guest.Require(archive.CanSeek && pin.AcceptsLength(archive.Length), "Unsupported offline media length.");
        var installer = archive.Length == pin.Bytes ? null : pin.Installer;
        // The Debian build uses an uncompressed data.tar at a fixed reviewed
        // offset. Do not derive a location or any command from ar metadata.
        if (installer != null)
        {
            archive.Position = installer.DataTarOffset - 60;
            Span<byte> header = stackalloc byte[60];
            archive.ReadExactly(header);
            Guest.Require(header[..16].SequenceEqual("data.tar        "u8) &&
                          header[58..].SequenceEqual("\u0060\n"u8) &&
                          System.Text.Encoding.ASCII.GetString(header[48..58]).TrimEnd(' ') ==
                              (installer.Bytes - installer.DataTarOffset).ToString(System.Globalization.CultureInfo.InvariantCulture),
                          "Wrong Debian data archive.");
        }
        string prefix = installer == null ? pin.Prefix + "/" : "./usr/lib/ynx-browser-vm-qa/";
        archive.Position = installer?.DataTarOffset ?? 0;
        using var reader = new TarReader(archive, leaveOpen: true);
        Dictionary<string, Stream> selected = new(StringComparer.Ordinal);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        while (reader.GetNextEntry(copyData: false) is { } entry)
        {
            Guest.Require(seen.Count < 64 &&
                          seen.Add(entry.Name) && entry.EntryType is TarEntryType.RegularFile or TarEntryType.Directory,
                          "Unexpected archive entry, link or duplicate.");
            if (!entry.Name.StartsWith(prefix, StringComparison.Ordinal))
            {
                // The approved outer .deb also contains desktop files. They are
                // never selected, copied, interpreted or run on the host.
                Guest.Require(installer != null && entry.Name.StartsWith("./", StringComparison.Ordinal) &&
                              !entry.Name[2..].Contains('\\') && !entry.Name.Contains(':') &&
                              !entry.Name[2..].Split('/').Any(p => p is "." or ".."),
                              "Unexpected archive root.");
                continue;
            }
            string name = entry.Name[prefix.Length..];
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
