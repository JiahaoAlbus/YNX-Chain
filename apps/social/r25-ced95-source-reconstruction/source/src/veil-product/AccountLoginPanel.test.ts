import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {AccountLoginGate} from './accountLogin';
import type {AccountEntryCase} from './accountEntry';

// Real panel handlers and real retained-attempt gate. Only rendering and native
// public results are controlled here; this does not supply runtime authority.
function panel(options: {original?: unknown; holdRead?: boolean} = {}) {
  const calls: string[] = [];
  let reads = 0, finishRead: ((value: unknown) => void) | null = null;
  const absent = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'};
  let original: unknown = options.original ?? absent;
  const gate = new AccountLoginGate(async () => ({
    beginAccountLogin: async intent => {calls.push(`begin:${intent}`); return {status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    observeAccountLogin: async () => {calls.push('observe'); return {status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    cancelAccountLogin: async () => {calls.push('cancel'); return {status: 'CANCELLED', deviceAuthorization: 'REQUIRED'};},
    readAccountLoginOriginal: async () => {reads++; return options.holdRead ? new Promise(resolve => {finishRead = resolve;}) : original;},
  }));
  const slots: any[] = [], effects: Array<() => void> = [];
  const listeners = new Set<(state: string) => void>();
  let cursor = 0, tree: any;
  const react = {
    createElement(type: any, props: any, ...children: any[]) {return {type, props: {...props, children}};},
    useState(initial: any) {const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (value: any) => {slots[index] = typeof value === 'function' ? value(slots[index]) : value;}];},
    useRef(initial: any) {const index = cursor++; return slots[index] ??= {current: initial};},
    useSyncExternalStore(_subscribe: any, read: any) {return read();},
    useEffect(effect: () => void, deps: any[]) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        const entry = {deps, cleanup: undefined as unknown}; slots[index] = entry;
        effects.push(() => {if (typeof previous?.cleanup === 'function') previous.cleanup(); entry.cleanup = effect();});
      }
    },
  };
  const appState = {currentState: 'active', addEventListener: (_event: string, callback: (state: string) => void) => {listeners.add(callback); return {remove() {listeners.delete(callback);}};}};
  const require = createRequire(import.meta.url);
  const imports = (id: string): any => {
    if (id === 'react') return react;
    if (id === 'react-native') return {AppState: appState, Pressable: 'Pressable', Text: 'Text', View: 'View'};
    if (id === './accountLogin') return {accountLoginGate: gate};
    if (id === './useProductTheme') return {useProductTheme: () => ({styles: {}, colors: {}})};
    return require(id);
  };
  const compiled = ts.transpileModule(readFileSync(new URL('./AccountLoginPanel.tsx', import.meta.url), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true, target: ts.ScriptTarget.ES2022}}).outputText;
  const module = {exports: {} as any};
  new Function('require', 'module', 'exports', compiled)(imports, module, module.exports);
  let props = {intent: 'newIdentityFirstDevice' as AccountEntryCase, locale: 'en', disabled: false};
  const render = (next: Partial<typeof props> = {}) => {props = {...props, ...next}; cursor = 0; tree = module.exports.AccountLoginPanel(props); for (const effect of effects.splice(0)) effect();};
  const all = (root = tree): any[] => Array.isArray(root) ? root.flatMap(child => all(child ?? null)) : !root || typeof root !== 'object' ? [] : [root, ...all(root.props?.children ?? [])];
  const control = (label: string) => {const found = all().find(node => node.props?.accessibilityLabel === label); assert.ok(found, label); return found;};
  const tick = async () => {for (let i = 0; i < 16; i++) await Promise.resolve(); render();};
  render();
  return {calls, gate, render, control, tick,
    all,
    reads: () => reads,
    original: (value: unknown) => {original = value;},
    finishRead: (value: unknown) => {assert.ok(finishRead); finishRead(value);},
    background: () => {appState.currentState = 'background';},
    unmount: () => {for (const slot of slots) if (typeof slot?.cleanup === 'function') slot.cleanup();},
    foregroundCallback: () => [...listeners][0]!,
  };
}

test('stale login begin cannot dispatch after disable, background or unmount', async () => {
  for (const boundary of ['disabled', 'background', 'unmount'] as const) {
    const ui = panel(); await ui.tick(); const oldBegin = ui.control('Create account');
    if (boundary === 'disabled') ui.render({disabled: true});
    else if (boundary === 'background') ui.background();
    else ui.unmount();
    oldBegin.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls, [], boundary);
    assert.equal(ui.gate.getSnapshot().intent, null, boundary);
    assert.equal(ui.gate.isPending(), false, boundary);
  }
});

test('disabled or unmounted login controls retain the original instead of cancelling it', async () => {
  for (const boundary of ['disabled', 'unmount'] as const) {
    const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
    const oldCancel = ui.control('Cancel sign-in');
    if (boundary === 'disabled') ui.render({disabled: true}); else ui.unmount();
    oldCancel.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls, ['begin:A']);
    assert.equal(ui.gate.getSnapshot().status, 'AWAIT_CALLBACK');
    assert.equal(ui.gate.getSnapshot().intent, 'newIdentityFirstDevice');
  }
});

test('current foreground controls observe and cancel only their retained login', async () => {
  const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
  ui.control('Check sign-in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A', 'observe']);
  ui.control('Cancel sign-in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A', 'observe', 'cancel']);
  assert.equal(ui.gate.getSnapshot().status, 'CANCELLED');
  assert.equal(ui.gate.getSnapshot().intent, 'newIdentityFirstDevice');
});

test('a begin from a previously selected case cannot start that case after the selection changes', async () => {
  const ui = panel(); await ui.tick(); const oldBegin = ui.control('Create account');
  ui.render({intent: 'existingIdentityAddDevice'}); oldBegin.props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.gate.getSnapshot().intent, null);
  ui.control('Sign in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:B']);
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
});

test('an old foreground notification cannot observe after the panel unmounts', async () => {
  const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
  const oldForeground = ui.foregroundCallback(); ui.unmount(); oldForeground('active'); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A']);
});

const retained = (originalCase = 'B', status = 'AWAIT_CALLBACK') => ({version: 1, scope: 'PROCESS', originalState: 'RETAINED', originalCase, status, deviceAuthorization: 'REQUIRED'});

test('a fresh panel recovers the actual retained case on mount without beginning or cancelling', async () => {
  const ui = panel({original: retained()}); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
  assert.equal(ui.gate.getSnapshot().originalState, 'RETAINED');
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.all().some(node => node.props?.accessibilityLabel === 'Create account'), false);
  assert.equal(ui.control('Continue sign-in').props.disabled, true);
  ui.foregroundCallback()('active'); await ui.tick();
  assert.deepEqual(ui.calls, ['observe']);
  assert.equal(ui.reads(), 1, 'Foreground observes the same retained attempt');
});

test('a pending readonly login query disables begin and retains the same native query', async () => {
  const ui = panel({holdRead: true}); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.control('Create account').props.disabled, true);
  ui.control('Create account').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, []);
  ui.finishRead(retained('C', 'CLOSED')); await ui.tick();
  assert.equal(ui.gate.getSnapshot().intent, 'restoreIdentity');
  assert.equal(ui.gate.getSnapshot().status, 'CLOSED');
  assert.equal(ui.reads(), 1);
  assert.deepEqual(ui.calls, []);
});

test('an unavailable readonly login query offers recheck and never claims absence or starts login', async () => {
  const ui = panel({original: {version: 1, scope: 'PROCESS', originalState: 'UNAVAILABLE', originalCase: null, status: 'CLOSED', deviceAuthorization: 'REQUIRED'}}); await ui.tick();
  assert.equal(ui.gate.getSnapshot().originalState, 'UNAVAILABLE');
  assert.equal(ui.control('Create account').props.disabled, true);
  ui.original(retained('D', 'CANCELLED')); await ui.tick();
  await (async () => {ui.control('Check saved sign-in').props.onPress(); await ui.tick();})();
  assert.equal(ui.reads(), 2);
  assert.equal(ui.gate.getSnapshot().intent, 'revokedDeviceAttempt');
  assert.equal(ui.gate.getSnapshot().status, 'CANCELLED');
  assert.deepEqual(ui.calls, []);
});

test('actual process-local absence enables one explicit begin without a false unavailable-build message', async () => {
  const ui = panel(); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.gate.getSnapshot().originalState, 'ABSENT');
  assert.equal(ui.control('Create account').props.disabled, false);
  assert.equal(ui.all().some(node => node.type === 'Text' && node.props.children.includes('Secure sign-in is not available in this build.')), false);
  ui.control('Create account').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A']);
});
