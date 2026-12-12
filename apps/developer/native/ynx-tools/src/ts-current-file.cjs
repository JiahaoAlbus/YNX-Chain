'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const timers = require('node:timers');
const { randomUUID } = require('node:crypto');
const { assertWorkspacePath } = require('./guards.cjs');
const { verifySavedEditorContent } = require('./js-current-file.cjs');
const unconfirmedSaves = new WeakMap();
const hostSaveOwners = new WeakMap();
const hostActivations = new WeakMap();
function createTsCurrentFile(api, context, environment = process.env) {
  const startEvent = api.debug?.onDidStartDebugSession, endEvent = api.debug?.onDidTerminateDebugSession;
  let saveOwner = api.workspace;
  if (typeof startEvent === 'function' && typeof endEvent === 'function') {
    let owners = hostSaveOwners.get(startEvent);
    if (!owners) { owners = new WeakMap(); hostSaveOwners.set(startEvent, owners); }
    saveOwner = owners.get(endEvent);
    if (!saveOwner) { saveOwner = {}; owners.set(endEvent, saveOwner); }
  }
  let pending, unresolved, generation = 0, disposed = false;
  const sessions = new Map(), failedCleanup = new Map();
  let activeRuns = 0, listenersReleased = false;
  const listeners = [];
  function releaseListeners() {
    if (!disposed || activeRuns || pending || unresolved || sessions.size || listenersReleased) return;
    listenersReleased = true;
    for (const listener of listeners) listener.dispose();
  }
  function remove(job) {
    if (!job.cleanup) {
      job.cleanup = (async () => {
        let stat, resolved;
        try { stat = await fs.lstat(job.output, { bigint: true }); resolved = await fs.realpath(job.output); }
        catch (error) { throw Error('Original TypeScript output changed or is unavailable. Existing data was retained.', { cause: error }); }
        if (!stat.isDirectory() || stat.isSymbolicLink() || resolved !== job.output || stat.dev !== job.outputIdentity.dev || stat.ino !== job.outputIdentity.ino) throw Error('Original TypeScript output changed. Existing data was retained.');
        // A successful launch does not bind this pathname to the checked
        // directory either. Retain it until an identity-bound owner exists.
        if (job.confirmedSuccessfulLaunch) {
          try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript output was retained for review: ${job.output}`)).catch(() => {}); } catch {}
          return;
        }
        // A failed or uncertain launch has no safe pathname-based cleanup:
        // another process can replace the directory after this check. Keep the
        // original evidence until an identity-bound cleanup owner is available.
        if (!job.confirmedSuccessfulLaunch) {
          try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript output was retained for review: ${job.output}`)).catch(() => {}); } catch {}
          return;
        }
        await fs.rm(job.output, { recursive: true, force: true });
      })();
      job.cleanup.catch(error => { job.cleanupError = error; failedCleanup.set(job.token, job); });
    }
    return job.cleanup;
  }
  function stop(job) {
    if (job.ended) return Promise.resolve();
    job.stopRequested = true; job.stops ||= new Map();
    const live = [...(job.liveSessions || [])];
    const stopped = Promise.all(live.map(session => {
      if (!job.stops.has(session)) {
        let operation;
        try { operation = Promise.resolve(api.debug.stopDebugging(session)); }
        catch (error) { operation = Promise.reject(error); }
        operation.catch(error => { job.stopError = error; });
        job.stops.set(session, operation);
      }
      return job.stops.get(session);
    })).then(() => undefined);
    stopped.catch(() => {}); return stopped;
  }
  function terminate(job) {
    if (!job?.execution || job.terminationRequested || job.processExited) return;
    job.terminationRequested = true;
    const failed = error => {
      job.terminationError = error;
      try { Promise.resolve(api.window.showWarningMessage?.('TypeScript task termination was not confirmed. Wait for the original task to end.')).catch(() => {}); } catch {}
    };
    try { Promise.resolve(job.execution.terminate()).catch(failed); } catch (error) { failed(error); }
  }
  function cancel() {
    generation++;
    pending?.cancelSave?.();
    pending?.cancelActivation?.();
    pending?.cancelReceipt?.();
    terminate(pending);
    if (unresolved?.unresolvedPhase === 'compile') { unresolved.cancelRequested = true; terminate(unresolved); }
    if (pending?.session) void stop(pending);
    if (unresolved?.unresolvedPhase === 'debug' && unresolved.session) void stop(unresolved);
  }
  function saveDocument(document, request, validate, admitted) {
    return new Promise((resolve, reject) => {
      let settled = false, saveTimer;
      const finish = (failed, value) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(saveTimer);
        if (request.cancelSave === cancelled) request.cancelSave = undefined;
        failed ? reject(value) : resolve(value);
      };
      const cancelled = () => finish(true, Error('TypeScript run was cancelled.'));
      request.cancelSave = cancelled;
      Promise.resolve().then(async () => {
        validate(); // A queued RPC must still belong to this original request.
        const file=document.uri.fsPath,canonical=await fs.realpath(file),stat=await fs.stat(canonical,{bigint:true});
        validate();if(settled)return;
        if(canonical !== admitted.realFile || !stat.isFile()) throw Error('The TypeScript source changed or is not a regular file. Review it before saving.');
        const keys=[JSON.stringify(['path',path.resolve(file)]),JSON.stringify(['path',canonical]),JSON.stringify(['inode',String(stat.dev),String(stat.ino)])];
        let saves=unconfirmedSaves.get(saveOwner);if(!saves){saves=new Map();unconfirmedSaves.set(saveOwner,saves);}
        const previous=keys.map(key=>saves.get(key)).find(Boolean);
        if(previous)throw Error('The original TypeScript save is unconfirmed. Review the file before running again.',{cause:previous.error});
        const record={};for(const key of keys)saves.set(key,record);
        saveTimer = timers.setTimeout(() => finish(true, Error('The original TypeScript save is unconfirmed. Review the file before running again.')), 60000);
        saveTimer.unref?.();
        let receipt;try{receipt=Promise.resolve(document.save());}catch(error){record.error=error;throw error;}
        void receipt.then(value=>{if(typeof value==='boolean')for(const key of keys)if(saves.get(key)===record)saves.delete(key);},error=>{record.error=error;});
        return receipt;
      }).then(value => finish(false, value), error => finish(true, error));
    });
  }
  function activateDebugger(extension, request, validate) {
    return new Promise((resolve, reject) => {
      let settled = false, timer; const changeListeners = [];
      const finish = (failed, value) => {
        if (settled) return;
        settled = true; timers.clearTimeout(timer);
        for (const listener of changeListeners.splice(0)) try { listener?.dispose(); } catch {}
        if (request.cancelActivation === cancelled) request.cancelActivation = undefined;
        failed ? reject(value) : resolve(value);
      };
      const cancelled = () => finish(true, Error('TypeScript run was cancelled.'));
      request.cancelActivation = cancelled;
      try {
        for (const [owner, name] of [[api.workspace, 'onDidChangeWorkspaceFolders'], [api.window, 'onDidChangeActiveTextEditor'], [api.workspace, 'onDidCloseTextDocument']]) {
          if (typeof owner?.[name] !== 'function') continue;
          const subscription = owner[name](() => { try { validate(); } catch (error) { finish(true, error); } });
          if (settled) subscription?.dispose(); else changeListeners.push(subscription);
        }
      } catch (error) { finish(true, error); return; }
      Promise.resolve().then(() => {
        validate(); if (settled) return;
        if (hostActivations.has(saveOwner)) throw Error('The original TypeScript debugger activation is unconfirmed. Wait for it before retrying.');
        const activation = Promise.resolve().then(() => { validate(); return extension.activate(); });
        hostActivations.set(saveOwner, activation);
        void activation.then(() => { if (hostActivations.get(saveOwner) === activation) hostActivations.delete(saveOwner); }, () => { if (hostActivations.get(saveOwner) === activation) hostActivations.delete(saveOwner); });
        timer = timers.setTimeout(() => finish(true, Error('The original TypeScript debugger activation is unconfirmed. Wait for it before retrying.')), 60000); timer.unref?.();
        return activation;
      }).then(value => finish(false, value), error => finish(true, error));
    });
  }
  function reconcileOriginal(job) {
    if(job!==unresolved || job.unresolvedPhase!=='compile' || typeof api.commands?.executeCommand!=='function') return;
    if(job.proofPending){job.proofDirty=true;return;}
    job.proofPending=true;
    void (async()=>{
      do {
        job.proofDirty=false;
        let proof;try { proof=await api.commands.executeCommand('ynx.internal.tsTaskWitness',job.token); }
        catch(error) { if(!Object.hasOwn(job,'proofError'))job.proofError=error;continue; }
        if(job!==unresolved || job.unresolvedPhase!=='compile') return;
        if(proof?.request===job.token && proof.status==='not-started' && proof.reason==='invalid-execution') {
          // Only the original server's explicit pre-dispatch refusal proves
          // this operation did not start. Its output is still retained.
          job.provenNotStarted=true;unresolved=undefined;
          try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript task was not started. Output was retained for review: ${job.output}`)).catch(()=>{}); } catch {}
          releaseListeners();return;
        }
        if(proof?.request===job.token && proof.status==='ended' && Number.isSafeInteger(proof.taskId) && proof.taskId>=0) {
          // The original backend proved termination, but its output directory
          // still has no identity-bound retirement operation. Retain it.
          job.taskEnded=true;unresolved=undefined;
          try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript output was retained for review: ${job.output}`)).catch(()=>{}); } catch {}
          releaseListeners();return;
        }
      } while(job.proofDirty && job===unresolved);
    })().catch(error=>{if(!Object.hasOwn(job,'proofError'))job.proofError=error;}).finally(()=>{job.proofPending=false;if(job.proofDirty && job===unresolved)reconcileOriginal(job);});
  }
  function taskEvent(job, event, kind) {
    const execution=event?.execution;
    if(typeof job?.token !== 'string' || execution?.task?.definition?.ynxTsRequest !== job.token) return;
    if(!job.ownedExecution) {
      if(job.awaitingExecution) {
        if(job.earlyEvents.length<64) job.earlyEvents.push({event,kind}); else job.eventOverflow=true;
      }
      else if(kind==='end' || kind==='process') reconcileOriginal(job);
      return;
    }
    if(job.ownedExecution!==execution) return;
    if(kind==='process') { job.processExited=true; job.finish(event.exitCode); return; }
    job.taskEnded = true; job.finish(undefined);
    if (job === unresolved && job.unresolvedPhase === 'compile') {
      unresolved = undefined;
      try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript output was retained for review: ${job.output}`)).catch(() => {}); } catch {}
      releaseListeners();
    }
  }
  const ended = api.tasks.onDidEndTaskProcess(event => {
    const job = [pending, unresolved].find(value => typeof value?.token === 'string' && event?.execution?.task?.definition?.ynxTsRequest === value.token);
    if(job) taskEvent(job,event,'process');
  });
  const taskEnded = api.tasks.onDidEndTask(event => {
    const job = [pending, unresolved].find(value => typeof value?.token === 'string' && event?.execution?.task?.definition?.ynxTsRequest === value.token);
    if(job) taskEvent(job,event,'end');
  });
  const debugEnded = api.debug.onDidTerminateDebugSession(session => {
    const token = session.configuration.ynxTsRequest, job = sessions.get(token);
    if (job && !job.ended && job.liveSessions?.has(session)) {
      job.liveSessions.delete(session);
      if (job.liveSessions.size) { job.session = job.liveSessions.values().next().value; return; }
      job.ended = true;
      if (job.identityUnconfirmed && unresolved === job) return;
      remove(job).then(() => { sessions.delete(token); if (unresolved === job) unresolved = undefined; releaseListeners(); }, error => { job.cleanupError = error; });
    }
  });
  const debugStarted = api.debug.onDidStartDebugSession(session => {
    const job = sessions.get(session.configuration.ynxTsRequest);
    if (job) {
      job.liveSessions ||= new Set(); job.liveSessions.add(session); job.session ||= session;
      if (disposed || generation !== job.epoch || job.stopRequested) void stop(job);
    }
  });
  listeners.push(ended, taskEnded, debugEnded, debugStarted);
  // Theia disposes context subscriptions FIFO without awaiting them. This
  // composite owns its listeners until real compile/session termination drains.
  context.subscriptions.push({ dispose() {
    if (disposed) return;
    disposed = true; cancel();
    for (const job of sessions.values()) void stop(job);
    releaseListeners();
  } });
  function start(noDebug = false) {
    if (unresolved) { const original=unresolved; reconcileOriginal(original); return Promise.reject(Error(`The original TypeScript ${original.unresolvedPhase} start is unresolved. Wait for its original task or session to end.`, { cause: original.startError })); }
    if (pending) return Promise.resolve(false);
    if (hostActivations.has(saveOwner)) return Promise.reject(Error('The original TypeScript debugger activation is unconfirmed. Wait for it before retrying.'));
    activeRuns++;
    const running = run(noDebug);
    const drained = () => { activeRuns--; releaseListeners(); };
    running.then(drained, drained);
    return running;
  }
  async function run(noDebug = false) {
    if (pending) return false;
    const epoch = ++generation;
    const document = api.window.activeTextEditor?.document;
    const folder = document && api.workspace.getWorkspaceFolder(document.uri);
    let version, job, failure, openedListener, verifiedSource, savedInputsReady = false, trackingOpens = false, verifiedInputsReady = false;
    const request = { epoch }, savedDocuments = [], verifiedInputs = [];
    const originalFile = document?.uri?.fsPath, folderPath = folder?.uri?.fsPath, workspacePath = environment.YNX_LOCAL_WORKSPACE;
    const projectId = environment.YNX_LOCAL_PROJECT_ID, profile = environment.YNX_LOCAL_PROFILE, configDir = environment.THEIA_CONFIG_DIR;
    const within = (file, root) => {
      if (typeof file !== 'string' || typeof root !== 'string') return false;
      const relative = path.relative(root, file);
      return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    };
    const isInput = file => typeof file === 'string' && /\.(?:[cm]?[jt]sx?|jsonc?)$/i.test(file);
    const validate = () => {
      if (disposed || generation !== epoch) throw Error('TypeScript run was cancelled.');
      if (environment.YNX_LOCAL_WORKSPACE !== workspacePath || folder?.uri?.fsPath !== folderPath || document?.uri?.fsPath !== originalFile) throw Error('The active project or file changed. Run the intended TypeScript file again.');
      for (const saved of savedDocuments) if (saved.dirtyAtOpen || saved.document.isClosed || saved.document.isDirty || saved.document.version !== saved.version || saved.document.uri.scheme !== 'file' || saved.document.uri.fsPath !== saved.path) throw Error('The TypeScript file changed after saving. Run it again.');
      if (verifiedInputsReady && savedDocuments.some(saved => !saved.verified)) throw Error('A TypeScript project input opened after verification. Run it again.');
      if (savedInputsReady) for (const candidate of api.workspace.textDocuments || []) {
        const file = candidate?.uri?.fsPath;
        if (candidate?.uri?.scheme === 'file' && candidate.isDirty && isInput(file) && (within(file, folderPath) || within(file, workspacePath)))
          throw Error('The TypeScript file changed after saving. Run it again.');
      }
      if (!api.workspace.isTrusted || !path.isAbsolute(workspacePath || '') || environment.YNX_WORKSPACE_MODE !== 'local' || !folder || folder.uri.scheme !== 'file'
        || !document || document.isClosed || document.uri.scheme !== 'file'
        || !['typescript', 'typescriptreact'].includes(document.languageId) || !/\.(?:tsx?|mts|cts)$/i.test(document.uri.fsPath)) throw Error('Open a trusted local TypeScript file.');
      if (api.window.activeTextEditor?.document !== document || api.workspace.getWorkspaceFolder(document.uri) !== folder)
        throw Error('The active project or file changed. Run the intended TypeScript file again.');
      if (version !== undefined && (document.version !== version || document.isDirty)) throw Error('The TypeScript file changed after saving. Run it again.');
    };
    const verifyProjectInputs = async (phase, includeActive) => {
      for (const input of verifiedInputs) {
        if (!includeActive && input.path === originalFile) continue;
        let current, resolved;
        try { resolved = await fs.realpath(input.path); current = await fs.lstat(input.realFile, { bigint: true }); }
        catch (cause) { throw Error(`A TypeScript project input changed ${phase}.`, { cause }); }
        if (resolved !== input.realFile || !current.isFile() || current.isSymbolicLink() || ['dev','ino','mode','size','mtimeNs','ctimeNs'].some(key => current[key] !== input.identity[key])) throw Error(`A TypeScript project input changed ${phase}.`);
        validate();
      }
    };
    pending = request;
    try {
      validate();
      const location = await assertWorkspacePath(document.uri.fsPath, folderPath);
      if (location.realWorkspace !== await fs.realpath(workspacePath)) throw Error('TypeScript file belongs to a different project.');
      validate();
      // Save only admitted project files, including imported sources and config.
      // The global saveAll API also touches models from unrelated projects.
      const documents = new Set([document, ...(api.workspace.textDocuments || [])]);
      for (const candidate of documents) {
        if (candidate?.uri?.scheme !== 'file' || !within(candidate.uri.fsPath, folderPath) && !within(candidate.uri.fsPath, location.realWorkspace)) continue;
        validate();
        if (candidate.isClosed) throw Error('The TypeScript file changed after saving. Run it again.');
        const candidatePath = candidate.uri.fsPath;
        const validateCandidate = () => {
          validate();
          if (candidate.isClosed || candidate.uri.scheme !== 'file' || candidate.uri.fsPath !== candidatePath)
            throw Error('The TypeScript file changed after saving. Run it again.');
        };
        const admittedCandidate = await assertWorkspacePath(candidatePath, folderPath);
        validateCandidate();
        const saved = await saveDocument(candidate, request, validateCandidate, admittedCandidate);
        if (candidate.isClosed) throw Error('The TypeScript file changed after saving. Run it again.');
        validate();
        if (saved === false) return false;
        if (saved !== true) throw Error('The original TypeScript save is unconfirmed. Review the file before running again.');
        if (candidate.isClosed || candidate.isDirty || candidate.uri.fsPath !== candidatePath) throw Error('The TypeScript file changed after saving. Run it again.');
        // Fence compilation inputs; unrelated project notes may still be edited.
        if (candidate === document || isInput(candidatePath)) {
          const saved = { document: candidate, path: candidatePath, version: candidate.version };savedDocuments.push(saved);
          const verified = await verifySavedEditorContent(admittedCandidate.realFile, candidate, validateCandidate, { allowUtf16: true });
          saved.verified = true;
          verifiedInputs.push({ path: candidatePath, realFile: admittedCandidate.realFile, identity: verified });
          if (candidate === document) verifiedSource = verified;
        }
      }
      savedInputsReady = true;
      trackingOpens = true;
      const trackInput = candidate => {
        if (!trackingOpens) return;
        const file = candidate?.uri?.fsPath;
        if (candidate?.uri?.scheme === 'file' && isInput(file) && (within(file, folderPath) || within(file, workspacePath)) && !savedDocuments.some(saved => saved.document === candidate))
          savedDocuments.push({ document: candidate, path: file, version: candidate.version, dirtyAtOpen: candidate.isDirty });
      };
      openedListener = api.workspace.onDidOpenTextDocument?.(trackInput);
      // A document can open while an earlier document's save is pending,
      // after the original save list was captured but before this listener.
      for (const candidate of api.workspace.textDocuments || []) trackInput(candidate);
      version = document.version; validate();
      const compiler = path.resolve(__dirname, '../runtime/typescript/lib/typescript.js');
      await fs.access(compiler);
      const extension = api.extensions.getExtension('ms-vscode.js-debug');
      if (!extension) throw Error('Enable the JavaScript Debugger to run TypeScript.');
      await activateDebugger(extension, request, validate); validate();
      for (const input of savedDocuments) {
        if (input.verified) continue;
        const admitted = await assertWorkspacePath(input.path, folderPath); validate();
        const identity = await verifySavedEditorContent(admitted.realFile, input.document, validate, { allowUtf16: true });
        input.verified = true; verifiedInputs.push({ path: input.path, realFile: admitted.realFile, identity });
      }
      verifiedInputsReady = true; validate();
      await verifyProjectInputs('before compilation', false);
      const sourceIdentity = await fs.lstat(location.realFile, { bigint: true });
      if (!sourceIdentity.isFile() || sourceIdentity.isSymbolicLink() || !verifiedSource || ['dev','ino','mode','size','mtimeNs','ctimeNs'].some(key => sourceIdentity[key] !== verifiedSource[key])) throw Error('Original TypeScript source changed before compilation.');
      const inputManifest = JSON.stringify(verifiedInputs.filter(input => input.path !== originalFile).map(input => [input.path,input.realFile,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key => String(input.identity[key]))]));
      if (require('node:buffer').Buffer.byteLength(inputManifest) > 32768 || verifiedInputs.length > 257) throw Error('Too many open TypeScript project inputs to safely start compilation. Close unused editors and retry.');
      validate();
      const output = await fs.mkdtemp(path.join(location.realWorkspace, '.ynx-ts-run-'));
      const outputIdentity = await fs.lstat(output, { bigint: true });
      if (!outputIdentity.isDirectory() || outputIdentity.isSymbolicLink()) throw Error('Original TypeScript output changed. Existing data was retained.');
      let resolve; const completion = new Promise(done => { resolve = done; }); let settled = false;
      job = { output, outputIdentity, epoch, token: randomUUID(), awaitingExecution: true, earlyEvents: [], finish(code) { if (!settled) { settled = true; resolve(code); } } };
      pending = job;
      validate();
      const task = new api.Task({ type: 'ynx-typescript', ynxTsRequest: job.token }, folder, 'Compile TypeScript File', 'YNX',
        new api.ProcessExecution(process.execPath, [path.join(__dirname, 'ts-compile.cjs'), location.realWorkspace, location.realFile, output, outputIdentity.dev.toString(), outputIdentity.ino.toString(), sourceIdentity.dev.toString(), sourceIdentity.ino.toString(), sourceIdentity.size.toString(), sourceIdentity.mtimeNs.toString(), sourceIdentity.ctimeNs.toString(), inputManifest], { cwd: location.realWorkspace }), ['$tsc']);
      const expectedType=task.definition.type,expectedSource=task.source,expectedScheme=folder.uri.scheme,expectedFolder=folder.uri.fsPath,expectedProcess=task.execution?.process ?? task.execution?.command,expectedArgs=[...task.execution.args],expectedCwd=task.execution.options?.cwd;
      const environmentFingerprint = value => {
        if (value === undefined) return '[]';
        if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
        const entries=[];for (const key in value) { if (typeof value[key] !== 'string') return undefined; entries.push([key,value[key]]); }
        entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);return JSON.stringify(entries);
      };
      const expectedEnvironment=environmentFingerprint(task.execution.options?.env);
      task.presentationOptions = { reveal: api.TaskRevealKind.Always, panel: api.TaskPanelKind.Shared, clear: true, showReuseMessage: false };
      const acceptReceipt = execution => {
        if(!execution || typeof execution !== 'object' || typeof execution.terminate !== 'function') throw Error('Original TypeScript task receipt is unavailable.');
        const returned=execution.task,actual=returned?.execution;
        if(returned?.definition?.type!==expectedType || returned.definition.ynxTsRequest!==job.token || returned.source!==expectedSource || returned.scope?.uri?.scheme!==expectedScheme || returned.scope?.uri?.fsPath!==expectedFolder || !actual || (actual.process ?? actual.command)!==expectedProcess || !Array.isArray(actual.args) || actual.args.length!==expectedArgs.length || actual.args.some((value,index)=>value!==expectedArgs[index]) || actual.options?.cwd!==expectedCwd || expectedEnvironment===undefined || environmentFingerprint(actual.options?.env)!==expectedEnvironment)
          throw Error('Original TypeScript task receipt does not match the requested task.');
        job.execution = execution; job.ownedExecution = execution; job.awaitingExecution = false;
        if(job.eventOverflow) throw Error('Original TypeScript task events exceeded their safe limit.');
        for(const item of job.earlyEvents) taskEvent(job,item.event,item.kind);
        job.earlyEvents = [];
      };
      let dispatched = false, interrupted = false, receiptTimer, interrupt; const receiptListeners = [];
      const interruptedReceipt = new Promise((_, reject) => { interrupt = reason => { if (!interrupted) { interrupted = true; reject(reason instanceof Error ? reason : Error(reason)); } }; });
      job.cancelReceipt = () => { job.cancelRequested = true; interrupt('TypeScript run was cancelled.'); };
      try {
        for (const [owner,name] of [[api.workspace,'onDidChangeWorkspaceFolders'],[api.window,'onDidChangeActiveTextEditor'],[api.workspace,'onDidCloseTextDocument']]) {
          if (typeof owner?.[name] !== 'function') continue;
          receiptListeners.push(owner[name](() => { try { validate(); } catch (error) { interrupt(error); } }));
        }
      } catch (error) { interrupt(error); }
      const receipt = Promise.resolve().then(() => {
        if (interrupted || generation !== epoch || disposed) throw Error('TypeScript run was cancelled.');
        dispatched = true; return api.tasks.executeTask(task);
      });
      receiptTimer = timers.setTimeout(() => interrupt('The original TypeScript task receipt is unconfirmed. Inspect the original task before retrying.'), 60000); receiptTimer.unref?.();
      try {
        verifiedInputsReady = false; // Later editor opens remain tracked by version, not added to this dispatched task.
        acceptReceipt(await Promise.race([receipt, interruptedReceipt]));
      }
      catch (error) {
        // An RPC rejection does not establish that the original task did not
        // start. Keep its output and token until that exact task ends.
        if (!interrupted || !dispatched) { job.awaitingExecution = false; job.earlyEvents = []; }
        if (!job.taskEnded && dispatched) {
          job.startError = error; job.unresolvedPhase = 'compile'; unresolved = job; reconcileOriginal(job);
          if (interrupted) void receipt.then(execution => {
            if (unresolved !== job) return;
            try { acceptReceipt(execution); if (job.cancelRequested && unresolved === job && !job.taskEnded) terminate(job); }
            catch (lateError) { job.lateReceiptError = lateError; reconcileOriginal(job); }
          }, lateError => { job.lateReceiptError = lateError; reconcileOriginal(job); });
          try {
            const action = 'Inspect original task';
            Promise.resolve(api.window.showWarningMessage?.(`The original TypeScript task is unconfirmed. Operation ID: ${job.token}. Use Inspect Original TypeScript Operation to check it before retrying.`, action)).then(selection => {
              if (selection !== action) return;
              if (disposed || environment.YNX_WORKSPACE_MODE !== 'local' || environment.YNX_LOCAL_WORKSPACE !== workspacePath || environment.YNX_LOCAL_PROJECT_ID !== projectId || environment.YNX_LOCAL_PROFILE !== profile || environment.THEIA_CONFIG_DIR !== configDir || !api.workspace.isTrusted || folder?.uri?.fsPath !== folderPath || api.workspace.getWorkspaceFolder(document.uri) !== folder) {
                try { Promise.resolve(api.window.showWarningMessage?.('Open the original trusted project to inspect this TypeScript task.')).catch(() => {}); } catch {}
                return;
              }
              const unavailable = () => { try { Promise.resolve(api.window.showWarningMessage?.(`TypeScript task inspection is unavailable. Keep operation ID ${job.token} for later review.`)).catch(() => {}); } catch {} };
              if (typeof api.commands?.executeCommand !== 'function') { unavailable(); return; }
              try { return Promise.resolve(api.commands.executeCommand('ynx.ts.inspectOriginal', job.token)).catch(unavailable); }
              catch { unavailable(); }
            }).catch(() => {});
          } catch {}
        }
        throw error;
      } finally { timers.clearTimeout(receiptTimer); for (const listener of receiptListeners) try { listener?.dispose(); } catch {} if (job.cancelReceipt) job.cancelReceipt = undefined; }
      if (generation !== epoch || disposed) terminate(job);
      const exit = await completion; job.execution = undefined; validate();
      if (exit !== 0) throw Error('TypeScript compilation failed or was cancelled. Check the terminal and Problems, then retry.');
      const suffix = /\.mts$/i.test(document.uri.fsPath) ? '.mjs' : /\.cts$/i.test(document.uri.fsPath) ? '.cjs' : '.js';
      const program = path.join(output, path.relative(location.realWorkspace, location.realFile).replace(/\.(?:tsx?|mts|cts)$/i, suffix));
      await fs.access(program);
      // Detect a replacement observed after compilation. The debugger still
      // launches by path, so this does not close the subsequent rename race.
      const currentOutput = await fs.lstat(output, { bigint: true }), resolvedOutput = await fs.realpath(output);
      if (!currentOutput.isDirectory() || currentOutput.isSymbolicLink() || resolvedOutput !== output || currentOutput.dev !== outputIdentity.dev || currentOutput.ino !== outputIdentity.ino) throw Error('Original TypeScript output changed before debugging. Existing data was retained.');
      const currentProgram = await fs.lstat(program, { bigint: true }), resolvedProgram = await fs.realpath(program);
      if (!currentProgram.isFile() || currentProgram.isSymbolicLink() || resolvedProgram !== program) throw Error('Original TypeScript output changed before debugging. Existing data was retained.');
      await verifyProjectInputs('after compilation', true);
      validate();
      sessions.set(job.token, job);
      let started;
      try { started = await api.debug.startDebugging(folder, {
        type: 'pwa-node', request: 'launch', name: noDebug ? 'Run TypeScript File' : 'Debug TypeScript File',
        program, cwd: location.realWorkspace, console: 'integratedTerminal', sourceMaps: true,
        outFiles: [path.join(output, '**/*.js'), path.join(output, '**/*.mjs'), path.join(output, '**/*.cjs')],
        autoAttachChildProcesses: false, noDebug, ynxTsRequest: job.token,
      }, { noDebug }); } catch (error) {
        if (!job.ended) { job.startError = error; job.unresolvedPhase = 'debug'; unresolved = job; }
        if (job.session && !job.ended) {
          try { await stop(job); } catch (cleanup) { throw new AggregateError([error, cleanup], 'TypeScript debug start and original session stop failed.', { cause: error }); }
        }
        throw error;
      }
      if (!started) {
        const error = Error('TypeScript launch failed or was cancelled. Retry from the source file.');
        // A refusal cannot retire a session already observed from this launch.
        // Keep its original listener and output until that exact session ends.
        if (job.session && !job.ended) {
          job.startError = error; job.unresolvedPhase = 'debug'; job.identityUnconfirmed = true; unresolved = job;
          // A matching configuration token is not proof that a session is the
          // original one. Preserve it without dispatching a stop request.
          try { Promise.resolve(api.window.showWarningMessage?.('The original TypeScript debug session may still be running. Check it before starting another.')).catch(() => {}); } catch {}
        } else sessions.delete(job.token);
        throw error;
      }
      if (disposed || generation !== epoch) {
        if (job.session) await stop(job);
        throw Error('TypeScript run was cancelled.');
      }
      job.confirmedSuccessfulLaunch = true;
      return true;
    } catch (error) {
      failure = error?.code === 'ENOENT'
        ? Error('The packaged TypeScript compiler or selected source is unavailable. Repair the IDE installation and retry.') : error;
      throw failure;
    } finally {
      trackingOpens = false;
      try { openedListener?.dispose(); } catch (_) {}
      try {
        if (job && !job.provenNotStarted && job !== unresolved && (!sessions.has(job.token) || job.ended) && !job.execution) await remove(job);
      } catch (cleanupError) {
        if (failure) failure.cleanupError = cleanupError;
        else throw cleanupError;
      } finally { if (pending === request || pending === job) pending = undefined; }
    }
  }
  return { start, cancel };
}
module.exports = { createTsCurrentFile };
