// The local Cocoa menu delegates to the same registry as the workbench menus.
// It accepts command IDs only, never command arguments or shell text.
const { readProjectContext } = require('./bounded-project-context');
const NATIVE_COMMANDS = new Set([
  'workbench.action.files.newUntitledFile', 'workspace:openFile', 'workspace:openWorkspace', 'core.save', 'file.saveAs', 'core.saveAll', 'core.close.tab', 'preferences:open',
  'core.undo', 'core.redo', 'core.cut', 'core.copy', 'core.paste', 'core.find', 'core.replace', 'editor.action.commentLine', 'editor.action.formatDocument',
  'core.selectAll', 'editor.action.smartSelect.expand', 'editor.action.smartSelect.shrink', 'editor.action.selectHighlights', 'editor.action.insertCursorAbove', 'editor.action.insertCursorBelow',
  'workbench.action.showCommands', 'fileNavigator:toggle', 'search-in-workspace.toggle', 'scmView:toggle', 'debug:toggle', 'vsxExtensions.toggle',
  'problemsView:toggle', 'output:toggle', 'outlineView:toggle', 'core.toggle.left.panel', 'core.toggle.bottom.panel', 'workbench.action.selectTheme',
  'file-search.openFile', 'editor.action.gotoLine', 'editor.action.revealDefinition', 'editor.action.goToReferences', 'textEditor.commands.go.back', 'textEditor.commands.go.forward',
  'workbench.action.debug.start', 'workbench.action.debug.run', 'workbench.action.debug.stop', 'workbench.action.debug.restart', 'debug.configurations.open',
  'terminal:new', 'workbench.action.terminal.toggleTerminal', 'terminal:split', 'terminal:clear', 'task:run:build', 'workbench.action.tasks.runTask',
]);
// Keep the native Run menu and its shortcuts on the workbench's language-aware
// route. The route honors an explicit launch configuration before choosing a runner.
const RUN_COMMANDS = new Map([
  ['workbench.action.debug.start', 'ynx.workbench.debugCurrentFile'],
  ['workbench.action.debug.run', 'ynx.workbench.runCurrentFile'],
]);
class NativeWorkbenchCommands {
  constructor(commands, target = window, locale = 'en', context, options = {}) { Object.assign(this, { commands, target, locale, context }); this.contextTimeoutMs = options.contextTimeoutMs ?? 1000; this.retryDelayMs = options.retryDelayMs ?? 1000; this.retryCount = 0; }
  onStart() {
    if (this.stopped || this.dispatch) return;
    const bridge = this.target.webkit?.messageHandlers?.ynxLocalWorkbench;
    if (bridge) return this.install(bridge);
    if (!this.target.chrome?.webview || !this.context) return;
    if (this.starting) return this.starting;
    if (this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; }
    const attempt = (async () => {
      for (let index = 0; index < 2 && !this.stopped; index++) {
        let value;
        try { value = await readProjectContext(this.context, this.contextTimeoutMs); } catch { continue; }
        if (this.stopped) return;
        if (value?.mode === 'local' && value.platform === 'win32') { this.install(); return true; }
        if (value?.mode === 'hosted' || value?.mode === 'core' || value?.mode === 'local' && typeof value.platform === 'string') return true;
      }
      return false;
    })();
    this.starting = attempt;
    void attempt.then(recognized => {
      if (this.starting === attempt) this.starting = undefined;
      if (recognized) { this.retryCount = 0; return; }
      if (this.stopped || this.dispatch || this.retryTimer !== undefined) return;
      const delay = Math.min(this.retryDelayMs * 2 ** Math.min(this.retryCount++, 10), 30000);
      this.retryTimer = setTimeout(() => { this.retryTimer = undefined; if (!this.stopped) Promise.resolve(this.onStart()).catch(() => {}); }, delay);
    }, () => { if (this.starting === attempt) this.starting = undefined; });
    return attempt;
  }
  install(bridge) {
    this.dispatch = async (commandId, requestId) => {
      if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) return;
      if (this.stopped) return { action: 'command-result', requestId, accepted: false, error: 'This workbench window is no longer available.' };
      let result;
      try {
        if (!NATIVE_COMMANDS.has(commandId)) throw Error('This menu command is not supported.');
        const command = RUN_COMMANDS.get(commandId) ?? commandId;
        if (!this.commands.getCommand(command) || !this.commands.isEnabled(command)) throw Error('This command is unavailable in the current editor.');
        const value = await this.commands.executeCommand(command);
        if (RUN_COMMANDS.has(commandId) && (value === false || value?.cancelled === true || value?.unknown === true || value?.inputUnverified === true)) throw Error('The original run result was not confirmed.');
        if (commandId === 'core.save' && (value === undefined || value === null || value === false)) throw Error('The original file save was not confirmed.');
        if (commandId === 'core.saveAll' && value !== true) throw Error('The original file saves were not confirmed.');
        result = { action: 'command-result', requestId, accepted: true };
      } catch (error) {
        // Do not forward backend exception text (which may contain file paths).
        result = { action: 'command-result', requestId, accepted: false, error: NATIVE_COMMANDS.has(commandId)
          ? 'This command is unavailable or could not complete. Check the workbench notifications and project configuration.'
          : 'This menu command is not supported.' };
      }
      if (bridge) bridge.postMessage(result);
      return result;
    };
    if (bridge) { this.target.__ynxLocalWorkbenchCommand = this.dispatch; bridge.postMessage({ action: 'locale', locale: this.locale === 'zh-cn' ? 'zh-cn' : 'en' }); }
    else this.target.__ynxWindowsWorkbenchCommand = this.dispatch;
  }
  onStop() { this.stopped = true; if (this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; } if (this.target.__ynxLocalWorkbenchCommand === this.dispatch) delete this.target.__ynxLocalWorkbenchCommand; if (this.target.__ynxWindowsWorkbenchCommand === this.dispatch) delete this.target.__ynxWindowsWorkbenchCommand; }
}
async function selectNativeGoToolchain(target, ...args) {
  if(args.length)throw Error('Go toolchain selection accepts no supplied paths or arguments.');
  const bridge=target.ynxDesktopGo;
  if(!bridge || typeof bridge.selectToolchain!=='function')throw Error('Go toolchain selection requires the native YNX Developer App.');
  let result;
  try { result=await bridge.selectToolchain(); }
  catch(error) {
    // The native picker marks explicit cancellation with its own DATA field.
    // Preserve every other failure, including identical error text and getters.
    try { if(error && Object.getOwnPropertyDescriptor(error,'cancelled')?.value===true)return {cancelled:true}; }
    catch { /* An unreadable marker cannot replace the original failure. */ }
    throw error;
  }
  if(result?.effective!=='after-reopen' || typeof result.version!=='string')throw Error('Go toolchain selection did not return a verified selection.');
  return result;
}
module.exports = { NativeWorkbenchCommands, NATIVE_COMMANDS, selectNativeGoToolchain };
