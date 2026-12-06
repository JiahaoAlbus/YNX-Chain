'use strict';
const installed = Symbol.for('ynx.test-run-restoration');
function installOn(prototype) {
  if (prototype[installed]) return;
  const addRun = prototype.addRun;
  if (typeof addRun !== 'function') throw Error('Review the test run restoration contract.');
  prototype.addRun = function (run) {
    // A controller can reconnect with the same retained run objects. Reusing
    // the original node preserves selection and avoids orphaning listeners.
    if (this.runs.has(run)) return;
    const result = addRun.call(this, run);
    const info = this.runs.get(run);
    // A run restored with existing results does not receive the "first test"
    // event that normally makes its node expandable.
    if (info?.tests.size && info.node.expanded === undefined) info.node.expanded = true;
    return result;
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { TestRunTree } = require('@theia/test/lib/browser/view/test-run-widget');
  installOn(TestRunTree.prototype);
}
module.exports = { install, installOn };
