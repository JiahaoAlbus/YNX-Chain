'use strict';
const installed = Symbol.for('ynx.test-profile-selection');
let notify = () => {};
function setNotification(callback) { notify = typeof callback === 'function' ? callback : () => {}; }
function notifyChanged() { try { Promise.resolve(notify()).catch(() => {}); } catch {} }
function installOn(prototype, title) {
  if (prototype[installed]) return;
  prototype.runTestsWithProfile = function (items) {
    const grouped = new Map();
    for (const item of items) {
      const controller = item.controller;
      if (!controller) continue;
      if (!grouped.has(controller)) grouped.set(controller, []);
      grouped.get(controller).push(item);
    }
    for (const [controller, tests] of grouped) {
      this.pickProfile(controller.testRunProfiles, title()).then(profile => {
        if (!profile) return;
        // A picker may remain open while an extension is removed or replaced.
        // Its old profile must not dispatch into a different controller.
        if (!this.getControllers().includes(controller) || !Array.isArray(controller.testRunProfiles) || !controller.testRunProfiles.includes(profile)) {
          notifyChanged(); return;
        }
        profile.run(`Test run #${this.testRunCounter++}`, tests, [], true);
      });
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
