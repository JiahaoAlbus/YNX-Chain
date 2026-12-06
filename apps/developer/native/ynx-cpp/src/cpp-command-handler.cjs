'use strict';
function createCppCommandHandler(vscode, callback, translate) {
  return async target => {
    try {
      if (target && typeof target === 'object' && Object.hasOwn(target, '__ynxExpectedEditorUri')) {
        const expected = target.__ynxExpectedEditorUri;
        const actual = vscode.window.activeTextEditor?.document?.uri?.toString?.();
        if (typeof expected !== 'string' || !expected.startsWith('file:') || actual !== expected) throw Error('The active file changed. Run the intended file again.');
      }
      return await callback();
    } catch (error) {
      let message = translate('taskEnded');
      try { if (typeof error?.message === 'string' && error.message) message = error.message; } catch {}
      // A notification is not a task receipt and may remain open indefinitely.
      try { Promise.resolve(vscode.window.showErrorMessage(message)).catch(() => {}); } catch {}
      return false;
    }
  };
}
module.exports = { createCppCommandHandler };
