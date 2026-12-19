using System.Runtime.Versioning;

namespace YNXBrowser.VM;

// QEMU's Windows block driver passes narrow filenames to CreateFile.
// CreateProcessW alone does not guarantee UTF-8 handling by all providers.
// Use a private Unicode working directory and ASCII arguments for all disk I/O.
internal static class DiskNames
{
    static bool Plain(string name) => name.Length > 0 && name.All(c => c is >= ' ' and <= '~' && c != '"');

    internal static string? Select(string cwd, string path)
    {
        Guest.Require(Path.IsPathFullyQualified(cwd) && Path.IsPathFullyQualified(path), "Expected absolute storage paths.");
        string relative = Path.GetRelativePath(cwd, path);
        if (Plain(relative) && !Path.IsPathRooted(relative) &&
            string.Equals(Path.GetFullPath(relative, cwd), Path.GetFullPath(path), StringComparison.Ordinal))
            return "." + Path.DirectorySeparatorChar + relative;
        return Plain(path) ? path : null;
    }

    internal static string Argument(string cwd, string path) => Select(cwd, path) ??
        throw new InvalidDataException("A verified local ASCII disk alias is required.");
}

[SupportedOSPlatform("windows10.0.19041")]
internal sealed class DiskLease(string root, string cwd) : IDisposable
{
    readonly List<FileStream> copies = [];

    // A full verified copy is needed only for non-ASCII components which
    // cannot be eliminated by making the path relative to the session.
    // Preserve originals and existing cache entries, including mismatches.
    internal string Resolve(FileStream input, string digest, string extension)
    {
        if (DiskNames.Select(cwd, input.Name) != null) return input.Name;
        Guest.Require(extension is ".fd" or ".qcow2" && digest.Length == 64 && digest.All(char.IsAsciiHexDigit),
                      "Invalid staged disk identity.");
        var folder = Storage.Folder(root, "CheckedInputs");
        string path = Path.Combine(folder, digest + extension);
        if (!Path.Exists(path))
        {
            Storage.Resources(root, input.Length);
            Copies.New(input, path, digest);
        }
        var held = Storage.Input(path, privateFile: true);
        copies.Add(held);
        Guest.Require(held.Length == input.Length && Guest.Hash(held) == digest, "Existing disk copy changed. It was preserved.");
        _ = DiskNames.Argument(cwd, path);
        return path;
    }

    public void Dispose()
    {
        foreach (var handle in copies) handle.Dispose();
    }
}
