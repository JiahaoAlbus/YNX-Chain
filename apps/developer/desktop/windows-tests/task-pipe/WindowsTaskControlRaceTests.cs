using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using YNXDeveloper;

internal static class WindowsTaskControlRaceTests
{
    internal static async Task RunPortableFailureAsync(string node)
    {
      foreach (var control in new[] { "input", "cancel", "tracked-input" }) {
        var journal = new FixtureJournal(); var request = Guid.NewGuid().ToString("D"); FaultWorker? worker = null;
        var owner = WindowsTaskSupervisor.WithWorker(journal, Environment.CurrentDirectory, _ => worker = FaultWorker.Start(node), allowNewTasks: true);
        try {
            owner.Prepare(request);
            var start = JsonSerializer.Serialize(new { op = "start", request, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
            await owner.StartAsync(request, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (owner.Inspect(request, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Fixture did not become ready."); await Task.Delay(10); }
            var trackedId = Guid.NewGuid().ToString("D");
            var command = control == "tracked-input" ? JsonSerializer.Serialize(new { op = "input", request, controlId = trackedId, data = "unresolved" }) : control == "input" ? JsonSerializer.Serialize(new { op = control, request, data = "unresolved" }) : JsonSerializer.Serialize(new { op = control, request });
            try { await owner.ControlAsync(request, command); throw new Exception("Failed control was accepted."); } catch (IOException) { }
            var result = owner.Inspect(request, 0);
            if (!result.Unknown || result.FirstFailure != "Fixture control write failed." || worker?.Writes != 2 || journal.ActiveRequest() != request) throw new IOException("Control failure or original identity was not retained.");
            if (control == "tracked-input") {
                if (journal.PendingControl(request) != trackedId || !journal.ControlUncertain(request)) throw new IOException("Failed tracked control did not retain its identity and uncertainty.");
                try { owner.ObserveControl(request, trackedId, Guid.NewGuid().ToString("D")); throw new Exception("Failed control was accepted as observed."); } catch (IOException) { }
            }
            await worker.EmitExitAsync();
            while (true) { result = owner.Inspect(request, 0); if (result.Ended || result.Draining) break; if (DateTime.UtcNow > deadline) throw new IOException("Original fixture exit was not observed."); await Task.Delay(10); }
            if (!result.Unknown || result.Ended || journal.ActiveRequest() != request || journal.UnreviewedExit(request) != null) throw new IOException("A later exit erased the original uncertain control.");
            while (!journal.TranscriptClosed(request)) { if (DateTime.UtcNow > deadline) throw new IOException("Unknown task transcript remained open after worker exit."); await Task.Delay(10); }
            var cold = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => throw new IOException("Must not start another worker."));
            var recovered = cold.Inspect(request, 0);
            if (!recovered.Unknown || !recovered.OutputUnavailable || recovered.FirstFailure != "Fixture control write failed." || Encoding.UTF8.GetString(recovered.Output.SelectMany(chunk => chunk.Bytes).ToArray()) != "READY") throw new IOException("Cold inspection lost the original failure or retained output.");
        } finally { worker?.Dispose(); }
      }
      foreach (var finishBeforeReply in new[] { false, true }) foreach (var failFlush in new[] { false, true }) {
        var journal = new FixtureJournal(); var request = Guid.NewGuid().ToString("D"); FaultWorker? worker = null;
        var owner = WindowsTaskSupervisor.WithWorker(journal, Environment.CurrentDirectory, _ => worker = FaultWorker.Start(node, false), allowNewTasks: true);
        try {
          owner.Prepare(request);
          var start = JsonSerializer.Serialize(new { op = "start", request, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
          await owner.StartAsync(request, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
          while (owner.Inspect(request, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Reply-loss fixture did not become ready."); await Task.Delay(10); }
          worker!.ReleaseControl.TrySetResult(true);
          var server = new WindowsTaskSupervisorServer(null!, owner);
          var method = typeof(WindowsTaskSupervisorServer).GetMethod("DispatchAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
          using var stream = new FailedReplyStream(async () => {
            if (!finishBeforeReply) return;
            await worker.EmitExitAsync();
            while (!owner.Inspect(request, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Fixture did not finish before response loss."); await Task.Delay(10); }
          }, failFlush);
          var frame = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "input", request, data = "original" }));
          try { await (Task)method.Invoke(server, new object[] { stream, frame, CancellationToken.None })!; throw new Exception("Failed response was accepted."); } catch (IOException) { }
          if (!finishBeforeReply) await worker.EmitExitAsync();
          while (true) { var state = owner.Inspect(request, 0); if (state.Ended || state.Draining) break; if (DateTime.UtcNow > deadline) throw new IOException("Original exit was not observed."); await Task.Delay(10); }
          if (!owner.Inspect(request, 0).Unknown) throw new IOException("A lost accepted-control reply became known.");
          var cold = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => throw new IOException("Must not restart the worker."));
          if (!cold.Inspect(request, 0).Unknown) throw new IOException("Cold recovery lost the uncertain control reply.");
          try { cold.Acknowledge(request); throw new Exception("Uncertain control was acknowledged."); } catch (IOException) { }
        } finally { worker?.Dispose(); }
      }
      foreach (var failFlush in new[] { false, true }) {
        var replyJournal = new FixtureJournal(); var replyRequest = Guid.NewGuid().ToString("D"); var controlIdForReply = Guid.NewGuid().ToString("D"); FaultWorker? replyWorker = null;
        var replyOwner = WindowsTaskSupervisor.WithWorker(replyJournal, Environment.CurrentDirectory, _ => replyWorker = FaultWorker.Start(node, false), allowNewTasks: true);
        try {
          replyOwner.Prepare(replyRequest);
          var start = JsonSerializer.Serialize(new { op = "start", request = replyRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
          await replyOwner.StartAsync(replyRequest, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
          while (replyOwner.Inspect(replyRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Tracked reply-loss fixture did not become ready."); await Task.Delay(10); }
          replyWorker!.ReleaseControl.TrySetResult(true);
          var server = new WindowsTaskSupervisorServer(null!, replyOwner);
          var method = typeof(WindowsTaskSupervisorServer).GetMethod("DispatchAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
          using var stream = new FailedReplyStream(() => Task.CompletedTask, failFlush);
          var frame = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "input", request = replyRequest, controlId = controlIdForReply, data = "original" }));
          try { await (Task)method.Invoke(server, new object[] { stream, frame, CancellationToken.None })!; throw new Exception("Failed tracked response was accepted."); } catch (IOException) { }
          if (!replyOwner.Inspect(replyRequest, 0).Unknown || replyJournal.PendingControl(replyRequest) != controlIdForReply || replyJournal.ControlUncertain(replyRequest)) throw new IOException("Tracked reply loss did not retain the recoverable original identity.");
          try { replyOwner.ObserveControl(replyRequest, controlIdForReply, Guid.NewGuid().ToString("D")); throw new Exception("A forged receipt cleared a lost response."); } catch (IOException) { }
          if (failFlush) {
            using var response = JsonDocument.Parse(stream.ToArray()); var receipt = response.RootElement.GetProperty("receiptToken").GetString()!;
            using var observedStream = new MemoryStream();
            var observedFrame = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { op = "control-observed", request = replyRequest, controlId = controlIdForReply, receiptToken = receipt }));
            await (Task)method.Invoke(server, new object[] { observedStream, observedFrame, CancellationToken.None })!;
            using var observed = JsonDocument.Parse(observedStream.ToArray());
            if (observed.RootElement.GetProperty("op").GetString() != "control-observed" || replyOwner.Inspect(replyRequest, 0).Unknown || replyJournal.PendingControl(replyRequest) != null) throw new IOException("A delivered receipt could not resolve a flush failure.");
            await replyWorker.EmitExitAsync();
            while (!replyOwner.Inspect(replyRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Recovered reply fixture did not finish."); await Task.Delay(10); }
          } else if (!replyOwner.Inspect(replyRequest, 0).Unknown) throw new IOException("A missing receipt became known.");
          if (replyWorker.Writes != 2) throw new IOException("Original input was replayed after response loss.");
          if (failFlush) { replyOwner.Acknowledge(replyRequest); replyWorker = null; }
        } finally { replyWorker?.Dispose(); }
      }
      var trackedJournal = new FixtureJournal(); var trackedRequest = Guid.NewGuid().ToString("D"); var controlId = Guid.NewGuid().ToString("D"); FaultWorker? trackedWorker = null;
      var trackedOwner = WindowsTaskSupervisor.WithWorker(trackedJournal, Environment.CurrentDirectory, _ => trackedWorker = FaultWorker.Start(node, false), allowNewTasks: true);
      try {
        trackedOwner.Prepare(trackedRequest);
        var start = JsonSerializer.Serialize(new { op = "start", request = trackedRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await trackedOwner.StartAsync(trackedRequest, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (trackedOwner.Inspect(trackedRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Tracked fixture did not become ready."); await Task.Delay(10); }
        var control = JsonSerializer.Serialize(new { op = "input", request = trackedRequest, controlId, data = "original" });
        var trackedDispatch = trackedOwner.ControlAsync(trackedRequest, control);
        await trackedWorker!.ControlEntered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var duringDispatch = new WindowsTaskSupervisor(trackedJournal, Environment.CurrentDirectory, () => throw new IOException("Must not restart the worker."));
        if (trackedJournal.PendingControl(trackedRequest) != controlId || !duringDispatch.Inspect(trackedRequest, 0).Unknown) throw new IOException("Control identity was not durable before the original dispatch completed.");
        trackedWorker.ReleaseControl.TrySetResult(true); var receipt = await trackedDispatch ?? throw new IOException("Missing original receipt.");
        if (!trackedOwner.Inspect(trackedRequest, 0).Unknown || trackedJournal.PendingControl(trackedRequest) != controlId) throw new IOException("Unobserved control was not retained.");
        try { await trackedOwner.ControlAsync(trackedRequest, control); throw new Exception("Original input was redispatched."); } catch (IOException) { }
        try { await trackedOwner.ControlAsync(trackedRequest, JsonSerializer.Serialize(new { op = "input", request = trackedRequest, data = "legacy" })); throw new Exception("Legacy input bypassed the pending control."); } catch (IOException) { }
        await trackedOwner.ControlAsync(trackedRequest, JsonSerializer.Serialize(new { op = "cancel", request = trackedRequest }));
        if (trackedJournal.PendingControl(trackedRequest) != controlId) throw new IOException("Cancellation erased the pending original input.");
        try { trackedOwner.ObserveControl(trackedRequest, Guid.NewGuid().ToString("D"), receipt); throw new Exception("Foreign control was observed."); } catch (IOException) { }
        await trackedWorker.EmitExitAsync();
        while (!trackedOwner.Inspect(trackedRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Tracked fixture did not finish."); await Task.Delay(10); }
        var cold = new WindowsTaskSupervisor(trackedJournal, Environment.CurrentDirectory, () => throw new IOException("Must not restart the worker."));
        if (!cold.Inspect(trackedRequest, 0).Unknown) throw new IOException("Cold recovery lost its pending control.");
        try { cold.Acknowledge(trackedRequest); throw new Exception("Pending control was acknowledged."); } catch (IOException) { }
        try { cold.ObserveControl(trackedRequest, controlId, Guid.NewGuid().ToString("D")); throw new Exception("Forged control receipt was observed."); } catch (IOException) { }
        cold.ObserveControl(trackedRequest, controlId, receipt);
        if (cold.Inspect(trackedRequest, 0).Unknown) throw new IOException("Observed control remained unresolved.");
        try { cold.ObserveControl(trackedRequest, controlId, receipt); throw new Exception("Control receipt was observed twice."); } catch (IOException) { }
        cold.Acknowledge(trackedRequest);
      } finally { trackedWorker?.Dispose(); }
      var missingJournal = new FixtureJournal(); var missingRequest = Guid.NewGuid().ToString("D"); FaultWorker? missingWorker = null;
      var missingOwner = WindowsTaskSupervisor.WithWorker(missingJournal, Environment.CurrentDirectory, _ => missingWorker = FaultWorker.Start(node), allowNewTasks: true);
      try {
        missingOwner.Prepare(missingRequest);
        var start = JsonSerializer.Serialize(new { op = "start", request = missingRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await missingOwner.StartAsync(missingRequest, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (missingOwner.Inspect(missingRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Unproven fixture did not become ready."); await Task.Delay(10); }
        await missingWorker!.EmitUnprovenCloseAsync();
        while (!missingJournal.TranscriptClosed(missingRequest)) { if (DateTime.UtcNow > deadline) throw new IOException("Unproven task transcript remained open after worker exit."); await Task.Delay(10); }
        var cold = new WindowsTaskSupervisor(missingJournal, Environment.CurrentDirectory, () => throw new IOException("Must not start another worker."));
        var recovered = cold.Inspect(missingRequest, 0);
        if (!recovered.Unknown || !recovered.OutputUnavailable || Encoding.UTF8.GetString(recovered.Output.SelectMany(chunk => chunk.Bytes).ToArray()) != "READY" || missingJournal.ActiveRequest() != missingRequest) throw new IOException("Unproven exit lost its original record or output.");
      } finally { missingWorker?.Dispose(); }
      var normalJournal = new FixtureJournal(); var normalRequest = Guid.NewGuid().ToString("D"); FaultWorker? normalWorker = null;
      var normalOwner = WindowsTaskSupervisor.WithWorker(normalJournal, Environment.CurrentDirectory, _ => normalWorker = FaultWorker.Start(node), allowNewTasks: true);
      try {
        normalOwner.Prepare(normalRequest);
        var start = JsonSerializer.Serialize(new { op = "start", request = normalRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await normalOwner.StartAsync(normalRequest, start); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (normalOwner.Inspect(normalRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Normal fixture did not become ready."); await Task.Delay(10); }
        await normalWorker!.EmitExitAsync();
        while (!normalOwner.Inspect(normalRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Normal fixture did not finish."); await Task.Delay(10); }
        if (normalOwner.Inspect(normalRequest, 0).Unknown || normalJournal.UnreviewedExit(normalRequest) != 0) throw new IOException("Confirmed task exit lost its original completion.");
        normalOwner.Acknowledge(normalRequest); normalWorker = null;
      } finally { normalWorker?.Dispose(); }
    }
    internal static async Task RunAsync(string node)
    {
        var ring = new WindowsTaskSupervisor.ReplayBuffer(5);
        ring.Append(Encoding.ASCII.GetBytes("abc")); ring.Append(Encoding.ASCII.GetBytes("defg"));
        if (ring.First != 2 || ring.Next != 7 || Encoding.ASCII.GetString(ring.Read(0)) != "cdefg" || Encoding.ASCII.GetString(ring.Read(4)) != "efg") throw new IOException("Bounded output replay lost its original byte cursor at wraparound.");
        ring.Append(Encoding.ASCII.GetBytes("HIJKLM"));
        if (ring.First != 8 || ring.Next != 13 || Encoding.ASCII.GetString(ring.Read(0)) != "IJKLM" || ring.Read(13).Length != 0) throw new IOException("Bounded output replay lost a large append.");
        var expected = new List<byte>(); var random = new Random(42);
        for (var i = 0; i < 1000; i++) {
            var bytes = new byte[random.Next(0, 12)]; random.NextBytes(bytes); ring.Append(bytes); expected.AddRange(bytes);
            var retained = expected.TakeLast(5).ToArray();
            if (!ring.Read(ring.Next - retained.Length).SequenceEqual(retained)) throw new IOException("Bounded output replay changed its retained suffix.");
        }
        Console.WriteLine("Bounded output replay preserves original offsets across wraparound.");
        var journal = new FixtureJournal(); var request = Guid.NewGuid().ToString("D");
        var owner = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => {
            var start = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("-e"); start.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'exit',code:0}));process.stdin.resume()});"); return start;
        });
        owner.Prepare(request);
        var frame = JsonSerializer.Serialize(new { op = "start", request, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await owner.StartAsync(request, frame); var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (!owner.Inspect(request, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Original fixture did not complete."); await Task.Delay(10); }
        var control = JsonSerializer.Serialize(new { op = "input", request, data = "not sent" });
        try { await owner.ControlAsync(request, control); throw new Exception("Control after exit was accepted."); } catch (IOException) { }
        var snapshot = owner.Inspect(request, 0);
        if (!snapshot.Ended || snapshot.Unknown || snapshot.ExitCode != 0 || journal.UnreviewedExit(request) != 0) throw new IOException("Unsent control changed the proven original completion.");
        owner.Acknowledge(request);
        Console.WriteLine("Unsent control after original exit preserved the completed task record.");

        var uncertainJournal = new FixtureJournal(); var uncertainRequest = Guid.NewGuid().ToString("D"); FaultWorker? faultWorker = null;
        var uncertainOwner = WindowsTaskSupervisor.WithWorker(uncertainJournal, Environment.CurrentDirectory, _ => faultWorker = FaultWorker.Start(node), allowNewTasks: true);
        try {
            uncertainOwner.Prepare(uncertainRequest);
            var startFrame = JsonSerializer.Serialize(new { op = "start", request = uncertainRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
            await uncertainOwner.StartAsync(uncertainRequest, startFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (uncertainOwner.Inspect(uncertainRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Original fixture did not become ready."); await Task.Delay(10); }
            try { await uncertainOwner.ControlAsync(uncertainRequest, JsonSerializer.Serialize(new { op = "input", request = uncertainRequest, data = "unknown" })); throw new Exception("Failed dispatched control was accepted."); } catch (IOException) { }
            if (!uncertainOwner.Inspect(uncertainRequest, 0).Unknown || uncertainJournal.ActiveRequest() != uncertainRequest || faultWorker?.Writes != 2) throw new IOException("Dispatched control failure lost its unknown outcome.");
            Console.WriteLine("A dispatched control failure retained the original unknown task.");
        } finally { faultWorker?.Dispose(); }

        var cancelJournal = new FixtureJournal(); var cancelRequest = Guid.NewGuid().ToString("D"); FaultWorker? cancelWorker = null;
        var cancelOwner = WindowsTaskSupervisor.WithWorker(cancelJournal, Environment.CurrentDirectory, _ => cancelWorker = FaultWorker.Start(node, false), allowNewTasks: true);
        try {
            cancelOwner.Prepare(cancelRequest);
            var startFrame = JsonSerializer.Serialize(new { op = "start", request = cancelRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
            await cancelOwner.StartAsync(cancelRequest, startFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (cancelOwner.Inspect(cancelRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Original cancel fixture did not become ready."); await Task.Delay(10); }
            var cancelFrame = JsonSerializer.Serialize(new { op = "cancel", request = cancelRequest });
            var first = cancelOwner.ControlAsync(cancelRequest, cancelFrame);
            await cancelWorker!.ControlEntered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var reconnect = cancelOwner.ControlAsync(cancelRequest, cancelFrame);
            cancelWorker.ReleaseControl.TrySetResult(true);
            await Task.WhenAll(first, reconnect);
            await cancelOwner.ControlAsync(cancelRequest, cancelFrame);
            if (cancelWorker.Writes != 2 || cancelOwner.Inspect(cancelRequest, 0).Ended || cancelOwner.Inspect(cancelRequest, 0).Unknown) throw new IOException("Repeated cancellation was redispatched or falsely proved completion.");
            Console.WriteLine("Concurrent and reconnected cancellation shared the original dispatch.");
        } finally { cancelWorker?.Dispose(); }

        var pipeJournal = new FixtureJournal(); var pipeRequest = Guid.NewGuid().ToString("D"); FaultWorker? pipeWorker = null;
        var pipeOwner = WindowsTaskSupervisor.WithWorker(pipeJournal, Environment.CurrentDirectory, _ => pipeWorker = FaultWorker.Start(node, false), allowNewTasks: true);
        await using (var pipe = WindowsTaskPipe.Create())
        using (var pipeDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(20))) {
            var server = new WindowsTaskSupervisorServer(pipe, pipeOwner).RunAsync(pipeDeadline.Token);
            try {
                pipeOwner.Prepare(pipeRequest);
                var startFrame = JsonSerializer.Serialize(new { op = "start", request = pipeRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
                await pipeOwner.StartAsync(pipeRequest, startFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
                while (pipeOwner.Inspect(pipeRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Original pipe fixture did not become ready."); await Task.Delay(10); }
                var cancelFrame = JsonSerializer.Serialize(new { op = "cancel", request = pipeRequest });
                async Task<NamedPipeClientStream> Connect() {
                    var client = new NamedPipeClientStream(".", pipe.Name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    await client.ConnectAsync(pipeDeadline.Token);
                    await client.WriteAsync(Encoding.ASCII.GetBytes(pipe.Capability + "\n"), pipeDeadline.Token); await client.FlushAsync(pipeDeadline.Token);
                    return client;
                }
                await using (var first = await Connect()) {
                    await first.WriteAsync(Encoding.UTF8.GetBytes(cancelFrame + "\n"), pipeDeadline.Token); await first.FlushAsync(pipeDeadline.Token);
                    await pipeWorker!.ControlEntered.Task.WaitAsync(pipeDeadline.Token);
                }
                pipeWorker!.ReleaseControl.TrySetResult(true);
                await using (var reconnected = await Connect())
                using (var reader = new StreamReader(reconnected, Encoding.UTF8, false, 1024, true)) {
                    await reconnected.WriteAsync(Encoding.UTF8.GetBytes(cancelFrame + "\n"), pipeDeadline.Token); await reconnected.FlushAsync(pipeDeadline.Token);
                    using var receipt = JsonDocument.Parse(await reader.ReadLineAsync(pipeDeadline.Token) ?? throw new IOException("Original cancellation receipt was lost again."));
                    if (receipt.RootElement.GetProperty("op").GetString() != "control-accepted" || receipt.RootElement.GetProperty("request").GetString() != pipeRequest) throw new IOException("Reconnected cancellation receipt changed its original identity.");
                }
                if (pipeWorker.Writes != 2 || pipeOwner.Inspect(pipeRequest, 0).Ended || pipeOwner.Inspect(pipeRequest, 0).Unknown) throw new IOException("Pipe reconnect replayed cancellation or falsely proved completion.");
                Console.WriteLine("Authenticated pipe reconnect recovered a lost original cancellation receipt without replay.");
            } finally {
                pipeWorker?.ReleaseControl.TrySetResult(true); pipeDeadline.Cancel();
                try { await server; } catch (OperationCanceledException) { }
                pipeWorker?.Dispose();
            }
        }

        var failedCancelJournal = new FixtureJournal(); var failedCancelRequest = Guid.NewGuid().ToString("D"); FaultWorker? failedCancelWorker = null;
        var failedCancelOwner = WindowsTaskSupervisor.WithWorker(failedCancelJournal, Environment.CurrentDirectory, _ => failedCancelWorker = FaultWorker.Start(node), allowNewTasks: true);
        try {
            failedCancelOwner.Prepare(failedCancelRequest);
            var startFrame = JsonSerializer.Serialize(new { op = "start", request = failedCancelRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
            await failedCancelOwner.StartAsync(failedCancelRequest, startFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (failedCancelOwner.Inspect(failedCancelRequest, 0).Next == 0) { if (DateTime.UtcNow > deadline) throw new IOException("Original failed cancel fixture did not become ready."); await Task.Delay(10); }
            var cancelFrame = JsonSerializer.Serialize(new { op = "cancel", request = failedCancelRequest });
            for (var i = 0; i < 2; i++) { try { await failedCancelOwner.ControlAsync(failedCancelRequest, cancelFrame); throw new Exception("Failed cancellation was accepted."); } catch (IOException) { } }
            if (failedCancelWorker?.Writes != 2 || !failedCancelOwner.Inspect(failedCancelRequest, 0).Unknown || failedCancelJournal.ActiveRequest() != failedCancelRequest) throw new IOException("A failed original cancellation was replayed or its unknown outcome lost.");
            Console.WriteLine("A failed dispatched cancellation retained its original unknown outcome without replay.");
        } finally { failedCancelWorker?.Dispose(); }

        var retireJournal = new FixtureJournal(); var retireRequest = Guid.NewGuid().ToString("D");
        var retireOwner = WindowsTaskSupervisor.WithWorker(retireJournal, Environment.CurrentDirectory, _ => DisposeFailureWorker.Start(node), allowNewTasks: true);
        retireOwner.Prepare(retireRequest);
        var retireFrame = JsonSerializer.Serialize(new { op = "start", request = retireRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await retireOwner.StartAsync(retireRequest, retireFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (!retireOwner.Inspect(retireRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Original fixture did not complete."); await Task.Delay(10); }
        try { retireOwner.Acknowledge(retireRequest); throw new Exception("Failed original retirement was accepted."); } catch (IOException) { }
        if (retireJournal.UnreviewedExit(retireRequest) != 0 || !retireJournal.RetirementPending(retireRequest) || !retireOwner.Inspect(retireRequest, 0).Unknown) throw new IOException("Failed retirement erased the original completion record.");
        var coldOwner = new WindowsTaskSupervisor(retireJournal, Environment.CurrentDirectory, () => throw new IOException("A previous worker must not be started."));
        var cold = coldOwner.Inspect(retireRequest, 0); if (!cold.Ended || !cold.Unknown || cold.OutputUnavailable || cold.ExitCode != 0) throw new IOException("Cold recovery lost the unfinished retirement or its verified output.");
        try { coldOwner.Acknowledge(retireRequest); throw new Exception("Cold recovery accepted an unfinished retirement."); } catch (IOException) { }
        if (retireJournal.UnreviewedExit(retireRequest) != 0) throw new IOException("Cold recovery erased the original completion.");
        Console.WriteLine("A failed worker retirement retained the original completion record.");

        var drainJournal = new FixtureJournal(); var drainRequest = Guid.NewGuid().ToString("D");
        var drainOwner = new WindowsTaskSupervisor(drainJournal, Environment.CurrentDirectory, () => {
            var start = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("-e"); start.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'output',data:Buffer.from('FIRST').toString('base64')}));console.log(JSON.stringify({op:'exit',code:7}));setTimeout(()=>{console.log(JSON.stringify({op:'output',data:Buffer.from('TAIL').toString('base64')}));process.exit(0)},800);process.stdin.resume()});"); return start;
        });
        drainOwner.Prepare(drainRequest); var drainFrame = JsonSerializer.Serialize(new { op = "start", request = drainRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await drainOwner.StartAsync(drainRequest, drainFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (drainOwner.Inspect(drainRequest, 0).ExitCode != 7) { if (DateTime.UtcNow > deadline) throw new IOException("Original exit was not observed."); await Task.Delay(5); }
        if (drainOwner.Inspect(drainRequest, 0).Ended || !drainOwner.Inspect(drainRequest, 0).Draining) throw new IOException("Original task was offered for acknowledgement before output drained.");
        try { drainOwner.Acknowledge(drainRequest); throw new Exception("Original task was acknowledged before its output drained."); } catch (IOException) { }
        if (drainJournal.UnreviewedExit(drainRequest) != 7) throw new IOException("Original completion disappeared while output was draining.");
        while (!drainOwner.Inspect(drainRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Original output did not finish draining."); await Task.Delay(10); }
        var drained = drainOwner.Inspect(drainRequest, 0); if (drained.Unknown || Encoding.UTF8.GetString(drained.Output.SelectMany(chunk => chunk.Bytes).ToArray()) != "FIRSTTAIL") throw new IOException("Original output was lost after its exit frame.");
        var coldDrainOwner = new WindowsTaskSupervisor(drainJournal, Environment.CurrentDirectory, () => throw new IOException("A previous task must not be replayed."));
        var coldDrain = coldDrainOwner.Inspect(drainRequest, 0); if (!coldDrain.Ended || coldDrain.Unknown || coldDrain.OutputUnavailable || coldDrain.ExitCode != 7 || Encoding.UTF8.GetString(coldDrain.Output.SelectMany(chunk => chunk.Bytes).ToArray()) != "FIRSTTAIL") throw new IOException("Cold recovery lost the original verified transcript.");
        drainOwner.Acknowledge(drainRequest); Console.WriteLine("Original output drained after its exit frame before acknowledgement.");

        var smallJournal = new FixtureJournal(); var smallRequest = Guid.NewGuid().ToString("D");
        var smallOwner = new WindowsTaskSupervisor(smallJournal, Environment.CurrentDirectory, () => {
            var start = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("-e"); start.ArgumentList.Add("process.stdin.once('data',()=>{process.stdout.write(JSON.stringify({op:'started',pid:process.pid})+'\\n');for(let i=0;i<2048;i++)process.stdout.write(JSON.stringify({op:'output',data:'eA=='})+'\\n');process.stdout.write(JSON.stringify({op:'exit',code:0})+'\\n');process.stdin.resume()});"); return start;
        });
        smallOwner.Prepare(smallRequest); var smallFrame = JsonSerializer.Serialize(new { op = "start", request = smallRequest, command = node, cwd = Environment.CurrentDirectory, args = Array.Empty<string>(), env = new Dictionary<string,string>(), cols = 80, rows = 24 });
        await smallOwner.StartAsync(smallRequest, smallFrame); deadline = DateTime.UtcNow + TimeSpan.FromSeconds(15);
        while (!smallOwner.Inspect(smallRequest, 0).Ended) { if (DateTime.UtcNow > deadline) throw new IOException("Small-frame original task did not complete."); await Task.Delay(10); }
        var small = smallOwner.Inspect(smallRequest, 0);
        if (small.Output.Count != 1 || small.Output[0].Offset != 0 || small.Output[0].Bytes.Length != 2048 || small.Output[0].Bytes.Any(value => value != (byte)'x')) throw new IOException("Small original output frames were not delivered as one bounded contiguous response.");
        var suffix = smallOwner.Inspect(smallRequest, 1023);
        if (suffix.Output.Count != 1 || suffix.Output[0].Offset != 1023 || suffix.Output[0].Bytes.Length != 1025) throw new IOException("Original output cursor changed while coalescing frames.");
        smallOwner.Acknowledge(smallRequest); Console.WriteLine("Many small original output frames fit one bounded response.");

        var partialJournal = new FixtureJournal(); var partialRequest = Guid.NewGuid().ToString("D"); partialJournal.Prepare(partialRequest); partialJournal.Claim(partialRequest, 123);
        using (var partial = partialJournal.BeginTranscript(partialRequest)) partial.Append(Encoding.UTF8.GetBytes("partial"));
        partialJournal.RecordTarget(partialRequest, 456); partialJournal.Finish(partialRequest, 3);
        var partialOwner = new WindowsTaskSupervisor(partialJournal, Environment.CurrentDirectory, () => throw new IOException("A previous task must not be replayed.")); var partialSnapshot = partialOwner.Inspect(partialRequest, 0);
        if (!partialSnapshot.Unknown || !partialSnapshot.OutputUnavailable || Encoding.UTF8.GetString(partialSnapshot.Output.SelectMany(chunk => chunk.Bytes).ToArray()) != "partial") throw new IOException("Interrupted original transcript was misreported.");
        try { partialOwner.Acknowledge(partialRequest); throw new Exception("Interrupted original transcript was acknowledged."); } catch (IOException) { }
        var mismatchedJournal = new FixtureJournal(); var mismatchRequest = Guid.NewGuid().ToString("D"); mismatchedJournal.Prepare(mismatchRequest); mismatchedJournal.Claim(mismatchRequest, 123);
        using (var mismatch = mismatchedJournal.BeginTranscript(mismatchRequest)) { mismatchedJournal.RecordTarget(mismatchRequest, 456); mismatch.Append(Encoding.UTF8.GetBytes("retained evidence")); mismatchedJournal.Finish(mismatchRequest, 0); mismatch.Complete(); }
        mismatchedJournal.SealTranscript(mismatchRequest, new string('f', 64)); var mismatchedOwner = new WindowsTaskSupervisor(mismatchedJournal, Environment.CurrentDirectory, () => throw new IOException("A previous task must not be replayed."));
        var mismatched = mismatchedOwner.Inspect(mismatchRequest, 0); if (!mismatched.Unknown || !mismatched.OutputUnavailable || mismatched.Output.Count != 0) throw new IOException("A mismatched original transcript seal was accepted.");
        try { mismatchedOwner.Acknowledge(mismatchRequest); throw new Exception("A mismatched original transcript was acknowledged."); } catch (IOException) { }
        Console.WriteLine("Cold recovery retained the original completed and interrupted transcripts.");
    }

    sealed class FaultWorker : IWindowsTaskWorker
    {
        readonly Process process; readonly FaultWriter input;
        FaultWorker(Process process, bool failControl) { this.process = process; input = new FaultWriter(process.StandardInput.BaseStream, failControl); }
        internal int Writes => input.Writes;
        internal TaskCompletionSource<bool> ControlEntered => input.ControlEntered;
        internal TaskCompletionSource<bool> ReleaseControl => input.ReleaseControl;
        internal static FaultWorker Start(string node, bool failControl = true)
        {
            var start = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("-e"); start.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'output',data:Buffer.from('READY').toString('base64')}));process.stdin.resume()});process.stdin.on('data',data=>{if(data.toString().includes('fixture-finish')){console.log(JSON.stringify({op:'exit',code:0}));setTimeout(()=>process.exit(0),20)}else if(data.toString().includes('fixture-vanish'))process.exit(0)});");
            return new FaultWorker(Process.Start(start) ?? throw new IOException("Fixture worker did not start."), failControl);
        }
        public StreamWriter StandardInput => input;
        internal async Task EmitUnprovenCloseAsync() { await process.StandardInput.WriteLineAsync("fixture-vanish"); await process.StandardInput.FlushAsync(); }
        internal async Task EmitExitAsync() { await process.StandardInput.WriteLineAsync("fixture-finish"); await process.StandardInput.FlushAsync(); }
        public StreamReader StandardOutput => process.StandardOutput;
        public StreamReader StandardError => process.StandardError;
        public Task WaitForExitAsync() => process.WaitForExitAsync();
        public void VerifyTarget(int pid) { if (pid != process.Id) throw new IOException("Fixture target changed."); }
        public void Dispose() { if (!process.HasExited) process.Kill(); process.WaitForExit(); input.Dispose(); process.Dispose(); }
    }
    sealed class FailedReplyStream : MemoryStream
    {
        readonly Func<Task> before; readonly bool failFlush;
        internal FailedReplyStream(Func<Task> before, bool failFlush) { this.before = before; this.failFlush = failFlush; }
        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) { if (!failFlush) { await before(); throw new IOException("Fixture reply was lost."); } await base.WriteAsync(buffer, cancellationToken); }
        public override async Task FlushAsync(CancellationToken cancellationToken) { if (failFlush) { await before(); throw new IOException("Fixture reply flush was lost."); } await base.FlushAsync(cancellationToken); }
    }
    sealed class FaultWriter : StreamWriter
    {
        internal int Writes;
        readonly bool failControl;
        internal readonly TaskCompletionSource<bool> ControlEntered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource<bool> ReleaseControl = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal FaultWriter(Stream stream, bool failControl) : base(stream, new UTF8Encoding(false), 1024, leaveOpen: true) { this.failControl = failControl; }
        public override async Task WriteLineAsync(string? value) {
            if (++Writes == 1) { await base.WriteLineAsync(value); return; }
            if (failControl) throw new IOException("Fixture control write failed.");
            ControlEntered.TrySetResult(true); await ReleaseControl.Task; await base.WriteLineAsync(value);
        }
    }
    sealed class DisposeFailureWorker : IWindowsTaskWorker
    {
        readonly Process process; DisposeFailureWorker(Process process) { this.process = process; }
        internal static DisposeFailureWorker Start(string node)
        {
            var start = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("-e"); start.ArgumentList.Add("process.stdin.once('data',()=>{console.log(JSON.stringify({op:'started',pid:process.pid}));console.log(JSON.stringify({op:'exit',code:0}));process.stdin.resume()});");
            return new DisposeFailureWorker(Process.Start(start) ?? throw new IOException("Fixture worker did not start."));
        }
        public StreamWriter StandardInput => process.StandardInput;
        public StreamReader StandardOutput => process.StandardOutput;
        public StreamReader StandardError => process.StandardError;
        public Task WaitForExitAsync() => process.WaitForExitAsync();
        public void VerifyTarget(int pid) { if (pid != process.Id) throw new IOException("Fixture target changed."); }
        public void Dispose() { process.WaitForExit(); process.Dispose(); throw new IOException("Fixture worker retirement failed."); }
    }
}
