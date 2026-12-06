'use strict';
const installed = Symbol.for('ynx.test-profile-selection');
const identityInstalled = Symbol.for('ynx.test-item-identities');
const itemIdentities = new WeakMap();
const pickers = new WeakMap();
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function notifyChanged(reason = 'changed') { try { Promise.resolve(notify(reason)).catch(() => {}); } catch {} }
function installIdentityOn(prototype) {
  if (prototype[identityInstalled]) return;
  const original = prototype.$notifyDelta;
  if (typeof original !== 'function') throw Error('Review the test item delta contract.');
  prototype.$notifyDelta = function (controllerId, deltas) {
    const result = original.call(this, controllerId, deltas), controller = this.withController(controllerId);
    const applyValue = (value, path) => {
      if (!value || typeof value !== 'object') return;
      const item = controller.findItem(path), token = value.__ynxTestItemV1;
      if (item) {
        if (typeof token === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)) itemIdentities.set(item, token);
        else if (Object.hasOwn(value, 'id')) itemIdentities.delete(item);
      }
      if (Array.isArray(value.children)) for (const child of value.children) if (typeof child?.id === 'string') applyValue(child, [...path, child.id]);
    };
    const applyDelta = (delta, parent) => {
      if (!Array.isArray(delta?.path)) return;
      const path = [...parent, ...delta.path]; applyValue(delta.value, path);
      if (Array.isArray(delta.childDeltas)) for (const child of delta.childDeltas) applyDelta(child, path);
    };
    if (Array.isArray(deltas)) for (const delta of deltas) applyDelta(delta, []);
    return result;
  };
  Object.defineProperty(prototype, identityInstalled, { value: true });
}
function captureIdentities(items) {
  const values = items.map(item => itemIdentities.get(item));
  return values.every(value => value === undefined) ? undefined : values;
}
function sameIdentities(items, values) {
  return items.every((item, index) => itemIdentities.get(item) === values?.[index]);
}
function dispatchProfile(profile, name, tests, controller, timers, identities) {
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
        if (key === '$onRunControllerTests') return (...args) => {
          if (identities) {
            if (!Array.isArray(args[0]) || args[0].length !== 1) throw Error('Original test request cannot be identified.');
            const request = args[0][0];
            if (request?.controllerId !== controller.id || request.profileId !== profile.id || !Array.isArray(request.includedTests) || request.includedTests.length !== tests.length || !sameIdentities(tests, identities)) throw Error('Original test selection changed.');
            const includedTests = request.includedTests.map((path, index) => {
              if (!Array.isArray(path) || JSON.stringify(path) !== JSON.stringify(tests[index].path) || !identities[index]) throw Error('Original test selection cannot be identified.');
              return [...path, { __ynxTestItemV1: identities[index] }];
            });
            args[0] = [{ ...request, includedTests }];
          }
          return observe(Reflect.apply(value, target, args));
        };
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    } else if (identities) { notifyChanged(); return; }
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
    const identities = captureIdentities(items);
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
      if (retired || !this.getControllers().includes(controller) || !controller.testRunProfiles.includes(profile) || profile.kind !== profileKind || !currentItems(controller, items) || !sameIdentities(items, identities) || identities?.some(value => !value)) {
        notifyChanged(); return;
      }
      dispatchProfile(profile, `Test run #${this.testRunCounter++}`, items, controller, timers, identities);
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
      const identities = captureIdentities(tests);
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
        if (retired || !this.getControllers().includes(controller) || !Array.isArray(controller.testRunProfiles) || !controller.testRunProfiles.includes(profile) || !currentItems(controller, tests) || !sameIdentities(tests, identities) || identities?.some(value => !value)) {
          notifyChanged(); return;
        }
        dispatchProfile(profile, `Test run #${this.testRunCounter++}`, tests, controller, timers, identities);
      }, error => { console.error('Test profile picker failed:', error); notifyChanged('picker'); }).finally(() => observer?.dispose());
    }
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { DefaultTestService } = require('@theia/test/lib/browser/test-service');
  const { TestingMainImpl } = require('@theia/plugin-ext/lib/main/browser/test-main');
  const { nls } = require('@theia/core/lib/common/nls');
  installOn(DefaultTestService.prototype, () => nls.localizeByDefault('Pick a test profile to use'));
  installIdentityOn(TestingMainImpl.prototype);
}
module.exports = { install, installOn, installIdentityOn, setNotification };
