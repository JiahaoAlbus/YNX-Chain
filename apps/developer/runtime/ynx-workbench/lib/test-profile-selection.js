'use strict';
const installed = Symbol.for('ynx.test-profile-selection');
const pickers = new WeakMap();
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function notifyChanged(reason = 'changed') { try { Promise.resolve(notify(reason)).catch(() => {}); } catch {} }
function dispatchProfile(profile, name, tests, controller, timers) {
  let reported = false;
  const failed = error => {
    if (reported) return; reported = true;
    console.error('Original test run request is unconfirmed:', error); notifyChanged('run-unknown');
  };
  const observe = value => {
    if (value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function') {
      const timer = timers.setTimeout(() => failed(Error('Original test run request timed out.')), 15000);
      timer?.unref?.();
      void Promise.resolve(value).then(() => timers.clearTimeout(timer), error => { timers.clearTimeout(timer); failed(error); });
    }
    return value;
  };
  try {
    let receiver = profile;
    // The retained Theia profile discards the RPC promise. Observe that same
    // request without sending another one or treating its reply as a run.
    if (typeof controller?.id === 'string' && profile?.controllerId === controller.id && profile.id !== undefined && profile.proxy && typeof profile.proxy.$onRunControllerTests === 'function') {
      const proxy = profile.proxy;
      receiver = Object.create(profile);
      receiver.proxy = new Proxy(proxy, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === '$onRunControllerTests') return (...args) => observe(Reflect.apply(value, target, args));
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    }
    observe(profile.run.call(receiver, name, tests, [], true));
  } catch (error) { failed(error); }
}
function queuePicker(service, open) {
  const previous = pickers.get(service);
  let request;
  if (previous) request = previous.then(open);
  else { try { request = Promise.resolve(open()); } catch (error) { request = Promise.reject(error); } }
  const settled = request.then(() => {}, () => {});
  pickers.set(service, settled);
  settled.then(() => { if (pickers.get(service) === settled) pickers.delete(service); });
  return request;
}
function currentItems(controller, items) {
  try {
    const collections = new Map(), verified = new Set();
    return items.every(item => {
      const seen = new Set(); let current = item;
      while (current) {
        if (verified.has(current)) break;
        if (seen.has(current) || current.controller !== controller) return false;
        seen.add(current);
        const parent = current.parent, owner = parent || controller;
        if (!collections.has(owner)) {
          const siblings = owner.tests;
          if (!Array.isArray(siblings)) return false;
          collections.set(owner, new Set(siblings));
        }
        if (!collections.get(owner).has(current)) return false;
        current = parent;
      }
      if (!item) return false;
      for (const node of seen) verified.add(node);
      return true;
    });
  } catch { return false; }
}
function installOn(prototype, title, timers = globalThis) {
  if (prototype[installed]) return;
  prototype.runTestForController = async function (controller, profileKind, items) {
    items = Array.from(items);
    const profiles = controller.testRunProfiles.filter(profile => profile.kind === profileKind);
    let profile, retired = false, observer;
    try {
      if (!this.getControllers().includes(controller)) { notifyChanged(); return; }
      if (profiles.length === 1) profile = profiles[0];
      else if (profiles.length > 1) {
        profile = profiles.find(candidate => candidate.isDefault);
        if (!profile) {
          observer = this.onControllersChanged(delta => {
            if ((delta.removed || []).some(removed => removed === controller || removed === controller.id)) retired = true;
          });
          try {
            profile = await queuePicker(this, () => {
              if (retired || !this.getControllers().includes(controller) || !currentItems(controller, items)) { notifyChanged(); return undefined; }
              return this.pickProfile(profiles, title());
            });
          } catch (error) { console.error('Test profile picker failed:', error); notifyChanged('picker'); return; }
        }
      }
      if (!profile) return;
      if (retired || !this.getControllers().includes(controller) || !controller.testRunProfiles.includes(profile) || profile.kind !== profileKind || !currentItems(controller, items)) {
        notifyChanged(); return;
      }
      dispatchProfile(profile, `Test run #${this.testRunCounter++}`, items, controller, timers);
    } finally { observer?.dispose(); }
  };
  prototype.runTestsWithProfile = function (items) {
    const grouped = new Map();
    for (const item of items) {
      const controller = item.controller;
      if (!controller) continue;
      if (!grouped.has(controller)) grouped.set(controller, []);
      grouped.get(controller).push(item);
    }
    for (const [controller, tests] of grouped) {
      let retired = false;
      const observer = this.onControllersChanged?.(delta => {
        if ((delta.removed || []).some(removed => removed === controller || removed === controller.id)) retired = true;
      });
      const profiles = Array.from(controller.testRunProfiles);
      queuePicker(this, () => {
        if (retired || !this.getControllers().includes(controller) || !currentItems(controller, tests)) { notifyChanged(); return undefined; }
        return this.pickProfile(profiles, title());
      }).then(profile => {
        if (!profile) return;
        // A picker may remain open while an extension is removed or replaced.
        // Its old profile must not dispatch into a different controller.
        if (retired || !this.getControllers().includes(controller) || !Array.isArray(controller.testRunProfiles) || !controller.testRunProfiles.includes(profile) || !currentItems(controller, tests)) {
          notifyChanged(); return;
        }
        dispatchProfile(profile, `Test run #${this.testRunCounter++}`, tests, controller, timers);
      }, error => { console.error('Test profile picker failed:', error); notifyChanged('picker'); }).finally(() => observer?.dispose());
    }
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { DefaultTestService } = require('@theia/test/lib/browser/test-service');
  const { nls } = require('@theia/core/lib/common/nls');
  installOn(DefaultTestService.prototype, () => nls.localizeByDefault('Pick a test profile to use'));
}
module.exports = { install, installOn, setNotification };
