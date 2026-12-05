const installed = Symbol.for('ynx.debug-variable-fetch');
const valueInstalled = Symbol.for('ynx.debug-variable-empty-value');
const setInstalled = Symbol.for('ynx.debug-variable-ordered-set');
const dialogInstalled = Symbol.for('ynx.debug-variable-edit-dialog');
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
    const variable = this, session = this.session, parent = this.parent, reference = parent?.variablesReference, name = this.name, frame = session?.currentFrame, thread = session?.currentThread, debugState = session?.state;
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
      return Promise.reject(Object.assign(Error('An earlier edit is pending; refresh the debug variable before retrying.'), { code: 'YNX_DEBUG_EDIT_PENDING' }));
    }
    const operation = state.tail.then(async () => {
      const current = () => variable.session === session && variable.parent === parent && parent?.variablesReference === reference && variable.name === name && session?.currentFrame === frame && session?.currentThread === thread && session?.state === debugState;
      if (!current()) throw Object.assign(Error('The original debug variable changed before its edit was sent.'), { code: 'YNX_DEBUG_EDIT_CHANGED' });
      if (value === variable.value || !session) return;
      let listener, contextChanged = false;
      try {
        // A context may change away and back while a request is pending. The
        // original session's change event makes that transition observable.
        if (typeof session.onDidChange === 'function') listener = session.onDidChange(() => {
          try { if (!current()) contextChanged = true; } catch { contextChanged = true; }
        });
        const response = await session.sendRequest('setVariable', { variablesReference: reference, name, value });
        if (contextChanged || !current()) throw Error('The original debug variable changed while its edit was in flight.');
        listener?.dispose(); listener = undefined;
        if (!current()) throw Error('The original debug variable changed while its edit was in flight.');
        const body = response?.body;
        const nextValue = body?.value, nextType = body?.type, nextReference = body?.variablesReference, nextNamed = body?.namedVariables, nextIndexed = body?.indexedVariables;
        const validCount = count => count === undefined || Number.isSafeInteger(count) && count >= 0;
        // A malformed response does not prove whether the adapter applied the
        // edit. Validate the whole snapshot before changing the visible value
        // or allowing another request for this target.
        if (typeof nextValue !== 'string' || nextType !== undefined && typeof nextType !== 'string' || !validCount(nextReference) || !validCount(nextNamed) || !validCount(nextIndexed))
          throw Error('The debug adapter returned an invalid edit acknowledgement.');
        variable._value = nextValue; variable._type = nextType;
        variable.variablesReference = nextReference ?? 0;
        variable.namedVariables = nextNamed; variable.indexedVariables = nextIndexed;
        variable.elements = undefined; session.fireDidChange();
      } catch (error) { state.uncertain = true; throw error; }
      finally { try { listener?.dispose(); } catch { /* Preserve the original outcome. */ } }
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
function fixVariableDialog(prototype, { SingleTextInputDialog, nls, formatMessage }) {
  if (Object.hasOwn(prototype, dialogInstalled)) return;
  if (typeof prototype.open !== 'function' || typeof SingleTextInputDialog !== 'function' || typeof nls?.localize !== 'function' || typeof nls?.localizeByDefault !== 'function' || typeof formatMessage !== 'function')
    throw Error('Review the retained debug variable dialog contract.');
  prototype.open = async function () {
    if (!this.supportSetVariable || this.readOnly) return;
    const session = this.session, parent = this.parent, reference = parent?.variablesReference, name = this.name, frame = session?.currentFrame, thread = session?.currentThread, debugState = session?.state;
    const current = () => this.session === session && this.parent === parent && parent?.variablesReference === reference && this.name === name && session?.currentFrame === frame && session?.currentThread === thread && session?.state === debugState;
    let contextChanged = false;
    const listener = typeof session?.onDidChange === 'function' ? session.onDidChange(() => {
      try { if (!current()) contextChanged = true; } catch { contextChanged = true; }
    }) : undefined;
    try {
      const input = new SingleTextInputDialog({
        title: nls.localize('theia/debug/debugVariableInput', 'Set {0} Value', this.name),
        initialValue: this.value,
        placeholder: nls.localizeByDefault('Value'),
        validate: async (value, mode) => {
          if (!value) return false;
          if (mode !== 'open') return true;
          if (contextChanged || !current()) return nls.localize('ynx/debug/editChanged', 'The debug context changed before this edit was sent. Refresh the variable before retrying.');
          try {
            // setValue verifies its original context before applying the DAP
            // response. Its change notification may then refresh the frame.
            await this.setValue(value);
            return true;
          }
          catch (error) {
            if (error?.code === 'YNX_DEBUG_EDIT_PENDING') return nls.localize('ynx/debug/editPending', 'An earlier edit is still pending. Wait, then refresh the variable before retrying.');
            if (error?.code === 'YNX_DEBUG_EDIT_CHANGED') return nls.localize('ynx/debug/editChanged', 'The debug context changed before this edit was sent. Refresh the variable before retrying.');
            let detail = '';
            if (error?.body?.error?.showUser && typeof error.body.error.format === 'string') {
              try { detail = String(formatMessage(error.body.error.format, error.body.error.variables)).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 512); } catch { /* Keep the original outcome unknown. */ }
            }
            const message = nls.localize('ynx/debug/editUnknown', 'The edit could not be confirmed and may have been applied. Review the original debug session; it was not retried.');
            return detail ? detail + ' ' + message : message;
          }
        },
      });
      await input.open();
    } finally { listener?.dispose(); }
  };
  Object.defineProperty(prototype, dialogInstalled, { value: true });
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
  fixVariableDialog(DebugVariable.prototype, { SingleTextInputDialog: require('@theia/core/lib/browser').SingleTextInputDialog, nls: require('@theia/core').nls, formatMessage: require('@theia/debug/lib/browser/debug-session').formatMessage });
}
module.exports = { fixNamedVariableFetch, fixVariableValue, fixVariableSet, fixVariableDialog, install };
