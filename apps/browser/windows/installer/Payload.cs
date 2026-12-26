using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace YNXBrowser.Setup;

internal sealed record Entry(string Path, long Bytes, string SHA256);
internal sealed record Payload(string Version, string Rid, Entry[] Files)
{
    public const string ExpectedVersion = "0.4.3-windows-qa14";

    public static Payload Read(Stream manifest, string rid)
    {
        var data = JsonSerializer.Deserialize<Payload>(manifest, new JsonSerializerOptions
        {
            UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
        });
        if (data == null || data.Version != ExpectedVersion || data.Rid != rid ||
            rid is not ("win-x64" or "win-arm64") || data.Files == null || data.Files.Length is 0 or > 2000)
            throw new InvalidDataException("This is not the expected Windows QA payload.");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in data.Files)
        {
            if (f == null || string.IsNullOrEmpty(f.Path) || f.Path.Length > 190 || f.Path.Split('/').Any(part =>
                part.Length == 0 || part.StartsWith('.') || part.EndsWith('.') ||
                part.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('.' or '-' or '_'))) ||
                !names.Add(f.Path) || f.Bytes < 0 || f.SHA256 == null || f.SHA256.Length != 64 ||
                !f.SHA256.All(char.IsAsciiHexDigit))
                throw new InvalidDataException("The installer manifest contains an invalid entry.");
        }
        foreach (string required in new[] { "YNXBrowser.exe", "YNXBrowser.dll", "WebView2Loader.dll", "coreclr.dll" })
            if (!names.Contains(required)) throw new InvalidDataException("The application is incomplete.");
        return data;
    }

    public static void CheckDirectory(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("A redirected file or directory was encountered.");
    }

    static string Resolve(string root, string name, bool create)
    {
        CheckDirectory(root);
        var parts = name.Split('/');
        var path = root;
        foreach (string part in parts[..^1])
        {
            path = Path.Combine(path, part);
            if (create) Directory.CreateDirectory(path);
            CheckDirectory(path);
        }
        return Path.Combine(path, parts[^1]);
    }

    public void InstallFiles(string source, string parent, string target)
    {
        if (Directory.Exists(target) || File.Exists(target))
            throw new IOException("The destination already exists. No update was performed.");
        Directory.CreateDirectory(parent);
        CheckDirectory(parent);
        string staging = Path.Combine(parent, ".installing-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        CheckDirectory(staging);
        foreach (var f in Files)
        {
            string input = Resolve(source, f.Path, false);
            CheckDirectory(input);
            string output = Resolve(staging, f.Path, true);
            using var from = new FileStream(input, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (from.Length != f.Bytes) throw new InvalidDataException("Incorrect file length: " + f.Path);
            File.Copy(input, output, overwrite: false);
            using var to = File.OpenRead(output);
            if (to.Length != f.Bytes || !Convert.ToHexString(SHA256.HashData(to)).Equals(f.SHA256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("File verification failed: " + f.Path);
        }
        // Same-volume rename, no overwrite. Only manifest files are installed.
        Directory.Move(staging, target);
    }
}
