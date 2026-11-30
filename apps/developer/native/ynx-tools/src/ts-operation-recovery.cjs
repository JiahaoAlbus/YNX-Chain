'use strict';
const { createTsOperationJournal } = require('./ts-operation-journal.cjs');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// This command only reads the exact original record. It never retries,
// acknowledges, deletes an output or treats absence as evidence of no start.
function createTsOperationRecovery(api, env = process.env, options = {}) {
  const journalFactory = options.journalFactory || createTsOperationJournal;
  const platform = options.platform || process.platform;
  const t = options.translate || ((text, ...args) => text.replace(/\{(\d+)\}/g, (match, index) => args[index] === undefined ? match : String(args[index])));
  async function inspect(request) {
    const root = env.YNX_LOCAL_WORKSPACE, project = env.YNX_LOCAL_PROJECT_ID, profile = env.YNX_LOCAL_PROFILE, folder = api.workspace.workspaceFolders?.[0];
    let projectChanged = false, promptCancellation, signalProjectChange;
    const projectChange = new Promise(resolve => { signalProjectChange = resolve; });
    const projectListener = api.workspace.onDidChangeWorkspaceFolders?.(() => {
      projectChanged = true; try { promptCancellation?.cancel(); } catch {} signalProjectChange();
    });
    try {
      const current = () => {
        if (platform === 'win32') throw Error(t('TypeScript task recovery requires the Windows protected host and is not available yet.'));
        if (projectChanged || env.YNX_WORKSPACE_MODE !== 'local' || typeof root !== 'string' || typeof profile !== 'string' || !UUID.test(project || '') || env.YNX_LOCAL_WORKSPACE !== root || env.YNX_LOCAL_PROFILE !== profile || env.THEIA_CONFIG_DIR !== profile || env.YNX_LOCAL_PROJECT_ID !== project || env.YNX_CORE_WORKSPACE || env.YNX_CORE_SESSION_ID || !api.workspace.isTrusted || api.workspace.workspaceFolders?.length !== 1 || api.workspace.workspaceFolders[0] !== folder || folder?.uri?.scheme !== 'file' || folder.uri.fsPath !== root) throw Error(t('Open the original trusted local project to inspect its TypeScript task.'));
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
      const output = result.outputState === 'unknown' && typeof result.outputError === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(result.outputError)
        ? `${result.outputState} (${result.outputError})` : result.outputState || 'unknown';
      let message;
      if (result.state === 'exited' && result.intent?.request === request) message = t('Original TypeScript process exited ({0}). Output identity: {1}. No output was removed.', result.end.signal || result.end.code, output);
      else if (result.state === 'unknown' && result.intent?.request === request) message = t('Original TypeScript operation is unresolved. Output identity: {0}. Existing data was retained.', output);
      else if (result.state === 'unknown') message = t('A retained TypeScript record cannot be attributed to this operation ID. The requested outcome remains unknown and existing data was retained.');
      else if (result.state === 'no_record') message = t('No matching durable record was found. This does not establish whether the original operation started.');
      else throw Error(t('The original TypeScript recovery result is invalid. Existing data was retained.'));
      try { Promise.resolve(api.window.showInformationMessage(t('Operation ID: {0}. {1}', request, message))).catch(() => {}); } catch {}
      return result;
    } finally { try { promptCancellation?.dispose(); } catch {} try { projectListener?.dispose(); } catch {} }
  }
  return { inspect };
}
module.exports = { createTsOperationRecovery };
