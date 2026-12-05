// Test item IDs are local to their controller; use the tree's full computed ID
// when carrying UI state across discovery updates.
const { DeltaKind } = require('@theia/test/lib/common/tree-delta');
const { installControllerLifecycle } = require('./test-controller-lifecycle');
exports.installTestTreeState = prototype => {
  const installed = Symbol.for('ynx.test-tree-state');
  if (prototype[installed]) return;
  installControllerLifecycle(prototype);
  // Length and component boundaries are carried by JSON, rather than by
  // slash escaping, which is ambiguous for path-like IDs and nested tests.
  const controllerId = id => JSON.stringify(['controller', id]);
  prototype.computeId = path => JSON.stringify(['test', ...path]);
  const createTestNode = prototype.createTestNode;
  const processDelta = prototype.processDelta;
  prototype.processDelta = function (controller, parent, delta) {
    // Top-level changes target the separately namespaced controller node.
    if (parent === controller && delta.path.length === 1 &&
        (delta.type === DeltaKind.ADDED || delta.type === DeltaKind.REMOVED)) {
      const node = this.getNode(controllerId(controller.id));
      if (node && node.controller === controller && !('testItem' in node)) this.refresh(node);
      else this.logger.warn('delta for unknown test item');
      return;
    }
    return processDelta.call(this, controller, parent, delta);
  };
  prototype.createTestNode = function (controller, parent, test) {
    const previous = this.getNode(this.computeId(this.computePath(controller, test)));
    const result = createTestNode.call(this, controller, parent, test);
    if ('expanded' in result) result.expanded = typeof previous?.expanded === 'boolean' ? previous.expanded : undefined;
    if (previous) {
      result.selected = previous.selected === true;
    }
    return result;
  };
  const createControllerNode = prototype.createControllerNode;
  prototype.createControllerNode = function (parent, controller) {
    const id = controllerId(controller.id);
    const previous = this.getNode(id);
    const result = createControllerNode.call(this, parent, controller);
    result.id = id;
    if (previous) {
      result.expanded = previous.expanded;
      result.selected = previous.selected === true;
    }
    return result;
  };
  Object.defineProperty(prototype, installed, { value: true });
};
