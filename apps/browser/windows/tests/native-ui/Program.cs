using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXBrowser.NativeUi;

sealed class Rejected(string code) : Exception(code) { }

sealed partial class Probe
{
    const string Version = "0.4.3-windows-qa35";
    const string ProbeRevision = "qa35-installed-vm-check-1";
    const string MainTitle = "YNX Browser · Windows QA 35 · WebView2";
    const string SetupTitle = "YNX Browser · Windows QA 35";
    internal const string Iana = "https://www.iana.org/domains/reserved";
    const string Csv = "https://www.iana.org/assignments/http-status-codes/http-status-codes-1.csv";
    const string CsvName = "http-status-codes-1.csv";
    const string Query = "IANA reserved domains";
    const string Draft = "QA-only private draft 纯本地";
    readonly string bundle, output;
    readonly int limit;
    readonly Stopwatch watch = Stopwatch.StartNew();
    readonly object gate = new();
    readonly Dictionary<string, object> results = new();
    readonly Dictionary<string, object> metrics = new();
    string rid = "", profile = "", target = "", shortcut = "", download = "", active = "";
    bool failed, expired;
    Process? app;
    IntPtr main, setupWindow;
    int installerPid;
    long phaseEnd;

    Probe(string bundle, string output, int timeout)
    {
        this.bundle = bundle;
        this.output = output;
        limit = timeout;
    }

    static string Env(string key) => Environment.GetEnvironmentVariable(key) ?? "";
    static void Require(bool condition, string reason)
    {
        if (!condition) throw new Rejected(reason);
    }

    static string Hash(string path)
    {
        using var s = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(s)).ToLowerInvariant();
    }

    static void MustBeAbsent(string path)
    {
        try { _ = File.GetAttributes(path); }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException) { return; }
        throw new Rejected("ExistingDataOrOutput");
    }

    static void Regular(string path, bool directory)
    {
        var a = File.GetAttributes(path);
        Require(!a.HasFlag(FileAttributes.ReparsePoint) && a.HasFlag(FileAttributes.Directory) == directory, "RedirectedOrUnexpectedPath");
    }

    [MTAThread]
    public static int Main(string[] args)
    {
        try
        {
            Require(OperatingSystem.IsWindows() && Env("GITHUB_ACTIONS") == "true" && Env("RUNNER_OS") == "Windows" &&
                    Env("RUNNER_ENVIRONMENT") == "github-hosted" && Env("YNX_WINDOWS_QA_DISPOSABLE") == "1", "DisposableWindowsRunnerRequired");
            Require(args.Length is 4 or 6, "Usage");
            var options = new Dictionary<string, string>();
            for (int i = 0; i < args.Length; i += 2)
            {
                Require(args[i] is "--bundle" or "--output" or "--timeout-seconds", "Usage");
                options.Add(args[i], args[i + 1]);
            }
            var bundle = options["--bundle"];
            var output = options["--output"];
            Require(Path.IsPathFullyQualified(bundle) && Path.IsPathFullyQualified(output) &&
                    !bundle.StartsWith(@"\\") && !output.StartsWith(@"\\"), "AbsoluteLocalPathsRequired");
            bundle = Path.TrimEndingDirectorySeparator(Path.GetFullPath(bundle));
            output = Path.TrimEndingDirectorySeparator(Path.GetFullPath(output));
            Require(!output.StartsWith(bundle + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase), "OutputOverlapsBundle");
            int limit = int.Parse(options.GetValueOrDefault("--timeout-seconds", "300"));
            Require(limit >= 90 && limit <= 420, "TimeoutOutOfRange");
            MustBeAbsent(output);
            Directory.CreateDirectory(output);
            Regular(output, true);
            var run = new Probe(bundle, output, limit);
            var task = Task.Run(run.Execute);
            if (task.Wait(TimeSpan.FromSeconds(limit))) return task.Result;
            lock (run.gate)
            {
                run.expired = true;
                run.Write("TIMEOUT", "OverallDeadline");
            }
            run.RequestOwnedClose();
            return 1;
        }
        catch (Exception ex)
        {
            Console.WriteLine("Refused: " + Reason(ex));
            return 2;
        }
    }

    static string Reason(Exception ex) => ex is Rejected ? ex.Message : ex.GetType().Name + "_" + ex.HResult.ToString("X8");

    void Write(string state, string reason = "")
    {
        var data = new { schema = 1, version = Version, probeRevision = ProbeRevision, architecture = rid, state, reason, active,
            elapsedMs = watch.ElapsedMilliseconds, timeoutSeconds = limit, stages = results, metrics };
        string tmp = Path.Combine(output, "result.new");
        File.WriteAllText(tmp, JsonSerializer.Serialize(data, new JsonSerializerOptions { WriteIndented = true }));
        File.Move(tmp, Path.Combine(output, "result.json"), true);
    }

    void Metric(string name, object value)
    {
        lock (gate) { if (!expired) metrics[name] = value; }
    }

    bool Step(string name, int seconds, Action work)
    {
        long start = watch.ElapsedMilliseconds;
        lock (gate)
        {
            if (expired) return false;
            active = name;
            phaseEnd = Math.Min(limit * 1000L - 1000, start + seconds * 1000L);
            Write("RUNNING");
        }
        string status = "PASSED", reason = "";
        try
        {
            Require(start < phaseEnd, "Deadline");
            work();
        }
        catch (Exception ex)
        {
            status = "FAILED";
            reason = Reason(ex);
            failed = true;
        }
        lock (gate)
        {
            if (expired) return false;
            results[name] = new { status, reason, durationMs = watch.ElapsedMilliseconds - start };
            Console.WriteLine(name + " " + status + " " + reason);
            active = "";
            Write("RUNNING");
        }
        return status == "PASSED";
    }

    void NotTested(string name, string reason)
    {
        lock (gate)
        {
            if (expired) return;
            failed = true; // an unmet prerequisite can never make the run pass
            results[name] = new { status = "NOT_TESTED", reason, durationMs = 0L };
            Console.WriteLine(name + " NOT_TESTED " + reason);
            Write("RUNNING");
        }
    }

    void Wait(Func<bool> probe, string failure, int milliseconds = 30000, int pollMs = 160)
    {
        long end = Math.Min(phaseEnd, watch.ElapsedMilliseconds + milliseconds);
        string transient = "";
        while (!expired && watch.ElapsedMilliseconds < end)
        {
            try { if (probe()) return; }
            catch (Exception ex) when (ex is System.Windows.Automation.ElementNotAvailableException or
                System.Windows.Automation.ElementNotEnabledException or COMException or InvalidOperationException or
                IOException or JsonException)
            { transient = Reason(ex); }
            Thread.Sleep(pollMs);
        }
        throw new Rejected(failure + (transient.Length == 0 ? "" : "_" + transient));
    }

    // Inspect the installer resource as data. Never load a candidate assembly into the test process.
    byte[] Manifest()
    {
        using var stream = File.OpenRead(Path.Combine(bundle, "Install-YNXBrowserQA.dll"));
        using var pe = new PEReader(stream);
        var reader = pe.GetMetadataReader();
        var res = reader.ManifestResources.Select(k => reader.GetManifestResource(k))
            .Single(r => reader.GetString(r.Name) == "YNXBrowser.QA.Files.json" && r.Implementation.IsNil);
        int address = checked(pe.PEHeaders.CorHeader!.ResourcesDirectory.RelativeVirtualAddress + (int)res.Offset);
        var blob = pe.GetSectionData(address).GetReader();
        int count = blob.ReadInt32();
        Require(count > 0 && count <= 1024 * 1024, "ManifestSize");
        return blob.ReadBytes(count);
    }

    readonly Dictionary<string, string> manifest = new(StringComparer.OrdinalIgnoreCase);

    void VerifyPayload(string folder, bool installer)
    {
        Regular(folder, true);
        foreach (var (name, digest) in manifest)
        {
            string path = folder;
            string[] parts = name.Split('/');
            foreach (var item in parts[..^1]) { path = Path.Combine(path, item); Regular(path, true); }
            path = Path.Combine(path, parts[^1]);
            Regular(path, false);
            Require(Hash(path).Equals(digest, StringComparison.OrdinalIgnoreCase), "PayloadHashMismatch");
        }
        var allowed = new HashSet<string>(manifest.Keys, StringComparer.OrdinalIgnoreCase);
        if (installer)
            foreach (string ext in new[] { ".exe", ".dll", ".runtimeconfig.json", ".deps.json" }) allowed.Add("Install-YNXBrowserQA" + ext);
        var queue = new Queue<string>();
        queue.Enqueue(folder);
        while (queue.TryDequeue(out var dir))
            foreach (var f in Directory.EnumerateFileSystemEntries(dir))
            {
                Require(!File.GetAttributes(f).HasFlag(FileAttributes.ReparsePoint), "UnexpectedReparsePoint");
                if (Directory.Exists(f)) queue.Enqueue(f);
                else Require(allowed.Remove(Path.GetRelativePath(folder, f).Replace('\\', '/')), "UnexpectedBundleFile");
            }
        Require(allowed.Count == 0, "IncompleteBundle");
    }

    void Preflight()
    {
        Metric("userInteractive", Environment.UserInteractive);
        rid = RuntimeInformation.OSArchitecture switch {
            Architecture.X64 => "win-x64", Architecture.Arm64 => "win-arm64", _ => throw new Rejected("UnsupportedArchitecture")
        };
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string menu = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        Require(local.Length > 0 && menu.Length > 0, "NoProfileFolders");
        profile = Path.Combine(local, "YNXBrowser", "WindowsQA");
        target = Path.Combine(local, "Programs", "YNXBrowserQA", Version + "-" + rid);
        shortcut = Path.Combine(menu, "YNX Browser Windows QA 35 (" + rid + ").lnk");
        download = Path.Combine(DownloadsFolder(), CsvName);
        MustBeAbsent(Path.Combine(local, "YNXBrowser"));
        MustBeAbsent(Path.Combine(local, "Programs", "YNXBrowserQA"));
        MustBeAbsent(shortcut);
        MustBeAbsent(download);
        MustBeAbsent(download + ".crdownload");
        Require(NoInstances("YNXBrowser") && NoInstances("Install-YNXBrowserQA"), "ExistingBrowserProcess");
        Regular(bundle, true);
        Metric("nativeProbeSha256", Hash(typeof(Probe).Assembly.Location));
        foreach (string name in new[] { "YNXBrowser.exe", "YNXBrowser.dll", "Install-YNXBrowserQA.exe", "Install-YNXBrowserQA.dll" })
        {
            string path = Path.Combine(bundle, name);
            Regular(path, false);
            Metric(name + ".sha256", Hash(path));
        }
        var raw = Manifest();
        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        Require(root.GetProperty("Version").GetString() == Version && root.GetProperty("Rid").GetString() == rid, "WrongVersionOrArchitecture");
        foreach (var entry in root.GetProperty("Files").EnumerateArray())
        {
            var name = entry.GetProperty("Path").GetString()!;
            Require(name.Length < 200 && name.Split('/').All(p => p.Length > 0 && !p.StartsWith('.') && !p.EndsWith('.') &&
                p.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.')), "UnsafeManifestName");
            manifest.Add(name, entry.GetProperty("SHA256").GetString()!);
        }
        Require(manifest.Count > 0 && manifest.Count < 2000 && manifest.ContainsKey("YNXBrowser.exe") &&
                manifest.ContainsKey("WebView2Loader.dll"), "MissingApplicationFiles");
        VerifyPayload(bundle, true);
        VerifyVmBundle();
        var dll = File.ReadAllBytes(Path.Combine(bundle, "YNXBrowser.dll"));
        Require(dll.AsSpan().IndexOf(Encoding.Unicode.GetBytes(MainTitle)) >= 0, "WrongApplicationIdentity");
        Metric("payloadFiles", manifest.Count);
        Metric("manifestSha256", Convert.ToHexString(SHA256.HashData(raw)).ToLowerInvariant());
    }
}
