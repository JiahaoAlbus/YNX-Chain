const { realpath } = require('node:fs/promises');
const configuring = new WeakMap();
const unconfirmed = new WeakMap();

function configurePython(api, environment, t = text => text) {
  const existing = configuring.get(api); if (existing) return existing;
  const scope = JSON.stringify([environment.YNX_LOCAL_WORKSPACE, environment.YNX_LOCAL_PROJECT_ID]);
  const previous = unconfirmed.get(api)?.get(scope);
  if (previous) return Promise.reject(Error(t('The previous Python configuration result is unconfirmed. Check the original project settings and interpreter before continuing.'), { cause: previous.error }));
  const markUnconfirmed = error => { let entries = unconfirmed.get(api); if (!entries) unconfirmed.set(api, entries = new Map()); if (!entries.has(scope)) entries.set(scope, { error }); };
  const pending = configurePythonOnce(api, environment, t, markUnconfirmed); configuring.set(api, pending);
  void pending.then(() => { if (configuring.get(api) === pending) configuring.delete(api); }, () => { if (configuring.get(api) === pending) configuring.delete(api); });
  return pending;
}
async function configurePythonOnce(api, environment, t, markUnconfirmed) {
  const folder = api.workspace.workspaceFolders?.[0];
  const root = environment.YNX_LOCAL_WORKSPACE;
  const projectId = environment.YNX_LOCAL_PROJECT_ID;
  const folderPath = folder?.uri?.fsPath;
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
  await assertProject();
  assertCurrentProject();
  if (!api.extensions.getExtension('ms-python.python'))
    throw Error(t('Install the Python extension before configuring Python.'));
  const selected = await api.window.showQuickPick([{ label: t('Jedi · bundled Python language service'),
    detail: t('Configure this project, then choose its Python interpreter. Other project settings are preserved.') }],
    { title: t('Configure Python for this project') });
  if (!selected) return;
  await assertProject();
  assertCurrentProject();
  // The normal configuration API changes these keys at project scope only.
  // Interpreter selection remains the installed Python extension's own UI.
  const config = api.workspace.getConfiguration('python', folder.uri);
  try { await config.update('languageServer', 'Jedi', api.ConfigurationTarget.WorkspaceFolder); }
  catch (error) { markUnconfirmed(error); throw error; }
  if (!api.extensions.getExtension('ms-python.vscode-python-envs')) {
    await assertProject();
    assertCurrentProject();
    try { await config.update('useEnvironmentsExtension', false, api.ConfigurationTarget.WorkspaceFolder); }
    catch (error) { markUnconfirmed(error); throw error; }
  }
  await assertProject();
  assertCurrentProject();
  try { await api.commands.executeCommand('python.setInterpreter'); }
  catch (error) { markUnconfirmed(error); throw error; }
}
module.exports = { configurePython };
