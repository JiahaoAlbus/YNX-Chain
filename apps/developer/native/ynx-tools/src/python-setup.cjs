const { realpath } = require('node:fs/promises');
const configuring = new WeakMap();
const unconfirmed = new WeakMap();

function matchesAdmission(record, api, environment) {
  const folders = api.workspace.workspaceFolders, folder = folders?.[0], folderPath = folder?.uri?.fsPath, folderScheme = folder?.uri?.scheme, trusted = api.workspace.isTrusted;
  return record.mode === environment.YNX_WORKSPACE_MODE && record.coreSession === environment.YNX_CORE_SESSION_ID && record.coreWorkspace === environment.YNX_CORE_WORKSPACE && record.trusted === trusted && record.folder === folder && record.folderCount === folders?.length && record.folderPath === folderPath && record.folderScheme === folderScheme && record.scope === JSON.stringify([environment.YNX_LOCAL_WORKSPACE, environment.YNX_LOCAL_PROJECT_ID]);
}

function configurePython(api, environment, t = text => text) {
  const workspace = environment.YNX_LOCAL_WORKSPACE, projectId = environment.YNX_LOCAL_PROJECT_ID;
  const scope = JSON.stringify([workspace, projectId]);
  const existing = configuring.get(api);
  if (existing?.claiming || existing?.checking) return Promise.reject(Error(t('Python setup is already being prepared. Wait for the original request.')));
  if (existing) {
    existing.checking = true;
    try { if (matchesAdmission(existing, api, environment)) return existing.pending; }
    catch (error) { return Promise.reject(error); }
    finally { existing.checking = false; }
    return Promise.reject(Error(t('Python setup for another project or earlier workspace state is still in progress. Wait for it to finish before configuring this project.')));
  }
  const previous = unconfirmed.get(api)?.get(scope);
  if (previous) return Promise.reject(Error(t('The previous Python configuration result is unconfirmed. Check the original project settings and interpreter before continuing.'), { cause: previous.error }));
  const markUnconfirmed = error => { let entries = unconfirmed.get(api); if (!entries) unconfirmed.set(api, entries = new Map()); if (!entries.has(scope)) entries.set(scope, { error }); };
  let resolve, reject; const pending = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  const record = { scope, pending, workspace, projectId, claiming: true }; configuring.set(api, record);
  void pending.then(() => { if (configuring.get(api) === record) configuring.delete(api); }, () => { if (configuring.get(api) === record) configuring.delete(api); });
  try {
    const folder = api.workspace.workspaceFolders?.[0];
    Object.assign(record, { mode: environment.YNX_WORKSPACE_MODE, coreSession: environment.YNX_CORE_SESSION_ID, coreWorkspace: environment.YNX_CORE_WORKSPACE, trusted: api.workspace.isTrusted, folder, folderCount: api.workspace.workspaceFolders?.length, folderPath: folder?.uri?.fsPath, folderScheme: folder?.uri?.scheme });
    if (!matchesAdmission(record, api, environment)) throw Error(t('The original Python setup project changed before the request was sent.'));
    record.claiming = false;
    Promise.resolve(configurePythonOnce(api, environment, t, markUnconfirmed, record)).then(resolve, reject);
  } catch (error) { reject(error); }
  return pending;
}
async function configurePythonOnce(api, environment, t, markUnconfirmed, admission) {
  const folder = admission.folder, root = admission.workspace, projectId = admission.projectId, folderPath = admission.folderPath;
  function assertCurrentProject() {
    if (environment.YNX_WORKSPACE_MODE !== 'local' || environment.YNX_CORE_SESSION_ID || environment.YNX_CORE_WORKSPACE || environment.YNX_LOCAL_WORKSPACE !== root || environment.YNX_LOCAL_PROJECT_ID !== projectId || !root || !api.workspace.isTrusted ||
        api.workspace.workspaceFolders?.length !== 1 || api.workspace.workspaceFolders[0] !== folder ||
        folder?.uri?.scheme !== 'file' || typeof folderPath !== 'string' || folder.uri.fsPath !== folderPath)
      throw Error(t('Open one trusted local project to configure Python.'));
  }
  async function assertProject() {
    assertCurrentProject();
    const [realRoot, realFolder] = await Promise.all([realpath(root), realpath(folderPath)]);
    // Realpath yields to workspace/trust changes. A retired request must not
    // write project settings or open another project's interpreter selector.
    assertCurrentProject();
    if (realRoot !== root || realFolder !== root)
      throw Error(t('Open one trusted local project to configure Python.'));
  }
  function assertPythonExtension() {
    if (!api.extensions.getExtension('ms-python.python'))
      throw Error(t('Install the Python extension before configuring Python.'));
    // Extension discovery can synchronously invoke other contributions.
    assertCurrentProject();
  }
  await assertProject();
  assertPythonExtension();
  const selected = await api.window.showQuickPick([{ label: t('Jedi · bundled Python language service'),
    detail: t('Configure this project, then choose its Python interpreter. Other project settings are preserved.') }],
    { title: t('Configure Python for this project') });
  if (!selected) return;
  await assertProject();
  assertPythonExtension();
  // The normal configuration API changes these keys at project scope only.
  // Interpreter selection remains the installed Python extension's own UI.
  const config = api.workspace.getConfiguration('python', folder.uri);
  assertPythonExtension();
  try { await config.update('languageServer', 'Jedi', api.ConfigurationTarget.WorkspaceFolder); }
  catch (error) { markUnconfirmed(error); throw error; }
  assertPythonExtension();
  if (!api.extensions.getExtension('ms-python.vscode-python-envs')) {
    await assertProject();
    assertPythonExtension();
    try { await config.update('useEnvironmentsExtension', false, api.ConfigurationTarget.WorkspaceFolder); }
    catch (error) { markUnconfirmed(error); throw error; }
  }
  await assertProject();
  assertPythonExtension();
  try { await api.commands.executeCommand('python.setInterpreter'); }
  catch (error) { markUnconfirmed(error); throw error; }
}
module.exports = { configurePython };
