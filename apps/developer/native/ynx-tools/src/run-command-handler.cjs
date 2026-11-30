'use strict';
function createRunCommandHandler(api, action, translate) {
  return async () => {
    try { return await action(); }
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
