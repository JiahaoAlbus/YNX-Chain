import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=name=>readFile(new URL(name,import.meta.url),'utf8');
test('Windows lifecycle source assigns our suspended child before resume and closes owned handles',async()=>{
 const source=await read('WindowsJobProcess.cs');
 const start=source.indexOf('if (!CreateProcessW('),assign=source.indexOf('if (!AssignProcessToJobObject('),resume=source.indexOf('var previousSuspendCount = ResumeThread(');
 assert.ok(start>0&&assign>start&&resume>assign);
 const verify=source.indexOf('container.VerifySuspendedProcess(');assert.ok(verify>start&&verify<assign);
 assert.match(source,/ExtendedStartupInfo/);assert.match(source,/Attributes = container.Attributes/);
 assert.match(source,/container.BindBrokerHandles\(handles\)/);assert.match(source,/WindowsInheritedDescriptors.Build/);assert.match(source,/pipes.CloseChildCopies\(\); pipes.Start\(files, tasks\)/);
 assert.match(source,/CreateSuspended \| CreateNoWindow \| CreateUnicodeEnvironment/);
 assert.match(source,/CreateJobObjectW\(IntPtr.Zero, null\)/);assert.match(source,/KillOnJobClose = 0x00002000/);
 assert.match(source,/FileShare.None/);assert.match(source,/thread\?\.Dispose\(\)/);assert.match(source,/if \(!transferred\)/);
 assert.match(source,/TerminateProcess\(child, 1\)/);assert.match(source,/job\?\.Dispose\(\); child\?\.Dispose\(\); lease\?\.Dispose\(\)/);
 assert.match(source,/WindowsStartupExitCheck\.Confirm/);assert.match(source,/WaitForSingleObject\(child, 5000\)/);
 assert.match(source,/new StartupHandles\(job, child, lease\); job = null; child = null; lease = null/);assert.match(source,/WindowsLocalStartupUncertainException/);
 assert.match(source,/WindowsJobExitMonitor\.Observe/);const stop=source.slice(source.indexOf('async Task StopOwnedAsync'),source.indexOf('internal static string QuoteArgument'));assert.match(stop,/await exit.ConfigureAwait\(false\)/);assert.doesNotMatch(stop,/process\.Dispose|profileLock\.Dispose/);
 assert.match(source,/job.Dispose\(\).*Kernel kills/);assert.match(source,/await exit.ConfigureAwait\(false\)/);
 assert.match(source,/Marshal.FreeHGlobal\(block\)/);assert.doesNotMatch(source,/OpenProcess|Process.GetProcessById|BREAKAWAY|taskkill/i);
});
test('AppContainer is scoped to the original project and requests no ambient capabilities',async()=>{
 const source=await read('WindowsAppContainer.cs');
 assert.match(source,/Guid.TryParseExact\(projectId, "D"/);assert.match(source,/YNX.Developer.Project./);
 assert.match(source,/CapabilityCount = 0/);assert.match(source,/TokenIsAppContainer/);assert.match(source,/EqualSid\(sid, actual\)/);
 assert.match(source,/HandleListAttribute = 0x00020002/);assert.match(source,/BindHandles\(handles, 6\)/);assert.match(source,/BindHandles\(handles, 3\)/);
 assert.doesNotMatch(source,/DeleteAppContainerProfile|LoopbackExempt|AllApplicationPackages/i);
});
test('Windows local payload and main window bind a separately guarded project session',async()=>{
 const source=await read('LocalWorkbenchPayload.cs');
 for(const marker of ['localWorkspace','canonicalAdmission','OS-user local project only','workbench.pin.json','archiveSha256','node-runtime.json','requiredNodeVersion','win32-x64','v26.','ReparsePoint','SHA256.HashData'])assert.ok(source.includes(marker),marker);
 assert.match(source,/Only|inputs must belong to this installed application/);assert.match(source,/reader.ReadUInt16\(\) != 0x8664/);
 assert.doesNotMatch(source,/https?:\/\/|HttpClient|WebClient|Download|grantToken/);
 const window=await read('MainWindow.xaml.cs');assert.match(window,/WorkspaceUrl \+ "projects"/);assert.match(window,/WindowsLocalWorkbenchSession\.StartAsync/);
 assert.match(window,/localSession != null \? !LocalDocument\(args.Uri\) : !HostPolicy\.BrowserDocument\(args.Uri\)/);
 assert.match(window,/__ynxWindowsWorkbenchReady/);assert.match(window,/__ynxWindowsWorkbenchClose/);assert.match(window,/LocalLoadingShield.Visibility = Visibility.Visible/);
 const session=await read('WindowsLocalWorkbenchSession.cs');
 assert.ok(session.indexOf('LocalWorkbenchPayload.Inspect')<session.indexOf('WindowsLocalProject.Open'));
 for(const marker of ['ConnectOwnerAsync','PrepareRuntime','CreateUiTransport','WindowsLocalGateway','WindowsJobProcess.Start','WaitReadyAsync'])assert.ok(session.includes(marker),marker);
});
test('Windows recovery shield retains the session until retry readiness or explicit departure',async()=>{
 const window=await read('MainWindow.xaml.cs'),markup=await read('MainWindow.xaml');
 assert.match(markup,/x:Name="LocalRetryDraft"[^>]*Click="RetryLocalDraft"/);assert.match(markup,/x:Name="LocalLeaveDraft"[^>]*Click="LeaveLocalDraft"/);
 const retry=window.slice(window.indexOf('async void RetryLocalDraft'),window.indexOf('async void LeaveLocalDraft'));assert.match(retry,/__ynxWindowsWorkbenchRetryDraft/);assert.match(retry,/JsonValueKind.True\) PresentLocalWorkbench/);assert.match(retry,/expected != generation \|\| localSession != original/);
 const leave=window.slice(window.indexOf('async void LeaveLocalDraft'),window.indexOf('void AssertDocument'));assert.match(leave,/await original.DisposeAsync\(\)/);assert.ok(leave.indexOf('await original.DisposeAsync()')<leave.indexOf('localSession = null'));assert.match(window,/localSession != null && ready\) \{ LocalLoadingShield.Visibility = Visibility.Collapsed/);assert.match(window,/localSession != null && !ready\) \{ Status.Text = \"Resolve or leave/);assert.match(window,/Browser.IsEnabled = localSession == null \|\| ready/);
});
test('Windows folder picker messages are enabled only for the bound local document',async()=>{
 const window=await read('MainWindow.xaml.cs');
 assert.match(window,/Settings\.IsWebMessageEnabled = false/);assert.match(window,/WebMessageReceived \+= LocalWebMessage/);
 assert.match(window,/IsWebMessageEnabled = localSession != null && LocalDocument\(args\.Uri\)/);
 const handler=window.slice(window.indexOf('void LocalWebMessage('),window.indexOf('internal async Task<JsonElement> Evaluate'));
 assert.match(handler,/TryGetWebMessageAsString/);assert.match(handler,/ready && localPresented/);assert.match(handler,/LocalDocument\(args\.Source\), LocalDocument\(current\)/);
 assert.match(handler,/WindowsWorkbenchMessagePolicy\.MayOpenFolder/);assert.match(handler,/OpenLocalFolder\(this, new LocalFolderRequestArgs\(requestId, args\.Source\)\)/);
 assert.match(handler,/PostWebMessageAsJson/);assert.match(handler,/request\.SourceDocument, current/);
 const open=window.slice(window.indexOf('async void OpenLocalFolder'),window.indexOf('async Task LocalCommand'));
 assert.ok(open.indexOf('ReplyFolderRequest(e, "accepted")') < open.indexOf('picker.ShowDialog(this)'));assert.match(open,/ReplyFolderRequest\(e, "unavailable"\)/);
});
test('Windows project changes disable the original editor before session retirement',async()=>{
 const window=await read('MainWindow.xaml.cs');
 for(const [start,end] of [['async void OpenLocalFolder','async Task LocalCommand'],['async Task NavigateWorkspace','async void WalletProjects'],['async void Stop','async Task FinishAcceptance']]){
  const section=window.slice(window.indexOf(start),window.indexOf(end));const confirm=section.indexOf('await ConfirmLocalClose()'),blocked=section.indexOf('ready = false',confirm),dispose=section.indexOf('await localSession.DisposeAsync()',blocked),released=section.indexOf('localSession = null',dispose);
  assert.ok(confirm>=0&&blocked>confirm&&dispose>blocked&&released>dispose,start);assert.match(section.slice(blocked,dispose),/Browser.IsEnabled = false/);assert.match(section.slice(blocked,dispose),/LocalLoadingShield.Visibility = Visibility.Visible/);assert.match(section.slice(blocked,dispose),/localRetirementStarted = true/);assert.match(section.slice(released),/localRetirementStarted = false/);
 }
 const open=window.slice(window.indexOf('async void OpenLocalFolder'),window.indexOf('async Task LocalCommand'));
 assert.match(open,/else if \(localSession != null && ready\) \{ LocalLoadingShield.Visibility = Visibility.Collapsed; Browser.IsEnabled = true; \}/);
 assert.match(open,/else if \(localSession != null\) \{ Status.Text = "Original project closure is unconfirmed/);
 const navigation=window.slice(window.indexOf('async void NavigationCompleted'),window.indexOf('void PresentLocalWorkbench'));
 assert.match(navigation,/if \(localRetirementStarted\) return/);assert.match(navigation,/expected != generation \|\| closed \|\| localRetirementStarted/);
 const present=window.slice(window.indexOf('void PresentLocalWorkbench'),window.indexOf('async void RetryLocalDraft'));assert.match(present,/if \(localRetirementStarted\) return/);
});
test('a failed unpresented Windows session remains owned until retirement succeeds',async()=>{
 const window=await read('MainWindow.xaml.cs'),start=window.indexOf('async Task<bool> RetireUnpresentedLocalSession'),end=window.indexOf('async void RetryLocalDraft',start),retire=window.slice(start,end);
 const mark=retire.indexOf('localRetirementStarted = true'),dispose=retire.indexOf('await original.DisposeAsync()'),failure=retire.indexOf('catch (Exception error)'),clear=retire.indexOf('localSession = null');
 assert.ok(start>=0&&mark>=0&&dispose>mark&&failure>dispose&&clear>failure);assert.match(retire.slice(failure,clear),/return false/);assert.match(retire.slice(0,mark),/LocalLoadingShield.Visibility = Visibility.Visible/);
 const navigation=window.slice(window.indexOf('async void NavigationCompleted'),window.indexOf('void PresentLocalWorkbench'));const open=window.slice(window.indexOf('async void OpenLocalFolder'),window.indexOf('async Task LocalCommand'));
 assert.match(navigation,/if \(!await RetireUnpresentedLocalSession\(\)\) return/);assert.match(open,/if \(!await RetireUnpresentedLocalSession\(\)\) return/);
});
test('an uncertain initial Windows startup keeps resources and blocks replacement',async()=>{
 const window=await read('MainWindow.xaml.cs'),session=await read('WindowsLocalWorkbenchSession.cs');
 assert.match(session,/WindowsLocalStartupCleanup.AfterFailureAsync\(error, process, gateway, pipes\)/);
 assert.match(window,/localStartupFailure = uncertain; localRetirementStarted = true; ready = false; Browser.IsEnabled = false; LocalLoadingShield.Visibility = Visibility.Visible/);
 assert.match(window,/if \(localRetirementStarted \|\| localStartupFailure != null\) \{ args.Cancel = true; return; \}/);
 for(const [start,end] of [['async void OpenLocalFolder','async Task LocalCommand'],['async Task NavigateWorkspace','async void WalletProjects'],['async void Stop','async Task FinishAcceptance']])assert.match(window.slice(window.indexOf(start),window.indexOf(end)),/if \(localStartupFailure != null\)/,start);
});
