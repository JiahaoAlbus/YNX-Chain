using System.Formats.Tar;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using YNXDeveloper;

internal static class RuntimeArchiveTests
{
    static string Digest(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    static byte[] Bytes(string value) => Encoding.UTF8.GetBytes(value);
    internal static void Run()
    {
        var parent = Path.Combine(Path.GetTempPath(), "ynx-archive-test-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(parent);
        try
        {
            var backend = Bytes("backend"); var frontend = Bytes("frontend"); var lockFile = Bytes("{}");
            var tree = Digest(Bytes("directory:lib\ndirectory:lib/backend\nfile:lib/backend/main.js:420:" + Digest(backend) + "\ndirectory:lib/frontend\nfile:lib/frontend/index.html:420:" + Digest(frontend) + "\nfile:package-lock.json:420:" + Digest(lockFile) + "\n"));
            var lockHash = Digest(lockFile);
            var manifest = JsonSerializer.SerializeToUtf8Bytes(new { kind = "ynx-theia", version = "1.76.0", architecture = "win32-x64", treeSha256 = tree, lockSha256 = lockHash, entry = "lib/backend/main.js", frontend = "lib/frontend/index.html" });
            string MakeArchive(string path, bool unsafeName)
            {
                using var stream = File.Create(path); using var writer = new TarWriter(stream);
                void DirectoryEntry(string name) => writer.WriteEntry(new UstarTarEntry(TarEntryType.Directory, name));
                void FileEntry(string name, byte[] bytes)
                {
                    using var content = new MemoryStream(bytes); var entry = new UstarTarEntry(TarEntryType.RegularFile, name) { DataStream = content, Mode = (UnixFileMode)420 }; writer.WriteEntry(entry);
                }
                DirectoryEntry("lib"); DirectoryEntry("lib/backend"); FileEntry("lib/backend/main.js", backend);
                DirectoryEntry("lib/frontend"); FileEntry("lib/frontend/index.html", frontend);
                FileEntry("package-lock.json", lockFile); FileEntry("YNX-COMPOSED-RUNTIME.json", manifest);
                if (unsafeName) FileEntry("../escape", Bytes("bad"));
                return path;
            }
            var archive = MakeArchive(Path.Combine(parent, "valid.tar"), false);
            var pin = new WindowsRuntimeArchive.Pin(Digest(File.ReadAllBytes(archive)), tree, Digest(manifest), lockHash);
            var extracted = WindowsRuntimeArchive.Extract(archive, parent, pin);
            if (File.ReadAllText(Path.Combine(extracted, "lib", "backend", "main.js")) != "backend") throw new Exception("Extracted runtime entry changed.");
            try { WindowsRuntimeArchive.Extract(archive, parent, pin with { TreeSha256 = new string('0', 64) }); throw new Exception("Foreign runtime tree was accepted."); } catch (IOException) { }
            var unsafeArchive = MakeArchive(Path.Combine(parent, "unsafe.tar"), true);
            try { WindowsRuntimeArchive.Extract(unsafeArchive, parent, pin with { ArchiveSha256 = Digest(File.ReadAllBytes(unsafeArchive)) }); throw new Exception("Runtime path traversal was accepted."); } catch (IOException) { }
            if (File.Exists(Path.Combine(parent, "escape"))) throw new Exception("Runtime archive escaped staging.");
            Console.WriteLine("Runtime archive digest, tree, manifest and traversal validation passed.");
        }
        finally { Directory.Delete(parent, true); }
    }
}
