'use strict';
const installed = Symbol.for('ynx.test-controller-lifecycle');
const registrationInstalled = Symbol.for('ynx.test-controller-registration');
function installControllerRegistration(prototype) {
  if (prototype[registrationInstalled]) return;
  const register = prototype.registerTestController;
  if (typeof register !== 'function') throw Error('Review the test controller registration contract.');
  prototype.registerTestController = function(controller) {
    const service = this, registration = register.call(this, controller);
    if (typeof registration?.dispose !== 'function' || typeof service.controllers?.get !== 'function') throw Error('Review the test controller disposal contract.');
    let disposed = false;
    return { dispose() {
      if (disposed) return;
      disposed = true;
      // The original disposable removes by ID. A late repeat must not remove
      // a different controller which has since registered with that ID.
      if (service.controllers.get(controller.id) === controller) return registration.dispose();
    } };
  };
  Object.defineProperty(prototype, registrationInstalled, { value: true });
}
function installRegistration() {
  installControllerRegistration(require('@theia/test/lib/browser/test-service').DefaultTestService.prototype);
}
function installControllerLifecycle(prototype, { results = false } = {}) {
  if (prototype[installed]) return;
  prototype.init = function () {
    const owners = new Map();
    let stopped = false;
    const retire = controller => {
      if (owners.get(controller.id) !== controller) return;
      owners.delete(controller.id);
      const listeners = this.controllerListeners.get(controller.id);
      this.controllerListeners.delete(controller.id);
      listeners?.dispose();
    };
    const add = controller => {
      // Controller notifications can be delivered after a reentrant removal
      // or replacement. Only the service's current object owns this ID.
      if (stopped || !this.testService.getControllers().includes(controller)) return;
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
    const observer = this.testService.onControllersChanged(delta => {
      if (stopped) return;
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
    this.toDispose?.push({ dispose: () => {
      stopped = true;
      const failures = [];
      try { observer?.dispose(); } catch (error) { failures.push(error); }
      for (const listener of this.controllerListeners.values()) try { listener.dispose(); } catch (error) { failures.push(error); }
      this.controllerListeners.clear(); owners.clear();
      // Runs belong to the provider; dispose only this tree's subscriptions.
      if (results) {
        for (const info of this.runs.values()) try { info.disposable.dispose(); } catch (error) { failures.push(error); }
        this.runs.clear();
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, 'Test tree listener cleanup failed.');
    } });
  };
  Object.defineProperty(prototype, installed, { value: true });
}
module.exports = { installControllerLifecycle, installControllerRegistration, installRegistration };
