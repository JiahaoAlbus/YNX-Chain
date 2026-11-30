'use strict';
function createCppCommandHandler(vscode, callback, translate) {
  return () => callback().catch(error => {
    let message = translate('taskEnded');
    try { if (typeof error?.message === 'string' && error.message) message = error.message; } catch {}
    // A notification is not a task receipt and may remain open indefinitely.
    try { Promise.resolve(vscode.window.showErrorMessage(message)).catch(() => {}); } catch {}
    return false;
  });
}
module.exports = { createCppCommandHandler };
