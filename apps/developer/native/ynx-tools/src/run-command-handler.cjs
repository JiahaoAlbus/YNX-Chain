'use strict';
function createRunCommandHandler(api, action, translate) {
  return async target => {
    try {
      if (target && typeof target === 'object' && Object.hasOwn(target, '__ynxExpectedEditorUri')) {
        const expected = target.__ynxExpectedEditorUri;
        const actual = api.window.activeTextEditor?.document?.uri?.toString?.();
        if (typeof expected !== 'string' || !expected.startsWith('file:') || actual !== expected) throw Error('The active file changed. Run the intended file again.');
      }
      return await action();
    }
    catch (error) {
      let message = 'The current-file run could not be started.';
      try { if (typeof error?.message === 'string' && error.message) message = error.message; } catch {}
      // Notifications are advisory and must not replace the launch result.
      try { Promise.resolve(api.window.showErrorMessage(translate(message))).catch(() => {}); } catch {}
      throw error;
    }
  };
}
module.exports = { createRunCommandHandler };
