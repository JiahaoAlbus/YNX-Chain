const installed = Symbol.for('ynx.debug-variable-fetch');
const valueInstalled = Symbol.for('ynx.debug-variable-empty-value');
const setInstalled = Symbol.for('ynx.debug-variable-ordered-set');
const pendingSets = new WeakMap(), sessionSets = new WeakMap();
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
    const variable = this, session = this.session, parent = this.parent, reference = parent?.variablesReference, name = this.name;
    // DAP setVariable addresses a name in a parent reference within one
    // session. Refreshing the tree creates new objects for that same target.
    const shared = session && (typeof session === 'object' || typeof session === 'function') && Number.isSafeInteger(reference) && reference > 0 && typeof name === 'string';
    let entries, key, state;
    if (shared) {
      entries = sessionSets.get(session); if (!entries) { entries = new Map(); sessionSets.set(session, entries); }
      key = JSON.stringify([reference, name]); state = entries.get(key);
    } else state = pendingSets.get(variable);
    if (!state) {
      state = { tail: Promise.resolve(), uncertain: false, owner: variable };
      if (shared) entries.set(key, state); else pendingSets.set(variable, state);
    }
    // A newly constructed variable can be from a later pause, where DAP may
    // reuse the same numeric reference. It must not queue a new side effect
    // behind an unresolved edit from an older snapshot.
    if (state.owner !== variable) {
      if (state.uncertain) return state.tail;
      return Promise.reject(Error('An earlier edit is pending; refresh the debug variable before retrying.'));
    }
    const operation = state.tail.then(async () => {
      if (variable.session !== session || variable.parent !== parent || parent?.variablesReference !== reference || variable.name !== name)
        throw Error('The original debug variable changed before its edit was sent.');
      if (value === variable.value || !session) return;
      try { await original.call(variable, value); }
      catch (error) { state.uncertain = true; throw error; }
    });
    state.tail = operation;
    // Failed adapter writes may already have taken effect. Preserve the failed
    // tail for the lifetime of this session rather than replaying across a
    // refreshed variable object; successful target queues are discarded.
    void operation.then(() => {
      if (state.tail !== operation || state.uncertain) return;
      if (shared) { entries.delete(key); if (!entries.size) sessionSets.delete(session); }
      else pendingSets.delete(variable);
    }, () => {
      if (state.tail !== operation || state.uncertain) return;
      if (shared) { entries.delete(key); if (!entries.size) sessionSets.delete(session); }
      else pendingSets.delete(variable);
    });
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
