'use strict';
const { realpath, access, mkdir, lstat } = require('node:fs/promises');
const { constants, existsSync } = require('node:fs');
const { relative, isAbsolute, dirname, basename, join, sep } = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { isGeneratedActiveDebug, launchConfiguration, installedCompiler, createBuildTasks, createLaunchConfiguration, existingConfiguration, readGeneratedTasks } = require('./build-tasks.cjs');
const { cppProjectRoot } = require('./project-root.cjs');
const { createCppRestorationGuard } = require('./cpp-task-restoration.cjs');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const { createRecoveredTerminal } = require('./cpp-terminal-recovery.cjs');
const TEXT = {
  project: ['Open one trusted local C/C++ project.', '请打开一个受信任的本地 C/C++ 项目。'],
  mismatch: ['The selected YNX active-file C/C++ configuration does not match this editor. Select a C/C++ source file, or use the appropriate language debugger.', '已选的 YNX 活动文件 C/C++ 配置不适用于当前编辑器。请选择 C/C++ 源文件，或使用对应语言的调试器。'],
  pythonDebug: ['Debug Python File', '调试 Python 文件'],
  debugView: ['Open Run and Debug', '打开运行和调试'],
  source: ['Select a saved C or C++ source file in this project.', '请选择本项目内已保存的 C 或 C++ 源文件。'],
  save: ['Save the source file before running.', '请先保存源文件，再运行。'],
  compiler: ['Select C/C++ compiler', '选择 C/C++ 编译器'],
  tool: ['Use the installed Apple Clang compiler and macOS SDK.', '使用已安装的 Apple Clang 编译器与 macOS SDK。'],
  tasks: ['Select the existing project task', '选择已有项目任务'],
  missing: ['The existing task configuration has no usable task. Open it to configure a build target.', '已有任务配置没有可用任务。请打开配置并设置构建目标。'],
  taskEnded: ['The task ended without an exit code. Check Terminal and Output.', '任务已结束但没有退出码，请查看终端和输出。'],
  taskUnknown: ['The C/C++ task admission or start result is unknown. Check the original task record and terminal; another operation remains blocked while it is unresolved.', 'C/C++ 任务的准入或启动结果未知。请检查原任务记录和终端；结果未解决前禁止启动另一操作。'],
  taskStopUnknown: ['The C/C++ task could not be stopped. Check its original terminal; this operation remains blocked until the task ends.', '无法停止 C/C++ 任务。请检查原终端；任务结束前此操作保持阻止。'],
  restoreUnavailable: ['C/C++ task restoration is unavailable. Check the original task terminal before retrying.', 'C/C++ 任务恢复不可用。请先检查原任务终端，再重试。'],
  restoreAmbiguous: ['C/C++ task ownership is ambiguous. Check the original task terminal before retrying.', 'C/C++ 任务归属不明确。请先检查原任务终端，再重试。'],
  restorePrevious: ['A previous C/C++ task is still running or its project is unknown. Check its original task terminal before retrying.', '先前的 C/C++ 任务仍在运行，或其项目无法确定。请先检查原任务终端，再重试。'],
  restoreChanged: ['C/C++ task state changed. Check the original task terminal before retrying.', 'C/C++ 任务状态已改变。请先检查原任务终端，再重试。'],
  noRecovered: ['No original C/C++ terminal is available to reconnect.', '没有可重新连接的原 C/C++ 终端。'],
  noAcknowledgement: ['No completed recovered C/C++ terminal can be acknowledged.', '没有可确认的已结束 C/C++ 恢复终端。'],
  unconfirmedAcknowledgement: ['The original task acknowledgement is unconfirmed. Review its original status before retrying.', '原任务的确认结果尚未确定，请先核对原任务状态再重试。'],
  chooseAcknowledgement: ['Select the recovered task to acknowledge', '选择要确认的已恢复任务'],
  failed: ['Build failed or was cancelled. The previous executable was not run.', '构建失败或已取消，未运行旧的可执行文件。'],
  buildComplete: ['C/C++ build completed: {0}. This private output may be removed when the workbench session ends.', 'C/C++ 构建已完成：{0}。工作台会话结束时可能会移除此私有输出。'],
  buildCustom: ['This action requires the generated C/C++ build configuration. Existing project tasks were preserved.', '此操作需要生成的 C/C++ 构建配置；现有项目任务已保留。'],
  unsafeExecution: ['C/C++ execution is unavailable because the executable identity cannot be held through launch. Build C/C++ File remains available.', '无法在启动全过程保持 C/C++ 可执行文件身份，运行已暂停；仍可使用“构建 C/C++ 文件”。'],
  debugger: ['C/C++ debugging needs the LLDB DAP extension and a working local lldb-dap executable.', 'C/C++ 调试需要 LLDB DAP 扩展与可用的本地 lldb-dap 可执行文件。'],
  launch: ['Select the existing project debug configuration', '选择已有项目调试配置'],
  launchMissing: ['No usable C/C++ launch target is configured. Existing files were preserved; configure a target in launch.json.', '尚未配置可用的 C/C++ 调试目标。已有文件已保留，请在 launch.json 中配置目标。'],
  launchFailed: ['The debugger did not start. Check Debug Console and Output.', '调试器未启动，请查看调试控制台和输出。'],
  launchTimeout: ['C/C++ debugger startup timed out. Stopping this debug session. Check Debug Console and any pending macOS permission request before retrying.', 'C/C++ 调试器启动超时，正在停止本次调试。请检查调试控制台及待处理的 macOS 授权请求，再重试。'],
  launchStopFailed: ['The timed-out C/C++ debug session could not be stopped. Use Stop Debugging and check Output before retrying.', '未能停止启动超时的 C/C++ 调试会话。请使用“停止调试”并检查输出，再重试。'],
  debugConsole: ['C/C++ debugging uses Debug Console for adapter output. Program input depends on the selected debugger configuration.', 'C/C++ 调试适配器的输出显示在调试控制台。程序输入取决于所选调试配置。'],
  busy: ['A C/C++ operation is already running in this project.', '本项目已有 C/C++ 操作正在运行。'],
  stopped: ['C/C++ operation stopped.', 'C/C++ 操作已停止。'],
  complete: ['C/C++ program exited with code {0}.', 'C/C++ 程序已退出，退出码为 {0}。'],
  custom: ['Run project task: {0}', '运行项目任务：{0}'],
  customExit: ['Project task {0} exited with code {1}.', '项目任务 {0} 已退出，退出码为 {1}。'],
  existing: ['Existing project configuration was preserved. Choose its target explicitly.', '已有项目配置已保留，请明确选择其中的目标。'],
};
const CPP_TRANSLATIONS = Object.fromEntries(Object.values(TEXT));
function translator(vscode) { return key => {
  const [en, zh] = TEXT[key], translated = vscode.l10n?.t?.(en);
  return translated && translated !== en ? translated : /^zh\b/i.test(vscode.env.language || '') ? zh : en;
}; }
function captureSourceIntent(vscode) {
  const document = vscode.window.activeTextEditor?.document, folder = vscode.workspace.workspaceFolders?.[0];
  const intent = { document, folder, filePath: document?.uri?.fsPath, language: document?.languageId, version: document?.version, folderPath: folder?.uri?.fsPath, retired: false };
  const listeners = [];
  if (vscode.window.onDidChangeActiveTextEditor) listeners.push(vscode.window.onDidChangeActiveTextEditor(editor => { if (editor?.document !== document) intent.retired = true; }));
  if (vscode.workspace.onDidChangeWorkspaceFolders) listeners.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
    if (vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0] !== folder) intent.retired = true;
  }));
  intent.dispose = () => { for (const listener of listeners.splice(0)) listener.dispose(); };
  return intent;
}
async function sourceContext(vscode, env, intent) {
  const root = cppProjectRoot(env), folders = vscode.workspace.workspaceFolders, document = vscode.window.activeTextEditor?.document;
  const t = translator(vscode);
  const folder = folders?.[0], folderPath = folder?.uri?.fsPath, filePath = document?.uri?.fsPath, language = document?.languageId;
  const checkCurrent = (checkIntentVersion = true) => {
    if (intent && (intent.retired || document !== intent.document || folder !== intent.folder || folderPath !== intent.folderPath || filePath !== intent.filePath || language !== intent.language)) throw Error(t('source'));
    if (!root || cppProjectRoot(env) !== root || !vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0] !== folder || folder?.uri?.scheme !== 'file' || typeof folderPath !== 'string' || folder.uri.fsPath !== folderPath) throw Error(t('project'));
    if (!document || document.isClosed || vscode.window.activeTextEditor?.document !== document || !['c', 'cpp'].includes(language) || document.languageId !== language || document.uri?.scheme !== 'file' || typeof filePath !== 'string' || document.uri.fsPath !== filePath || document.isUntitled) throw Error(t('source'));
    if (intent && checkIntentVersion && document.version !== intent.version) throw Error(t('save'));
  };
  checkCurrent();
  if (await realpath(folderPath) !== root) throw Error(t('project'));
  checkCurrent();
  const path = await realpath(filePath), within = relative(root, path);
  checkCurrent();
  if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw Error(t('source'));
  // The extension's dirty bit is an asynchronous mirror of the editor. Always
  // cross its save RPC before selecting/building a target, even when that mirror
  // still looks clean after formatting. No delay or implicit source replacement.
  const versionBeforeSave = document.version;
  if (!await document.save()) throw Error(t('save'));
  checkCurrent(false);
  // A clean flag may lag an edit made while save is in flight. Retrying lets
  // the new version cross its own save barrier before the compiler sees it.
  if (document.isClosed || document.isDirty || document.version !== versionBeforeSave) throw Error(t('save'));
  return { root, path, version: document.version, folder, document, language, filePath, folderPath };
}
function prepareOriginal(scope, request, taskIntent) {
  scope.restoration.assertCurrent();
  try { return taskIntent.prepare(request); }
  catch (cause) {
    // The synchronous owner may have written an intent before I/O failed.
    throw Object.assign(Error('Original task admission is unknown; its record was retained.', { cause }), { code: 'YNX_CPP_ADMISSION_UNKNOWN' });
  }
}
// Subscribe before executeTask: short native tasks may finish before its RPC promise.
async function executeAndWait(vscode, task, token, onUnknown, onRequest, beforeDispatch, atDispatch, onFailure, customWitness, onUndispatched, verifyAdmission) {
  const request = randomUUID();
  const supervised = !!(vscode.ProcessExecution && task.execution instanceof vscode.ProcessExecution || vscode.ShellExecution && task.execution instanceof vscode.ShellExecution);
  let execution, observedStart, dispatched = false, executionAdmitted = false, settled = false, terminationRequested = false, terminationFailed = false, terminationError, terminationOutcome, resolveResult, rejectResult, resolveObservedEnd, resolveObservedStart, customCompleted = false, customResult;
  const witnessed = customWitness?.(task.execution, request, code => { customCompleted = true; customResult = code; if (executionAdmitted && !settled) { settled = true; resolveResult(code); } });
  const trackedTask = new vscode.Task({ ...task.definition, __ynxExecutionRequest: request, ...(supervised ? { __ynxCppSupervision: 1 } : {}), ...(witnessed ? { __ynxCppCustomWitness: 1 } : {}) }, task.scope, task.name, task.source, witnessed || task.execution,
    task.hasProblemMatchers === false ? undefined : task.problemMatchers);
  for (const key of ['isBackground', 'group', 'presentationOptions', 'runOptions', 'detail']) if (task[key] !== undefined) trackedTask[key] = task[key];
  const observedEnd = new Promise(resolve => { resolveObservedEnd = resolve; });
  const observedStartReady = new Promise(resolve => { resolveObservedStart = resolve; });
  const early = new Map(), endedEarly = new Set(), result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  const end = vscode.tasks.onDidEndTaskProcess(event => { if (!execution) early.set(event.execution, event.exitCode); else if (event.execution === execution && !settled) { settled = true; resolveResult(event.exitCode); } });
  // A task can terminate before its process starts (launch error/cancel).
  const terminal = vscode.tasks.onDidEndTask(event => {
    // A matching end can arrive even if the start notification was lost.
    // Its original request marker is enough to retire this owner, without
    // treating an empty task snapshot as completion.
    if (!observedStart && event.execution?.task?.definition?.__ynxExecutionRequest === request) { observedStart = event.execution; resolveObservedStart(); }
    if (event.execution === observedStart) resolveObservedEnd();
    if (!execution) endedEarly.add(event.execution); else if (event.execution === execution && !settled) { settled = true; resolveResult(customCompleted ? customResult : undefined); }
  });
  const terminateOnce = target => {
    if (!target || terminationRequested || settled || endedEarly.has(target)) return;
    terminationRequested = true;
    const failed = error => {
      terminationFailed = true;
      terminationError = error;
      try { Promise.resolve(onUnknown?.(error, request, 'cancellation')).catch(() => {}); } catch {}
      try { Promise.resolve(onFailure?.(error, request)).catch(() => {}); } catch {}
    };
    try {
      const outcome = target.terminate();
      if (outcome && typeof outcome.then === 'function') terminationOutcome = Promise.resolve(outcome).catch(failed);
      else failed(Error('C/C++ cancellation acknowledgement is unavailable. The original task remains unconfirmed.'));
    } catch (error) { failed(error); }
  };
  const started = vscode.tasks.onDidStartTask?.(event => {
    if (!observedStart && event.execution?.task?.definition?.__ynxExecutionRequest === request) {
      observedStart = event.execution;
      resolveObservedStart();
      if (token.isCancellationRequested) terminateOnce(observedStart);
    }
  });
  const cancel = token.onCancellationRequested(() => terminateOnce(execution || observedStart));
  try {
    if (token.isCancellationRequested) return undefined;
    onRequest?.(request);
    if (beforeDispatch) await beforeDispatch();
    if (token.isCancellationRequested) return undefined;
    let admission;
    try { admission = atDispatch?.(request); }
    catch (error) {
      if (error?.code === 'YNX_CPP_ADMISSION_UNKNOWN') {
        try { Promise.resolve(onUnknown?.(error.cause, request)).catch(() => {}); } catch {}
      }
      throw error;
    }
    if (admission && typeof admission.then === 'function') {
      try { await admission; } catch (error) {
        try { Promise.resolve(onUnknown?.(error, request)).catch(() => {}); } catch {}
        throw Error('Original task admission is unknown; its record was retained.', { cause: error });
      }
      const abandon = async originalFailure => {
        try { await onUndispatched?.(request); }
        catch (failure) {
          try { Promise.resolve(onUnknown?.(failure, request)).catch(() => {}); } catch {}
          const error = Error('Original task admission remains unknown; its record was retained.', { cause: failure });
          if (originalFailure) error.originalFailure = originalFailure;
          throw error;
        }
      };
      try { if (beforeDispatch) await beforeDispatch(); verifyAdmission?.(); }
      catch (error) { await abandon(error); throw error; }
      if (token.isCancellationRequested) { await abandon(); return undefined; }
    }
    dispatched = true;
    execution = await vscode.tasks.executeTask(trackedTask);
    if (!execution) throw Error('Task did not start. Check Output.');
    executionAdmitted = true;
    let completed = early.has(execution) || endedEarly.has(execution) ? execution : undefined;
    if (!completed) {
      // Theia deletes an ended execution before the executeTask RPC resolves,
      // then recreates its public object. Match the per-request public definition
      // metadata AND complete semantics; ongoing events retain object identity.
      const signature = value => JSON.stringify({name:value?.name,source:value?.source,
        scope:value?.scope?.uri ? {uri:value.scope.uri.toString(),scheme:value.scope.uri.scheme,path:value.scope.uri.fsPath} : value?.scope,
        definition:value?.definition,process:value?.execution?.process,commandLine:value?.execution?.commandLine,
        command:value?.execution?.command,args:value?.execution?.args,options:value?.execution?.options,matchers:value?.problemMatchers,
        detail:value?.detail,group:value?.group,presentation:value?.presentationOptions,runOptions:value?.runOptions});
      const candidates = [...new Set([...early.keys(), ...endedEarly])].filter(item =>
        execution.task?.definition?.__ynxExecutionRequest === request && item.task?.definition?.__ynxExecutionRequest === request &&
        signature(item.task) === signature(execution.task));
      if (candidates.length > 1) throw Error('Task completion is ambiguous. Check Terminal and Output.');
      completed = candidates[0];
    }
    if (completed || customCompleted) { settled = true; resolveResult(completed && early.has(completed) ? early.get(completed) : customResult); }
    else if (token.isCancellationRequested) terminateOnce(execution);
    const value = await result;
    if (terminationOutcome) await terminationOutcome;
    if (terminationFailed) throw terminationError;
    return value;
  } catch (error) {
    // A failed launch reply may precede even the start event. Keep the exact
    // request and operation owner, including a pre-start user cancellation;
    // neither an empty task list nor a timer proves that no process started.
    if (dispatched && !executionAdmitted) {
      try { await onFailure?.(error, request); } catch (failure) { try { void vscode.window?.showErrorMessage(failure.message); } catch {} }
      if (!observedStart || !endedEarly.has(observedStart)) {
        try { Promise.resolve(onUnknown?.(error, request)).catch(() => {}); } catch {}
        if (!observedStart) await observedStartReady;
        if (!endedEarly.has(observedStart)) await observedEnd;
      }
    } else if (observedStart && !endedEarly.has(observedStart)) await observedEnd;
    if (terminationOutcome) await terminationOutcome;
    rejectResult(error); await result.catch(() => {}); throw error;
  }
  finally { end.dispose(); terminal.dispose(); cancel.dispose(); started?.dispose(); }
}
function terminalLaunchConfiguration(selected, device) {
  if (!/^\/dev\/ttys[0-9]+$/.test(device || '')) throw Error('C/C++ terminal device is invalid');
  return { ...selected, console: 'internalConsole', launchCommands: [
    'process launch --stop-at-entry --stdin ' + device + ' --stdout ' + device + ' --stderr ' + device,
  ] };
}
async function createDebugBuildTarget(env, request) {
  const session = env.TMPDIR;
  const parent = '/private/tmp/yi-' + process.getuid();
  if (env.YNX_WORKSPACE_MODE !== 'local' || typeof session !== 'string' || dirname(session) !== parent ||
      !/^[a-f0-9]{8}-[A-Za-z0-9]{6}$/.test(basename(session)) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(request || ''))
    throw Error('C/C++ debug build requires its owned local session');
  const check = async path => {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || await realpath(path) !== path)
      throw Error('C/C++ debug output directory changed');
    return stat;
  };
  await check(parent); const sessionStat = await check(session);
  const directory = join(session, 'cpp-' + request);
  await mkdir(directory, { mode: 0o700 }); // Exclusive per request, no reuse.
  const outputStat = await check(directory);
  const binary = join(directory, 'program');
  return { binary, async validate(requireBinary = false) {
    const currentSession = await check(session), currentOutput = await check(directory);
    if (currentSession.dev !== sessionStat.dev || currentSession.ino !== sessionStat.ino ||
        currentOutput.dev !== outputStat.dev || currentOutput.ino !== outputStat.ino)
      throw Error('C/C++ debug output directory was replaced');
    if (requireBinary) {
      const stat = await lstat(binary);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o022) || await realpath(binary) !== binary)
        throw Error('C/C++ debug executable changed');
    }
  } };
}
async function createCoreBuildTarget(env, request) {
  const workspace = env.YNX_CORE_WORKSPACE, profile = env.THEIA_CONFIG_DIR, session = env.YNX_CORE_SESSION_ID;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const binding = () => env.YNX_WORKSPACE_MODE !== 'local' && !env.YNX_LOCAL_WORKSPACE && !env.YNX_LOCAL_PROFILE && !env.YNX_LOCAL_PROJECT_ID &&
    env.YNX_CORE_WORKSPACE === workspace && env.THEIA_CONFIG_DIR === profile && env.YNX_CORE_SESSION_ID === session &&
    uuid.test(session || '') && uuid.test(request || '') && isAbsolute(workspace || '') && isAbsolute(profile || '') &&
    basename(workspace) === 'workspace' && basename(profile) === 'profile' && dirname(workspace) === dirname(profile);
  const check = async (path, privateMode) => {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (privateMode && (stat.mode & 0o077)) || await realpath(path) !== path)
      throw Error('C/C++ Core build storage is unavailable or changed');
    return stat;
  };
  if (!binding()) throw Error('C/C++ Core project binding is unavailable');
  const initialWorkspace = await check(workspace, false), initialProfile = await check(profile, true);
  const directory = join(profile, 'ynx-cpp-output-' + request);
  await mkdir(directory, { mode: 0o700 });
  const initialOutput = await check(directory, true), binary = join(directory, 'program');
  return { binary, async validate(requireBinary = false) {
    if (!binding()) throw Error('C/C++ Core project binding changed');
    const now = [await check(workspace, false), await check(profile, true), await check(directory, true)];
    if (now.some((stat, i) => stat.dev !== [initialWorkspace, initialProfile, initialOutput][i].dev || stat.ino !== [initialWorkspace, initialProfile, initialOutput][i].ino))
      throw Error('C/C++ Core build storage changed');
    if (requireBinary) {
      const stat = await lstat(binary);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o022) || await realpath(binary) !== binary)
        throw Error('C/C++ Core build executable changed');
    }
  } };
}
function registerCppRun(vscode, context, env) {
  const t = translator(vscode), active = new Map(), acknowledgementAttempts = new Map(), recoveredControls = new Map();
  const announce = (method, message) => { try { Promise.resolve(vscode.window[method](message)).catch(() => {}); } catch {} };
  // The current task/debug launch APIs accept a path, not an already-held
  // executable identity. Keep the gate closed until that contract exists.
  function requireHeldExecutableIdentity() { throw Error(t('unsafeExecution')); }
  let workspaceEpoch = 0, disposed = false;
  context.subscriptions.push({ dispose() { disposed = true; } });
  if (vscode.workspace.onDidChangeWorkspaceFolders) context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => { workspaceEpoch++; }));
  const windows = process.platform === 'win32' && env.YNX_WORKSPACE_MODE === 'local';
  const taskIntent = windows ? (env.YNX_WINDOWS_TASK_RECOVERY === '1' ? require('./cpp-windows-recovery-command.cjs').createWindowsRecoveryChannel(vscode) : require('./cpp-windows-task-channel.cjs').createWindowsTaskChannel(env)) : createCppTaskIntent(env), recovered = new Map();
  const customWitness = (execution, request, onClose) => {
    if (windows && !(vscode.ProcessExecution && execution instanceof vscode.ProcessExecution || vscode.ShellExecution && execution instanceof vscode.ShellExecution)) throw Error('Windows custom-task recovery is unavailable; the original task was not dispatched.');
    return require('./cpp-custom-task-witness.cjs').witnessCustomExecution(vscode, execution, request, taskIntent, error => { void vscode.window.showErrorMessage(error.message); }, onClose);
  };
  const abandonPrepared = windows ? request => taskIntent.abandonPrepared(request) : undefined;
  function openRecovered(request, create) {
    if (recovered.has(request)) return false;
    let view, closed = false;
    view = create(() => { closed = true; if (recovered.get(request) === view) recovered.delete(request); });
    if (closed) return false;
    recovered.set(request, view); return true;
  }
  async function restoreOriginalTerminals(quiet = false) {
    if (disposed) return;
    if (env.YNX_WORKSPACE_MODE !== 'local' || !vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1 || !cppProjectRoot(env) || vscode.workspace.workspaceFolders[0].uri?.scheme !== 'file' || vscode.workspace.workspaceFolders[0].uri.fsPath !== cppProjectRoot(env) || !vscode.EventEmitter || typeof vscode.window.createTerminal !== 'function' || !env.YNX_LOCAL_PROFILE) { if (!quiet) void vscode.window.showInformationMessage(t('noRecovered')); return; }
    const folder = vscode.workspace.workspaceFolders[0], root = cppProjectRoot(env), projectId = env.YNX_LOCAL_PROJECT_ID, profile = env.YNX_LOCAL_PROFILE, epoch = workspaceEpoch;
    const current = () => !disposed && workspaceEpoch === epoch && env.YNX_WORKSPACE_MODE === 'local' && vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1 && vscode.workspace.workspaceFolders[0] === folder && folder.uri?.scheme === 'file' && folder.uri.fsPath === root && cppProjectRoot(env) === root && env.YNX_LOCAL_PROJECT_ID === projectId && env.YNX_LOCAL_PROFILE === profile;
    const assertCurrent = () => { if (!current()) throw Error(t('project')); };
    if (windows) {
      const state = await taskIntent.list(), requests = [...new Set([...(state.active ? [state.active] : []), ...Object.keys(state.unreviewed)])]; let opened = 0;
      if (!current()) { if (!quiet) assertCurrent(); return; }
      const recoveryChannel = { async call(frame) {
        if (!current()) {
          if (frame.op === 'input' || frame.op === 'resize') return { op: 'not-sent', request: frame.request };
          assertCurrent();
        }
        const reply = await taskIntent.call(frame);
        assertCurrent();
        return reply;
      } };
      for (const request of requests) {
        assertCurrent();
        const key = JSON.stringify([root, projectId, profile, request]);
        if (!recoveredControls.has(key)) recoveredControls.set(key, { uncertain: false, pending: 0 });
        const controlState = recoveredControls.get(key);
        if (openRecovered(request, onClose => require('./cpp-windows-terminal-recovery.cjs').createWindowsRecoveredTerminal(vscode, recoveryChannel, request, { onClose, isCurrent: current, controlState }))) opened++;
      }
      if (!quiet && !opened && !recovered.size) void vscode.window.showInformationMessage(t('noRecovered')); return;
    }
    if (!existsSync(join(env.YNX_LOCAL_PROFILE, 'ynx-cpp-task-intent-v1', 'terminals'))) { if (!quiet) void vscode.window.showInformationMessage(t('noRecovered')); return; }
    const controls = taskIntent.listTerminals(); let opened = 0;
    for (const control of controls) {
      assertCurrent();
      if (openRecovered(control.request, onClose => createRecoveredTerminal(vscode, taskIntent, control, { onClose, isCurrent: current }))) opened++;
    }
    if (!quiet && !opened && !recovered.size) void vscode.window.showInformationMessage(t('noRecovered'));
  }
  if (vscode.debug.registerDebugConfigurationProvider) context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider('lldb-dap', {
    async resolveDebugConfiguration(folder, configuration) {
      const language = ['c', 'cpp'].find(value => configuration.name === launchConfiguration(value).name);
      if (!language) return configuration; // Explicit or edited targets remain authoritative.
      const root = cppProjectRoot(env);
      if (!root || !folder || folder.uri.scheme !== 'file' || await realpath(folder.uri.fsPath) !== root) return configuration;
      if (!await isGeneratedActiveDebug(root, configuration, language)) return configuration;
      const document = vscode.window.activeTextEditor?.document;
      if (document?.languageId === language && document.uri.scheme === 'file' && !document.isUntitled) return configuration;
      // Return cancellation immediately; a notification's dismissal must never
      // keep an F5 admission pending. Actions are explicit later user choices.
      const python = document?.languageId === 'python';
      const sourceUri = document?.uri;
      Promise.resolve(vscode.window.showErrorMessage(t('mismatch'), ...(python ? [t('pythonDebug')] : []), t('debugView'))).then(async action => {
        if (!action) return;
        const command = python && action === t('pythonDebug') ? 'debugpy.debugInTerminal' : action === t('debugView') ? 'workbench.view.debug' : undefined;
        if (command === 'debugpy.debugInTerminal') {
          if (!vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0] !== folder || cppProjectRoot(env) !== root) return;
          // This explicit notification action applies to the original source,
          // even if a configuration or another editor has since gained focus.
          const editor = await vscode.window.showTextDocument(sourceUri, { preview: false, preserveFocus: false });
          if (!vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0] !== folder || cppProjectRoot(env) !== root || editor.document.languageId !== 'python' ||
              editor.document.uri.fsPath !== sourceUri.fsPath || vscode.window.activeTextEditor?.document !== editor.document) return;
        }
        if (command) await vscode.commands.executeCommand(command);
      }).catch(error => vscode.window.showErrorMessage(error.message));
      // Theia/VS Code reserve null for cancellation AND opening launch.json.
      // Undefined cancels without stealing the active source editor's focus.
      return undefined;
    },
  }));
  if (vscode.debug.registerDebugAdapterTrackerFactory) context.subscriptions.push(vscode.debug.registerDebugAdapterTrackerFactory('lldb-dap', {
    createDebugAdapterTracker(session) {
      const owner = [...active.values()].find(owner => owner.kind === 'debug' && owner.folder === session.workspaceFolder?.uri?.fsPath && owner.requestId === session.configuration?.__ynxCppRunId);
      // Theia interprets stopDebugging with a missing id as "stop all".
      if (!owner || typeof session.id !== 'string' || !session.id || (owner.sessionId && owner.sessionId !== session.id)) return;
      owner.sessionId = session.id;
      let reported = false, stopping = false, timer, requestSequence, requestCommand;
      const owns = () => active.get(owner.folder) === owner && (!owner.sessionId || owner.sessionId === session.id);
      const clearDeadline = () => { clearTimeout(timer); timer = undefined; };
      const report = detail => { if (!reported && !stopping) { reported = true; vscode.window.showErrorMessage(`${t('launchFailed')} ${String(detail || '').slice(0, 2000)}`); } };
      const settlePendingStart = () => {
        if (!owns() || !owner.debugStartRequested || !owner.onLaunchTimeout || owner.launchTimedOut) return false;
        owner.launchTimedOut = true;
        owner.onLaunchTimeout(false);
        return true;
      };
      return {
        onWillReceiveMessage: message => {
          if (message.type !== 'request' || !['launch', 'attach'].includes(message.command) || stopping || !owns()) return;
          clearDeadline(); requestSequence = message.seq; requestCommand = message.command; owner.launchResponseReceived = false;
          if (owner.onLaunchTimeout) owner.cancelLaunchDeadline = clearDeadline;
          timer = setTimeout(() => {
            if (stopping || !owns()) return;
            clearDeadline(); owner.launchTimedOut = true;
            owner.onLaunchTimeout?.(false);
            report(t('launchTimeout')); stopping = true;
            // Keep ownership until the actual termination event. A stop failure
            // must not permit another run over a still-live debugger.
            Promise.resolve().then(() => vscode.debug.stopDebugging(session)).catch(() => vscode.window.showErrorMessage(t('launchStopFailed')));
          }, 30000);
          timer.unref?.();
        },
        onDidSendMessage: message => {
          if (message.type === 'response' && requestSequence !== undefined && message.request_seq === requestSequence && message.command === requestCommand) {
            if (message.success === false) {
              clearDeadline(); report(message.body?.error?.format || message.message);
              if (settlePendingStart()) {
                stopping = true;
                Promise.resolve().then(() => vscode.debug.stopDebugging(session)).catch(() => vscode.window.showErrorMessage(t('launchStopFailed')));
              }
            } else { owner.launchResponseReceived = true; if (!owner.onLaunchTimeout) clearDeadline(); }
          }
        },
        onError: error => {
          clearDeadline(); report(error.message);
          if (settlePendingStart()) {
            stopping = true;
            Promise.resolve().then(() => vscode.debug.stopDebugging(session)).catch(() => vscode.window.showErrorMessage(t('launchStopFailed')));
          }
        },
        onWillStopSession: () => { clearDeadline(); settlePendingStart(); stopping = true; },
        onExit: () => { clearDeadline(); settlePendingStart(); stopping = true; },
      };
    },
  }));
  if (vscode.debug.onDidTerminateDebugSession) context.subscriptions.push(vscode.debug.onDidTerminateDebugSession(session => {
    const root = session.workspaceFolder?.uri?.fsPath, owner = root && active.get(root);
    // An unrelated session can finish while this launch is still awaiting its
    // adapter. Match the original request as well as the eventual session ID.
    if (owner?.kind === 'debug' && session.configuration?.__ynxCppRunId === owner.requestId &&
        typeof session.id === 'string' && session.id && (!owner.sessionId || owner.sessionId === session.id)) {
      if (owner.debugStartRequested && owner.onLaunchTimeout && !owner.launchTimedOut) {
        owner.launchTimedOut = true;
        owner.onLaunchTimeout(false);
      }
      active.delete(root);
    }
  }));
  async function validateScope(scope) {
    const folders = vscode.workspace.workspaceFolders;
    if (!vscode.workspace.isTrusted || folders?.length !== 1 || folders[0].uri.scheme !== 'file' || await realpath(folders[0].uri.fsPath) !== scope.root || cppProjectRoot(env) !== scope.root)
      throw Error(t('project'));
    if (scope.document.isClosed || scope.document.isDirty || scope.document.version !== scope.version || await realpath(scope.document.uri.fsPath) !== scope.path) throw Error(t('save'));
    if (scope.restoration) {
      await scope.restoration.verify();
      if (!vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0] !== scope.folder || scope.folder.uri?.scheme !== 'file' || scope.folder.uri.fsPath !== scope.folderPath || cppProjectRoot(env) !== scope.root) throw Error(t('project'));
      if (scope.document.isClosed || scope.document.isDirty || scope.document.version !== scope.version || scope.document.languageId !== scope.language || scope.document.uri?.scheme !== 'file' || scope.document.uri.fsPath !== scope.filePath) throw Error(t('save'));
    }
  }
  async function setup(scope) {
    // Build configuration does not depend on Clangd being installed or started.
    const sysroot = env.YNX_IDE_CPP_SYSROOT || '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk';
    const existing = await existingConfiguration(scope.root, 'tasks');
    if (existing) return { path: existing, created: false };
    if (windows) throw Error('Configure an existing Windows C/C++ project task before running.');
    const tool = await installedCompiler({ sysroot, language: scope.language });
    const choice = await vscode.window.showQuickPick([{ label: scope.language === 'c' ? 'Apple Clang (C)' : 'Apple Clang (C++)', description: tool.compiler, detail: t('tool') }], { title: t('compiler') });
    if (!choice) return undefined;
    await validateScope(scope);
    return createBuildTasks(scope.root, tool);
  }
  async function generatedPair(scope, config, expectedDigest) {
    await validateScope(scope);
    if (windows) return undefined;
    for (const document of vscode.workspace.textDocuments || []) {
      if (document.uri?.scheme === 'file' && document.isDirty && await realpath(document.uri.fsPath) === config.path) throw Error(t('save'));
    }
    const tool = await installedCompiler({ sysroot: env.YNX_IDE_CPP_SYSROOT || '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk', language: scope.language });
    const persisted = await readGeneratedTasks(scope.root, config.path, tool, expectedDigest);
    if (!persisted) { if (expectedDigest) throw Error(t('missing')); return undefined; }
    const tasks = persisted.configuration.tasks.map(item => {
      const task = new vscode.Task({ type: 'process' }, scope.folder, item.label, 'YNX C/C++',
        new vscode.ProcessExecution(item.command, item.args || [], item.options), item.problemMatcher);
      task.presentationOptions = item.presentation;
      return task;
    });
    return { build: tasks[0], run: tasks[1], digest: persisted.digest };
  }
  async function chooseTask(scope, config) {
    const pair = await generatedPair(scope, config);
    if (pair) return { task: pair.run, generated: true, digest: pair.digest };
    const tasks = (await vscode.tasks.fetchTasks()).filter(task => task.scope?.uri?.fsPath === scope.folder.uri.fsPath);
    if (!tasks.length) { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(config.path))); throw Error(t('missing')); }
    const item = await vscode.window.showQuickPick(tasks.map(task => ({ label: task.name, description: task.source, detail: t('existing'), task })), { title: t('tasks') });
    return item && { task: item.task, generated: false };
  }
  async function buildCaptured(scope, token, config, digest, debugOutput, onUnknown, owner) {
    await validateScope(scope);
    const build = (await generatedPair(scope, config, digest))?.build;
    if (!build || !(build.execution instanceof vscode.ProcessExecution)) throw Error(t('missing'));
    const file = scope.path, folder = dirname(file), stem = basename(file).replace(/\.[^.]+$/, '');
    // Replace tokens in the template once. Paths inserted by a substitution
    // can themselves contain literal task-variable syntax.
    const values = { fileDirname: folder, fileBasenameNoExtension: stem, file, workspaceFolder: scope.root };
    const substitute = value => String(value).replace(/\$\{(fileDirname|fileBasenameNoExtension|file|workspaceFolder)\}/g, (_match, name) => values[name]);
    const version = scope.document.version;
    const args = build.execution.args.map(substitute);
    if (debugOutput) {
      await debugOutput.validate();
      const outputIndex = args.indexOf('-o');
      if (outputIndex < 0 || args.lastIndexOf('-o') !== outputIndex || args[outputIndex + 1] !== join(folder, stem)) throw Error(t('missing'));
      args[outputIndex + 1] = debugOutput.binary;
    }
    const concreteBuild = new vscode.Task({ ...build.definition, type: 'ynx-cpp-build-v1', __ynxCppOutputId: owner.requestId }, scope.folder, build.name, build.source,
      new vscode.ProcessExecution(substitute(build.execution.process), args, { ...build.execution.options, cwd: substitute(build.execution.options?.cwd || folder) }), build.problemMatchers);
    const built = await executeAndWait(vscode, concreteBuild, token, onUnknown, request => owner.requests.add(request), () => validateScope(scope), request => prepareOriginal(scope, request, taskIntent), (error, request) => taskIntent.recordFailure(request, error), undefined, abandonPrepared, () => scope.restoration.assertCurrent());
    if (token.isCancellationRequested) return undefined;
    if (built !== 0) throw Error(t('failed'));
    if (scope.document.version !== version || scope.document.isDirty) throw Error(t('save'));
    await generatedPair(scope, config, digest);
    if (debugOutput) await debugOutput.validate(true);
    const binary = debugOutput?.binary || join(folder, stem); await access(binary, constants.X_OK);
    return { binary, folder };
  }
  async function operation(debug, buildOnly = false) {
    const root = cppProjectRoot(env);
    if (!root) throw Error(t('project'));
    if (active.has(root) || (debug && vscode.debug.activeDebugSession?.workspaceFolder?.uri?.fsPath === root)) { vscode.window.showInformationMessage(t('busy')); return false; }
    // Own the project before any asynchronous save. A second Run must not
    // modify sources while the first request is preparing or compiling.
    const owner = { kind: debug ? 'debug' : buildOnly ? 'build' : 'run', folder: root, requestId: randomUUID(), requests: new Set() };
    const intent = captureSourceIntent(vscode);
    active.set(root, owner);
    const restoration = createCppRestorationGuard(vscode, root, owner.requests, { messages: { unavailable: t('restoreUnavailable'), ambiguous: t('restoreAmbiguous'), previous: t('restorePrevious'), changed: t('restoreChanged') } });
    const onUnknown = (error, request, phase) => { owner.unknown = { request, error }; return vscode.window.showErrorMessage(t(phase === 'cancellation' ? 'taskStopUnknown' : 'taskUnknown')); };
    let sessionAccepted = false;
    try {
      await taskIntent.assertClear();
      await restoration.verify();
      await taskIntent.assertClear();
      const scope = await sourceContext(vscode, env, intent);
      intent.dispose();
      if (scope.root !== root) throw Error(t('project'));
      scope.restoration = restoration;
      const config = await setup(scope); if (!config) return false;
      if (!debug) {
        const pair = buildOnly ? await generatedPair(scope, config) : undefined;
        if (buildOnly && !pair) throw Error(t('buildCustom'));
        const choice = buildOnly ? { task: pair.build, generated: true, digest: pair.digest } : await chooseTask(scope, config);
        if (!choice) return false; const { task } = choice;
        if (choice.generated && !buildOnly) requireHeldExecutableIdentity();
        const completed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: choice.generated ? 'C/C++' : t('custom').replace('{0}', task.name), cancellable: true }, async (_progress, token) => {
          let code;
          const ownName = 'YNX: Run active ' + (scope.language === 'c' ? 'C' : 'C++');
          if (choice.generated) {
            // Build into a request-owned private directory, never a project file.
            const runOutput = env.YNX_WORKSPACE_MODE === 'local' ? await createDebugBuildTarget(env, owner.requestId) : await createCoreBuildTarget(env, owner.requestId);
            const target = await buildCaptured(scope, token, config, choice.digest, runOutput, onUnknown, owner);
            if (!target) { announce('showInformationMessage', t('stopped')); return false; }
            if (buildOnly) { announce('showInformationMessage', t('buildComplete').replace('{0}', target.binary)); return true; }
            const { binary, folder } = target;
            const run = new vscode.Task({ type: 'process' }, scope.folder, ownName, 'YNX C/C++', new vscode.ProcessExecution(binary, [], { cwd: folder }), []);
            await generatedPair(scope, config, choice.digest);
            code = await executeAndWait(vscode, run, token, onUnknown, request => owner.requests.add(request), async () => { await validateScope(scope); await runOutput?.validate(true); }, request => prepareOriginal(scope, request, taskIntent), (error, request) => taskIntent.recordFailure(request, error), undefined, abandonPrepared, () => scope.restoration.assertCurrent());
          } else { await validateScope(scope); code = await executeAndWait(vscode, task, token, onUnknown, request => owner.requests.add(request), () => validateScope(scope), request => prepareOriginal(scope, request, taskIntent), (error, request) => taskIntent.recordFailure(request, error), customWitness, abandonPrepared, () => scope.restoration.assertCurrent()); }
          if (token.isCancellationRequested) { announce('showInformationMessage', t('stopped')); return false; }
          else if (code === undefined) throw Error(t('taskEnded'));
          else { const text = choice.generated ? t('complete').replace('{0}', String(code)) : t('customExit').replace('{0}', task.name).replace('{1}', String(code));
            announce(code === 0 ? 'showInformationMessage' : 'showErrorMessage', text); }
          return code === 0;
        });
        return completed === true;
      } else {
        const extension = vscode.extensions.getExtension('llvm-vs-code-extensions.lldb-dap');
        if (!extension) throw Error(t('debugger'));
        const adapter = '/Library/Developer/CommandLineTools/usr/bin/lldb-dap';
        await extension.activate();
        const settings = vscode.workspace.getConfiguration('lldb-dap', scope.folder.uri);
        // Existing explicit user adapter choice stays authoritative and is validated.
        const selectedAdapter = settings.get('executable-path') || adapter;
        if (!isAbsolute(selectedAdapter)) throw Error(t('debugger'));
        let resolvedAdapter;
        try { resolvedAdapter = await realpath(selectedAdapter); await access(resolvedAdapter, constants.X_OK); } catch { throw Error(t('debugger')); }
        if (!settings.get('executable-path')) await settings.update('executable-path', adapter, vscode.ConfigurationTarget.WorkspaceFolder);
        const pair = await generatedPair(scope, config);
        if (!pair && !await existingConfiguration(scope.root, 'launch')) throw Error(t('launchMissing'));
        const launchPath = await existingConfiguration(scope.root, 'launch');
        for (const document of vscode.workspace.textDocuments || []) {
          if (document.uri?.scheme === 'file' && document.isDirty && await realpath(document.uri.fsPath) === launchPath) throw Error(t('save'));
        }
        const launch = await createLaunchConfiguration(scope.root, config.path, scope.language, Boolean(pair));
        let selected = launch.configuration;
        if (!selected) {
          const configurations = vscode.workspace.getConfiguration('launch', scope.folder.uri).get('configurations', []).filter(item => item.type === 'lldb-dap');
          if (!configurations.length) { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(launch.path))); throw Error(t('launchMissing')); }
          selected = (await vscode.window.showQuickPick(configurations.map(configuration => ({ label: configuration.name, configuration })), { title: t('launch') }))?.configuration;
          if (!selected) return false;
        }
        // The terminal-device broker is bound to a local project; Core uses
        // the launch configuration's supported internal debug console.
        const terminalDefault = env.YNX_WORKSPACE_MODE === 'local' && Boolean(pair) && isDeepStrictEqual(selected, launchConfiguration(scope.language)) && resolvedAdapter === adapter;
        if (pair && selected.preLaunchTask === 'YNX: Build active ' + (scope.language === 'c' ? 'C' : 'C++') && selected.program === '${fileDirname}/${fileBasenameNoExtension}') {
          requireHeldExecutableIdentity();
          // Any launch using the generated active-file build needs its own
          // output, including customized launch settings and Core projects.
          // Preserve the user's launch configuration and its other options.
          const debugOutput = env.YNX_WORKSPACE_MODE === 'local' ? await createDebugBuildTarget(env, owner.requestId) : await createCoreBuildTarget(env, owner.requestId);
          owner.debugOutput = debugOutput;
          const target = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'C/C++', cancellable: true }, (_progress, token) => buildCaptured(scope, token, config, pair.digest, debugOutput, onUnknown, owner));
          if (!target) { vscode.window.showInformationMessage(t('stopped')); return false; }
          selected = { ...selected, program: target.binary, cwd: target.folder };
          delete selected.preLaunchTask; // Captured source was already built successfully.
        }
        await validateScope(scope);
        if (launch.transient) {
          for (const document of vscode.workspace.textDocuments || []) {
            if (document.uri?.scheme === 'file' && document.isDirty && await realpath(document.uri.fsPath) === launch.path) throw Error(t('save'));
          }
          const current = await createLaunchConfiguration(scope.root, config.path, scope.language, true, launch.digest);
          if (!current.transient || current.path !== launch.path || current.digest !== launch.digest) throw Error(t('launchMissing'));
        }
        if (terminalDefault) {
          owner.terminalPrepared = true; // Finally releases any failed or cancelled preparation.
          const terminal = await vscode.commands.executeCommand('ynx.cpp.prepareDebugTerminal', owner.requestId, scope.root);
          if (!/^\/dev\/ttys[0-9]+$/.test(terminal?.device || '')) throw Error(t('launchFailed'));
          await validateScope(scope);
          // Standard LLDB redirection sends program stdin/stdout to the genuine
          // Theia PTY. Debug Console remains adapter diagnostics, not program I/O.
          selected = terminalLaunchConfiguration(selected, terminal.device);
        }
        if (!terminalDefault && selected.console === 'internalConsole') {
          // A notification is not a debugger admission or launch receipt.
          try { Promise.resolve(vscode.window.showInformationMessage(t('debugConsole'))).catch(() => {}); } catch {}
        }
        const timeout = new Promise(resolve => { owner.onLaunchTimeout = resolve; });
        await owner.debugOutput?.validate(true);
        await validateScope(scope);
        if (terminalDefault) {
          if (await vscode.commands.executeCommand('ynx.cpp.verifyDebugTerminal', owner.requestId) !== true) throw Error(t('launchFailed'));
          await validateScope(scope);
        }
        scope.restoration.assertCurrent();
        owner.debugStartRequested = true;
        const started = await Promise.race([vscode.debug.startDebugging(scope.folder, { ...selected, __ynxCppRunId: owner.requestId }), timeout]);
        if (owner.launchResponseReceived) owner.cancelLaunchDeadline?.();
        owner.cancelLaunchDeadline = undefined;
        owner.onLaunchTimeout = undefined;
        sessionAccepted = Boolean(started) || owner.launchTimedOut;
        if (owner.launchTimedOut) return false; // A late launch completion cannot revive this run.
        if (!started) throw Error(t('launchFailed'));
        const session = vscode.debug.activeDebugSession;
        if (session?.workspaceFolder?.uri?.fsPath === scope.folder.uri.fsPath &&
            session.configuration?.__ynxCppRunId === owner.requestId && typeof session.id === 'string' && session.id &&
            (!owner.sessionId || owner.sessionId === session.id) && active.get(scope.root) === owner) owner.sessionId = session.id;
        return true;
      }
    } finally {
      intent.dispose();
      if (!sessionAccepted) {
        if (owner.terminalPrepared) await vscode.commands.executeCommand('ynx.cpp.releaseDebugTerminal', owner.requestId, !owner.debugStartRequested);
        if (active.get(root) === owner) active.delete(root);
      }
    }
  }
  function command(id, callback) { context.subscriptions.push(vscode.commands.registerCommand(id, require('./cpp-command-handler.cjs').createCppCommandHandler(vscode, callback, t))); }
  command('ynx.cpp.runActive', () => operation(false));
  command('ynx.cpp.buildActive', () => operation(false, true));
  command('ynx.cpp.debugActive', () => operation(true));
  command('ynx.cpp.reconnectOriginalTask', () => restoreOriginalTerminals());
  command('ynx.cpp.acknowledgeRecoveredTask', async () => {
    const choices = [...recovered.entries()].filter(([request, view]) => view.canAcknowledge && !acknowledgementAttempts.has(request)).map(([request, view]) => ({ label: request, view }));
    if (!choices.length) { void vscode.window.showInformationMessage(t('noAcknowledgement')); return; }
    const selected = await vscode.window.showQuickPick(choices, { title: t('chooseAcknowledgement') });
    if (!selected) return;
    if (recovered.get(selected.label) !== selected.view || !selected.view.canAcknowledge || acknowledgementAttempts.has(selected.label)) throw Error(t('unconfirmedAcknowledgement'));
    // The receipt belongs to the original request, not its transient view.
    // Keep an attempted operation across view closure and reopening: a lost
    // reply is not evidence that a second retirement is safe to dispatch.
    acknowledgementAttempts.set(selected.label, true);
    const result = selected.view.acknowledge();
    if (result === false) { acknowledgementAttempts.delete(selected.label); throw Error(t('unconfirmedAcknowledgement')); }
    if (!await result) throw Error(t('unconfirmedAcknowledgement'));
  });
  void restoreOriginalTerminals(true).catch(error => vscode.window.showErrorMessage(error.message));
  command('ynx.cpp.configureBuildTasks', async () => {
    const root = cppProjectRoot(env); if (!root) throw Error(t('project'));
    if (active.has(root)) { vscode.window.showInformationMessage(t('busy')); return; }
    const owner = { kind: 'configure', folder: root, requests: new Set() }, intent = captureSourceIntent(vscode); active.set(root, owner);
    try {
      await taskIntent.assertClear();
      const restoration = createCppRestorationGuard(vscode, root, owner.requests, { messages: { unavailable: t('restoreUnavailable'), ambiguous: t('restoreAmbiguous'), previous: t('restorePrevious'), changed: t('restoreChanged') } }); await restoration.verify();
      await taskIntent.assertClear();
      const scope = await sourceContext(vscode, env, intent); intent.dispose(); if (scope.root !== root) throw Error(t('project')); scope.restoration = restoration;
      await validateScope(scope);
      const config = await setup(scope);
      if (config) {
        await validateScope(scope);
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(config.path));
        await validateScope(scope);
        await vscode.window.showTextDocument(document);
      }
    } finally { intent.dispose(); if (active.get(root) === owner) active.delete(root); }
  });
  return { active };
}
module.exports = { registerCppRun, sourceContext, executeAndWait, terminalLaunchConfiguration, createDebugBuildTarget, createCoreBuildTarget, CPP_TRANSLATIONS };
