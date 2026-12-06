'use strict';
const installed = Symbol.for('ynx.test-profile-selection');
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function notifyChanged() { try { Promise.resolve(notify()).catch(() => {}); } catch {} }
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
function installOn(prototype, title) {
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
          profile = await this.pickProfile(profiles, title());
        }
      }
      if (!profile) return;
      if (retired || !this.getControllers().includes(controller) || !controller.testRunProfiles.includes(profile) || profile.kind !== profileKind || !currentItems(controller, items)) {
        notifyChanged(); return;
      }
      profile.run(`Test run #${this.testRunCounter++}`, items, [], true);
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
      this.pickProfile(controller.testRunProfiles, title()).then(profile => {
        if (!profile) return;
        // A picker may remain open while an extension is removed or replaced.
        // Its old profile must not dispatch into a different controller.
        if (retired || !this.getControllers().includes(controller) || !Array.isArray(controller.testRunProfiles) || !controller.testRunProfiles.includes(profile) || !currentItems(controller, tests)) {
          notifyChanged(); return;
        }
        profile.run(`Test run #${this.testRunCounter++}`, tests, [], true);
      }).finally(() => observer?.dispose());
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
