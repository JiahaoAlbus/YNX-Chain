const installed = Symbol.for('ynx.debug-variable-fetch');
const valueInstalled = Symbol.for('ynx.debug-variable-empty-value');
const setInstalled = Symbol.for('ynx.debug-variable-ordered-set');
const pendingSets = new WeakMap();
function fixVariableValue(prototype) {
  if (Object.hasOwn(prototype, valueInstalled)) return;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (typeof descriptor?.get !== 'function' || !descriptor.configurable) throw Error('Review the retained debug variable value contract.');
  Object.defineProperty(prototype, 'value', { ...descriptor, get() {
    return this._value === '' ? '' : descriptor.get.call(this);
  } });
  Object.defineProperty(prototype, valueInstalled, { value: true });
}
function fixVariableSet(prototype) {
  if (Object.hasOwn(prototype, setInstalled)) return;
  const original = prototype.setValue;
  if (typeof original !== 'function') throw Error('Review the retained debug variable edit contract.');
  prototype.setValue = function (value) {
    const variable = this, session = this.session, parent = this.parent, reference = parent?.variablesReference;
    const previous = pendingSets.get(variable) || Promise.resolve();
    const operation = previous.then(() => {
      if (variable.session !== session || variable.parent !== parent || parent?.variablesReference !== reference)
        throw Error('The original debug variable changed before its edit was sent.');
      return original.call(variable, value);
    });
    // A rejected write can have reached the adapter. Keep later edits blocked
    // on this instance until a new variables snapshot supplies a fresh object.
    pendingSets.set(variable, operation); void operation.catch(() => {});
    return operation;
  };
  Object.defineProperty(prototype, setInstalled, { value: true });
}
function uniqueVariableIds(items) {
  const seen = new Set();
  return items.filter(item => {
    if (typeof item?.id !== 'string') return true;
    if (seen.has(item.id)) return false;
    seen.add(item.id); return true;
  });
}
function fixNamedVariableFetch(prototype) {
  if (prototype[installed]) return;
  const original = prototype.doResolve;
  prototype.doResolve = async function (...args) {
    // Apple LLDB supplies namedVariables but omits indexedVariables. Its DAP
    // adapter returns the same values for both filters. Upstream resolves named
    // first, then unconditionally indexed, creating duplicate source-tree IDs.
    // Missing counts do not mean zero. An indexed-only filter would silently
    // omit named variables when both counts are absent (or indexed is zero).
    // Fetch the complete non-paged container once; retain indexed pagination.
    if ((this.namedVariables === undefined || this.namedVariables > 0) && (this.indexedVariables === undefined || this.indexedVariables === 0)) {
      const result = [];
      await this.fetch(result);
      return result;
    }
    if (this.namedVariables === undefined && this.indexedVariables > 0) {
      const named = []; await this.fetch(named, 'named');
      return uniqueVariableIds([...named, ...await original.apply(this, args)]);
    }
    // Some adapters ignore either filter. Theia identifies tree nodes by ID,
    // so duplicate results from two requests must not form a refresh cycle.
    return uniqueVariableIds(await original.apply(this, args));
  };
  Object.defineProperty(prototype, installed, { value: true });
}
function install() {
  const { ExpressionContainer, DebugVariable } = require('@theia/debug/lib/browser/console/debug-console-items');
  fixNamedVariableFetch(ExpressionContainer.prototype);
  fixVariableValue(DebugVariable.prototype);
  fixVariableSet(DebugVariable.prototype);
}
module.exports = { fixNamedVariableFetch, fixVariableValue, fixVariableSet, install };
