const reportingInstalled = new WeakMap();
function installDebugPickReporting(prototype, notify) {
  if (typeof prototype?.runConfiguration !== 'function' || typeof notify !== 'function') throw Error('Review the debug configuration picker contract.');
  let state = reportingInstalled.get(prototype);
  const owner = { notify };
  if (state) { state.owner = owner; return () => { if (state.owner === owner) state.owner = undefined; }; }
  state = { owner }; reportingInstalled.set(prototype, state);
  prototype.runConfiguration = function(configuration) {
    const originalOwner = state.owner;
    this.debugConfigurationManager.current = configuration;
    let result;
    // The registry can await will-execute listeners before invoking the debug
    // handler. Pass this selection explicitly so a later selection cannot
    // replace it while dispatch is suspended.
    try { result = this.commandRegistry.executeCommand('workbench.action.debug.start', configuration); }
    catch (error) { result = Promise.reject(error); }
    const operation = Promise.resolve(result);
    // Quick access does not await its execute callback. Observe the rejection
    // here without retrying, while preserving the original result for callers.
    void operation.catch(() => { if (!originalOwner || state.owner !== originalOwner) return; try { void Promise.resolve(originalOwner.notify('The selected debug start could not be confirmed. Check the original debug session before starting another.')).catch(() => {}); } catch {} });
    return operation;
  };
  return () => { if (state.owner === owner) state.owner = undefined; };
}
// VS Code extensions and keybindings can invoke the familiar command ID.
// The framework already provides the picker, dynamic providers and compounds.
class DebugSelectionContribution {
  constructor(commands, editors, configurations, debugView) { Object.assign(this, { commands, editors, configurations, debugView }); }
  fileCommands() {
    const editor = this.editors?.currentEditor?.editor;
    if (editor?.uri?.scheme !== 'file') return undefined;
    return {
      c: ['ynx.cpp.runActive', 'ynx.cpp.debugActive'], cpp: ['ynx.cpp.runActive', 'ynx.cpp.debugActive'],
      javascript: ['ynx.js.runActive', 'ynx.js.debugActive'],
      typescript: ['ynx.ts.runActive', 'ynx.ts.debugActive'], typescriptreact: ['ynx.ts.runActive', 'ynx.ts.debugActive'],
      python: ['python.execInTerminal', 'debugpy.debugInTerminal'], go: ['ynx.go.run'],
    }[editor.document?.languageId];
  }
  currentFileCommand(debug) {
    if (this.configurations?.current) return debug ? 'workbench.action.debug.start' : 'workbench.action.debug.run';
    const editor = this.editors?.currentEditor?.editor;
    if (editor?.uri?.scheme !== 'file') return debug ? 'select.debug.configuration' : 'workbench.action.debug.run';
    const pair = this.fileCommands();
    return pair?.[Number(debug)] || (debug ? 'select.debug.configuration' : 'workbench.action.debug.run');
  }
  executeFileCommand(command) {
    if (command === 'python.execInTerminal' || command === 'debugpy.debugInTerminal') {
      const uri = this.editors?.currentEditor?.editor?.uri, codeUri = uri?.codeUri;
      if (uri?.scheme !== 'file' || codeUri?.scheme !== 'file' || typeof codeUri.path !== 'string' ||
          typeof codeUri.toString !== 'function' || codeUri.toString() !== uri.toString()) throw Error('The active file identity is unavailable.');
      // Theia's plugin command receiver revives these URI components as a
      // VS Code Uri, which the pinned Python extensions use as their target.
      return this.commands.executeCommand(command, codeUri);
    }
    if (/^ynx\.(?:js|ts|cpp)\.(?:run|debug)Active$/.test(command) || command === 'ynx.go.run') {
      const uri = this.editors?.currentEditor?.editor?.uri;
      const value = uri?.toString?.();
      if (uri?.scheme !== 'file' || typeof value !== 'string' || !value.startsWith('file:')) throw Error('The active file identity is unavailable.');
      return this.commands.executeCommand(command, { __ynxExpectedEditorUri: value });
    }
    return this.commands.executeCommand(command);
  }
  registerCommands(registry) {
    // The framework's plugin view mapping supplies context IDs, not this
    // executable VS Code command. Reveal the existing view; a toggle would
    // incorrectly close it when an extension requests it a second time.
    if (this.debugView && !registry.getCommand('workbench.view.debug')) {
      registry.registerCommand({ id: 'workbench.view.debug' }, {
        execute: () => this.debugView.openView({ activate: true }),
      });
    }
    registry.registerCommand({ id: 'ynx.workbench.runEditorFile' }, {
      execute: expected => {
        if (expected && Object.prototype.hasOwnProperty.call(expected, '__ynxToolbarUri')) {
          const widget = this.editors?.currentEditor, editor = widget?.editor;
          if (typeof expected.__ynxToolbarUri !== 'string' || typeof expected.__ynxToolbarLanguage !== 'string' ||
              editor?.uri?.scheme !== 'file' || editor.uri.toString() !== expected.__ynxToolbarUri || editor.document?.languageId !== expected.__ynxToolbarLanguage ||
              expected.__ynxToolbarWidget !== null && (typeof expected.__ynxToolbarWidget !== 'string' || widget?.id !== expected.__ynxToolbarWidget))
            throw Error('The original editor changed. Select the file and run again.');
        }
        const command = this.fileCommands()?.[0];
        if (!command) throw Error('No current-file runner is available for this editor.');
        return this.executeFileCommand(command);
      },
      isEnabled: () => { const command = this.fileCommands()?.[0]; return !!command && this.commands.isEnabled(command); },
    });
    registry.registerCommand({ id: 'workbench.action.debug.selectandstart' }, {
      execute: () => this.commands.executeCommand('select.debug.configuration'),
    });
    for (const [id, debug] of [['ynx.workbench.runCurrentFile', false], ['ynx.workbench.debugCurrentFile', true]]) {
      registry.registerCommand({ id }, {
        execute: () => {
          const selected = this.configurations?.current;
          // Theia may wait on command listeners before its debug handler runs.
          // Pass the selected options so a later selection cannot replace them.
          if (selected) return this.commands.executeCommand(debug ? 'workbench.action.debug.start' : 'workbench.action.debug.run', selected);
          return this.executeFileCommand(this.currentFileCommand(debug));
        },
        isEnabled: () => this.commands.isEnabled(this.currentFileCommand(debug)),
      });
    }
  }
}
module.exports = { DebugSelectionContribution, installDebugPickReporting };
