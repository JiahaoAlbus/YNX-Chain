'use strict';

// The original CustomExecution callback and its pseudoterminal live in the
// extension host, not in the task backend. Only that callback's close event
// proves completion when the backend connection has disappeared.
function witnessCustomExecution(vscode, execution, request, journal, report = () => {}, onClose = () => {}) {
  if (!vscode.CustomExecution || !(execution instanceof vscode.CustomExecution)) return undefined;
  if (!journal || typeof execution.callback !== 'function') throw Error('Original custom task witness is unavailable.');
  const callback = execution.callback;
  return new vscode.CustomExecution(async definition => {
    // The durable exclusive claim is acquired before invoking user code. A
    // duplicate backend dispatch cannot run the same original callback twice.
    journal.claimSupervisor(request);
    let terminal;
    try { terminal = await callback(definition); }
    catch (error) { try { journal.recordBackendFailure(request, error); } catch (failure) { report(failure); } throw error; }
    if (terminal && typeof terminal.onDidClose === 'function') {
      let completed = false, subscription;
      subscription = terminal.onDidClose(code => {
        if (completed) return; completed = true;
        try { if (!journal.finish(request)) throw Error('The original custom task ended but its recovery record remains unresolved.'); } catch (error) { try { report(error); } catch {} }
        try { onClose(code); } catch (error) { try { report(error); } catch {} }
        subscription?.dispose();
      });
      if (completed) subscription?.dispose();
    }
    // Do not change the user's pseudoterminal, its events, or close behavior.
    return terminal;
  });
}
module.exports = { witnessCustomExecution };
