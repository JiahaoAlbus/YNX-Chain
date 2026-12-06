'use strict';
const installed = Symbol.for('ynx.test-profile-selection');
const identityInstalled = Symbol.for('ynx.test-item-identities');
const itemIdentities = new WeakMap();
const identityCapable = new WeakSet();
const pickers = new WeakMap();
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function notifyChanged(reason = 'changed') { try { Promise.resolve(notify(reason)).catch(() => {}); } catch {} }
function installIdentityOn(prototype) {
  if (prototype[identityInstalled]) return;
  const original = prototype.$notifyDelta;
  if (typeof original !== 'function') throw Error('Review the test item delta contract.');
  prototype.$notifyDelta = function (controllerId, deltas) {
    const controller = this.withController(controllerId);
    const validToken = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
    const rewrite = (list, parent) => {
      const output = [];
      for (const delta of list) {
        if (!Array.isArray(delta?.path)) { output.push(delta); continue; }
        const path = [...parent, ...delta.path], value = delta.value, item = controller.findItem(path), token = value?.__ynxTestItemV1;
        // A full host item with a new receipt represents a new object even
        // when Theia coalesced remove/add into CHANGED. Its full children
        // snapshot already includes changes accumulated in the same batch.
        if (delta.type === 3 && item && validToken(token) && itemIdentities.get(item) !== token &&
            value.id === path.at(-1) && Array.isArray(value.children)) {
          output.push({ type: 2, path: delta.path }, { type: 1, path: delta.path, value });
        } else output.push(Array.isArray(delta.childDeltas) ? { ...delta, childDeltas: rewrite(delta.childDeltas, path) } : delta);
      }
      return output;
    };
    const applied = Array.isArray(deltas) ? rewrite(deltas, []) : deltas;
    const result = original.call(this, controllerId, applied);
    const applyValue = (value, path) => {
      if (!value || typeof value !== 'object') return;
      const item = controller.findItem(path), token = value.__ynxTestItemV1;
      if (item) {
        if (validToken(token)) { itemIdentities.set(item, token); identityCapable.add(controller); }
        else if (Object.hasOwn(value, 'id')) itemIdentities.delete(item);
      }
      if (Array.isArray(value.children)) for (const child of value.children) if (typeof child?.id === 'string') applyValue(child, [...path, child.id]);
    };
    const applyDelta = (delta, parent) => {
      if (!Array.isArray(delta?.path)) return;
      if (delta.__ynxTestProtocol === 1) identityCapable.add(controller);
      const path = [...parent, ...delta.path]; applyValue(delta.value, path);
      if (Array.isArray(delta.childDeltas)) for (const child of delta.childDeltas) applyDelta(child, path);
    };
    if (Array.isArray(applied)) for (const delta of applied) applyDelta(delta, []);
    return result;
  };
  const changed = prototype.$notifyTestStateChanged, ended = prototype.$notifyTestRunEnded, warned = new WeakMap();
  if (typeof changed === 'function') prototype.$notifyTestStateChanged = function (controllerId, runId, states, output) {
    const controller = this.withController(controllerId); let stale = false;
    const belongs = value => {
      if (!Object.hasOwn(value, '__ynxTestItemV1')) return true; // Legacy host.
      const item = Array.isArray(value.itemPath) && controller.findItem(value.itemPath);
      const valid = !!item && itemIdentities.get(item) === value.__ynxTestItemV1;
      if (!valid) stale = true;
      return valid;
    };
    const safeStates = states.filter(belongs), safeOutput = output.map(value => {
      if (belongs(value)) return value;
      const retained = { ...value }; delete retained.itemPath; delete retained.location; return retained;
    });
    const result = changed.call(this, controllerId, runId, safeStates, safeOutput);
    if (stale) {
      let runs = warned.get(this); if (!runs) { runs = new Set(); warned.set(this, runs); }
      const key = JSON.stringify([controllerId, runId]);
      if (!runs.has(key) && runs.size < 256) { runs.add(key); notifyChanged('result-stale'); }
    }
    return result;
  };
  if (typeof ended === 'function') prototype.$notifyTestRunEnded = function (controllerId, runId) {
    try { return ended.call(this, controllerId, runId); }
    finally { warned.get(this)?.delete(JSON.stringify([controllerId, runId])); }
  };
  Object.defineProperty(prototype, identityInstalled, { value: true });
}
function captureIdentities(items, controller) {
  const values = items.map(item => itemIdentities.get(item));
  return values.every(value => value === undefined) && !identityCapable.has(controller) ? undefined : values;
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
    const identities = captureIdentities(items, controller);
    const profiles = controller.testRunProfiles.filter(profile => profile.kind === profileKind);
    let profile, retired = false, observer;
    try {
      if (!this.getControllers().includes(controller)) { notifyChanged(); return; }
      if (!profiles.length) { notifyChanged(currentItems(controller, items) ? 'no-profile' : 'changed'); return; }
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
      const identities = captureIdentities(tests, controller);
      let retired = false;
      const observer = this.onControllersChanged?.(delta => {
        if ((delta.removed || []).some(removed => removed === controller || removed === controller.id)) retired = true;
      });
      const profiles = Array.from(controller.testRunProfiles);
      queuePicker(this, () => {
        if (retired || !this.getControllers().includes(controller) || !currentItems(controller, tests)) { notifyChanged(); return undefined; }
        if (!profiles.length) { notifyChanged('no-profile'); return undefined; }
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
