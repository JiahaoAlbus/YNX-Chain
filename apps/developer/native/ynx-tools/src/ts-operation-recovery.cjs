'use strict';
const { createTsOperationJournal } = require('./ts-operation-journal.cjs');
const { readOriginalCompilerLog } = require('./ts-operation-log.cjs');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// This command only reads the exact original record. It never retries,
// acknowledges, deletes an output or treats absence as evidence of no start.
function createTsOperationRecovery(api, env = process.env, options = {}) {
  const journalFactory = options.journalFactory || createTsOperationJournal;
  const platform = options.platform || process.platform;
  const readLog = options.readCompilerLog || readOriginalCompilerLog;
  const t = options.translate || ((text, ...args) => text.replace(/\{(\d+)\}/g, (match, index) => args[index] === undefined ? match : String(args[index])));
  let disposed = false, outputChannel, generation = 0; const inspections = new Set();
  async function inspect(request) {
    const currentGeneration = ++generation;
    const root = env.YNX_LOCAL_WORKSPACE, project = env.YNX_LOCAL_PROJECT_ID, profile = env.YNX_LOCAL_PROFILE, folder = api.workspace.workspaceFolders?.[0];
    let projectChanged = false, promptCancellation, signalProjectChange;
    const projectChange = new Promise(resolve => { signalProjectChange = resolve; });
    const invalidate = () => {
      projectChanged = true; try { promptCancellation?.cancel(); } catch {} signalProjectChange();
    };
    inspections.add(invalidate);
    const projectListener = api.workspace.onDidChangeWorkspaceFolders?.(invalidate);
    try {
      const current = () => {
        if (platform === 'win32') throw Error(t('TypeScript task recovery requires the Windows protected host and is not available yet.'));
        if (disposed || projectChanged || env.YNX_WORKSPACE_MODE !== 'local' || typeof root !== 'string' || typeof profile !== 'string' || !UUID.test(project || '') || env.YNX_LOCAL_WORKSPACE !== root || env.YNX_LOCAL_PROFILE !== profile || env.THEIA_CONFIG_DIR !== profile || env.YNX_LOCAL_PROJECT_ID !== project || env.YNX_CORE_WORKSPACE || env.YNX_CORE_SESSION_ID || !api.workspace.isTrusted || api.workspace.workspaceFolders?.length !== 1 || api.workspace.workspaceFolders[0] !== folder || folder?.uri?.scheme !== 'file' || folder.uri.fsPath !== root) throw Error(t('Open the original trusted local project to inspect its TypeScript task.'));
      };
      current();
      if (request === undefined) {
        let active;try { active = journalFactory(env).read(); }
        catch(error) { if (!['ENOENT','EACCES'].includes(error.code)) throw error; }
        const value = typeof active?.intent?.request === 'string' && UUID.test(active.intent.request) ? active.intent.request : undefined;
        current();
        if (typeof api.CancellationTokenSource === 'function') promptCancellation = new api.CancellationTokenSource();
        const prompt = api.window.showInputBox({ title: t('Inspect original TypeScript operation'), prompt: t('Enter the original operation ID.'), value }, promptCancellation?.token);
        request = await Promise.race([prompt, projectChange.then(() => { current(); })]);
        current();
      }
      if (request === undefined) return;
      current();
      if (typeof request !== 'string' || !UUID.test(request)) throw Error(t('Enter the original operation ID.'));
      const journal = journalFactory(env); let result;
      try { result = journal.readRequest(request); }
      catch(error) {
        if (!['ENOENT','EACCES'].includes(error.code) || typeof journal.inspectUnavailableRequest !== 'function') throw error;
        result = journal.inspectUnavailableRequest(request);
      }
      let liveWitness;
      if (result.state === 'no_record' && typeof api.commands?.executeCommand === 'function') {
        let timer;
        try {
          const query = Promise.resolve().then(() => api.commands.executeCommand('ynx.internal.tsTaskWitness', request)).catch(() => undefined);
          liveWitness = await Promise.race([query, new Promise(resolve => { timer = setTimeout(resolve, 2000); }), projectChange.then(() => { current(); })]);
        } finally { clearTimeout(timer); }
        current();
      }
      const output = result.outputState === 'unknown' && typeof result.outputError === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(result.outputError)
        ? `${result.outputState} (${result.outputError})` : result.outputState || 'unknown';
      let message;
      if (result.state === 'exited' && result.intent?.request === request) message = t('Original TypeScript process exited ({0}). Output identity: {1}. No output was removed.', result.end.signal || result.end.code, output);
      else if (result.state === 'unknown' && result.intent?.request === request) message = t('Original TypeScript operation is unresolved. Output identity: {0}. Existing data was retained.', output);
      else if (result.state === 'unknown') message = t('A retained TypeScript record cannot be attributed to this operation ID. The requested outcome remains unknown and existing data was retained.');
      else if (result.state === 'no_record') {
        if (liveWitness?.request === request && liveWitness.status === 'not-started' && liveWitness.reason === 'invalid-execution')
          message = t('The current backend refused this original task before dispatch; it was not started. This is not a durable recovery record. Existing output was retained.');
        else if (liveWitness?.request === request && liveWitness.status === 'running' && Number.isSafeInteger(liveWitness.taskId) && liveWitness.taskId >= 0)
          message = t('The current backend reports that this original task is running (task {0}). This is not a durable recovery record; its outcome remains unconfirmed.', liveWitness.taskId);
        else if (liveWitness?.request === request && liveWitness.status === 'ended' && Number.isSafeInteger(liveWitness.taskId) && liveWitness.taskId >= 0)
          message = t('The current backend reports that this original task ended (task {0}). This is not a durable recovery record; exit details and output remain unconfirmed.', liveWitness.taskId);
        else message = t('No matching durable record was found. This does not establish whether the original operation started.');
      }
      else throw Error(t('The original TypeScript recovery result is invalid. Existing data was retained.'));
      if (result.state === 'exited' && result.end?.liveOutputOmitted === true) message += t(' Some live compiler output was omitted because the client stopped reading.');
      const logStatus = result.state === 'exited' && result.intent?.request === request ? result.end?.log?.status : undefined;
      if (logStatus === 'complete' || logStatus === 'truncated') {
        let log = { status: 'unavailable' }, displayed = false;
        if (result.outputState === 'same' && typeof api.window.createOutputChannel === 'function') {
          const pending = Promise.resolve().then(() => readLog(result.intent, env, result.end.log)).catch(() => ({ status: 'unavailable' }));
          log = await Promise.race([pending, projectChange.then(() => { current(); })]); current();
          // A slower earlier inspection must not replace a newer operation's
          // already-visible output in the shared output channel.
          if (currentGeneration !== generation) return result;
          if (log?.status === 'available' && typeof log.text === 'string') {
            try {
              outputChannel ||= api.window.createOutputChannel(t('TypeScript task output'));
              outputChannel.clear(); outputChannel.append(t('Operation ID: {0}\n', request));
              if (logStatus === 'truncated') outputChannel.append(t('Compiler output was truncated.\n'));
              outputChannel.append(log.text); outputChannel.show(true); displayed = true;
            } catch {}
          }
        }
        if (!displayed) message += t(' Compiler output is unavailable; existing data was retained.');
        else if (logStatus === 'truncated') message += t(' Compiler output was truncated.');
      } else if (logStatus === 'unavailable') message += t(' Compiler output could not be confirmed.');
      if (currentGeneration !== generation) return result;
      try { Promise.resolve(api.window.showInformationMessage(t('Operation ID: {0}. {1}', request, message))).catch(() => {}); } catch {}
      return result;
    } finally { inspections.delete(invalidate); try { promptCancellation?.dispose(); } catch {} try { projectListener?.dispose(); } catch {} }
  }
  function dispose() { if (disposed) return; disposed = true; for (const invalidate of inspections) invalidate(); try { outputChannel?.dispose(); } catch {} }
  return { inspect, dispose };
}
module.exports = { createTsOperationRecovery };
