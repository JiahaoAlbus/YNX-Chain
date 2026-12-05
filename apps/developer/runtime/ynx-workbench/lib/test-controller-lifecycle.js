'use strict';
const installed = Symbol.for('ynx.test-controller-lifecycle');
function installControllerLifecycle(prototype, { results = false } = {}) {
  if (prototype[installed]) return;
  prototype.init = function () {
    const owners = new Map();
    const retire = controller => {
      if (owners.get(controller.id) !== controller) return;
      owners.delete(controller.id);
      const listeners = this.controllerListeners.get(controller.id);
      this.controllerListeners.delete(controller.id);
      listeners?.dispose();
    };
    const add = controller => {
      const old = owners.get(controller.id);
      if (old === controller) return;
      if (old) retire(old);
      this.addController(controller);
      owners.set(controller.id, controller);
    };
    this.testService.getControllers().forEach(add);
    // TestRunTree's root setter starts resolving immediately. Install the
    // existing runs first so that its first snapshot includes their results.
    if (results) this.root = this.ROOT;
    this.testService.onControllersChanged(delta => {
      delta.removed?.forEach(value => {
        if (typeof value !== 'string') { retire(value); return; }
        const owner = owners.get(value);
        // Theia's DefaultTestService sends IDs; do not retire an owner that
        // is still registered if a late notification uses the same ID.
        if (owner && !this.testService.getControllers().includes(owner)) retire(owner);
      });
      delta.added?.forEach(add);
      if (!results) this.refresh(this.root);
      else if (delta.added?.length) this.refresh(this.ROOT);
    });
  };
  Object.defineProperty(prototype, installed, { value: true });
}
module.exports = { installControllerLifecycle };
