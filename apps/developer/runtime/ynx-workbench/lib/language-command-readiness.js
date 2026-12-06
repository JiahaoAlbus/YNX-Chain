// Retain standard command IDs/actions. The editor may be usable before the
// extension host has started, so its first language query must await activation.
class LanguageCommandReadiness {
  constructor(editors, plugins, monacoCommands, workspace) { this.editors = editors; this.plugins = plugins; this.monacoCommands = monacoCommands; this.workspace = workspace; }
  registerCommands(registry) {
    for (const id of ['editor.action.revealDefinition', 'editor.action.rename', 'editor.action.triggerSuggest', 'editor.action.formatDocument']) {
      registry.registerHandler(id, {
        isEnabled: () => this.isSolidityEditor(),
        execute: (...args) => this.execute(id, args),
      });
    }
  }
  isSolidityEditor() {
    const editor = this.editors.currentEditor?.editor;
    return editor?.uri.scheme === 'file' && editor.document.languageId === 'solidity' && !!editor.getControl?.();
  }
  async execute(id, args) {
    if (!this.isSolidityEditor()) return;
    const widget = this.editors.currentEditor, editor = widget.editor, control = editor.getControl();
    const model = control.getModel(), version = model.getVersionId(), selection = control.getSelection();
    if (typeof this.workspace?.onWorkspaceChanged !== 'function' || typeof this.editors?.onCurrentEditorChanged !== 'function') return;
    const location = () => this.workspace.workspace?.resource?.toString();
    const originalLocation = location();
    let changed = false, retire;
    const retired = new Promise(resolve => { retire = resolve; });
    const listener = this.workspace.onWorkspaceChanged(() => { changed = true; retire(); });
    let editorListener;
    try {
      editorListener = this.editors.onCurrentEditorChanged(current => { if (current !== widget) { changed = true; retire(); } });
      if (this.editors.currentEditor !== widget) return;
      await Promise.race([this.plugins.didStart, retired]);
      if (changed) return;
      await Promise.race([this.plugins.activateByLanguage('solidity'), retired]);
      // A pending startup must not redirect a later project, tab, buffer or cursor.
      if (changed || location() !== originalLocation || widget.isDisposed || this.editors.currentEditor !== widget || control.getModel() !== model
        || model.getVersionId() !== version || !control.getSelection()?.equalsSelection(selection)) return;
      // Use the existing Monaco delegate without recursing through this handler.
      return this.monacoCommands.executeMonacoCommand(id, ...args);
    } finally {
      try { editorListener?.dispose(); } finally { listener.dispose(); }
    }
  }
}
module.exports = { LanguageCommandReadiness };
