// Test item IDs are local to their controller; use the tree's full computed ID
// when carrying UI state across discovery updates.
const { DeltaKind } = require('@theia/test/lib/common/tree-delta');
exports.installTestTreeState = prototype => {
  const installed = Symbol.for('ynx.test-tree-state');
  if (prototype[installed]) return;
  const createTestNode = prototype.createTestNode;
  const processDelta = prototype.processDelta;
  prototype.processDelta = function (controller, parent, delta) {
    // Controller nodes use the raw controller ID, whereas computeId escapes
    // slashes. Top-level changes must look up the actual controller node.
    if (parent === controller && delta.path.length === 1 &&
        (delta.type === DeltaKind.ADDED || delta.type === DeltaKind.REMOVED)) {
      const node = this.getNode(controller.id);
      if (node && node.controller === controller && !('testItem' in node)) this.refresh(node);
      else this.logger.warn('delta for unknown test item');
      return;
    }
    return processDelta.call(this, controller, parent, delta);
  };
  prototype.createTestNode = function (controller, parent, test) {
    const previous = this.getNode(this.computeId(this.computePath(controller, test)));
    const result = createTestNode.call(this, controller, parent, test);
    if (previous) {
      if ('expanded' in result && typeof previous.expanded === 'boolean') result.expanded = previous.expanded;
      result.selected = previous.selected === true;
    }
    return result;
  };
  const createControllerNode = prototype.createControllerNode;
  prototype.createControllerNode = function (parent, controller) {
    const previous = this.getNode(controller.id);
    const result = createControllerNode.call(this, parent, controller);
    if (previous) {
      result.expanded = previous.expanded;
      result.selected = previous.selected === true;
    }
    return result;
  };
  Object.defineProperty(prototype, installed, { value: true });
};
