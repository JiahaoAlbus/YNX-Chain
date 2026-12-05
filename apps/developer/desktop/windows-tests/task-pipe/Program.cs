using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using System.Diagnostics;
using YNXDeveloper;

if (args.Length == 5 && args[0] == "--transcript-fixture-write") {
    using var transcript = new WindowsTaskTranscript(new FileStream(args[1], FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None), args[2], args[3], args[4]);
    transcript.Append(Encoding.UTF8.GetBytes("cross-process output")); transcript.Complete(); return;
}
if (args.Length == 2 && args[0] == "--draft-lease-fixture") {
    if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("The draft lease fixture requires Windows.");
    using var held = WindowsDraftFiles.AcquireCommitLease(args[1]);
    Console.WriteLine("lease-ready"); Console.Out.Flush(); Console.ReadLine(); return;
}
static void Check(bool value, string message) { if (!value) throw new Exception(message); }
if (args.Length == 2 && args[0] == "--portable-control-failure") {
    await WindowsTaskControlRaceTests.RunPortableFailureAsync(args[1]);
    Console.WriteLine("Original dispatched control failure and cold identity retained."); return;
}
if (args.Length == 3 && args[0] == "--portable-tracked-control-bridge") {
    var bridgeRequest = Guid.ParseExact(args[1], "D").ToString("D"); var node = Path.GetFullPath(args[2]); var journal = new FixtureJournal();
    var owner = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => {
        var worker = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        worker.ArgumentList.Add("-e"); worker.ArgumentList.Add("let started=false;process.stdin.on('data',d=>{for(const s of d.toString().trim().split('\\n')){const f=JSON.parse(s);if(!started){started=true;console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'output',data:Buffer.from('READY').toString('base64')}));}else if(f.op==='input'){console.log(JSON.stringify({op:'exit',code:0}));setTimeout(()=>process.exit(0),20)}}});"); return worker;
    });
    owner.Prepare(bridgeRequest);
    await owner.StartAsync(bridgeRequest, JsonSerializer.Serialize(new { op = "start", request = bridgeRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 }));
    var bridgeDeadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
    while (owner.Inspect(bridgeRequest, 0).Next == 0) { if (DateTime.UtcNow > bridgeDeadline) throw new IOException("Original tracked fixture did not start."); await Task.Delay(10); }
    var server = new WindowsTaskSupervisorServer(null!, owner); var method = typeof(WindowsTaskSupervisorServer).GetMethod("DispatchAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
    using var output = Console.OpenStandardOutput(); string? line;
    while ((line = await Console.In.ReadLineAsync()) != null) await (Task)method.Invoke(server, new object[] { output, Encoding.UTF8.GetBytes(line), CancellationToken.None })!;
    return;
}
if (args.Length == 2 && (args[0] == "--portable-failure-bridge" || args[0] == "--portable-failure-bridge-retry")) {
    var task = Guid.ParseExact(args[1], "D").ToString("D"); var journal = new FixtureJournal();
    journal.Prepare(task); journal.RecordFailure(task, "original portable bridge failure"); journal.DenyAccess = args[0] == "--portable-failure-bridge-retry";
    var supervisor = WindowsTaskSupervisor.WithWorker(journal, Environment.CurrentDirectory, _ => throw new Exception("No worker may start."), false);
    var server = new WindowsTaskSupervisorServer(null!, supervisor);
    var method = typeof(WindowsTaskSupervisorServer).GetMethod("DispatchAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
    using var output = Console.OpenStandardOutput();
    string? line; while ((line = await Console.In.ReadLineAsync()) != null) {
        await (Task)method.Invoke(server, new object[] { output, Encoding.UTF8.GetBytes(line), CancellationToken.None })!;
        journal.DenyAccess = false;
    }
    return;
}
if (args.Length == 1 && args[0] == "--portable-journal-failure") {
    // Exercise the production journal decoder, supervisor and frame serializer
    // without opening Windows handles or changing any user project.
    var projectId = Guid.NewGuid().ToString("D"); var task = Guid.NewGuid().ToString("D"); const string fixtureWorkspace = "C:\\fixture";
    var portableRecords = new List<string>(); var portablePrevious = new string('0', 64);
    void AddFailureFixture(string kind, string id, string? message = null) {
        var line = JsonSerializer.Serialize(new WindowsTaskJournal.Record(1, projectId, fixtureWorkspace, id, kind, null, null, portablePrevious, message));
        portableRecords.Add(line); portablePrevious = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
    }
    AddFailureFixture("binding", ""); AddFailureFixture("prepare", task); AddFailureFixture("failure", task, "original failure");
    var decoded = WindowsTaskJournal.Decode(Encoding.UTF8.GetBytes(string.Join("\n", portableRecords) + "\n"), projectId, fixtureWorkspace);
    Check(decoded.Active == task && decoded.Failures[task] == "original failure", "Original failure was not recovered from the journal.");
    foreach (var markerAfterExit in new[] { false, true }) {
        var receiptRecords = new List<string>(); var receiptPrevious = new string('0', 64);
        void AddReceipt(string kind, string id, int? pid = null, uint? code = null) {
            var line = JsonSerializer.Serialize(new WindowsTaskJournal.Record(1, projectId, fixtureWorkspace, id, kind, pid, code, receiptPrevious));
            receiptRecords.Add(line); receiptPrevious = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
        }
        byte[] ReceiptBytes() => Encoding.UTF8.GetBytes(string.Join("\n", receiptRecords) + "\n");
        AddReceipt("binding", ""); AddReceipt("prepare", task); AddReceipt("claim", task, 42); AddReceipt("target", task, 43);
        if (!markerAfterExit) AddReceipt("control-uncertain", task);
        AddReceipt("finish", task, code: 0);
        if (markerAfterExit) AddReceipt("control-uncertain", task);
        var state = WindowsTaskJournal.Decode(ReceiptBytes(), projectId, fixtureWorkspace);
        Check(state.UncertainControls.Contains(task) && state.Unreviewed.ContainsKey(task), "Original uncertain control was not retained in the journal.");
        AddReceipt("ack", task);
        try { WindowsTaskJournal.Decode(ReceiptBytes(), projectId, fixtureWorkspace); throw new Exception("Uncertain control was acknowledged."); } catch (IOException) { }
    }
    {
        var validateControl = typeof(WindowsTaskRelay).GetMethod("ValidateRequest", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic)!;
        var controlId = Guid.NewGuid().ToString("D"); var receiptToken = Guid.NewGuid().ToString("D");
        validateControl.Invoke(null, new object[] { Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "control-observed", request = task, controlId, receiptToken })) });
        try { validateControl.Invoke(null, new object[] { Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "control-observed", request = task, controlId = "invalid" })) }); throw new Exception("Invalid original control passed the relay."); }
        catch (System.Reflection.TargetInvocationException error) when (error.InnerException is IOException) { }
    }
    {
        var lines = new List<string>(); var prior = new string('0', 64); var control = Guid.NewGuid().ToString("D") + ":" + Guid.NewGuid().ToString("D");
        void AddControl(string kind, string id, int? pid = null, uint? code = null, string? message = null) {
            var line = JsonSerializer.Serialize(new WindowsTaskJournal.Record(1, projectId, fixtureWorkspace, id, kind, pid, code, prior, message));
            lines.Add(line); prior = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
        }
        byte[] ControlBytes() => Encoding.UTF8.GetBytes(string.Join("\n", lines) + "\n");
        AddControl("binding", ""); AddControl("prepare", task); AddControl("claim", task, 42); AddControl("target", task, 43); AddControl("control-begin", task, message: control); AddControl("finish", task, code: 0);
        Check(WindowsTaskJournal.Decode(ControlBytes(), projectId, fixtureWorkspace).PendingControls[task] == control, "Original control identity was lost on replay.");
        var pendingBytes = ControlBytes(); AddControl("ack", task);
        try { WindowsTaskJournal.Decode(ControlBytes(), projectId, fixtureWorkspace); throw new Exception("Pending control was acknowledged."); } catch (IOException) { }
        lines.RemoveAt(lines.Count - 1); prior = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(lines[^1]))).ToLowerInvariant();
        AddControl("control-observed", task, message: control); AddControl("ack", task);
        Check(WindowsTaskJournal.Decode(ControlBytes(), projectId, fixtureWorkspace).Unreviewed.Count == 0 && pendingBytes.Length > 0, "Confirmed original control could not be retired.");
    }
    var journal = new FixtureJournal(); journal.Prepare(task); journal.RecordFailure(task, "original failure"); journal.RecordFailure(task, "later failure");
    var supervisor = WindowsTaskSupervisor.WithWorker(journal, Environment.CurrentDirectory, _ => throw new Exception("No worker may start."), false);
    var snapshot = supervisor.Inspect(task, 0);
    Check(snapshot.Unknown && snapshot.FirstFailure == "original failure", "Original failure was not preserved in the snapshot.");
    var server = new WindowsTaskSupervisorServer(null!, supervisor); using var stream = new MemoryStream();
    var method = typeof(WindowsTaskSupervisorServer).GetMethod("DispatchAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
    var requestBytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "inspect", request = task, cursor = 0 }));
    await (Task)method.Invoke(server, new object[] { stream, requestBytes, CancellationToken.None })!;
    using var frame = JsonDocument.Parse(stream.ToArray());
    Check(frame.RootElement.GetProperty("firstFailure").GetString() == "original failure" && frame.RootElement.GetProperty("unknown").GetBoolean(), "Original failure was lost in the owner response.");
    journal.DenyAccess = true; using var denied = new MemoryStream();
    await (Task)method.Invoke(server, new object[] { denied, requestBytes, CancellationToken.None })!;
    using var rejected = JsonDocument.Parse(denied.ToArray());
    Check(rejected.RootElement.GetProperty("op").GetString() == "error", "Permission failure did not return a retained-record error.");
    journal.DenyAccess = false; using var retried = new MemoryStream();
    await (Task)method.Invoke(server, new object[] { retried, requestBytes, CancellationToken.None })!;
    using var recovered = JsonDocument.Parse(retried.ToArray());
    Check(recovered.RootElement.GetProperty("firstFailure").GetString() == "original failure" && recovered.RootElement.GetProperty("unknown").GetBoolean(), "Original task was not recoverable after permissions returned.");
    Console.WriteLine("Portable original task journal, supervisor and response contract passed."); return;
}
{
    const string local = "http://127.0.0.1:4321/workbench", foreign = "https://developer.ynxweb4.com/", pickerRequest = "ynx-open-folder:12345678-1234-4123-8123-123456789abc";
    Check(WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, false, true, true, local, local, pickerRequest), "Bound local picker request was rejected.");
    Check(!WindowsWorkbenchMessagePolicy.MayOpenFolder(false, true, false, true, true, local, local, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, false, false, true, true, local, local, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, true, true, true, local, local, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, false, false, true, foreign, local, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, false, true, false, local, foreign, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, false, true, true, local + "?old", local, pickerRequest) &&
          !WindowsWorkbenchMessagePolicy.MayOpenFolder(true, true, false, true, true, local, local, "ynx-open-folder:C:\\other"), "Foreign, stale or path-bearing picker request was accepted.");
    Check(!WindowsWorkbenchMessagePolicy.TryFolderRequest("ynx-open-folder", out _) && !WindowsWorkbenchMessagePolicy.TryFolderRequest(pickerRequest + ":C:\\other", out _) && !WindowsWorkbenchMessagePolicy.TryFolderRequest(pickerRequest.ToUpperInvariant(), out _) && !WindowsWorkbenchMessagePolicy.TryFolderRequest("ynx-open-folder:12345678-1234-1123-8123-123456789abc", out _), "Malformed picker identity was accepted.");
    Console.WriteLine("Only the current ready local workbench can request the native folder picker.");
}
{
    var identityConflictCalls = 0; var identityConflictContent = Encoding.UTF8.GetBytes("original");
    var conflictBroker = new WindowsProjectFileBroker(_ => new WindowsProjectFiles.Snapshot(identityConflictContent, new string('a', 64)), _ => throw new IOException(), _ => throw new IOException(),
        (_, _, _) => throw new IOException(), () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(),
        saveIdentified: (path, _, _, _) => { identityConflictCalls++; if (path == "denied") throw new WindowsProjectDeniedException("denied", new UnauthorizedAccessException()); if (path == "unknown") throw new IOException("unknown"); throw new WindowsProjectConflictException("replaced"); });
    var conflictFrames = new[] { JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "save-identified", path = "file", expected = new string('a', 64), lease = Guid.NewGuid().ToString("D"), content = "" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "read", path = "file" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "save-identified", path = "denied", expected = new string('a', 64), lease = Guid.NewGuid().ToString("D"), content = "" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "save-identified", path = "unknown", expected = new string('a', 64), lease = Guid.NewGuid().ToString("D"), content = "" }) };
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Join("\n", conflictFrames) + "\n")); using var output = new MemoryStream();
    await conflictBroker.RunAsync(input, output, CancellationToken.None);
    var replies = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
    using var identityFirstReply = JsonDocument.Parse(replies[0]); using var identitySecondReply = JsonDocument.Parse(replies[1]); using var identityThirdReply = JsonDocument.Parse(replies[2]); using var identityFourthReply = JsonDocument.Parse(replies[3]);
    Check(identityConflictCalls == 3 && identityFirstReply.RootElement.GetProperty("code").GetString() == "PROJECT_CONFLICT" && identitySecondReply.RootElement.GetProperty("ok").GetBoolean() && identityThirdReply.RootElement.GetProperty("code").GetString() == "PROJECT_NO_PERMISSIONS" && identityFourthReply.RootElement.GetProperty("code").GetString() == "PROJECT_WRITE_UNKNOWN" && Encoding.UTF8.GetString(identityConflictContent) == "original", "Prewrite conflict, permission denial and unknown write were conflated.");
    Console.WriteLine("Original file identity conflict remained prewrite and left project reads available.");
}
{
    using var pool = new WindowsFileLeases<MemoryStream>(1); var first = new MemoryStream(); var token = pool.Add(first);
    try { _ = pool.Add(new MemoryStream()); throw new Exception("Identity capacity was exceeded."); } catch (IOException) { }
    Check(ReferenceEquals(pool.Take(token), first), "Original identity was not returned.");
    try { _ = pool.Take(token); throw new Exception("A consumed identity was reused."); } catch (IOException) { }
    first.Dispose(); var retained = new MemoryStream(); _ = pool.Add(retained); pool.Dispose();
    Check(!retained.CanRead, "Closing the original session leaked its retained identity.");
    Console.WriteLine("Original file identity capabilities are bounded, one-time and released on session close.");
}
{
    var visited = 0;
    IEnumerable<int?> History()
    {
        for (var i = 0; i < 10050; i++) { visited++; yield return null; }
        visited++; yield return 1; visited++; yield return 2;
    }
    Check(WindowsProjectFiles.LimitUnresolved(History()).SequenceEqual(new[] { 1, 2 }) && visited == 10052, "Confirmed history hid unresolved saves or was subject to the unresolved limit.");
    try { _ = WindowsProjectFiles.LimitUnresolved(new int?[] { null, 1, 2, 3 }, 2).ToArray(); throw new Exception("Unresolved save bound was bypassed."); } catch (IOException) { }
    IEnumerable<int?> DamagedHistory() { yield return null; throw new IOException("damaged confirmed record"); }
    try { _ = WindowsProjectFiles.LimitUnresolved(DamagedHistory()).ToArray(); throw new Exception("Damaged completed history was skipped."); } catch (IOException error) when (error.Message == "damaged confirmed record") { }
    Console.WriteLine("Completed project save history remains validated without exhausting the unresolved limit.");
}
{
    var before = new string('a', 64); var after = new string('b', 64);
    foreach (Exception missing in new Exception[] { new FileNotFoundException(), new DirectoryNotFoundException(), new System.ComponentModel.Win32Exception(2), new System.ComponentModel.Win32Exception(3) })
    {
        var result = WindowsProjectFiles.InspectPendingRecord("id", "file", before, after, _ => throw missing);
        Check(result.State == "missing" && result.CurrentSha256 == null && result.OriginalSha256 == before && result.ReplacementSha256 == after, "Missing save target did not retain the original unresolved record.");
    }
    var present = WindowsProjectFiles.InspectPendingRecord("id", "file", before, after, _ => new WindowsProjectFiles.Snapshot(Array.Empty<byte>(), after));
    Check(present.State == "replacement" && present.CurrentSha256 == after, "Observed save target was not classified.");
    foreach (Exception unavailable in new Exception[] { new UnauthorizedAccessException(), new IOException("read failed"), new System.ComponentModel.Win32Exception(32), new System.ComponentModel.Win32Exception(5) })
    {
        var result = WindowsProjectFiles.InspectPendingRecord("id", "file", before, after, _ => throw unavailable);
        Check(result.State == "unavailable" && result.CurrentSha256 == null && result.OriginalSha256 == before && result.ReplacementSha256 == after, "Inaccessible save target was not kept separately from missing.");
    }
    Console.WriteLine("Missing and inaccessible original save targets remain visible and unresolved.");
}
{
    var original = new string('a', 64); var replacement = new string('b', 64);
    var saveRecoveryRecords = new[] {
        WindowsProjectFiles.InspectPendingRecord(new string('1', 32), "missing.cpp", original, replacement, _ => throw new FileNotFoundException()),
        WindowsProjectFiles.InspectPendingRecord(new string('2', 32), "existing.cpp", original, replacement, _ => new WindowsProjectFiles.Snapshot(Array.Empty<byte>(), original)),
    };
    var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(), (_, _, _) => throw new IOException(),
        () => saveRecoveryRecords, (_, _) => throw new IOException(), (_, _) => throw new IOException());
    var saveRecoveryRequest = JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "pending" }) + "\n";
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(saveRecoveryRequest)); using var output = new MemoryStream();
    await broker.RunAsync(input, output, CancellationToken.None);
    using var reply = JsonDocument.Parse(output.ToArray()); var result = reply.RootElement.GetProperty("result");
    Check(result.GetArrayLength() == 2 && result[0].GetProperty("State").GetString() == "missing" && result[0].GetProperty("CurrentSha256").ValueKind == JsonValueKind.Null && result[1].GetProperty("State").GetString() == "original", "Broker did not preserve both original recovery records.");
    Console.WriteLine("Original project broker returns missing and observed save records together.");
}
await WindowsLocalStartupCleanupTests.RunAsync();
await WindowsProjectChangeJournalTests.RunAsync();
WindowsTaskTranscriptTests.Run();
if (Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_NODE") is string controlTestNode) await WindowsTaskControlRaceTests.RunAsync(controlTestNode);
RuntimeArchiveTests.Run();
WindowsAppContainerNativeTests.Run();
{
    var reconciliations = 0;
    var missing = new WindowsProjectFileBroker(_ => throw new FileNotFoundException(), _ => throw new System.ComponentModel.Win32Exception(3), _ => throw new UnauthorizedAccessException(),
        (_, _, _) => throw new FileNotFoundException(), () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { reconciliations++; throw new IOException("Completion marker outcome unknown."); }, (_, _) => throw new IOException(),
        readIdentified: _ => throw new System.ComponentModel.Win32Exception(5));
    var frames = new[] { JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "read", path = "missing" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "stat", path = "missing" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "list", path = "denied" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "read-identified", path = "denied" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "save", path = "missing", expected = new string('a', 64), content = "" }),
        JsonSerializer.Serialize(new { id = Guid.NewGuid().ToString("D"), op = "reconcile", record = Guid.NewGuid().ToString("D"), expected = new string('a', 64) }) };
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Join("\n", frames) + "\n")); using var output = new MemoryStream();
    await missing.RunAsync(input, output, CancellationToken.None);
    var lines = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
    var codes = lines.Select(line => { using var doc = JsonDocument.Parse(line); return doc.RootElement.GetProperty("code").GetString(); }).ToArray();
    Check(codes.SequenceEqual(new[] { "PROJECT_NOT_FOUND", "PROJECT_NOT_FOUND", "PROJECT_NO_PERMISSIONS", "PROJECT_NO_PERMISSIONS", "PROJECT_WRITE_UNKNOWN", "PROJECT_WRITE_UNKNOWN" }) && reconciliations == 1, "Missing, denied or unknown project results were conflated.");
    Console.WriteLine("Original project broker distinguishes confirmed missing reads from unknown writes.");
}
{
    var draftWorkspaceFixture = "C:\\project"; var data = JsonSerializer.Serialize(new { schema = 1, workspaceHash = WindowsDraftSnapshot.Hash(Encoding.UTF8.GetBytes(draftWorkspaceFixture)), generation = 1, entries = new[] { new { uri = "untitled:one", text = "unsaved", baseHash = (string?)null } } });
    var bytes = Encoding.UTF8.GetBytes("{\"data\":" + data + ",\"sha256\":\"" + WindowsDraftSnapshot.Hash(Encoding.UTF8.GetBytes(data)) + "\"}");
    var paths = new List<string>(); Check(WindowsDraftSnapshot.Validate(bytes, draftWorkspaceFixture, paths.Add) == 1 && paths.SequenceEqual(new[] { "untitled:one" }), "Original draft snapshot did not validate.");
    try { WindowsDraftSnapshot.Validate(bytes, "C:\\other", _ => { }); throw new Exception("Foreign draft archive was accepted."); } catch (IOException) { }
    var damaged = Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(bytes).Replace("unsaved", "changed", StringComparison.Ordinal));
    try { WindowsDraftSnapshot.Validate(damaged, draftWorkspaceFixture, _ => { }); throw new Exception("Damaged draft archive was accepted."); } catch (IOException) { }
    Console.WriteLine("Original a/b draft snapshot checksum and project binding passed.");
}
if (Environment.GetEnvironmentVariable("YNX_HTTP_BRIDGE_TEST_NODE") is string httpTestNode && Environment.GetEnvironmentVariable("YNX_HTTP_BRIDGE_TEST_SOURCE") is string httpTestSource)
    await WindowsHttpMuxTests.RunAsync(httpTestNode, httpTestSource);
await WindowsDraftBridgeTests.RunReadContentionAsync();
if (Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_NODE") is string draftTestNode && Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_CHANNEL") is string draftTestChannel && Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_STORE") is string draftTestStore)
{
    await WindowsDraftBridgeTests.RunAsync(draftTestNode, draftTestChannel, draftTestStore);
    await WindowsDraftBridgeTests.RunLargeDraftAsync(draftTestNode, draftTestChannel, draftTestStore);
}
if (Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_NODE") is string largeReadNode && Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_CHANNEL") is string largeReadChannel)
{
    await WindowsDraftBridgeTests.RunLargeReadAsync(largeReadNode, largeReadChannel);
    await WindowsDraftBridgeTests.RunSaveBackupAsync(largeReadNode, largeReadChannel);
    await WindowsDraftBridgeTests.RunIdentifiedFileAsync(largeReadNode, largeReadChannel);
}
if (Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_NODE") is string watchTestNode && Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_CHANNEL") is string watchTestChannel) {
    await WindowsProjectWatchBridgeTests.RunAsync(watchTestNode, watchTestChannel);
    await WindowsProjectWatchBridgeTests.RunFailureRecoveryAsync(watchTestNode, watchTestChannel);
    await WindowsProjectWatchBridgeTests.RunAncestorRenameAsync(watchTestNode, watchTestChannel);
}
if (Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_NODE") is string transcriptTestNode && Environment.GetEnvironmentVariable("YNX_DRAFT_BRIDGE_TEST_CHANNEL") is string transcriptTestChannel)
{
    var workbench = Path.GetDirectoryName(transcriptTestChannel)!;
    await WindowsTaskTranscriptBridgeTests.RunAsync(transcriptTestNode, Path.Combine(workbench, "cpp-windows-task-relay-channel.cjs"), Path.GetFullPath(Path.Combine(workbench, "..", "..", "..", "native", "ynx-cpp", "src", "cpp-windows-terminal-recovery.cjs")));
}
{
    var id = Guid.NewGuid().ToString("D"); var uri = "file:///C:/Users/Example/Project";
    var journal = new WindowsWorkbenchUiJournal(id, uri); using var file = new MemoryStream();
    using var value = JsonDocument.Parse("{\"tabs\":[\"main.cpp\"]}");
    journal.Set(file, true, "layout", value.RootElement, false);
    var recovered = journal.Get(file, false, "layout");
    Check(recovered.Found && recovered.Value!.Value.GetProperty("tabs")[0].GetString() == "main.cpp", "Original UI state did not recover.");
    journal.Set(file, false, uri + ":breakpoints", value.RootElement, false);
    journal.Set(file, false, "file:///c%3A/Users/Example/Project:keyboard", value.RootElement, false);
    journal.Set(file, false, "layout", JsonSerializer.SerializeToElement<object?>(null), true);
    Check(!journal.Get(file, false, "layout").Found && journal.Get(file, false, uri + ":breakpoints").Found, "Original UI removal changed another key.");
    try { journal.Set(file, false, "authentication-session", value.RootElement, false); throw new Exception("Identity data entered presentation state."); } catch (IOException) { }
    var retained = file.ToArray(); using var torn = new MemoryStream(retained[..^1]);
    try { journal.Get(torn, false, "layout"); throw new Exception("Interrupted UI record was accepted."); } catch (IOException) { }
    Check(torn.ToArray().SequenceEqual(retained[..^1]), "Interrupted UI record was changed.");
    using var foreign = new MemoryStream(retained); var other = new WindowsWorkbenchUiJournal(Guid.NewGuid().ToString("D"), uri);
    try { other.Get(foreign, false, "layout"); throw new Exception("Foreign UI state was accepted."); } catch (IOException) { }
    Console.WriteLine("Original project UI journal recovers state and retains interrupted or foreign records.");
}
{
    var projectId = Guid.NewGuid().ToString("D"); var firstRequest = Guid.NewGuid().ToString("D"); var secondRequest = Guid.NewGuid().ToString("D");
    var firstIdentity = WindowsTaskSandboxIdentity.For(projectId, firstRequest);
    Check(firstIdentity == WindowsTaskSandboxIdentity.For(projectId, firstRequest) && firstIdentity != WindowsTaskSandboxIdentity.For(projectId, secondRequest) && firstIdentity != projectId, "Original task sandbox identity is not stable and separate.");
    try { WindowsTaskSandboxIdentity.For(projectId, "invalid"); throw new Exception("Invalid task identity was accepted."); } catch (ArgumentException) { }
}
{
    var descriptors = WindowsInheritedDescriptors.Build(new[] { (IntPtr)11, (IntPtr)12, (IntPtr)13, (IntPtr)91, (IntPtr)101, (IntPtr)111 }, 8);
    Check(System.Buffers.Binary.BinaryPrimitives.ReadInt32LittleEndian(descriptors) == 12 && descriptors[4] == 0x41 && descriptors[13] == 0x09 && descriptors[14] == 0x09 && descriptors[15] == 0x09 && descriptors[7] == 0 &&
        System.Buffers.Binary.BinaryPrimitives.ReadInt64LittleEndian(descriptors.AsSpan(16 + 9 * 8, 8)) == 91 && System.Buffers.Binary.BinaryPrimitives.ReadInt64LittleEndian(descriptors.AsSpan(16 + 10 * 8, 8)) == 101 && System.Buffers.Binary.BinaryPrimitives.ReadInt64LittleEndian(descriptors.AsSpan(16 + 11 * 8, 8)) == 111, "Inherited descriptor layout or scope changed.");
    try { WindowsInheritedDescriptors.Build(new[] { (IntPtr)11, (IntPtr)12, (IntPtr)13, IntPtr.Zero, (IntPtr)101, (IntPtr)111 }, 8); throw new Exception("Invalid inherited handle was accepted."); } catch (ArgumentException) { }
}
foreach (var unsafeProjectPath in new[] { "../outside", "/absolute", "dir/../outside", "file:stream", "dir\\outside", "CON.txt", "COM¹.txt", "trailing. " })
{ try { WindowsProjectFiles.Parts(unsafeProjectPath); throw new Exception("Unsafe project file path was accepted."); } catch (ArgumentException) { } }
Check(WindowsProjectFiles.Parts("src/main.cpp").Length == 2, "Valid project file path was rejected.");
Check(WindowsProjectFiles.ClassifyPending("one", "one", "two") == "original" && WindowsProjectFiles.ClassifyPending("two", "one", "two") == "replacement" && WindowsProjectFiles.ClassifyPending("other", "one", "two") == "unknown", "Interrupted-save reconciliation invented an outcome.");
{
    var content = Encoding.UTF8.GetBytes("old"); var saveCount = 0;
    string HashBytes(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
    var broker = new WindowsProjectFileBroker(path => { Check(path == "file.txt", "Broker changed project path."); return new WindowsProjectFiles.Snapshot(content, HashBytes(content)); },
        _ => new WindowsProjectFiles.FileStat(false, content.Length, 0, 0), _ => Array.Empty<WindowsProjectFiles.DirectoryEntry>(),
        (path, expected, bytes) => { Check(path == "file.txt" && expected == HashBytes(content), "Broker changed save identity."); content = bytes; saveCount++; return HashBytes(content); },
        () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException("Unavailable"));
    var readId = Guid.NewGuid().ToString("D"); var saveId = Guid.NewGuid().ToString("D");
    var first = JsonSerializer.Serialize(new { id = readId, op = "read", path = "file.txt" });
    var saveFrame = JsonSerializer.Serialize(new { id = saveId, op = "save", path = "file.txt", expected = HashBytes(content), content = Convert.ToBase64String(Encoding.UTF8.GetBytes("new")) });
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(first + "\n" + saveFrame + "\n")); using var output = new MemoryStream();
    await broker.RunAsync(input, output, CancellationToken.None); var lines = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
    using var firstReply = JsonDocument.Parse(lines[0]); using var secondReply = JsonDocument.Parse(lines[1]);
    Check(lines.Length == 2 && firstReply.RootElement.GetProperty("id").GetString() == readId && secondReply.RootElement.GetProperty("id").GetString() == saveId && secondReply.RootElement.GetProperty("ok").GetBoolean() && Encoding.UTF8.GetString(content) == "new" && saveCount == 1, "Project broker changed or repeated a save.");
    Console.WriteLine("Project broker carried one original read and save across its bounded stream.");
}
{
    using var uiFile = new MemoryStream(); var firstWrite = true;
    var ui = new WindowsWorkbenchUiJournal(Guid.NewGuid().ToString("D"), "file:///C:/Project");
    var broker = new WindowsProjectFileBroker(_ => throw new IOException(), _ => throw new IOException(), _ => throw new IOException(),
        (_, _, _) => throw new IOException(), () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException(),
        key => ui.Get(uiFile, firstWrite, key), (key, value, remove) => { ui.Set(uiFile, firstWrite, key, value, remove); firstWrite = false; }, () => ui.Flush(uiFile, firstWrite));
    var ids = Enumerable.Range(0, 3).Select(_ => Guid.NewGuid().ToString("D")).ToArray();
    var frames = new[] { JsonSerializer.Serialize(new { id = ids[0], op = "ui-set", key = "layout", value = new { tab = "main.cpp" }, remove = false }),
        JsonSerializer.Serialize(new { id = ids[1], op = "ui-get", key = "layout" }), JsonSerializer.Serialize(new { id = ids[2], op = "ui-flush" }) };
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(string.Join("\n", frames) + "\n")); using var output = new MemoryStream();
    await broker.RunAsync(input, output, CancellationToken.None); var replies = Encoding.UTF8.GetString(output.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
    using var fetched = JsonDocument.Parse(replies[1]);
    Check(replies.Length == 3 && fetched.RootElement.GetProperty("id").GetString() == ids[1] && fetched.RootElement.GetProperty("result").GetProperty("Value").GetProperty("tab").GetString() == "main.cpp", "Project UI broker changed the original state.");
    Console.WriteLine("Project broker carried original UI state and flush through its bounded stream.");
}
static async Task<NamedPipeClientStream> Connect(string name, string token, string suffix = "")
{
    var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    await client.ConnectAsync(5000);
    await client.WriteAsync(Encoding.ASCII.GetBytes(token + "\n" + suffix));
    await client.FlushAsync();
    return client;
}
using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
await using var pipe = WindowsTaskPipe.Create();
var name = pipe.Name; var capability = pipe.Capability;
Check(name.Length == 56 && capability.Length == 64, "Invalid generated channel identity.");
try { await using var rejected = WindowsTaskPipe.Restore(name, capability.ToUpperInvariant()); throw new Exception("Invalid capability accepted."); }
catch (ArgumentException) { }
var accept = pipe.AcceptAsync(deadline.Token);
await using (var partial = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly)) {
    await partial.ConnectAsync(deadline.Token); await partial.WriteAsync(Encoding.ASCII.GetBytes("partial"), deadline.Token); await partial.FlushAsync(deadline.Token);
}
await using (var wrong = await Connect(name, new string('0', 64))) { }
await using (var client = await Connect(name, capability, "ping"))
await using (var session = await accept)
{
    var message = new byte[4]; await session.Stream.ReadExactlyAsync(message, deadline.Token);
    Check(Encoding.ASCII.GetString(message) == "ping", "Authentication consumed a later task frame.");
    using var cancelled = new CancellationTokenSource(); var concurrent = pipe.AcceptAsync(cancelled.Token); cancelled.Cancel();
    try { await concurrent; throw new Exception("Second controller was admitted."); } catch (OperationCanceledException) { }
    await session.Stream.WriteAsync(Encoding.ASCII.GetBytes("ok"), deadline.Token);
    var reply = new byte[2]; await client.ReadExactlyAsync(reply, deadline.Token);
    Check(Encoding.ASCII.GetString(reply) == "ok", "Authenticated response changed.");
}
var second = pipe.AcceptAsync(deadline.Token);
await using (var client = await Connect(name, capability)) await using (var session = await second) { Check(session.Stream.CanRead, "Original owner could not reconnect."); }
var waiting = pipe.AcceptAsync(deadline.Token); await pipe.DisposeAsync();
try { await waiting; throw new Exception("Disposed channel accepted a client."); } catch (OperationCanceledException) { }
Console.WriteLine("Task pipe authentication, reconnect, framing and cancellation passed.");
foreach (var invalidResponse in new[] { "{\"op\":\"admitted\"}", "{\"op\":\"list\",\"active\":\"not-a-request\",\"unreviewed\":{}}", "{\"op\":\"list\",\"active\":null,\"unreviewed\":{\"00000000-0000-0000-0000-000000000000\":-1}}" })
{
    await using var malformed = WindowsTaskPipe.Create();
    var discovery = WindowsTaskOwnerConnection.DiscoverAsync(malformed.Name, malformed.Capability, deadline.Token);
    await using var session = await malformed.AcceptAsync(deadline.Token);
    var requestBytes = new byte[14]; await session.Stream.ReadExactlyAsync(requestBytes, deadline.Token);
    Check(Encoding.ASCII.GetString(requestBytes) == "{\"op\":\"list\"}\n", "Discovery sent a task-changing operation.");
    await session.Stream.WriteAsync(Encoding.ASCII.GetBytes(invalidResponse + "\n"), deadline.Token);
    try { await discovery; throw new Exception("Malformed discovery was accepted."); } catch (IOException) { }
}
await using (var bounded = WindowsTaskPipe.Create(TimeSpan.FromMilliseconds(50)))
{
    var waitingForOwner = bounded.AcceptAsync(deadline.Token);
    await using var silent = new NamedPipeClientStream(".", bounded.Name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    await silent.ConnectAsync(5000); await Task.Delay(150);
    await using var actual = await Connect(bounded.Name, bounded.Capability); await using var session = await waitingForOwner;
    Check(session.Stream.CanRead, "A silent unauthenticated client blocked the original owner.");
}

var project = Guid.NewGuid().ToString("D"); var request = Guid.NewGuid().ToString("D"); const string workspace = "C:\\project";
var records = new List<string>(); var previous = new string('0', 64);
void Add(string kind, string id, int? pid = null, uint? code = null, string? message = null)
{
    var line = JsonSerializer.Serialize(new WindowsTaskJournal.Record(1, project, workspace, id, kind, pid, code, previous, message)); records.Add(line);
    previous = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).ToLowerInvariant();
}
byte[] Bytes() => Encoding.UTF8.GetBytes(string.Join("\n", records) + "\n");
Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("target", request, 456);
Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Active == request, "Original active task was not retained.");
try { WindowsTaskJournal.Decode(Bytes()[..^1], project, workspace); throw new Exception("Incomplete record was accepted."); } catch (IOException) { }
try { WindowsTaskJournal.Decode(Bytes(), Guid.NewGuid().ToString("D"), workspace); throw new Exception("Foreign project was accepted."); } catch (IOException) { }
Add("finish", request, null, 0xc000013a); Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Unreviewed[request] == 0xc000013a, "Original exit was not retained for review.");
Add("retire", request); Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Retiring.Contains(request), "Interrupted retirement was not retained.");
Add("ack", request); Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Unreviewed.Count == 0, "Original acknowledgement was not retained.");
Add("prepare", request); try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Original request was replayed."); } catch (IOException) { }
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("abandon", request);
Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Active == null, "Proven undispatched preparation was not abandoned.");
Add("prepare", request); try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Abandoned request was reused."); } catch (IOException) { }
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("claim", request, 124);
try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Duplicate owner claim was accepted."); } catch (IOException) { }
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("target", request, 456); Add("finish", request, null, 7); Add("ack", request);
Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Unreviewed.Count == 0, "Historical direct acknowledgement no longer replays.");
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("target", request, 456); Add("finish", request, null, 7); Add("retire", request); Add("retire", request);
try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Duplicate retirement was accepted."); } catch (IOException) { }
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("transcript", request, message: "12345678:1234567890abcdef"); Add("target", request, 456); Add("finish", request, null, 7);
Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).Transcripts[request] == "12345678:1234567890abcdef" && !WindowsTaskJournal.Decode(Bytes(), project, workspace).SealedTranscripts.ContainsKey(request), "Unsealed original transcript was lost.");
Add("transcript-sealed", request, message: new string('a', 64)); Check(WindowsTaskJournal.Decode(Bytes(), project, workspace).SealedTranscripts[request] == new string('a', 64), "Original transcript seal was lost.");
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("transcript", request, message: "12345678:1234567890abcdef"); Add("target", request, 456); Add("finish", request, null, 7); Add("transcript-sealed", request, message: "invalid");
try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Invalid original transcript seal was accepted."); } catch (IOException) { }
records.Clear(); previous = new string('0', 64); Add("binding", ""); Add("prepare", request); Add("claim", request, 123); Add("transcript", request, message: "invalid");
try { WindowsTaskJournal.Decode(Bytes(), project, workspace); throw new Exception("Invalid original transcript file identity was accepted."); } catch (IOException) { }
Console.WriteLine("Original task journal transitions, identity and incomplete records passed.");
{
    var closedJournal = new FixtureJournal(); var deniedId = Guid.NewGuid().ToString("D");
    var closedOwner = WindowsTaskSupervisor.WithWorker(closedJournal, Environment.CurrentDirectory, _ => throw new Exception("Unverified worker must not start."), allowNewTasks: false);
    try { closedOwner.Prepare(deniedId); throw new Exception("Unverified isolated task was admitted."); } catch (IOException) { }
    Check(closedJournal.ActiveRequest() == null && closedJournal.Starts == 0, "Denied admission changed the original task journal.");
    var existing = Guid.NewGuid().ToString("D"); closedJournal.Prepare(existing);
    Check(closedOwner.Discover().Active == existing && closedOwner.Inspect(existing, 0).Unknown, "Closed admission hid the original uncertain task.");
    Console.WriteLine("Unverified task admission remained closed while original recovery stayed available.");
}
{
    var relayJournal = new FixtureJournal(); var relayOwner = new WindowsTaskSupervisor(relayJournal, Environment.CurrentDirectory, () => throw new Exception("Unexpected task execution."));
    await using var relayPipe = WindowsTaskPipe.Create(); using var relayCancel = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    var boundRelay = new WindowsTaskRelay(relayPipe.Name, relayPipe.Capability);
    Check(boundRelay.Matches(relayPipe.Name, relayPipe.Capability) && !boundRelay.Matches(relayPipe.Name, new string('0', 64)), "Relay accepted a different original capability.");
    var server = new WindowsTaskSupervisorServer(relayPipe, relayOwner).RunAsync(relayCancel.Token);
    var relayRequest = Guid.NewGuid().ToString("D"); relayOwner.Prepare(relayRequest);
    using var frames = new MemoryStream(Encoding.UTF8.GetBytes("{\"op\":\"list\"}\n" + JsonSerializer.Serialize(new { op = "inspect", request = relayRequest, cursor = 0 }) + "\n{\"op\":\"list\"}\n"));
    using var replies = new MemoryStream(); await new WindowsTaskRelay(relayPipe.Name, relayPipe.Capability).RunAsync(frames, replies, relayCancel.Token);
    var lines = Encoding.UTF8.GetString(replies.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
    Check(lines.Length == 3 && !Encoding.UTF8.GetString(replies.ToArray()).Contains(relayPipe.Capability), "Relay leaked its capability or lost a response.");
    using var initial = JsonDocument.Parse(lines[0]); using var observed = JsonDocument.Parse(lines[1]); using var recovered = JsonDocument.Parse(lines[2]);
    Check(initial.RootElement.GetProperty("active").GetString() == relayRequest && observed.RootElement.GetProperty("request").GetString() == relayRequest && !observed.RootElement.GetProperty("draining").GetBoolean() && recovered.RootElement.GetProperty("active").GetString() == relayRequest && relayJournal.Starts == 1 && relayJournal.Targets == 0, "Relay changed or repeated the original task.");
    foreach (var blockedOperation in new[] { "prepare", "start", "abandon-prepared", "failure" })
    {
        using var invalid = new MemoryStream(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = blockedOperation, request = relayRequest }) + "\n"));
        try { await new WindowsTaskRelay(relayPipe.Name, relayPipe.Capability).RunAsync(invalid, Stream.Null, relayCancel.Token); throw new Exception("Relay admitted an unisolated operation."); } catch (IOException) { }
    }
    relayCancel.Cancel(); try { await server; } catch (OperationCanceledException) { }
    Console.WriteLine("Task relay retained the original owner identity and never exposed its capability.");
}
{
    await using var lostPipe = WindowsTaskPipe.Create(); using var lostCancel = new CancellationTokenSource(TimeSpan.FromSeconds(10));
    var lostAccept = lostPipe.AcceptAsync(lostCancel.Token); var lostRequest = Guid.NewGuid().ToString("D");
    using var input = new MemoryStream(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "cancel", request = lostRequest }) + "\n")); using var output = new MemoryStream();
    var running = new WindowsTaskRelay(lostPipe.Name, lostPipe.Capability).RunAsync(input, output, lostCancel.Token);
    await using (var session = await lostAccept)
    using (var reader = new StreamReader(session.Stream, Encoding.UTF8, false, 1024, true))
    { using var original = JsonDocument.Parse(await reader.ReadLineAsync(lostCancel.Token) ?? "{}"); Check(original.RootElement.GetProperty("request").GetString() == lostRequest, "Relay changed the original request."); }
    await running; using var response = JsonDocument.Parse(output.ToArray());
    Check(response.RootElement.GetProperty("op").GetString() == "error" && response.RootElement.GetProperty("message").GetString()!.Contains("unknown"), "Lost original acknowledgement was not retained as unknown.");
    Console.WriteLine("Task relay preserved an uncertain original acknowledgement without retry.");
}
if (OperatingSystem.IsWindows())
{
    var testWorkspace = Path.Combine(Path.GetTempPath(), "ynx-project-test-" + Guid.NewGuid().ToString("N"));
    Directory.CreateDirectory(testWorkspace); WindowsLocalProject? localProject = null;
    try
    {
        Check(WindowsLocalProject.WouldCreate(testWorkspace), "Fresh workspace was not recognized before owner preflight.");
        try { WindowsLocalProject.Open(testWorkspace, allowCreate: false); throw new Exception("Existing-only project open created state."); }
        catch (IOException) { } catch (System.ComponentModel.Win32Exception) { }
        Check(WindowsLocalProject.WouldCreate(testWorkspace), "Existing-only project open created new state.");
        localProject = WindowsLocalProject.Open(testWorkspace);
        Check(localProject.Fresh, "New workspace did not receive a fresh private project identity.");
        Check(!WindowsLocalProject.WouldCreate(testWorkspace), "Original project identity was treated as a new project.");
        try { WindowsLocalProject.Open(testWorkspace); throw new Exception("Incomplete project was silently initialized."); }
        catch (IOException) { }
        var originalJournal = WindowsTaskJournal.CreateNew(localProject.Profile, localProject.Workspace, localProject.ProjectId);
        var endpoint = WindowsTaskPipe.GenerateEndpoint(); originalJournal.PublishChannel(endpoint.Name, endpoint.Capability);
        var ui = new WindowsWorkbenchUiStore(localProject); var oldUi = Path.Combine(localProject.Profile, "ynx-workbench-ui-v1.json");
        File.WriteAllText(oldUi, "old-state");
        try { ui.Set("layout", JsonSerializer.SerializeToElement(new { tab = "main.cpp" }), false); throw new Exception("Legacy UI state was silently replaced."); } catch (IOException) { }
        Check(File.ReadAllText(oldUi) == "old-state" && !File.Exists(Path.Combine(localProject.Profile, "ynx-windows-workbench-ui-v1.jsonl")), "Legacy UI state changed.");
        File.Delete(oldUi); ui.Set("layout", JsonSerializer.SerializeToElement(new { tab = "main.cpp" }), false);
        var uiReopened = new WindowsWorkbenchUiStore(localProject); Check(uiReopened.Get("layout").Value!.Value.GetProperty("tab").GetString() == "main.cpp", "Windows UI state did not reopen.");
        var uiPath = Path.Combine(localProject.Profile, "ynx-windows-workbench-ui-v1.jsonl"); File.AppendAllText(uiPath, "partial"); var interruptedUi = File.ReadAllBytes(uiPath);
        try { uiReopened.Set("layout", JsonSerializer.SerializeToElement(new { tab = "other.cpp" }), false); throw new Exception("Interrupted Windows UI state was replaced."); } catch (IOException) { }
        Check(File.ReadAllBytes(uiPath).SequenceEqual(interruptedUi), "Interrupted Windows UI record changed.");
        Console.WriteLine("Windows UI state retains the original project and interrupted records.");
        var fixtureFile = Path.Combine(testWorkspace, "fixture.txt"); File.WriteAllText(fixtureFile, "before");
        var projectFiles = new WindowsProjectFiles(localProject); var snapshot = projectFiles.ReadExisting("fixture.txt");
        using (var projectWatch = projectFiles.Watch())
        {
            await File.WriteAllTextAsync(fixtureFile, "external change"); var until = DateTime.UtcNow + TimeSpan.FromSeconds(10); bool observed = false;
            while (!observed && DateTime.UtcNow < until) { var batch = projectWatch.Drain(); if (batch.overflow) throw new IOException("Original Windows project monitor overflowed."); observed = batch.changes.Any(change => change.path == "fixture.txt" && change.type == 0); if (!observed) await Task.Delay(20); }
            Check(observed, "Original Windows project file update was not observed.");
        }
        await File.WriteAllTextAsync(fixtureFile, "before");
        Console.WriteLine("Windows project-bound native monitor observed the original external file update.");
        var draftDirectory = Path.Combine(localProject.Profile, "ynx-draft-recovery-v1"); Directory.CreateDirectory(draftDirectory);
        var draftFiles = new WindowsDraftFiles(projectFiles); Check(draftFiles.List().Length == 0, "Fresh inherited-ACL draft directory was not empty.");
        var draftUri = new Uri(fixtureFile).AbsoluteUri; var baseHash = snapshot.Sha256;
        byte[] DraftSnapshot(int generation, string text)
        {
            var data = JsonSerializer.Serialize(new { schema = 1, workspaceHash = WindowsDraftSnapshot.Hash(Encoding.UTF8.GetBytes(localProject.Workspace)), generation,
                entries = new[] { new { uri = draftUri, text, baseHash } } });
            return Encoding.UTF8.GetBytes("{\"data\":" + data + ",\"sha256\":\"" + WindowsDraftSnapshot.Hash(Encoding.UTF8.GetBytes(data)) + "\"}");
        }
        var originalDraft = DraftSnapshot(1, "draft one");
        File.WriteAllBytes(Path.Combine(draftDirectory, "a.json"), originalDraft);
        Check(draftFiles.Read("a.json").SequenceEqual(originalDraft), "Original draft archive changed on read.");
        var firstManifest = JsonSerializer.SerializeToElement(new[] { new { name = "a.json", sha256 = WindowsDraftSnapshot.Hash(originalDraft) } });
        var secondDraft = DraftSnapshot(2, "draft two");
        using (var heldCommit = WindowsDraftFiles.AcquireCommitLease(draftDirectory))
        {
            try { _ = draftFiles.Commit("b.json", Guid.NewGuid().ToString("D"), secondDraft, firstManifest); throw new Exception("Concurrent draft commit bypassed the original lease."); }
            catch (System.ComponentModel.Win32Exception error) when (error.NativeErrorCode == 32) { }
            Check(draftFiles.Read("a.json").SequenceEqual(originalDraft) && draftFiles.List().SequenceEqual(new[] { "a.json" }), "Blocked draft commit changed original records.");
        }
        var leaseOptions = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        if (Path.GetFileNameWithoutExtension(Environment.ProcessPath!).Equals("dotnet", StringComparison.OrdinalIgnoreCase)) leaseOptions.ArgumentList.Add(typeof(WindowsDraftFiles).Assembly.Location);
        leaseOptions.ArgumentList.Add("--draft-lease-fixture"); leaseOptions.ArgumentList.Add(draftDirectory);
        using (var leaseChild = Process.Start(leaseOptions) ?? throw new IOException("Draft lease fixture did not start."))
        {
            try {
                Check(await leaseChild.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(15)) == "lease-ready", "Draft lease fixture did not acquire the original lease.");
                try { _ = draftFiles.Manifest(); throw new Exception("Draft manifest bypassed another process's original commit lease."); }
                catch (System.ComponentModel.Win32Exception error) when (error.NativeErrorCode == 32) { }
                try { _ = draftFiles.Commit("b.json", Guid.NewGuid().ToString("D"), secondDraft, firstManifest); throw new Exception("Draft commit bypassed another process's original commit lease."); }
                catch (System.ComponentModel.Win32Exception error) when (error.NativeErrorCode == 32) { }
                await leaseChild.StandardInput.WriteLineAsync("release");
                await leaseChild.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
                Check(leaseChild.ExitCode == 0, "Draft lease fixture did not release cleanly.");
            } finally { if (!leaseChild.HasExited) { leaseChild.Kill(); await leaseChild.WaitForExitAsync(); } }
        }
        var captured = JsonSerializer.SerializeToElement(draftFiles.Manifest()).GetProperty("records");
        Check(captured.GetArrayLength() == 1 && captured[0].GetProperty("name").GetString() == "a.json" && captured[0].GetProperty("sha256").GetString() == WindowsDraftSnapshot.Hash(originalDraft), "Draft manifest did not preserve the original snapshot.");
        Console.WriteLine("Windows cross-process draft manifest shares the original commit lease.");
        _ = draftFiles.Commit("b.json", Guid.NewGuid().ToString("D"), secondDraft, firstManifest);
        var secondManifest = JsonSerializer.SerializeToElement(new[] { new { name = "a.json", sha256 = WindowsDraftSnapshot.Hash(originalDraft) }, new { name = "b.json", sha256 = WindowsDraftSnapshot.Hash(secondDraft) } });
        var thirdDraft = DraftSnapshot(3, "draft three"); _ = draftFiles.Commit("a.json", Guid.NewGuid().ToString("D"), thirdDraft, secondManifest);
        Check(new WindowsDraftFiles(projectFiles).Read("a.json").SequenceEqual(thirdDraft) && draftFiles.List().SequenceEqual(new[] { "a.json", "b.json" }), "Original draft did not survive reopen or atomic replacement.");
        var baselineResult = JsonSerializer.SerializeToElement(draftFiles.Baseline(draftUri, "before"));
        Check(baselineResult.GetProperty("exists").GetBoolean() && baselineResult.GetProperty("hash").GetString() == baseHash, "Original project draft baseline changed.");
        var settingsPath = Path.Combine(localProject.Profile, "settings.json"); File.WriteAllText(settingsPath, "{}");
        var settingsBaseline = JsonSerializer.SerializeToElement(draftFiles.Baseline(new Uri(settingsPath).AbsoluteUri, "{}"));
        Check(settingsBaseline.GetProperty("exists").GetBoolean() && settingsBaseline.GetProperty("hash").GetString() == WindowsDraftSnapshot.Hash(Encoding.UTF8.GetBytes("{}")), "Original settings draft baseline changed.");
        try { draftFiles.Check(new Uri(Path.Combine(Path.GetTempPath(), "outside-draft.cpp")).AbsoluteUri, true); throw new Exception("Foreign draft path was accepted."); } catch (IOException) { }
        var tornDraft = Path.Combine(draftDirectory, ".pending-" + Guid.NewGuid().ToString("D")); File.WriteAllText(tornDraft, "interrupted");
        var retainedDraft = File.ReadAllBytes(tornDraft);
        try { draftFiles.Commit("b.json", Guid.NewGuid().ToString("D"), DraftSnapshot(4, "must not overwrite"), secondManifest); throw new Exception("Interrupted draft did not block a new write."); } catch (IOException) { }
        Check(File.ReadAllBytes(tornDraft).SequenceEqual(retainedDraft) && draftFiles.Read("a.json").SequenceEqual(thirdDraft), "Interrupted draft or latest snapshot changed.");
        Console.WriteLine("Windows original draft snapshots reopen and retain interrupted writes.");
        Check(projectFiles.Stat("").Directory && projectFiles.Stat("fixture.txt").Size == 6 && projectFiles.List("").Any(entry => entry.Name == "fixture.txt" && !entry.Stat.Directory), "Project directory listing or file metadata changed.");
        var savedHash = projectFiles.SaveExisting("fixture.txt", snapshot.Sha256, Encoding.UTF8.GetBytes("after"));
        Check(File.ReadAllText(fixtureFile) == "after" && projectFiles.ReadExisting("fixture.txt").Sha256 == savedHash, "Original project file did not save.");
        try { projectFiles.SaveExisting("fixture.txt", snapshot.Sha256, Encoding.UTF8.GetBytes("stale")); throw new Exception("A stale project edit overwrote newer content."); } catch (IOException) { }
        Check(File.ReadAllText(fixtureFile) == "after" && Directory.GetFiles(Path.Combine(localProject.Profile, "ynx-file-save-backups-v1"), "*.bin").Any(path => File.ReadAllText(path) == "before"), "Original project file backup or newer edit was lost.");
        Console.WriteLine("Windows project file save retained its original backup and rejected a stale edit.");
        var backupDirectory = Path.Combine(localProject.Profile, "ynx-file-save-backups-v1"); var firstDone = Directory.GetFiles(backupDirectory, "*.done").Single();
        File.Delete(firstDone); var completedButUnacknowledged = projectFiles.InspectPending().Single();
        Check(completedButUnacknowledged.State == "replacement", "Completed save without acknowledgement was not recovered.");
        projectFiles.ReconcilePending(completedButUnacknowledged.Id, completedButUnacknowledged.CurrentSha256);
        projectFiles.SaveExisting("fixture.txt", savedHash, Encoding.UTF8.GetBytes("finish"));
        var secondDone = Directory.GetFiles(backupDirectory, "*.done").Single(path => path != firstDone); File.Delete(secondDone);
        var movedFixture = Path.Combine(testWorkspace, "retained-fixture.txt"); File.Move(fixtureFile, movedFixture);
        var missingSave = projectFiles.InspectPending().Single();
        Check(missingSave.State == "missing" && missingSave.CurrentSha256 == null && File.ReadAllText(movedFixture) == "finish", "Missing target hid or changed its original save record.");
        Check(Encoding.UTF8.GetString(projectFiles.ReadPendingBackup(missingSave.Id).Content) == "after", "Original missing-target backup could not be read.");
        try { projectFiles.ReconcilePending(missingSave.Id, savedHash); throw new Exception("Missing target was reconciled."); } catch (IOException) { }
        try { projectFiles.RestorePending(missingSave.Id, savedHash); throw new Exception("Missing target was recreated."); } catch (IOException) { }
        Check(!File.Exists(fixtureFile) && File.ReadAllText(movedFixture) == "finish" && projectFiles.InspectPending().Single().Id == missingSave.Id, "Missing target recovery changed retained data.");
        Console.WriteLine("Windows missing-target save backup remained available without recreating the target.");
        File.Move(movedFixture, fixtureFile);
        using (var busyTarget = new FileStream(fixtureFile, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            var unavailableSave = projectFiles.InspectPending().Single();
            Check(unavailableSave.State == "unavailable" && unavailableSave.CurrentSha256 == null, "A locked target was reported missing or completed.");
            Check(Encoding.UTF8.GetString(projectFiles.ReadPendingBackup(unavailableSave.Id).Content) == "after", "An inaccessible target hid its original backup.");
            try { projectFiles.ReconcilePending(unavailableSave.Id, savedHash); throw new Exception("An inaccessible target was reconciled."); } catch (IOException) { }
            try { projectFiles.RestorePending(unavailableSave.Id, savedHash); throw new Exception("An inaccessible target was restored."); } catch (IOException) { }
        }
        Console.WriteLine("Windows unavailable save target retained its readable backup and remained unresolved.");
        File.WriteAllText(fixtureFile, "partial"); var unresolved = projectFiles.InspectPending().Single();
        Check(unresolved.State == "unknown", "Interrupted save was incorrectly resolved.");
        try { projectFiles.SaveExisting("fixture.txt", unresolved.CurrentSha256, Encoding.UTF8.GetBytes("new")); throw new Exception("Pending save did not block an overwrite."); } catch (IOException) { }
        try { projectFiles.RestorePending(unresolved.Id, snapshot.Sha256); throw new Exception("Stale recovery overwrote the file."); } catch (IOException) { }
        projectFiles.RestorePending(unresolved.Id, unresolved.CurrentSha256);
        Check(File.ReadAllText(fixtureFile) == "after" && projectFiles.InspectPending().Count == 0, "Original interrupted-save backup was not restored.");
        Console.WriteLine("Windows interrupted save recovery retained conflicts and restored the original backup.");
        var identified = projectFiles.ReadIdentified("fixture.txt"); var displacedFixture = Path.Combine(testWorkspace, "displaced-fixture.txt");
        File.Move(fixtureFile, displacedFixture); File.WriteAllText(fixtureFile, "after");
        try { projectFiles.SaveIdentified("fixture.txt", identified.Sha256, identified.Lease, Encoding.UTF8.GetBytes("wrong target")); throw new Exception("Same-content replacement was overwritten."); } catch (IOException) { }
        Check(File.ReadAllText(fixtureFile) == "after" && File.ReadAllText(displacedFixture) == "after", "Identity conflict changed original or replacement.");
        File.Delete(fixtureFile); File.Move(displacedFixture, fixtureFile);
        var same = projectFiles.ReadIdentified("fixture.txt"); var savedIdentity = projectFiles.SaveIdentified("fixture.txt", same.Sha256, same.Lease, Encoding.UTF8.GetBytes("identity save"));
        Check(File.ReadAllText(fixtureFile) == "identity save", "Same-identity save did not complete.");
        try { projectFiles.SaveIdentified("fixture.txt", same.Sha256, same.Lease, Encoding.UTF8.GetBytes("replayed")); throw new Exception("Original save identity was replayed."); } catch (IOException) { }
        projectFiles.ReleaseIdentified(savedIdentity.Lease); File.WriteAllText(fixtureFile, "after");
        Console.WriteLine("Windows original file identity rejects same-content replacement and consumes each save token.");
        var readOnlyIdentity = projectFiles.ReadIdentified("fixture.txt"); var originalAttributes = File.GetAttributes(fixtureFile);
        try {
            File.SetAttributes(fixtureFile, originalAttributes | FileAttributes.ReadOnly);
            try { projectFiles.SaveIdentified("fixture.txt", readOnlyIdentity.Sha256, readOnlyIdentity.Lease, Encoding.UTF8.GetBytes("denied")); throw new Exception("Read-only original was overwritten."); }
            catch (WindowsProjectDeniedException) { }
            Check(File.ReadAllText(fixtureFile) == "after", "Prewrite access denial changed the original file.");
        } finally { File.SetAttributes(fixtureFile, originalAttributes); }
        Console.WriteLine("Windows prewrite permission denial preserved the original file.");
        var reopened = WindowsLocalProject.Open(testWorkspace);
        Check(!reopened.Fresh && reopened.ProjectId == localProject.ProjectId && reopened.Profile == localProject.Profile,
            "Reopening did not preserve the original project identity.");
        var originalRequest = Guid.NewGuid().ToString("D"); originalJournal.Prepare(originalRequest);
        Check(WindowsTaskJournal.OpenExisting(reopened.Profile, reopened.Workspace, reopened.ProjectId).ActiveRequest() == originalRequest,
            "Reopening lost the original pending task.");
        originalJournal.Claim(originalRequest, Environment.ProcessId);
        string transcriptDigest; using (var transcript = originalJournal.BeginTranscript(originalRequest)) {
            originalJournal.RecordTarget(originalRequest, Environment.ProcessId); transcript.Append(Encoding.UTF8.GetBytes("original output"));
            var live = WindowsTaskJournal.OpenExisting(reopened.Profile, reopened.Workspace, reopened.ProjectId).ReadTranscript(originalRequest);
            Check(live is { Complete: false, Sealed: false } && Encoding.UTF8.GetString(live.Bytes) == "original output", "The original active transcript could not be read while its owner was writing.");
            originalJournal.Finish(originalRequest, 7); transcriptDigest = transcript.Complete();
        }
        originalJournal.SealTranscript(originalRequest, transcriptDigest);
        var reopenedJournal = WindowsTaskJournal.OpenExisting(reopened.Profile, reopened.Workspace, reopened.ProjectId); var originalTranscript = reopenedJournal.ReadTranscript(originalRequest);
        Check(originalTranscript is { Complete: true, Sealed: true, Truncated: false } && Encoding.UTF8.GetString(originalTranscript.Bytes) == "original output", "Protected original transcript did not survive reopen.");
        var transcriptPath = Path.Combine(reopened.Profile, "ynx-cpp-task-intent-windows-v1", "output-" + originalRequest + ".jsonl"); var retainedPath = transcriptPath + ".fixture-original";
        File.Move(transcriptPath, retainedPath); File.Copy(retainedPath, transcriptPath);
        try { reopenedJournal.ReadTranscript(originalRequest); throw new Exception("Replacement transcript file was accepted."); } catch (IOException) { }
        File.Delete(transcriptPath); File.Move(retainedPath, transcriptPath);
        Check(Encoding.UTF8.GetString(reopenedJournal.ReadTranscript(originalRequest)!.Bytes) == "original output", "Original transcript was not retained after replacement rejection.");
        var transcriptBytes = File.ReadAllBytes(transcriptPath);
        try {
            using (var rewritten = new WindowsTaskTranscript(new FileStream(transcriptPath, FileMode.Truncate, FileAccess.ReadWrite, FileShare.None), reopened.ProjectId, reopened.Workspace, originalRequest)) { rewritten.Append(Encoding.UTF8.GetBytes("different output")); rewritten.Complete(); }
            try { reopenedJournal.ReadTranscript(originalRequest); throw new Exception("Rewritten transcript bypassed the journal seal."); } catch (IOException) { }
        } finally { File.WriteAllBytes(transcriptPath, transcriptBytes); }
        Check(Encoding.UTF8.GetString(reopenedJournal.ReadTranscript(originalRequest)!.Bytes) == "original output", "Original sealed transcript was not restored in the fixture.");
        Console.WriteLine("Windows protected task transcript reopens and rejects replacement identity.");
        Console.WriteLine("Private Windows project identity and original task recovery passed.");
    }
    finally
    {
        if (localProject != null) Directory.Delete(Path.GetDirectoryName(localProject.Profile)!, true);
        Directory.Delete(testWorkspace, true);
    }
}
var coldJournal = new FixtureJournal(); var coldRequest = Guid.NewGuid().ToString("D"); coldJournal.Prepare(coldRequest);
var coldOwner = new WindowsTaskSupervisor(coldJournal, Environment.CurrentDirectory, () => throw new Exception("Original operation must not be replayed."));
Check(coldOwner.Inspect(coldRequest, 0).Unknown, "Cold recovery did not preserve the unresolved original task.");
var coldFrame = JsonSerializer.Serialize(new { op = "start", request = coldRequest, command = Environment.ProcessPath, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string, string>(), cols = 80, rows = 24 });
try { await coldOwner.StartAsync(coldRequest, coldFrame); throw new Exception("Cold recovery replayed an original task."); } catch (IOException) { }
var interruptedJournal = new FixtureJournal(); var interruptedRequest = Guid.NewGuid().ToString("D");
new WindowsTaskSupervisor(interruptedJournal, Environment.CurrentDirectory, () => throw new Exception("Unexpected worker.")).Prepare(interruptedRequest);
var restartedOwner = new WindowsTaskSupervisor(interruptedJournal, Environment.CurrentDirectory, () => throw new Exception("Prepared operation must not be replayed."));
var interruptedFrame = JsonSerializer.Serialize(new { op = "start", request = interruptedRequest, command = Environment.ProcessPath, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string, string>(), cols = 80, rows = 24 });
try { await restartedOwner.StartAsync(interruptedRequest, interruptedFrame); throw new Exception("Prepared original operation was replayed."); } catch (IOException) { }
var completedJournal = new FixtureJournal(); var completedRequest = Guid.NewGuid().ToString("D"); completedJournal.Prepare(completedRequest); completedJournal.Claim(completedRequest, 123); completedJournal.RecordTarget(completedRequest, 456); completedJournal.Finish(completedRequest, 7);
var completedOwner = new WindowsTaskSupervisor(completedJournal, Environment.CurrentDirectory, () => throw new Exception("Completed operation must not be replayed.")); var coldSnapshot = completedOwner.Inspect(completedRequest, 35);
Check(coldSnapshot.Ended && coldSnapshot.ExitCode == 7 && coldSnapshot.OutputUnavailable && !coldSnapshot.Unknown, "Cold recovery lost the proven exit or invented its output.");
Check(completedOwner.Discover().Unreviewed.ContainsKey(completedRequest), "Unreviewed original task was not discoverable."); completedOwner.Acknowledge(completedRequest);
var fenceJournal = new FixtureJournal(); var fenceRequest = Guid.NewGuid().ToString("D"); var fenceOwner = new WindowsTaskSupervisor(fenceJournal, Environment.CurrentDirectory, () => throw new Exception("Foreign project must not start.")); fenceOwner.Prepare(fenceRequest);
var foreignFrame = JsonSerializer.Serialize(new { op = "start", request = fenceRequest, command = Environment.ProcessPath, cwd = Path.GetPathRoot(Environment.CurrentDirectory), args = Array.Empty<string>(), env = new Dictionary<string, string>(), cols = 80, rows = 24 });
try { await fenceOwner.StartAsync(fenceRequest, foreignFrame); throw new Exception("Foreign project task was accepted."); } catch (ArgumentException) { }
Check(fenceJournal.Targets == 0, "Foreign project task reached a worker."); fenceOwner.AbandonPrepared(fenceRequest);
var failedJournal = new FixtureJournal(); var failedRequest = Guid.NewGuid().ToString("D");
var failedOwner = new WindowsTaskSupervisor(failedJournal, Environment.CurrentDirectory, () => new ProcessStartInfo(Path.Combine(Environment.CurrentDirectory, "ynx-missing-worker-for-test")) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true });
failedOwner.Prepare(failedRequest); var failedFrame = JsonSerializer.Serialize(new { op = "start", request = failedRequest, command = Environment.ProcessPath, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string, string>(), cols = 80, rows = 24 });
try { await failedOwner.StartAsync(failedRequest, failedFrame); throw new Exception("Missing worker started."); } catch (System.ComponentModel.Win32Exception) { }
Check(failedOwner.Inspect(failedRequest, 0).Unknown && failedOwner.Inspect(failedRequest, 0).FirstFailure == failedJournal.FirstFailure && failedJournal.FirstFailure != null && failedJournal.ActiveRequest() == failedRequest, "Original worker failure was not retained.");

var testNode = Environment.GetEnvironmentVariable("YNX_CONPTY_TEST_NODE");
var testWorker = Environment.GetEnvironmentVariable("YNX_CONPTY_TEST_WORKER");
var testPty = Environment.GetEnvironmentVariable("YNX_CONPTY_TEST_PTY");
if (!string.IsNullOrEmpty(testNode) && !string.IsNullOrEmpty(testWorker) && !string.IsNullOrEmpty(testPty))
{
    {
        var guardedJournal = new FixtureJournal(); var guardedId = Guid.NewGuid().ToString("D");
        var guarded = WindowsTaskSupervisor.WithWorker(guardedJournal, Environment.CurrentDirectory, _ => GuardedFixtureWorker.Start(testNode), allowNewTasks: true);
        guarded.Prepare(guardedId);
        var guardedFrame = JsonSerializer.Serialize(new { op = "start", request = guardedId, command = testNode, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await guarded.StartAsync(guardedId, guardedFrame); var until = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (!guarded.Inspect(guardedId, 0).Unknown) { if (DateTime.UtcNow > until) throw new Exception("Worker isolation rejection did not become unknown."); await Task.Delay(20); }
        Check(guardedJournal.Targets == 0 && guardedJournal.ActiveRequest() == guardedId && guardedJournal.FirstFailure == "target isolation mismatch", "Unverified target was accepted or its original record was lost.");
        Console.WriteLine("Unverified original task target stayed unknown without a target record.");
    }
    await WindowsAppContainerNativeTests.BrokerHandlesAsync(testNode);
    await WindowsAppContainerNativeTests.SandboxAccessAsync(testNode);
    await WindowsAppContainerNativeTests.IsolatedWorkerAsync(testNode);
    {
        var originalJournal = new FixtureJournal(); var originalOwner = new WindowsTaskSupervisor(originalJournal, Environment.CurrentDirectory, () => throw new Exception("Unexpected task execution."));
        await using var originalPipe = WindowsTaskPipe.Create(); using var relayDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var originalServer = new WindowsTaskSupervisorServer(originalPipe, originalOwner).RunAsync(relayDeadline.Token);
        var relayPath = Path.Combine(Path.GetDirectoryName(testWorker)!, "cpp-windows-task-relay-channel.cjs"); var originalId = Guid.NewGuid().ToString("D");
        originalOwner.Prepare(originalId);
        var relayScript = "const {Duplex}=require('node:stream');const c=require(process.argv[1]).createTaskRelayClient(Duplex.from({writable:process.stdout,readable:process.stdin}));const id=process.argv[2];(async()=>{const a=await c.call({op:'list'});if(a.active!==id)throw Error();const b=await c.call({op:'inspect',request:id,cursor:0});if(b.request!==id)throw Error();process.exit(0)})().catch(()=>process.exit(1));";
        var relayOptions = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        relayOptions.ArgumentList.Add("-e"); relayOptions.ArgumentList.Add(relayScript); relayOptions.ArgumentList.Add(relayPath); relayOptions.ArgumentList.Add(originalId);
        using var relayChild = Process.Start(relayOptions) ?? throw new IOException("Task relay test child did not start.");
        try
        {
            await new WindowsTaskRelay(originalPipe.Name, originalPipe.Capability).RunAsync(relayChild.StandardOutput.BaseStream, relayChild.StandardInput.BaseStream, relayDeadline.Token);
            await relayChild.WaitForExitAsync(relayDeadline.Token);
            Check(relayChild.ExitCode == 0 && originalJournal.Starts == 1 && originalJournal.ActiveRequest() == originalId, "Node task relay changed or repeated the original task.");
        }
        finally { if (!relayChild.HasExited) relayChild.Kill(); relayDeadline.Cancel(); try { await originalServer; } catch (OperationCanceledException) { } }
        Console.WriteLine("Native task relay and Node client preserved the same original operation.");
    }
    {
        var brokerContent = Encoding.UTF8.GetBytes("cross-old"); var brokerSaves = 0;
        string BrokerHash(byte[] value) => Convert.ToHexString(SHA256.HashData(value)).ToLowerInvariant();
        var actualBroker = new WindowsProjectFileBroker(_ => new WindowsProjectFiles.Snapshot(brokerContent, BrokerHash(brokerContent)),
            _ => new WindowsProjectFiles.FileStat(false, brokerContent.Length, 0, 0), _ => Array.Empty<WindowsProjectFiles.DirectoryEntry>(),
            (_, expected, bytes) => { Check(expected == BrokerHash(brokerContent), "Node client lost the original file digest."); brokerContent = bytes; brokerSaves++; return BrokerHash(bytes); },
            () => Array.Empty<WindowsProjectFiles.PendingSave>(), (_, _) => { }, (_, _) => throw new IOException("Unavailable"));
        var channelPath = Path.Combine(Path.GetDirectoryName(testWorker)!, "windows-project-file-channel.cjs");
        var brokerScript = "const {Duplex}=require('node:stream');const c=require(process.argv[1]).createProjectFileClient(Duplex.from({writable:process.stdout,readable:process.stdin}));(async()=>{const s=await c.stat('file.txt');if(s.directory||s.size!==9)throw Error('stat');if((await c.list('')).length!==0)throw Error('list');const reads=await Promise.all(Array.from({length:20},()=>c.read('file.txt')));if(reads.some(x=>x.content.toString()!=='cross-old'))throw Error('burst');await c.save('file.txt',reads[0].sha256,Buffer.from('cross-new'));process.exit(0)})().catch(()=>process.exit(1));";
        var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add(brokerScript); options.ArgumentList.Add(channelPath);
        using var child = Process.Start(options) ?? throw new IOException("Project channel test child did not start.");
        using var brokerDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            await actualBroker.RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, brokerDeadline.Token); await child.WaitForExitAsync(brokerDeadline.Token);
            Check(child.ExitCode == 0 && brokerSaves == 1 && Encoding.UTF8.GetString(brokerContent) == "cross-new", "Node and native project channel contracts disagree.");
        }
        finally { if (!child.HasExited) child.Kill(); }
        Console.WriteLine("Native project broker and Node client exchanged the same original save.");
    }
    var testEnvironment = new Dictionary<string, string> { ["PATH"] = Environment.GetEnvironmentVariable("PATH") ?? "" };
    foreach (var variableName in new[] { "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec" }) { var value = Environment.GetEnvironmentVariable(variableName); if (!string.IsNullOrEmpty(value)) testEnvironment[variableName] = value; }
    var uncertainJournal = new FixtureJournal(); var uncertainRequest = Guid.NewGuid().ToString("D");
    var uncertainOwner = new WindowsTaskSupervisor(uncertainJournal, Environment.CurrentDirectory, () => {
        var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'unknown',reason:'first control error'}));setTimeout(()=>console.log(JSON.stringify({op:'exit',code:0})),30)});"); return options;
    });
    uncertainOwner.Prepare(uncertainRequest); var uncertainFrame = JsonSerializer.Serialize(new { op = "start", request = uncertainRequest, command = testNode, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = testEnvironment, cols = 80, rows = 24 }); await uncertainOwner.StartAsync(uncertainRequest, uncertainFrame);
    var uncertainLimit = DateTime.UtcNow + TimeSpan.FromSeconds(10); while (!uncertainOwner.Inspect(uncertainRequest, 0).Ended) { if (DateTime.UtcNow > uncertainLimit) throw new Exception("Original exit did not reconcile the earlier unknown."); await Task.Delay(20); }
    Check(!uncertainOwner.Inspect(uncertainRequest, 0).Unknown && uncertainOwner.Inspect(uncertainRequest, 0).FirstFailure == "first control error" && uncertainJournal.FirstFailure == "first control error" && uncertainJournal.Finishes == 1, "Original exit or first cause was lost."); uncertainOwner.Acknowledge(uncertainRequest);
    var journal = new FixtureJournal();
    var supervisor = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => {
        var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add(testWorker); options.Environment["YNX_CPP_PTY_ENTRY"] = testPty; return options;
    });
    var original = Guid.NewGuid().ToString("D");
    var script = "process.stdout.write('READY\\n');process.stdin.once('data',()=>{process.stdout.write('DONE\\n');process.exit(0)});";
    var frame = JsonSerializer.Serialize(new { op = "start", request = original, command = testNode, cwd = Environment.CurrentDirectory, args = new[] { "-e", script }, env = testEnvironment, cols = 80, rows = 24 });
    supervisor.Prepare(original); await supervisor.StartAsync(original, frame);
    try { await supervisor.StartAsync(original, frame); throw new Exception("Original command was dispatched twice."); } catch (IOException) { }
    var limit = DateTime.UtcNow + TimeSpan.FromSeconds(15);
    while (!Encoding.UTF8.GetString(supervisor.Inspect(original, 0).Output.SelectMany(value => value.Bytes).ToArray()).Contains("READY")) { if (DateTime.UtcNow > limit) throw new Exception("Original worker did not become ready."); await Task.Delay(20); }
    await supervisor.ControlAsync(original, JsonSerializer.Serialize(new { op = "input", data = "go\n" }));
    while (!supervisor.Inspect(original, 0).Ended) { if (supervisor.Inspect(original, 0).Unknown || DateTime.UtcNow > limit) throw new Exception("Original worker completion is unknown."); await Task.Delay(20); }
    var snapshot = supervisor.Inspect(original, 0); Check(snapshot.ExitCode == 0 && Encoding.UTF8.GetString(snapshot.Output.SelectMany(value => value.Bytes).ToArray()).Contains("DONE"), "Original worker output or exit changed.");
    Check(journal.Starts == 1 && journal.Targets == 1 && journal.Finishes == 1, "Original operation was replayed or lost."); supervisor.Acknowledge(original);
    Console.WriteLine("Independent supervisor relayed a real original PTY and retained its identity.");

    var reconnectJournal = new FixtureJournal();
    var reconnectOwner = new WindowsTaskSupervisor(reconnectJournal, Environment.CurrentDirectory, () => {
        var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add(testWorker); options.Environment["YNX_CPP_PTY_ENTRY"] = testPty; return options;
    });
    await using var reconnectPipe = WindowsTaskPipe.Create(); using var serverCancel = new CancellationTokenSource(TimeSpan.FromSeconds(20));
    var server = new WindowsTaskSupervisorServer(reconnectPipe, reconnectOwner).RunAsync(serverCancel.Token);
    var reconnectRequest = Guid.NewGuid().ToString("D");
    var emptyDiscovery = await WindowsTaskOwnerConnection.DiscoverAsync(reconnectPipe.Name, reconnectPipe.Capability, serverCancel.Token);
    Check(emptyDiscovery.GetProperty("active").ValueKind == JsonValueKind.Null, "Discovery invented an active task.");
    var reconnectFrame = JsonSerializer.Serialize(new { op = "start", request = reconnectRequest, command = testNode, cwd = Environment.CurrentDirectory, args = new[] { "-e", script }, env = testEnvironment, cols = 80, rows = 24 });
    async Task<JsonDocument> Exchange(Stream stream, StreamReader reader, string value)
    {
        await stream.WriteAsync(Encoding.UTF8.GetBytes(value + "\n"), serverCancel.Token); await stream.FlushAsync(serverCancel.Token);
        return JsonDocument.Parse(await reader.ReadLineAsync(serverCancel.Token) ?? throw new IOException("Owner response lost."));
    }
    async Task WaitSnapshot(Stream stream, StreamReader reader, Func<JsonElement, bool> predicate)
    {
        var until = DateTime.UtcNow + TimeSpan.FromSeconds(15);
        for (;;) { using var response = await Exchange(stream, reader, JsonSerializer.Serialize(new { op = "inspect", request = reconnectRequest, cursor = 0 })); if (predicate(response.RootElement)) return; if (DateTime.UtcNow > until) throw new IOException("Original owner snapshot timed out."); await Task.Delay(20); }
    }
    await using (var firstClient = await Connect(reconnectPipe.Name, reconnectPipe.Capability))
    using (var firstReader = new StreamReader(firstClient, Encoding.UTF8, false, 1024, true))
    {
        using var prepared = await Exchange(firstClient, firstReader, JsonSerializer.Serialize(new { op = "prepare", request = reconnectRequest })); Check(prepared.RootElement.GetProperty("op").GetString() == "prepared", "Original task admission was not persisted.");
        using var accepted = await Exchange(firstClient, firstReader, reconnectFrame); Check(accepted.RootElement.GetProperty("op").GetString() == "admitted", "Original task was not admitted.");
        await WaitSnapshot(firstClient, firstReader, value => value.GetProperty("output").EnumerateArray().Any(chunk => Encoding.UTF8.GetString(Convert.FromBase64String(chunk.GetProperty("data").GetString()!)).Contains("READY")));
    }
    var recoveredDiscovery = await WindowsTaskOwnerConnection.DiscoverAsync(reconnectPipe.Name, reconnectPipe.Capability, serverCancel.Token);
    Check(recoveredDiscovery.GetProperty("active").GetString() == reconnectRequest && reconnectJournal.Starts == 1, "Discovery did not retain the original task identity.");
    await using (var secondClient = await Connect(reconnectPipe.Name, reconnectPipe.Capability))
    using (var secondReader = new StreamReader(secondClient, Encoding.UTF8, false, 1024, true))
    {
        await WaitSnapshot(secondClient, secondReader, value => value.GetProperty("output").EnumerateArray().Any(chunk => Encoding.UTF8.GetString(Convert.FromBase64String(chunk.GetProperty("data").GetString()!)).Contains("READY")));
        using var accepted = await Exchange(secondClient, secondReader, JsonSerializer.Serialize(new { op = "input", request = reconnectRequest, data = "go\n" })); Check(accepted.RootElement.GetProperty("op").GetString() == "control-accepted", "Original task input was not accepted.");
        await WaitSnapshot(secondClient, secondReader, value => value.GetProperty("ended").GetBoolean() && value.GetProperty("code").GetUInt32() == 0);
        using var acknowledgement = await Exchange(secondClient, secondReader, JsonSerializer.Serialize(new { op = "ack", request = reconnectRequest })); Check(acknowledgement.RootElement.GetProperty("op").GetString() == "acknowledged", "Original task acknowledgement failed.");
    }
    Check(reconnectJournal.Starts == 1 && reconnectJournal.Targets == 1 && reconnectJournal.Finishes == 1, "Reconnection dispatched a replacement task."); serverCancel.Cancel(); try { await server; } catch (OperationCanceledException) { }
    Console.WriteLine("Authenticated reconnect recovered the same real PTY without a second dispatch.");

    if (!OperatingSystem.IsWindows())
    {
        var proxyJournal = new FixtureJournal();
        var proxyOwner = new WindowsTaskSupervisor(proxyJournal, Environment.CurrentDirectory, () => {
            var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            options.ArgumentList.Add(testWorker); options.Environment["YNX_CPP_PTY_ENTRY"] = testPty; return options;
        });
        await using var proxyPipe = WindowsTaskPipe.Create(); using var proxyCancel = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var proxyServer = new WindowsTaskSupervisorServer(proxyPipe, proxyOwner).RunAsync(proxyCancel.Token); var proxyRequest = Guid.NewGuid().ToString("D");
        await using (var initial = await Connect(proxyPipe.Name, proxyPipe.Capability))
        using (var reader = new StreamReader(initial, Encoding.UTF8, false, 1024, true))
        {
            await initial.WriteAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "prepare", request = proxyRequest }) + "\n"), proxyCancel.Token); await initial.FlushAsync(proxyCancel.Token);
            using var response = JsonDocument.Parse(await reader.ReadLineAsync(proxyCancel.Token) ?? "{}"); Check(response.RootElement.GetProperty("op").GetString() == "prepared", "Proxy task preparation failed.");
        }
        var folder = Path.GetDirectoryName(testWorker)!;
        var proxyCode = "const {createWindowsTaskChannel}=require(process.env.YNX_TEST_CHANNEL);const {bridge}=require(process.env.YNX_TEST_PROXY);const channel=createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:process.env.YNX_TEST_NAME,YNX_CPP_OWNER_CAPABILITY:process.env.YNX_TEST_CAP},{socketPath:process.env.YNX_TEST_SOCKET});bridge({channel,request:process.env.YNX_TEST_REQUEST,command:process.execPath,args:['-e',process.env.YNX_TEST_CHILD],cwd:process.cwd(),env:{PATH:process.env.PATH},input:process.stdin,output:process.stdout,intervalMs:20}).then(code=>process.exitCode=code,()=>process.exitCode=1);";
        var proxyOptions = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        proxyOptions.ArgumentList.Add("-e"); proxyOptions.ArgumentList.Add(proxyCode);
        proxyOptions.Environment["YNX_TEST_CHANNEL"] = Path.Combine(folder, "cpp-windows-task-channel.cjs"); proxyOptions.Environment["YNX_TEST_PROXY"] = Path.Combine(folder, "cpp-windows-task-proxy.cjs");
        proxyOptions.Environment["YNX_TEST_NAME"] = proxyPipe.Name; proxyOptions.Environment["YNX_TEST_CAP"] = proxyPipe.Capability; proxyOptions.Environment["YNX_TEST_SOCKET"] = Path.Combine(Path.GetTempPath(), "CoreFxPipe_" + proxyPipe.Name); proxyOptions.Environment["YNX_TEST_REQUEST"] = proxyRequest; proxyOptions.Environment["YNX_TEST_CHILD"] = script;
        using (var proxy = Process.Start(proxyOptions) ?? throw new IOException("Synthetic backend bridge failed to start."))
        {
            for (;;) { var line = await proxy.StandardOutput.ReadLineAsync(proxyCancel.Token) ?? throw new IOException("Synthetic backend bridge exited before output."); if (line.Contains("READY")) break; }
            proxy.Kill(); await proxy.WaitForExitAsync(proxyCancel.Token); // Only this test bridge is stopped; its original PTY remains owned by proxyOwner.
        }
        await using (var recovered = await Connect(proxyPipe.Name, proxyPipe.Capability))
        using (var reader = new StreamReader(recovered, Encoding.UTF8, false, 1024, true))
        {
            async Task<JsonDocument> Send(object value) { await recovered.WriteAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value) + "\n"), proxyCancel.Token); await recovered.FlushAsync(proxyCancel.Token); return JsonDocument.Parse(await reader.ReadLineAsync(proxyCancel.Token) ?? throw new IOException("Recovered owner response lost.")); }
            using (var first = await Send(new { op = "inspect", request = proxyRequest, cursor = 0 })) Check(first.RootElement.GetProperty("output").EnumerateArray().Any(chunk => Encoding.UTF8.GetString(Convert.FromBase64String(chunk.GetProperty("data").GetString()!)).Contains("READY")), "Original output was not recovered.");
            using (var control = await Send(new { op = "input", request = proxyRequest, data = "go\n" })) Check(control.RootElement.GetProperty("op").GetString() == "control-accepted", "Recovered input was not accepted.");
            for (;;) { using var state = await Send(new { op = "inspect", request = proxyRequest, cursor = 0 }); if (state.RootElement.GetProperty("ended").GetBoolean()) { Check(state.RootElement.GetProperty("code").GetUInt32() == 0, "Recovered exit changed."); break; } await Task.Delay(20, proxyCancel.Token); }
            using var ack = await Send(new { op = "ack", request = proxyRequest }); Check(ack.RootElement.GetProperty("op").GetString() == "acknowledged", "Recovered original task was not acknowledged.");
        }
        Check(proxyJournal.Starts == 1 && proxyJournal.Targets == 1 && proxyJournal.Finishes == 1, "Backend loss caused original task replay."); proxyCancel.Cancel(); try { await proxyServer; } catch (OperationCanceledException) { }
        Console.WriteLine("The JS backend bridge was killed; the same original PTY was recovered through the authenticated owner.");
        var liveJournal = new FixtureJournal(); var liveRequest = Guid.NewGuid().ToString("D");
        var liveOwner = new WindowsTaskSupervisor(liveJournal, Environment.CurrentDirectory, () => {
            var options = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            options.ArgumentList.Add(testWorker); options.Environment["YNX_CPP_PTY_ENTRY"] = testPty; return options;
        });
        await using var livePipe = WindowsTaskPipe.Create(); using var liveDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var liveServer = new WindowsTaskSupervisorServer(livePipe, liveOwner).RunAsync(liveDeadline.Token); liveOwner.Prepare(liveRequest);
        var liveOptions = new ProcessStartInfo(testNode) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        liveOptions.ArgumentList.Add("-e"); liveOptions.ArgumentList.Add(proxyCode);
        liveOptions.Environment["YNX_TEST_CHANNEL"] = Path.Combine(folder, "cpp-windows-task-channel.cjs"); liveOptions.Environment["YNX_TEST_PROXY"] = Path.Combine(folder, "cpp-windows-task-proxy.cjs");
        liveOptions.Environment["YNX_TEST_NAME"] = livePipe.Name; liveOptions.Environment["YNX_TEST_CAP"] = livePipe.Capability; liveOptions.Environment["YNX_TEST_SOCKET"] = Path.Combine(Path.GetTempPath(), "CoreFxPipe_" + livePipe.Name); liveOptions.Environment["YNX_TEST_REQUEST"] = liveRequest; liveOptions.Environment["YNX_TEST_CHILD"] = script;
        using (var live = Process.Start(liveOptions) ?? throw new IOException("Live backend bridge failed to start."))
        {
            try
            {
                for (;;) { var line = await live.StandardOutput.ReadLineAsync(liveDeadline.Token) ?? throw new IOException("Live bridge exited before readiness."); if (line.Contains("READY")) break; }
                await live.StandardInput.WriteLineAsync("go"); await live.StandardInput.FlushAsync(liveDeadline.Token);
                var remaining = await live.StandardOutput.ReadToEndAsync(liveDeadline.Token); await live.WaitForExitAsync(liveDeadline.Token);
                Check(live.ExitCode == 0 && remaining.Contains("DONE") && liveJournal.Starts == 1 && liveJournal.Targets == 1 && liveJournal.Finishes == 1 && liveJournal.ActiveRequest() == null && liveJournal.Unreviewed().Count == 0, "Live bridge did not finish and acknowledge the original task once.");
            }
            finally { if (!live.HasExited) live.Kill(); }
        }
        liveDeadline.Cancel(); try { await liveServer; } catch (OperationCanceledException) { }
        Console.WriteLine("Native task owner and live Node bridge exchanged input and acknowledged the same real PTY exit.");
    }
}
else Console.WriteLine("Real PTY supervisor test not supplied; pipe and journal tests only.");

sealed class FixtureJournal : IWindowsTaskJournal
{
    readonly HashSet<string> uncertainControls = new();
    readonly Dictionary<string, string> pendingControls = new(); readonly HashSet<string> seenControls = new();
    string? active; readonly Dictionary<string, uint> unreviewed = new(); readonly HashSet<string> retiring = new(); readonly Dictionary<string, string> sealedTranscripts = new(); readonly Dictionary<string, MemoryStream> transcripts = new(); public int Starts, Targets, Finishes; public string? FirstFailure;
    public bool DenyAccess;
    public string? ActiveRequest() => DenyAccess ? throw new UnauthorizedAccessException("Fixture journal denied access.") : active;
    public void Prepare(string request) { if (active != null) throw new IOException(); active = request; Starts++; }
    public void Claim(string request, int ownerPid) { if (active != request || ownerPid <= 1) throw new IOException(); }
    public void RecordTarget(string request, int targetPid) { if (active != request || targetPid <= 1) throw new IOException(); Targets++; }
    public WindowsTaskTranscript BeginTranscript(string request) { if (active != request || transcripts.ContainsKey(request)) throw new IOException(); var stream = new MemoryStream(); transcripts.Add(request, stream); return new WindowsTaskTranscript(stream, "fixture", "/fixture", request); }
    public void SealTranscript(string request, string digest) { if (!unreviewed.ContainsKey(request) || !transcripts.ContainsKey(request) || !sealedTranscripts.TryAdd(request, digest)) throw new IOException(); }
    public bool TranscriptClosed(string request) => transcripts.TryGetValue(request, out var stream) && !stream.CanWrite;
    public WindowsTaskTranscript.Capture? ReadTranscript(string request) { if (!transcripts.TryGetValue(request, out var stream)) return null; using var copy = new MemoryStream(stream.ToArray()); var capture = WindowsTaskTranscript.Read(copy, "fixture", "/fixture", request); if (sealedTranscripts.TryGetValue(request, out var seal) && (!capture.Complete || capture.Digest != seal)) throw new IOException(); return capture with { Sealed = sealedTranscripts.ContainsKey(request) }; }
    public void Finish(string request, uint code) { if (active != request || Targets != 1) throw new IOException(); active = null; unreviewed.Add(request, code); Finishes++; }
    public uint? UnreviewedExit(string request) => unreviewed.TryGetValue(request, out var code) ? code : null;
    public IReadOnlyDictionary<string, uint> Unreviewed() => new Dictionary<string, uint>(unreviewed);
    public void BeginRetirement(string request) { if (!unreviewed.ContainsKey(request) || !retiring.Add(request)) throw new IOException(); }
    public bool RetirementPending(string request) => retiring.Contains(request);
    public void MarkControlUncertain(string request) { if (active != request && !unreviewed.ContainsKey(request)) throw new IOException(); uncertainControls.Add(request); }
    public bool ControlUncertain(string request) => uncertainControls.Contains(request);
    public void BeginControl(string request, string control, string receipt) { if (active != request || pendingControls.ContainsKey(request) || uncertainControls.Contains(request) || !seenControls.Add(request + ":" + control)) throw new IOException(); pendingControls.Add(request, control + ":" + receipt); }
    public void ObserveControl(string request, string control, string receipt) { if (uncertainControls.Contains(request) || !pendingControls.TryGetValue(request, out var current) || current != control + ":" + receipt) throw new IOException(); pendingControls.Remove(request); }
    public string? PendingControl(string request) => pendingControls.TryGetValue(request, out var pending) ? pending[..36] : null;
    public void Acknowledge(string request) { if (uncertainControls.Contains(request) || pendingControls.ContainsKey(request) || !unreviewed.Remove(request)) throw new IOException(); retiring.Remove(request); }
    public void RecordFailure(string request, string message) { if (active == request && FirstFailure == null) FirstFailure = message; }
    string? IWindowsTaskJournal.FirstFailure(string request) => FirstFailure;
    public void AbandonPrepared(string request) { if (active != request) throw new IOException(); active = null; }
}

sealed class GuardedFixtureWorker : IWindowsTaskWorker
{
    readonly Process process; GuardedFixtureWorker(Process process) { this.process = process; }
    public static IWindowsTaskWorker Start(string node)
    {
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));setTimeout(()=>process.exit(0),30)});");
        return new GuardedFixtureWorker(Process.Start(options) ?? throw new IOException("Fixture worker failed."));
    }
    public StreamWriter StandardInput => process.StandardInput;
    public StreamReader StandardOutput => process.StandardOutput;
    public StreamReader StandardError => process.StandardError;
    public Task WaitForExitAsync() => process.WaitForExitAsync();
    public void VerifyTarget(int pid) => throw new IOException("target isolation mismatch");
    public void Dispose() => process.Dispose();
}
