using System.Text;
using System.Diagnostics;
using YNXDeveloper;

internal static class WindowsTaskTranscriptTests
{
    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("ynx-transcript-fixture-"); var request = Guid.NewGuid().ToString("D"); const string project = "project", workspace = "/fixture";
        try {
            var file = Path.Combine(root.FullName, "original");
            using (var transcript = new WindowsTaskTranscript(new FileStream(file, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None), project, workspace, request)) {
                transcript.Append(Encoding.UTF8.GetBytes("FIRST")); transcript.Append(Encoding.UTF8.GetBytes("尾")); transcript.Complete();
            }
            using (var stream = File.OpenRead(file)) {
                var result = WindowsTaskTranscript.Read(stream, project, workspace, request);
                if (!result.Complete || result.Truncated || Encoding.UTF8.GetString(result.Bytes) != "FIRST尾") throw new IOException("Original transcript did not reopen.");
                try { WindowsTaskTranscript.Read(stream, "foreign", workspace, request); throw new Exception("Foreign transcript was accepted."); } catch (IOException) { }
            }
            var interrupted = Path.Combine(root.FullName, "interrupted");
            using (var transcript = new WindowsTaskTranscript(new FileStream(interrupted, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None), project, workspace, request)) transcript.Append(Encoding.UTF8.GetBytes("kept"));
            using (var stream = new FileStream(interrupted, FileMode.Append, FileAccess.Write)) stream.Write(Encoding.UTF8.GetBytes("{\"partial\":"));
            using (var stream = File.OpenRead(interrupted)) {
                var result = WindowsTaskTranscript.Read(stream, project, workspace, request);
                if (result.Complete || Encoding.UTF8.GetString(result.Bytes) != "kept") throw new IOException("Interrupted transcript was misreported.");
            }
            var damagedPrefix = Path.Combine(root.FullName, "damaged-prefix"); File.WriteAllText(damagedPrefix, File.ReadAllText(interrupted).Replace("a2VwdA==", "a2VwdQ==", StringComparison.Ordinal));
            using (var stream = File.OpenRead(damagedPrefix)) try { WindowsTaskTranscript.Read(stream, project, workspace, request); throw new Exception("Changed final partial transcript frame was accepted."); } catch (IOException) { }
            var damaged = Path.Combine(root.FullName, "damaged"); var changed = File.ReadAllText(file).Replace("RklSU1Q=", "RklSU1I=", StringComparison.Ordinal); File.WriteAllText(damaged, changed);
            using (var stream = File.OpenRead(damaged)) try { WindowsTaskTranscript.Read(stream, project, workspace, request); throw new Exception("Changed transcript was accepted."); } catch (IOException) { }
            var bounded = Path.Combine(root.FullName, "bounded");
            using (var transcript = new WindowsTaskTranscript(new FileStream(bounded, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None), project, workspace, request)) {
                var block = new byte[16384]; for (var i = 0; i < WindowsTaskTranscript.RetainedLimit / block.Length; i++) transcript.Append(block); transcript.Append(new byte[] { 1 }); transcript.Complete();
            }
            using (var stream = File.OpenRead(bounded)) { var result = WindowsTaskTranscript.Read(stream, project, workspace, request); if (!result.Complete || !result.Truncated || result.Bytes.Length != WindowsTaskTranscript.RetainedLimit) throw new IOException("Bounded transcript was misreported."); }
            using (var tinyFrames = new MemoryStream()) {
                using var transcript = new WindowsTaskTranscript(tinyFrames, project, workspace, request);
                for (var i = 0; i < 15000; i++) transcript.Append(new byte[] { 65 });
                transcript.Complete();
                var result = WindowsTaskTranscript.Read(tinyFrames, project, workspace, request);
                if (!result.Complete || !result.Truncated || result.Bytes.Length == 0 || result.Bytes.Length >= 15000 || result.Bytes.Any(value => value != 65)) throw new IOException("Many short output frames lost their bounded original prefix or completion.");
            }
            var crossProcess = Path.Combine(root.FullName, "cross-process"); var executable = Environment.ProcessPath ?? throw new IOException("Fixture executable unavailable.");
            var start = new ProcessStartInfo(executable) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
            if (string.Equals(Path.GetFileNameWithoutExtension(executable), "dotnet", StringComparison.OrdinalIgnoreCase)) start.ArgumentList.Add(Environment.GetCommandLineArgs()[0]);
            start.ArgumentList.Add("--transcript-fixture-write"); start.ArgumentList.Add(crossProcess); start.ArgumentList.Add(project); start.ArgumentList.Add(workspace); start.ArgumentList.Add(request);
            using (var child = Process.Start(start) ?? throw new IOException("Transcript writer did not start.")) {
                if (!child.WaitForExit(10000)) { child.Kill(); throw new IOException("Transcript writer did not exit."); }
                if (child.ExitCode != 0) throw new IOException("Transcript writer failed: " + child.StandardError.ReadToEnd());
            }
            using (var stream = File.OpenRead(crossProcess)) { var result = WindowsTaskTranscript.Read(stream, project, workspace, request); if (!result.Complete || Encoding.UTF8.GetString(result.Bytes) != "cross-process output") throw new IOException("Cold process did not recover the original transcript."); }
            Console.WriteLine("A new process recovered the previous process's completed transcript.");
            Console.WriteLine("Original task transcript retained verified, interrupted and bounded output.");
        } finally { root.Delete(true); }
    }
}
