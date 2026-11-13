// Override only the workbench's open commands. Extension dialogs retain their
// existing scope, and an OS selection never widens the current backend root.
function workspaceMatchesRoot(data, fileUri, rootUri) {
  if (!data || !Array.isArray(data.folders) || data.folders.length !== 1) return false;
  const folder = data.folders[0];
  if (!folder || typeof folder.path !== 'string' || Object.hasOwn(folder, 'uri')) return false;
  const root = new URL(rootUri);
  const selected = new URL(fileUri);
  if (root.protocol !== 'file:' || selected.protocol !== 'file:' || root.host || selected.host) return false;
  const rootPath = decodeURIComponent(root.pathname).replace(/\/$/, '');
  const parent = decodeURIComponent(selected.pathname).replace(/\/[^/]*$/, '');
  // Do not normalize arbitrary ../ or symlink-containing paths into authority.
  return folder.path === rootPath || (folder.path === '.' && parent === rootPath);
}
// Adapt only the framework's DEFAULT contributions. WKWebView is a browser
// target to Theia, whose CmdO workspace-symbol binding otherwise consumes the
// native menu shortcut. User/workspace remaps still resolve above these defaults.
function installNativeOpenKeybindings({ Contribution, SymbolContribution, target, commands }) {
  for (const [Type, transform] of [
    [Contribution, binding => binding.command === commands.OPEN.id && binding.keybinding === 'ctrlcmd+alt+o'
      ? { ...binding, command: commands.OPEN_FILE.id, keybinding: 'ctrlcmd+o' } : binding],
    [SymbolContribution, binding => binding.command === 'languages.workspace.symbol' && binding.keybinding === 'ctrlcmd+o'
      ? { ...binding, keybinding: 'ctrlcmd+t' } : binding],
  ]) {
    if (!Type || Object.hasOwn(Type.prototype, '__ynxNativeOpenKeybindings')) continue;
    const original = Type.prototype.registerKeybindings;
    if (typeof original !== 'function') continue;
    Object.defineProperty(Type.prototype, '__ynxNativeOpenKeybindings', { value: true });
    Type.prototype.registerKeybindings = function (registry) {
      if (!target.ynxDesktopFiles) return original.call(this, registry);
      const defaults = Object.create(registry);
      defaults.registerKeybinding = binding => registry.registerKeybinding(transform(binding));
      return original.call(this, defaults);
    };
  }
}
function install({ Contribution, WorkspaceContribution, SymbolContribution, URI, open, parse, target, localize, fileOpenMenu, commands }) {
  installNativeOpenKeybindings({ Contribution, SymbolContribution, target, commands });
  installNativeNewFile({ WorkspaceContribution, URI, open, target, localize, commands });
  const prototype = Contribution.prototype;
  if (prototype.__ynxNativeFilePicker) return;
  Object.defineProperty(prototype, '__ynxNativeFilePicker', { value: true });
  const registerMenus = prototype.registerMenus;
  prototype.registerMenus = function (menus) {
    registerMenus.call(this, menus);
    if (target.ynxDesktopFiles) {
      menus.registerMenuAction(fileOpenMenu, { commandId: commands.OPEN_FILE.id, label: localize('openFile', 'Open File…'), order: 'a01' });
      menus.registerMenuAction(fileOpenMenu, { commandId: commands.OPEN_FOLDER.id, label: localize('openFolder', 'Open Folder…'), order: 'a02' });
    }
  };
  for (const [method, kind] of Object.entries({ doOpen: 'any', doOpenFile: 'file', doOpenFolder: 'folder', doOpenWorkspace: 'workspace' })) {
    const original = prototype[method];
    prototype[method] = async function (...args) {
      const bridge = target.ynxDesktopFiles;
      if (!bridge) return original.apply(this, args);
      try {
        const result = await bridge.open({ kind });
        if (result.cancelled || result.openedInNewWindow || !result.uris?.length) return undefined;
        const uri = new URI(result.uris[0]);
        if (kind === 'workspace') {
          const info = await this.fileService.resolve(uri);
          if (!info.isFile || info.size > 2 * 1024 * 1024) throw new Error(localize('nativeWorkspaceTooLarge', 'Choose a workspace file smaller than 2 MiB.'));
          const content = await this.fileService.readFile(uri);
          if (content.value.byteLength > 2 * 1024 * 1024) throw new Error(localize('nativeWorkspaceTooLarge', 'Choose a workspace file smaller than 2 MiB.'));
          const errors = [], data = parse(content.value.toString(), errors, { allowTrailingComma: true });
          if (errors.length || !workspaceMatchesRoot(data, result.uris[0], result.rootUri)) {
            throw new Error(localize('nativeWorkspaceScope', 'This workspace must contain only the current project root. Open other folders in separate windows; multi-root isolation is not yet supported.'));
          }
          await this.workspaceService.open(uri, { preserveWindow: true });
          return uri;
        }
        const stat = await this.fileService.resolve(uri);
        if (!stat.isFile) throw new Error(localize('nativeSelectedFileMissing', 'The selected file is no longer available.'));
        await open(this.openerService, uri);
        return [uri];
      } catch (error) {
        await this.messageService.error(error.message || localize('nativeOpenFailed', 'The selected file could not be opened.'));
        return undefined;
      }
    };
  }
}
// The Explorer toolbar invokes WorkspaceCommands.NEW_FILE, independently of
// CmdN's untitled editor and Save As. Adapt that original handler as well, so
// native creation does not fall back to the browser's name-only dialog.
function installNativeNewFile({ WorkspaceContribution, URI, open, target, localize, commands }) {
  const prototype = WorkspaceContribution?.prototype;
  if (!prototype || Object.hasOwn(prototype, '__ynxNativeNewFile')) return;
  const register = prototype.registerCommands, active = new WeakSet();
  Object.defineProperty(prototype, '__ynxNativeNewFile', { value: true });
  prototype.registerCommands = function (registry) {
    const contribution = this, adapted = Object.create(registry);
    adapted.registerCommand = (command, handler, ...rest) => {
      if (command.id !== commands.NEW_FILE.id) return registry.registerCommand(command, handler, ...rest);
      // Inherit the framework handler's visibility, enablement and URI-aware
      // selection behavior instead of replacing its trust/permission surface.
      const nativeHandler = contribution.newWorkspaceRootUriAwareCommandHandler({ execute: async selected => {
        if (active.has(contribution)) return undefined;
        active.add(contribution);
        const subscriptions = [];
        try {
          const workspace = contribution.workspaceService, root = workspace.tryGetRoots()[0];
          if (!root || root.resource.scheme !== 'file') return undefined;
          let invalidated = false;
          for (const event of ['onWorkspaceChanged', 'onWorkspaceLocationChanged']) {
            if (typeof workspace[event] === 'function') subscriptions.push(workspace[event](() => { invalidated = true; }));
          }
          const current = () => !invalidated && workspace.tryGetRoots()[0] === root;
          const parent = await contribution.getDirectory(selected);
          if (!current() || !parent?.isDirectory || !root.resource.isEqualOrParent(parent.resource)) return undefined;
          const defaults = contribution.getDefaultFileConfig();
          const result = await target.ynxDesktopFiles.open({ kind: 'save', name: defaults.fileName + defaults.fileExtension, directoryUri: parent.resource.toString() });
          if (!current() || result?.cancelled) return undefined;
          if (!result || result.openedInNewWindow || !Array.isArray(result.uris) || result.uris.length !== 1) throw Error(localize('nativeNewFileSelection', 'The selected new file could not be opened.'));
          const uri = new URI(result.uris[0]);
          if (uri.scheme !== 'file' || !root.resource.isEqualOrParent(uri) || uri.isEqual(root.resource) ||
              (result.rootUri && !new URI(result.rootUri).isEqual(root.resource))) throw Error(localize('nativeNewFileScope', 'Create the file inside the current project.'));
          const exists = await contribution.fileService.exists(uri);
          if (!current()) return undefined;
          if (exists) {
            const stat = await contribution.fileService.resolve(uri);
            if (!current()) return undefined;
            if (!stat.isFile) throw Error(localize('nativeNewFileDirectory', 'Choose a file, not a folder.'));
            // A new-file action must never truncate an existing document,
            // including an unsaved editor or a file created by another writer.
          } else {
            await contribution.fileService.create(uri, undefined, { overwrite: false });
            // A completed write belongs to its original project. Keep it, but
            // never activate it in a project selected by a late callback.
            if (!current()) return undefined;
            contribution.fireCreateNewFile({ parent: uri.parent, uri });
          }
          if (!current()) return undefined;
          await open(contribution.openerService, uri);
          return uri;
        } catch (error) {
          // Error reporting cannot keep the picker operation indefinitely busy.
          try { Promise.resolve(contribution.messageService.error(error.message || localize('nativeNewFileFailed', 'The new file could not be created or opened.'))).catch(() => {}); } catch {}
          return undefined;
        } finally {
          for (const subscription of subscriptions) { try { subscription?.dispose(); } catch {} }
          active.delete(contribution);
        }
      } });
      const replacement = Object.create(handler);
      replacement.execute = (...args) => target.ynxDesktopFiles ? nativeHandler.execute(...args) : handler.execute(...args);
      return registry.registerCommand(command, replacement, ...rest);
    };
    return register.call(this, adapted);
  };
}
class NativeInitialFile {
  constructor(editors, workspace, messages, target, URI, localize = (_, text) => text) { Object.assign(this, { editors, workspace, messages, target, URI, localize }); }
  async onDidInitializeLayout() {
    const uri = this.target.ynxDesktopFiles?.takeInitialFile();
    if (!uri) return;
    await this.workspace.ready;
    try { await this.editors.open(new this.URI(uri), { mode: 'activate' }); }
    catch { await this.messages.error(this.localize('nativeInitialOpenFailed', 'The selected file could not be opened. Your project was preserved.')); }
  }
}
// Only supply a missing Save As start folder; the standard dialog still owns
// destination selection, cancellation, overwrite confirmation and saving.
function installProjectSaveDefault({ dialogs, editors, workspace, fileService, target, URI }) {
  const original = dialogs.showSaveDialog.bind(dialogs);
  dialogs.showSaveDialog = async (props, folder) => {
    if (target?.ynxDesktopFiles && URI) {
      const root = workspace.tryGetRoots()[0], editor = editors.currentEditor, document = editor?.editor?.document;
      if (!root || !editor || editor.isDisposed) return undefined;
      const result = await target.ynxDesktopFiles.open({ kind: 'save', name: typeof props.inputValue === 'string' ? props.inputValue : 'Untitled' });
      if (workspace.tryGetRoots()[0] !== root || editors.currentEditor !== editor || editor.editor?.document !== document || editor.isDisposed) return undefined;
      if (result.cancelled || !result.uris?.length) return undefined;
      const uri = new URI(result.uris[0]);
      if (uri.scheme !== 'file' || !root.resource.isEqualOrParent(uri) || uri.isEqual(root.resource)) throw Error('Save the file inside the current project.');
      return uri;
    }
    if (folder) return original(props, folder);
    const roots = workspace.tryGetRoots();
    const root = roots[0];
    if (!root) return original(props, folder);
    const editor = editors.currentEditor;
    const document = editor?.editor?.document;
    const uri = editor?.editor?.uri;
    let start = root;
    // Debugger/untitled URIs must never be coerced to file: paths. Existing
    // saved files can start in their own directory within the current project.
    if (uri?.scheme === 'file' && roots.some(item => item.resource.isEqualOrParent(uri))) {
      try { start = await fileService.resolve(uri.parent); } catch { start = root; }
    }
    if (workspace.tryGetRoots()[0] !== root || editors.currentEditor !== editor || editor?.editor?.document !== document) return undefined;
    return original(props, start);
  };
}
module.exports = { install, installNativeOpenKeybindings, workspaceMatchesRoot, NativeInitialFile, installProjectSaveDefault };
