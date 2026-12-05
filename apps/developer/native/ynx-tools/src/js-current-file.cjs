'use strict';
const path = require('node:path');
const { realpath, lstat, stat } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { assertWorkspacePath } = require('./guards.cjs');
const { waitForSignal } = require('./capture-cancellation.cjs');
// Theia may recreate the API wrapper while keeping its debug event owner.
// Keep both event identities so unrelated hosts do not share an admission.
const hostLaunches = new WeakMap(), trackedHostLaunches = new WeakMap();
async function fileVersion(file) {
  try {
    const [link, target] = await Promise.all([lstat(file, { bigint: true }), stat(file, { bigint: true })]);
    if (!target.isFile()) throw Error('Not a regular file.');
    return [link, target].map(value => ['dev', 'ino', 'uid', 'mode', 'size', 'mtimeNs', 'ctimeNs'].map(key => String(value[key])).join(':')).join('|');
  } catch (cause) { throw Error('The JavaScript file changed or is unavailable. Save and run it again.', { cause }); }
}
// Discovery for the bundled official js-debug extension. Execution, DAP and
// process supervision remain owned by that extension and the local host.
function createJsCurrentFile(vscode, environment = process.env, context) {
  const startEvent = vscode.debug.onDidStartDebugSession, endEvent = vscode.debug.onDidTerminateDebugSession;
  const tracking = typeof startEvent === 'function' && typeof endEvent === 'function';
  let owners = hostLaunches, key = vscode.debug;
  if (tracking) { owners = trackedHostLaunches.get(startEvent); if (!owners) { owners = new WeakMap(); trackedHostLaunches.set(startEvent, owners); } key = endEvent; }
  let shared = owners.get(key);
  if (!shared) { shared = { starting: false, unresolved: undefined }; owners.set(key, shared); }
  let disposed = false, pending;
  const jobs = new Map(), listeners = [];
  function releaseListeners() {
    if (!disposed || jobs.size) return;
    for (const listener of listeners.splice(0)) listener.dispose();
  }
  function warn(job) {
    if (job.warned) return; job.warned = true;
    try { Promise.resolve(vscode.window.showWarningMessage?.('The original JavaScript debug session may still be running. Check it before starting another.')).catch(() => {}); } catch {}
  }
  if (tracking) {
    listeners.push(vscode.debug.onDidStartDebugSession(session => {
      const job = jobs.get(session?.configuration?.ynxJsRequest);
      if (!job) return;
      job.sessions.add(session); job.observed = true;
      if (disposed) warn(job);
    }), vscode.debug.onDidTerminateDebugSession(session => {
      const job = jobs.get(session?.configuration?.ynxJsRequest);
      if (!job || !job.sessions.delete(session)) return;
      if (job.settled && !job.sessions.size && shared.unresolved !== job) jobs.delete(job.token);
      releaseListeners();
    }));
  }
  context?.subscriptions.push({ dispose() {
    if (disposed) return; disposed = true;
    pending?.abort(Error('JavaScript run owner was retired.'));
    for (const job of jobs.values()) warn(job);
    releaseListeners();
  } });
  return async function start(noDebug = false) {
    if (shared.starting || disposed) return false;
    if (shared.unresolved) throw Error('The original JavaScript debug start is unresolved. Review its original session before starting another.', { cause: shared.unresolved.error });
    if (shared.activation) throw Error('The original JavaScript debugger activation is unconfirmed. Wait for it to finish before retrying.');
    shared.starting = true;
    const request = new AbortController(); pending = request;
    try {
      const document = vscode.window.activeTextEditor?.document;
      const folder = document && vscode.workspace.getWorkspaceFolder(document.uri);
      const originalFile = document?.uri?.fsPath, folderPath = folder?.uri?.fsPath;
      const workspacePath = environment.YNX_LOCAL_WORKSPACE, projectId = environment.YNX_LOCAL_PROJECT_ID;
      let savedVersion, saved = false;
      const validate = () => {
        if (disposed) throw Error('JavaScript run owner was retired.');
        request.signal.throwIfAborted();
        if (environment.YNX_LOCAL_WORKSPACE !== workspacePath || environment.YNX_LOCAL_PROJECT_ID !== projectId ||
            document?.uri?.fsPath !== originalFile || folder?.uri?.fsPath !== folderPath)
          throw Error('The active project or file changed. Run the intended JavaScript file again.');
        if (saved && (document.version !== savedVersion || document.isDirty)) throw Error('The file changed after saving. Save and run it again.');
        if (!vscode.workspace.isTrusted) throw Error('Trust this project before running JavaScript.');
        if (!document || document.isClosed || document.uri.scheme !== 'file' || document.languageId !== 'javascript' || !/\.(?:js|mjs|cjs)$/i.test(document.uri.fsPath)) throw Error('Open a saved JavaScript file (.js, .mjs or .cjs).');
        if (vscode.window.activeTextEditor?.document !== document) throw Error('The active file changed. Run the intended JavaScript file again.');
        if (environment.YNX_WORKSPACE_MODE !== 'local' || !folder || folder.uri.scheme !== 'file' ||
            vscode.workspace.getWorkspaceFolder(document.uri) !== folder ||
            !path.isAbsolute(environment.YNX_LOCAL_WORKSPACE || '')) throw Error('Open this file in its active local project before running it.');
      };
      validate();
      const admitted = await assertWorkspacePath(originalFile, folderPath);
      if (admitted.realWorkspace !== await realpath(workspacePath)) throw Error('This file belongs to another local project.');
      validate();
      // A symlink or hard link can name the same underlying file. Retain both
      // its canonical path and its observed device/inode while a save is
      // unresolved, including across project bindings in this debug host.
      let fileIdentity;
      try { fileIdentity = await stat(admitted.realFile, { bigint: true }); if (!fileIdentity.isFile()) throw Error('Not a regular file.'); }
      catch (cause) { throw Error('The JavaScript file changed or is unavailable. Save and run it again.', { cause }); }
      validate();
      const saveKeys = [JSON.stringify(['path', admitted.realFile]), JSON.stringify(['file', String(fileIdentity.dev), String(fileIdentity.ino)])];
      const priorSave = saveKeys.map(key => shared.unconfirmedSaves?.get(key)).find(Boolean);
      if (priorSave) throw Error('The original JavaScript save is unconfirmed. Review the file before running again.', { cause: priorSave.error });
      const originalSave = { dispatched: false, confirmed: false };
      const retainSave = error => {
        if (!originalSave.dispatched || originalSave.confirmed) return;
        originalSave.error = error;
        const saves = shared.unconfirmedSaves ||= new Map();
        for (const key of saveKeys) saves.set(key, originalSave);
      };
      let saveReceipt, saveTimer;
      try {
        saveReceipt = await waitForSignal(() => {
          validate(); originalSave.dispatched = true;
          saveTimer = setTimeout(() => request.abort(Error('The original JavaScript save is unconfirmed. Review the file before running again.')), 60000); saveTimer.unref?.();
          const receipt = Promise.resolve(document.save());
          // Observe a late original boolean receipt, but never reissue the
          // save or resume the retired run on its behalf.
          void receipt.then(value => {
            if (typeof value !== 'boolean') return;
            originalSave.confirmed = true;
            for (const key of saveKeys) if (shared.unconfirmedSaves?.get(key) === originalSave) shared.unconfirmedSaves.delete(key);
          }, () => {});
          return receipt;
        }, request.signal);
      } catch (error) { retainSave(error); throw error; }
      finally { clearTimeout(saveTimer); }
      if (saveReceipt === false) return false;
      if (saveReceipt !== true) {
        const failure = Error('The original JavaScript save is unconfirmed. Review the file before running again.');
        retainSave(failure);
        throw failure;
      }
      savedVersion = document.version; saved = true;
      validate();
      const location = await assertWorkspacePath(originalFile, folderPath);
      if (location.realWorkspace !== admitted.realWorkspace || location.realFile !== admitted.realFile || location.realWorkspace !== await realpath(workspacePath)) throw Error('This file belongs to another local project or changed while saving.');
      validate();
      const savedFileVersion = await fileVersion(originalFile);
      validate();
      const extension = vscode.extensions.getExtension('ms-vscode.js-debug');
      if (!extension) throw Error('Install and enable the JavaScript Debugger extension before running this file.');
      let activationTimer;
      try {
        await waitForSignal(() => {
          validate();
          const activation = Promise.resolve().then(() => extension.activate());
          shared.activation = activation;
          void activation.then(() => { if (shared.activation === activation) shared.activation = undefined; }, () => { if (shared.activation === activation) shared.activation = undefined; });
          activationTimer = setTimeout(() => request.abort(Error('JavaScript debugger activation is unconfirmed. Wait for it to finish before retrying.')), 60000); activationTimer.unref?.();
          return activation;
        }, request.signal);
      } finally { clearTimeout(activationTimer); }
      validate();
      const currentLocation = await assertWorkspacePath(originalFile, folderPath);
      if (currentLocation.realWorkspace !== location.realWorkspace || currentLocation.realFile !== location.realFile ||
          currentLocation.realWorkspace !== await realpath(workspacePath))
        throw Error('The active project or file changed. Run the intended JavaScript file again.');
      validate();
      if (await fileVersion(originalFile) !== savedFileVersion) throw Error('The JavaScript file changed after saving. Save and run it again.');
      validate();
      const job = tracking ? { token: randomUUID(), sessions: new Set(), settled: false, observed: false } : undefined;
      if (job) jobs.set(job.token, job);
      const launchState = job || {}; let started, dispatched = false, confirmed = false, launchTimer;
      const reconcileLateReceipt = () => {
        if (!request.signal.aborted || !confirmed || shared.unresolved !== launchState) return;
        shared.unresolved = undefined;
        if (job?.observed && !job.sessions.size) jobs.delete(job.token);
        releaseListeners();
      };
      try { started = await waitForSignal(() => { validate(); dispatched = true;
        launchTimer = setTimeout(() => request.abort(Error('JavaScript debug launch result is unconfirmed. Check the original session.')), 60000); launchTimer.unref?.();
        const original = vscode.debug.startDebugging(folder, {
        type: 'pwa-node', request: 'launch', name: noDebug ? 'Run JavaScript File' : 'Debug JavaScript File',
        program: originalFile, cwd: folderPath,
        console: 'integratedTerminal', autoAttachChildProcesses: false, noDebug, ...(job ? { ynxJsRequest: job.token } : {}),
      }, { noDebug });
        void Promise.resolve(original).then(value => { if (value === true) { confirmed = true; reconcileLateReceipt(); } }, () => {});
        return original;
      }, request.signal);
        // The debug API's receipt is boolean. A missing or malformed value is
        // not evidence that dispatch failed, nor proof that it succeeded.
        if (typeof started !== 'boolean') throw Error('JavaScript debug launch receipt is unconfirmed. Check the original session.');
      } catch (error) {
        // A rejected launch can have been dispatched even when this host does
        // not expose debug-session events. Lack of tracking is not evidence
        // that the original process did not start.
        if (dispatched) { shared.unresolved = launchState; shared.unresolved.error = error; warn(shared.unresolved); reconcileLateReceipt(); }
        else if (job) jobs.delete(job.token);
        throw error;
      } finally {
        clearTimeout(launchTimer);
        if (job) { job.settled = true; releaseListeners(); }
      }
      if (started && job?.observed && !job.sessions.size) { jobs.delete(job.token); releaseListeners(); }
      if (disposed) throw Error('JavaScript run owner was retired.');
      if (!started && job) {
        if (job.observed) { job.error = Error('JavaScript launch was cancelled or failed.'); shared.unresolved = job; warn(job); }
        else { jobs.delete(job.token); releaseListeners(); }
      }
      if (!started) throw Error('JavaScript launch was cancelled or failed. Check the debug output and retry.');
      return true;
    } finally { if (pending === request) pending = undefined; shared.starting = false; }
  };
}
module.exports = { createJsCurrentFile };
