using System.Diagnostics;
using System.Text;
using YNXDeveloper;

internal static class WindowsTaskTranscriptBridgeTests
{
    internal static async Task RunAsync(string node, string relayModule, string terminalModule)
    {
        var request = Guid.NewGuid().ToString("D"); var journal = new FixtureJournal(); journal.Prepare(request); journal.Claim(request, Environment.ProcessId);
        string digest; using (var transcript = journal.BeginTranscript(request)) { journal.RecordTarget(request, Environment.ProcessId); transcript.Append(Encoding.UTF8.GetBytes("original output")); journal.Finish(request, 7); digest = transcript.Complete(); }
        journal.SealTranscript(request, digest);
        var owner = new WindowsTaskSupervisor(journal, Environment.CurrentDirectory, () => throw new IOException("Cold recovery must not start a worker."));
        await using var pipe = WindowsTaskPipe.Create(); using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20)); var server = new WindowsTaskSupervisorServer(pipe, owner).RunAsync(deadline.Token);
        var options = new ProcessStartInfo(node) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
        options.ArgumentList.Add("-e"); options.ArgumentList.Add("const {Duplex}=require('node:stream'),{createTaskRelayClient}=require(process.argv[1]),{createWindowsRecoveredTerminal}=require(process.argv[2]),request=process.argv[3];const c=createTaskRelayClient(Duplex.from({readable:process.stdin,writable:process.stdout}));let text='';function emitter(){const s=new Set;return{event:f=>(s.add(f),{dispose:()=>s.delete(f)}),fire:v=>{for(const f of s)f(v)},dispose:()=>s.clear()}}const vscode={env:{language:'en'},EventEmitter:function(){return emitter()},window:{createTerminal({pty}){pty.onDidWrite(v=>text+=v);return{show(){pty.open()}}}}};const view=createWindowsRecoveredTerminal(vscode,c,request,{intervalMs:10});const timer=setInterval(async()=>{if(!view.ended)return;clearInterval(timer);try{if(!text.includes('original output')||!text.includes('code 7')||!await view.acknowledge())throw Error('original transcript not recovered');view.pty.close();c.close();process.exit(0)}catch(e){process.stderr.write(String(e));process.exit(1)}},10);setTimeout(()=>{process.stderr.write('cold recovery timeout');process.exit(2)},5000).unref();");
        options.ArgumentList.Add(relayModule); options.ArgumentList.Add(terminalModule); options.ArgumentList.Add(request);
        using var child = Process.Start(options) ?? throw new IOException("Transcript recovery fixture did not start.");
        try {
            await new WindowsTaskRelay(pipe.Name, pipe.Capability).RunAsync(child.StandardOutput.BaseStream, child.StandardInput.BaseStream, deadline.Token);
            await child.WaitForExitAsync(deadline.Token); var error = await child.StandardError.ReadToEndAsync(deadline.Token);
            if (child.ExitCode != 0 || journal.UnreviewedExit(request) != null || journal.Starts != 1) throw new IOException("Original transcript recovery bridge failed: " + error);
            Console.WriteLine("Native cold task transcript reached the original Node recovery terminal without replay.");
        } finally { if (!child.HasExited) child.Kill(); deadline.Cancel(); try { await server; } catch (OperationCanceledException) { } }
    }
}
