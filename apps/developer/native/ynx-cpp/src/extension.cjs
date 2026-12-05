const vscode = require('vscode');
const { LanguageClient } = require('vscode-languageclient/node');
const { spawn } = require('node:child_process');
const { realpath, access } = require('node:fs/promises');
const { isAbsolute } = require('node:path');
const { constants } = require('node:fs');
const { cppProjectRoot } = require('./project-root.cjs');
const { registerCppRun } = require('./cpp-run.cjs');
let client, child, projectListener, generation = 0;

async function activate(context) {
  registerCppRun(vscode, context, process.env);
  const folders = vscode.workspace.workspaceFolders;
  if (!vscode.workspace.isTrusted || folders?.length !== 1 || folders[0].uri.scheme !== 'file') return;
  const root = cppProjectRoot(process.env), entry = process.env.YNX_IDE_CLANGD_ENTRY;
  if (!root || !isAbsolute(root) || !entry || !isAbsolute(entry)) {
    vscode.window.showWarningMessage('C/C++ syntax is available. This workspace runtime has no configured Clangd language server.');
    return;
  }
  const owner = ++generation, folder = folders[0], folderPath = folder.uri.fsPath;
  const current = () => owner === generation && vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1 &&
    vscode.workspace.workspaceFolders[0] === folder && folder.uri?.scheme === 'file' && folder.uri.fsPath === folderPath &&
    cppProjectRoot(process.env) === root && process.env.YNX_IDE_CLANGD_ENTRY === entry;
  const assertCurrent = () => { if (!current()) throw Error('C/C++ language service project changed.'); };
  const listener = vscode.workspace.onDidChangeWorkspaceFolders?.(() => { if (!current()) void deactivate(owner); });
  if (!current()) { listener?.dispose(); return; }
  projectListener = listener;
  context.subscriptions.push({ dispose: () => { void deactivate(owner); } });
  try {
    if (await realpath(root) !== root || await realpath(folders[0].uri.fsPath) !== root)
      throw Error('C/C++ language service refused a different workspace.');
    assertCurrent();
    const executable = await realpath(entry);
    await access(executable, constants.X_OK); assertCurrent();
    const output = vscode.window.createOutputChannel('YNX C/C++');
    context.subscriptions.push(output);
    const server = async () => {
      assertCurrent();
      child = spawn(executable, ['--background-index=false', '--clang-tidy=false', '--header-insertion=never', '--log=error'], {
        cwd: root, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
        env: Object.fromEntries(['PATH', 'TMPDIR', 'DEVELOPER_DIR', 'SDKROOT'].filter(key => process.env[key]).map(key => [key, process.env[key]])),
      });
      child.stderr.on('data', chunk => output.append(String(chunk)));
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      assertCurrent();
      return { reader: child.stdout, writer: child.stdin };
    };
    const sysroot = process.env.YNX_IDE_CPP_SYSROOT;
    if (sysroot && !isAbsolute(sysroot)) throw Error('C/C++ runtime SDK path must be absolute.');
    const fallbackFlags = sysroot ? ['-isysroot', sysroot] : [];
    // Standard string globs survive this host's selector bridge. Escape the
    // actual project directory so bracket/wildcard names cannot widen scope.
    const projectPattern = root.replaceAll('\\', '/').replace(/[?*\[\]{}]/g, '[$&]') + '/**/*';
    const ownedClient = new LanguageClient('ynx-cpp', 'YNX C/C++', server, {
      documentSelector: ['c', 'cpp'].map(language => ({ scheme: 'file', language, pattern: projectPattern })),
      workspaceFolder: folders[0], outputChannel: output,
      initializationOptions: { fallbackFlags },
    });
    client = ownedClient;
    await ownedClient.start(); assertCurrent();
  } catch (error) {
    if (owner !== generation) return;
    await deactivate(owner);
    vscode.window.showErrorMessage(`C/C++ language service could not start: ${error.message}`);
  }
}
async function deactivate(owner) {
  if (owner !== undefined && owner !== generation) return;
  generation++;
  const previous = client, processHandle = child, listener = projectListener;
  client = undefined; child = undefined; projectListener = undefined;
  try { listener?.dispose(); } catch (error) { console.warn('YNX C/C++ project listener shutdown:', error.message); }
  try { if (previous) await previous.stop(3000); }
  catch (error) { console.warn('YNX C/C++ shutdown:', error.message); }
  finally {
    if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
      try { if (!processHandle.kill('SIGTERM')) console.warn('YNX C/C++ shutdown: process termination was not confirmed'); }
      catch (error) { console.warn('YNX C/C++ shutdown:', error.message); }
    }
  }
}
module.exports = { activate, deactivate };
