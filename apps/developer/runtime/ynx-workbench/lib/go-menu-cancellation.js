const installed = new WeakSet();
function observe(service, pending) {
  // Quick-open and some plugins do not await termination. Notify without
  // consuming the original rejection returned to callers that do await it.
  void pending.catch(error => {
    let detail = 'The task cancellation result is unconfirmed.';
    try { if (typeof error?.message === 'string' && error.message) detail = error.message; } catch {}
    try { Promise.resolve(service.messageService?.error(detail)).catch(() => {}); } catch {}
  });
  return pending;
}
function installOn(prototype) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.kill;
  prototype.cancelOriginalGoMenu = function (id, runId, instance) {
    const pending = (async () => {
      const tasks = await this.getRunningTasks(), matches = tasks.filter(task => task.taskId === id);
      const config = matches[0]?.config;
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      if (matches.length !== 1 || config?.type !== 'ynx-go-menu' || config._source !== 'YNX Go Build' || config.runId !== runId || config.__ynxGoMenuExecution !== instance || !uuid.test(runId || '') || !uuid.test(instance || ''))
        throw Error('The original Go task controller identity is unavailable.');
      const accepted = await this.commands.executeCommand('ynx.go.cancelMenu', runId, instance);
      if (accepted !== true) throw Error('The original Go task controller is unavailable. The task remains unconfirmed.');
      return true;
    })();
    return observe(this, pending);
  };
  prototype.kill = function (id) {
    const pending = (async () => {
      const tasks = await this.getRunningTasks();
      const matches = tasks.filter(task => task.taskId === id);
      if (matches.length > 1) throw Error('The original task identity is ambiguous.');
      if (!matches.length) throw Error('The original task identity is unavailable. Its state remains unconfirmed.');
      const config = matches[0]?.config;
      if (config?.type !== 'ynx-go-menu') return original.call(this, id);
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      if (config._source !== 'YNX Go Build' || !uuid.test(config.runId || '') || !uuid.test(config.__ynxGoMenuExecution || ''))
        throw Error('The original Go task controller identity is unavailable.');
      const accepted = await this.commands.executeCommand('ynx.go.cancelMenu', config.runId, config.__ynxGoMenuExecution);
      if (accepted !== true) throw Error('The original Go task controller is unavailable. The task remains unconfirmed.');
    })();
    return observe(this, pending);
  };
}
function install() { installOn(require('@theia/task/lib/browser/task-service').TaskService.prototype); }
module.exports = { install, installOn };
