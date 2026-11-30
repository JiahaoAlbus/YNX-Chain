const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { assertWorkspacePath } = require('./guards.cjs');
const { waitForSignal } = require('./capture-cancellation.cjs');
const pendingRestorationQueries = new WeakMap();
const pendingScopeQueries = new WeakMap();
function awaitCancellation(operation) {
  let timer;
  // Allow the local task owner's six-second close check to finish first.
  return Promise.race([Promise.resolve(operation), new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original EVM cancellation acknowledgement is unavailable.')),8000);})])
    .finally(()=>clearTimeout(timer));
}
// Consume mature project tools through the existing task/terminal lifecycle.
// No package installation, endpoint, credential or transaction is supplied here.
function createEvmProject(api, context, environment, t = value => value) {
  let active, pending, unresolved, recoveredCancellation, generation = 0, disposed = false;
  const ended = new WeakSet();
  const stopping = new WeakSet();
  const terminationFailures = new WeakMap();
  const executionRequests = new WeakMap();
  const recoveredStops = new WeakMap();
  function reconcileOriginal(request) {
    if (unresolved !== request || typeof api.commands?.executeCommand !== 'function') return;
    if (request.proofPending) { request.proofDirty = true; return; }
    request.proofPending = true;
    void (async () => {
      do {
        request.proofDirty = false;
        let proof;
        try { proof = await api.commands.executeCommand('ynx.internal.evmTaskWitness', request.token); }
        catch (error) { if (!Object.hasOwn(request, 'proofError')) request.proofError = error; continue; }
        if (unresolved !== request) return;
        if (proof?.request === request.token && (proof.status === 'ended' && Number.isSafeInteger(proof.taskId) && proof.taskId >= 0 || proof.status === 'not-started' && proof.reason === 'busy')) {
          unresolved = undefined; return;
        }
      } while (request.proofDirty && unresolved === request);
    })().catch(error => { if (!Object.hasOwn(request, 'proofError')) request.proofError = error; })
      .finally(() => { request.proofPending = false; if (request.proofDirty && unresolved === request) reconcileOriginal(request); });
  }
  function stopExecution(task) {
    if (!task || ended.has(task)) return;
    // Keep the workspace busy until the task service confirms this exact
    // execution ended. terminate() is a request, not exit confirmation.
    active = task;
    if (!stopping.has(task)) {
      stopping.add(task);
      const failed = error => {
        if (!terminationFailures.has(task)) terminationFailures.set(task, error);
        if (ended.has(task)) return;
        try { Promise.resolve(api.window.showWarningMessage?.(t('EVM task termination was not confirmed. Wait for the original task to end.'))).catch(() => {}); } catch {}
      };
      // A failed termination is not proof that no signal was sent. Keep the
      // original execution active and do not dispatch a second termination.
      try {
        const request = executionRequests.get(task);
        if (!request || typeof api.commands?.executeCommand !== 'function') throw Error('Original EVM cancellation authority is unavailable.');
        awaitCancellation(api.commands.executeCommand('ynx.internal.evmTaskCancel', request)).then(receipt => {
          if (receipt?.request !== request || receipt.status !== 'requested') throw Error('Original EVM cancellation acknowledgement is unavailable.');
        }).catch(failed);
      } catch (error) { failed(error); }
    }
  }
  async function scope() {
    const folders = api.workspace.workspaceFolders;
    if (disposed || environment.YNX_WORKSPACE_MODE !== 'local' || api.workspace.isTrusted !== true
      || folders?.length !== 1 || folders[0].uri.scheme !== 'file') throw Error(t('Open one trusted local EVM project.'));
    const root = await fs.realpath(folders[0].uri.fsPath), stat = await fs.stat(root);
    if (root !== environment.YNX_LOCAL_WORKSPACE || !stat.isDirectory()) throw Error(t('The EVM project changed. Run the command again.'));
    return { folder: folders[0], root, identity: `${stat.dev}:${stat.ino}` };
  }
  async function present(file) {
    try { return (await fs.lstat(file)).isFile(); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  async function assertNoExistingTask(project, request) {
    // This is a positive live-task observation only. An empty snapshot does
    // not prove that a task from an earlier backend has ended.
    const executions = api.tasks.taskExecutions;
    if (!Array.isArray(executions)) throw Error(t('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'));
    for (const execution of executions) {
      const task = execution?.task, type = task?.definition?.type;
      if (!task || typeof task !== 'object' || typeof type !== 'string')
        throw Error(t('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'));
      if (type !== 'ynx-evm') continue;
      if (task.source !== 'YNX' || task.scope?.uri?.scheme !== 'file' || typeof task.scope.uri.fsPath !== 'string' || !path.isAbsolute(task.scope.uri.fsPath))
        throw Error(t('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'));
      if (task.scope.uri.fsPath === project.folder.uri.fsPath)
        throw Error(t('An existing EVM task for this project is still running. Wait for it to end.'));
      // A different spelling can still be a symlink to this project. Only a
      // confirmed disjoint project may be ignored; a failed read is UNKNOWN.
      const definition = task.definition, scope = task.scope, uri = scope.uri, file = uri.fsPath, commands = api.commands;
      let reads = pendingScopeQueries.get(commands); if (!reads) { reads = new Set(); pendingScopeQueries.set(commands, reads); }
      if (reads.size >= 2) throw Error(t('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'));
      const original = Promise.resolve().then(() => fs.realpath(file)); reads.add(original);
      void original.then(() => reads.delete(original), () => reads.delete(original));
      let timer, actual;
      try { actual = await waitForSignal(() => Promise.race([original, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('EVM task scope lookup timed out.')), 5000); })]), request.cancelController.signal); }
      catch (error) { if (request.cancelController.signal.aborted) throw error; throw Error(t('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'), { cause: error }); }
      finally { clearTimeout(timer); }
      const current = api.tasks.taskExecutions;
      if (!Array.isArray(current) || current.length !== executions.length || executions.some(entry => !current.includes(entry)) || execution.task !== task || task.scope !== scope || scope.uri !== uri || uri.fsPath !== file || task.definition !== definition || definition.type !== type || task.source !== 'YNX')
        throw Error(t('The EVM task snapshot changed. Wait for task restoration before retrying.'));
      const overlaps = (a,b) => { const relative = path.relative(a,b); return relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative); };
      if (overlaps(project.root, actual) || overlaps(actual, project.root))
        throw Error(t('An existing EVM task for this project is still running. Wait for it to end.'));
    }
  }
  async function verifyRestoration(request) {
    const commands = api.commands, signal = request.cancelController.signal;
    if (!commands || typeof commands.executeCommand !== 'function') throw Error(t('EVM task restoration is unavailable. Wait for the original task state before retrying.'));
    let pendingQueries = pendingRestorationQueries.get(commands);
    if (!pendingQueries) { pendingQueries = new Set(); pendingRestorationQueries.set(commands, pendingQueries); }
    if (pendingQueries.size >= 2) throw Error(t('EVM task restoration is unavailable. Wait for the original task state before retrying.'));
    const original = Promise.resolve().then(() => { signal.throwIfAborted(); return commands.executeCommand('ynx.workbench.awaitTaskRestoration', request.restorationGeneration); });
    pendingQueries.add(original); void original.then(() => pendingQueries.delete(original), () => pendingQueries.delete(original));
    let timer, generation;
    try { generation = await waitForSignal(() => Promise.race([original, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('EVM task restoration timed out.')), 5000); })]), signal); }
    finally { clearTimeout(timer); }
    if (!Number.isSafeInteger(generation) || generation <= 0) throw Error(t('EVM task restoration is unavailable. Wait for the original task state before retrying.'));
    if (request.restorationGeneration !== undefined && request.restorationGeneration !== generation) throw Error(t('The EVM task restoration session changed. Run the command again.'));
    request.restorationGeneration = generation;
  }
  async function tools(project) {
    const result = [];
    if (await present(path.join(project.root, 'foundry.toml'))) result.push({ label: 'Foundry', kind: 'foundry' });
    for (const name of ['hardhat.config.ts', 'hardhat.config.js', 'hardhat.config.cjs', 'hardhat.config.mjs']) {
      if (await present(path.join(project.root, name))) { result.push({ label: 'Hardhat', kind: 'hardhat' }); break; }
    }
    if (!result.length) throw Error(t('No Foundry or Hardhat project was found. Open its project folder; a standalone Solidity file can use Compile Solidity Project.'));
    return result;
  }
  async function hardhat(project, action) {
    const folder = await fs.realpath(path.join(project.root, 'node_modules', 'hardhat'));
    if (!folder.startsWith(project.root + path.sep)) throw Error(t('The Hardhat tool is outside this project. Preserve its files and select a project-local installation.'));
    const metadata = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8'));
    const major = Number(/^([0-9]+)\./.exec(metadata.version || '')?.[1]);
    const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.hardhat;
    if (metadata.name !== 'hardhat' || ![2, 3].includes(major) || typeof bin !== 'string') throw Error(t('This Hardhat installation is not supported. Use a project-local Hardhat 2 or 3 installation.'));
    const entry = await fs.realpath(path.resolve(folder, bin));
    if (!entry.startsWith(folder + path.sep) || !(await fs.stat(entry)).isFile()) throw Error(t('The Hardhat executable is outside its package.'));
    return new api.ProcessExecution(process.execPath, [entry, action === 'test' ? 'test' : major === 3 ? 'build' : 'compile'], { cwd: project.root });
  }
  async function run(action) {
    if (!['build', 'test'].includes(action)) throw Error(t('Choose Build or Test for this EVM project.'));
    if (unresolved) {
      reconcileOriginal(unresolved);
      throw Error(t('An EVM task is already running or its start is unresolved. Wait for the original task to end.'), { cause: unresolved.startError });
    }
    if (pending || active || recoveredCancellation) throw Error(t('An EVM task is already running. Stop it before starting another.'), { cause: active && terminationFailures.get(active) });
    const request = { epoch: ++generation, saved: [], cancelController: new AbortController() }, epoch = request.epoch;
    pending = request;
    let toolOperation = false, openedListener, trackingInputs = false;
    const within = (file, root) => {
      if (typeof file !== 'string' || typeof root !== 'string') return false;
      const relative = path.relative(root, file);
      return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    };
    const isInput = file => typeof file === 'string' && (/\.(?:sol|yul|[cm]?[jt]sx?|json|toml|ya?ml)$/i.test(file) || /^\.env(?:\.|$)/.test(path.basename(file)));
    const current = () => {
      if (disposed || epoch !== generation || pending !== request) throw Error(t('The EVM task was cancelled.'));
      if (api.workspace.isTrusted !== true) throw Error(t('Open one trusted local EVM project.'));
      if (request.project && (environment.YNX_WORKSPACE_MODE !== 'local' || environment.YNX_LOCAL_WORKSPACE !== request.project.root
        || api.workspace.workspaceFolders?.length !== 1 || api.workspace.workspaceFolders[0] !== request.project.folder
        || request.project.folder.uri.scheme !== 'file' || request.project.folder.uri.fsPath !== request.folderPath))
        throw Error(t('The EVM project changed. Run the command again.'));
      for (const saved of request.saved) if (saved.dirtyAtOpen || saved.document.isClosed || saved.document.isDirty || saved.document.version !== saved.version
        || saved.document.uri.scheme !== 'file' || saved.document.uri.fsPath !== saved.path)
        throw Error(t('The EVM project files changed after saving. Run the command again.'));
      if (trackingInputs) for (const document of api.workspace.textDocuments || []) {
        const file = document?.uri?.fsPath;
        if (document?.uri?.scheme === 'file' && document.isDirty && isInput(file) && (within(file, request.folderPath) || within(file, request.project.root)))
          throw Error(t('The EVM project files changed after saving. Run the command again.'));
      }
    };
    const checkProject = async project => {
      current();
      const checked = await scope(); current();
      if (checked.root !== project.root || checked.identity !== project.identity || checked.folder !== project.folder)
        throw Error(t('The EVM project changed. Run the command again.'));
    };
    const saveDocument = (document, validate) => new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        if (request.cancelSave === cancelSave) request.cancelSave = undefined;
        error ? reject(error) : resolve(result);
      };
      const cancelSave = () => finish(Error(t('The EVM task was cancelled.')));
      request.cancelSave = cancelSave;
      Promise.resolve().then(() => { validate(); return document.save(); })
        .then(result => finish(undefined, result), error => finish(error));
    });
    try {
      const project = await scope(); await verifyRestoration(request); current(); await assertNoExistingTask(project, request); current();
      const available = await tools(project); current();
      request.project = project; request.folderPath = project.folder.uri.fsPath;
      const selected = available.length === 1 ? available[0] : await api.window.showQuickPick(available, { title: t('Select EVM project tool'), ignoreFocusOut: true });
      if (!selected) return;
      current();
      await checkProject(project);
      // Global saveAll also touches other open projects. Admit each local
      // document before its normal save RPC, regardless of the dirty mirror.
      for (const document of new Set([api.window.activeTextEditor?.document, ...(api.workspace.textDocuments || [])])) {
        if (document?.uri?.scheme !== 'file' || !within(document.uri.fsPath, project.folder.uri.fsPath) && !within(document.uri.fsPath, project.root)) continue;
        const file = document.uri.fsPath;
        const validDocument = () => {
          current();
          if (document.isClosed || document.uri.scheme !== 'file' || document.uri.fsPath !== file)
            throw Error(t('The EVM project files changed after saving. Run the command again.'));
        };
        validDocument();
        await assertWorkspacePath(file, project.root);
        await checkProject(project); validDocument();
        const saved = await saveDocument(document, validDocument);
        validDocument(); await checkProject(project);
        if (!saved) throw Error(t('Save the project files before running EVM tasks.'));
        if (document.isDirty) throw Error(t('The EVM project files changed after saving. Run the command again.'));
        if (isInput(file))
          request.saved.push({ document, path: file, version: document.version });
      }
      trackingInputs = true;
      const trackOpened = document => {
        const file = document?.uri?.fsPath;
        if (trackingInputs && document?.uri?.scheme === 'file' && isInput(file)
          && (within(file, request.folderPath) || within(file, project.root)) && !request.saved.some(row => row.document === document))
          request.saved.push({ document, path: file, version: document.version, dirtyAtOpen: document.isDirty });
      };
      openedListener = api.workspace.onDidOpenTextDocument?.(trackOpened);
      // Include documents opened while an earlier save was pending.
      for (const document of api.workspace.textDocuments || []) trackOpened(document);
      await checkProject(project);
      toolOperation = true;
      const execution = selected.kind === 'hardhat' ? await hardhat(project, action)
        : new api.ProcessExecution('forge', [action, '--offline'], { cwd: project.root });
      toolOperation = false;
      const ready = await scope();
      if (ready.root !== project.root || ready.identity !== project.identity || ready.folder !== project.folder) throw Error(t('The EVM project changed. Run the command again.'));
      current(); await verifyRestoration(request); current(); await checkProject(project);
      await assertNoExistingTask(project, request); current();
      request.token = randomUUID();
      const task = new api.Task({ type: 'ynx-evm', action, tool: selected.kind, ynxEvmRequest: request.token }, project.folder,
        `${selected.label}: ${action}`, 'YNX', execution, []);
      const expected = { type: task.definition.type, request: request.token, action, tool: selected.kind, source: task.source,
        scheme: project.folder.uri.scheme, folder: project.folder.uri.fsPath, command: execution.process ?? execution.command,
        args: [...execution.args], cwd: execution.options?.cwd };
      task.presentationOptions = { reveal: api.TaskRevealKind.Always, panel: api.TaskPanelKind.Dedicated, clear: true, showReuseMessage: false };
      // A rejected or missing receipt does not prove the task was not
      // dispatched. A request token alone cannot prove an event belongs to
      // the original execution after its receipt was lost.
      request.dispatched = true;
      let started;
      try {
        started = await api.tasks.executeTask(task);
        if (!started || typeof started !== 'object' || typeof started.terminate !== 'function') throw Error('Original EVM task receipt is unavailable.');
        const returned = started.task, definition = returned?.definition, process = returned?.execution;
        if (definition?.type !== expected.type || definition.ynxEvmRequest !== expected.request || definition.action !== expected.action || definition.tool !== expected.tool || returned.source !== expected.source ||
            returned.scope?.uri?.scheme !== expected.scheme || returned.scope?.uri?.fsPath !== expected.folder || !process || (process.process ?? process.command) !== expected.command ||
            !Array.isArray(process.args) || process.args.length !== expected.args.length || process.args.some((value,index) => value !== expected.args[index]) || process.options?.cwd !== expected.cwd)
          throw Error('Original EVM task receipt does not match the requested task.');
        executionRequests.set(started, request.token);
      } catch (error) {
        request.startError = error;
        unresolved = request;
        reconcileOriginal(request);
        throw error;
      }
      // Cancellation may win while executeTask is resolving. Terminate only
      // the execution created here, never another project's task/process.
      if (disposed || epoch !== generation) { stopExecution(started); return; }
      try {
        const live = await scope(); current();
        if (live.root !== project.root || live.identity !== project.identity || live.folder !== project.folder) throw Error(t('The EVM project changed. Run the command again.'));
      } catch (error) { stopExecution(started); throw error; }
      if (!ended.has(started)) active = started;
    } catch (error) {
      if (toolOperation && error.code === 'ENOENT') throw Error(t('The project tool is not installed locally. No packages were downloaded. Configure the toolchain, then retry.'), { cause: error });
      throw error;
    } finally {
      trackingInputs = false;
      try { openedListener?.dispose(); } catch {}
      if (pending === request) pending = undefined;
    }
  }
  function cancelRecovered() {
    if (recoveredCancellation) return recoveredCancellation.promise;
    const owner = { cancelController: new AbortController() }; recoveredCancellation = owner;
    owner.promise = (async () => {
      const project = await scope(); await verifyRestoration(owner); owner.cancelController.signal.throwIfAborted();
      const executions = api.tasks.taskExecutions;
      if (!Array.isArray(executions)) throw Error('Original EVM task identity is unavailable.');
      const candidates = [];
      for (const execution of executions) {
        const task=execution?.task, definition=task?.definition;
        if (definition?.type !== 'ynx-evm') continue;
        const uri=task.scope?.uri;
        if (task.source !== 'YNX' || uri?.scheme !== 'file' || typeof uri.fsPath !== 'string' || !path.isAbsolute(uri.fsPath)) throw Error('Original EVM task identity is unavailable.');
        if (uri.fsPath !== project.folder.uri.fsPath) continue;
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(definition.ynxEvmRequest || '')) throw Error('Original EVM task identity is unavailable.');
        candidates.push({execution,task,definition,scope:task.scope,uri,token:definition.ynxEvmRequest});
      }
      if (!candidates.length) return false;
      if (candidates.length !== 1) throw Error('Original EVM task identity is unavailable.');
      const selected=candidates[0]; await verifyRestoration(owner);const current=await scope();owner.cancelController.signal.throwIfAborted();
      const snapshot=api.tasks.taskExecutions;
      if (current.root!==project.root || current.identity!==project.identity || current.folder!==project.folder || !Array.isArray(snapshot) || !snapshot.includes(selected.execution) || selected.execution.task!==selected.task || selected.task.definition!==selected.definition || selected.task.scope!==selected.scope || selected.scope.uri!==selected.uri || selected.uri.fsPath!==project.folder.uri.fsPath || selected.definition.ynxEvmRequest!==selected.token)
        throw Error('Original EVM task identity is unavailable.');
      let original=recoveredStops.get(selected.execution);
      if (!original) {
        let dispatched=false;
        original=Promise.resolve().then(()=>{
          owner.cancelController.signal.throwIfAborted();const live=api.tasks.taskExecutions;
          if(disposed || !api.workspace.isTrusted || environment.YNX_WORKSPACE_MODE!=='local' || environment.YNX_LOCAL_WORKSPACE!==project.root || api.workspace.workspaceFolders?.length!==1 || api.workspace.workspaceFolders[0]!==project.folder || !Array.isArray(live) || !live.includes(selected.execution) || selected.execution.task!==selected.task || selected.task.definition!==selected.definition || selected.task.scope!==selected.scope || selected.scope.uri!==selected.uri || selected.uri.scheme!=='file' || selected.uri.fsPath!==project.folder.uri.fsPath || selected.task.source!=='YNX' || selected.definition.type!=='ynx-evm' || selected.definition.ynxEvmRequest!==selected.token)
            throw Error('Original EVM task identity is unavailable.');
          dispatched=true;return awaitCancellation(api.commands.executeCommand('ynx.internal.evmTaskCancel',selected.token));
        }).then(receipt=>{
          if(receipt?.request!==selected.token || receipt.status!=='requested')throw Error('Original EVM cancellation acknowledgement is unavailable.');return true;
        }).catch(error=>{if(!dispatched && recoveredStops.get(selected.execution)===original)recoveredStops.delete(selected.execution);throw error;});recoveredStops.set(selected.execution,original);
      }
      return original;
    })().finally(()=>{if(recoveredCancellation===owner)recoveredCancellation=undefined;});
    return owner.promise;
  }
  function cancel() {
    generation++;const request=pending;request?.cancelController?.abort(Error(t('The EVM task was cancelled.')));request?.cancelSave?.();
    if (active) { stopExecution(active); return true; }
    if (disposed) { recoveredCancellation?.cancelController.abort(Error(t('The EVM task was cancelled.'))); return false; }
    if (request) return true;
    if (recoveredCancellation) return recoveredCancellation.promise;
    if (!Array.isArray(api.tasks.taskExecutions)) return Promise.reject(Error('The EVM task snapshot is unavailable. Wait for task restoration before retrying.'));
    if (!api.tasks.taskExecutions.some(execution=>execution?.task?.definition?.type==='ynx-evm')) return false;
    return cancelRecovered();
  }
  context.subscriptions.push(api.tasks.onDidEndTask(event => {
    const execution = event?.execution;
    if (!execution || typeof execution !== 'object') return;
    ended.add(execution);
    if (unresolved && execution.task?.definition?.ynxEvmRequest === unresolved.token) reconcileOriginal(unresolved);
    if (execution === active) active = undefined;
  }),
    { dispose() { disposed = true; cancel(); } });
  return { build: () => run('build'), test: () => run('test'), cancel };
}
module.exports = { createEvmProject };
