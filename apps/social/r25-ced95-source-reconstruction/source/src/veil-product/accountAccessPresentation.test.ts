import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {AccountLoginGate, signInCheckPending} from './accountLogin';
import type {AccountEntryCase} from './accountEntry';

// Real production panel and gate. PUBLIC native replies and hook events only;
// this is not a native/browser sign-in or a device approval.
function panel(original: unknown = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'}) {
  let begins = 0, reads = 0, observes = 0, cancels = 0;
  const gate = new AccountLoginGate(async () => ({
    async readAccountLoginOriginal() {reads++; return original;},
    async beginAccountLogin() {begins++; return {status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    async observeAccountLogin() {observes++; return {status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    async cancelAccountLogin() {cancels++; return {status: 'CANCELLED', deviceAuthorization: 'REQUIRED'};},
  }));
  const slots: any[] = [], effects: Array<() => void> = [];
  let cursor = 0, dirty = false;
  const react = {
    createElement(type: unknown, props: unknown, ...children: unknown[]) {return {type, props: {...props as object, children}};},
    useRef(value: unknown) {const i = cursor++; return slots[i] ??= {current: value};},
    useState(initial: unknown) {const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (value: unknown) => {slots[i] = value; dirty = true;}];},
    useSyncExternalStore(_subscribe: unknown, read: () => unknown) {return read();},
    useEffect(callback: () => unknown, deps: unknown[]) {
      const i = cursor++, previous = slots[i];
      if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
        const state = {deps, cleanup: undefined as unknown}; slots[i] = state;
        effects.push(() => {if (typeof previous?.cleanup === 'function') previous.cleanup(); state.cleanup = callback();});
      }
    },
  };
  const appState = {currentState: 'active', addEventListener: () => ({remove() {}})};
  const compiled = ts.transpileModule(readFileSync(new URL('./AccountLoginPanel.tsx', import.meta.url), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true}}).outputText;
  const module = {exports: {} as any};
  const imports = (name: string) => {
    if (name === 'react') return react;
    if (name === 'react-native') return {AppState: appState, Pressable: 'Pressable', Text: 'Text', View: 'View'};
    if (name === './accountLogin') return {accountLoginGate: gate, signInCheckPending};
    if (name === './copy') return {productCopy: (_locale: string, key: string) => key};
    if (name === './useProductTheme') return {useProductTheme: () => ({styles: {}, colors: {}})};
    throw new Error(`unexpected import ${name}`);
  };
  new Function('require', 'module', 'exports', compiled)(imports, module, module.exports);
  let props = {intent: 'newIdentityFirstDevice' as AccountEntryCase, locale: 'en', disabled: false, controlsVisible: false};
  let tree: any;
  const render = (update: Partial<typeof props> = {}) => {
    props = {...props, ...update};
    for (let pass = 0; pass < 8; pass++) {
      cursor = 0; dirty = false; tree = module.exports.AccountLoginPanel(props);
      for (const effect of effects.splice(0)) effect();
      if (!dirty) break;
    }
  };
  const all = (predicate: (node: any) => boolean, node = tree): any[] => {
    if (Array.isArray(node)) return node.flatMap(child => all(predicate, child ?? null));
    if (!node || typeof node !== 'object') return [];
    return [...predicate(node) ? [node] : [], ...all(predicate, node.props?.children ?? [])];
  };
  const control = (label: string) => {const result = all(node => node.props?.accessibilityLabel === label)[0]; assert.ok(result, label); return result;};
  const tick = async () => {for (let i = 0; i < 16; i++) await Promise.resolve(); render();};
  render();
  return {render, tick, gate, control, all, appState, counts: () => ({begins, reads, observes, cancels}), tree: () => tree,
    unmount() {for (const slot of slots) if (typeof slot?.cleanup === 'function') slot.cleanup();},
  };
}

test('welcome observer reads the original once without showing controls or beginning login', async () => {
  const ui = panel(); await ui.tick();
  assert.equal(ui.tree(), null); assert.equal(ui.gate.getSnapshot().originalState, 'ABSENT');
  assert.deepEqual(ui.counts(), {begins: 0, reads: 1, observes: 0, cancels: 0});
  ui.render({controlsVisible: true}); ui.render({controlsVisible: false}); await ui.tick();
  assert.deepEqual(ui.counts(), {begins: 0, reads: 1, observes: 0, cancels: 0});
});
test('a hidden former begin callback cannot start login; a new explicit visible click can', async () => {
  const ui = panel(); await ui.tick(); ui.render({controlsVisible: true});
  const oldClick = ui.control('Create account').props.onPress;
  ui.render({controlsVisible: false}); oldClick(); await ui.tick(); assert.equal(ui.counts().begins, 0);
  ui.render({controlsVisible: true}); ui.control('Create account').props.onPress(); await ui.tick();
  assert.equal(ui.counts().begins, 1); assert.equal(ui.gate.getSnapshot().status, 'AWAIT_CALLBACK');
});
test('retained storage login association survives page changes without a second begin', async () => {
  const ui = panel({version: 1, scope: 'NATIVE_STORAGE', originalState: 'RETAINED', originalCase: 'B', status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'});
  await ui.tick(); ui.render({intent: 'existingIdentityAddDevice', controlsVisible: true});
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice'); assert.equal(ui.control('Continue sign-in').props.disabled, false);
  ui.render({controlsVisible: false}); ui.render({controlsVisible: true}); await ui.tick();
  assert.equal(ui.counts().begins, 0); assert.equal(ui.counts().reads, 1);
});
test('cancelled retained login cannot resume or begin when its page is reopened', async () => {
  const ui = panel({version: 1, scope: 'PROCESS', originalState: 'RETAINED', originalCase: 'A', status: 'CANCELLED', deviceAuthorization: 'REQUIRED'});
  await ui.tick(); ui.render({controlsVisible: true}); const resume = ui.control('Continue sign-in');
  assert.equal(resume.props.disabled, true); resume.props.onPress(); await ui.tick();
  assert.equal(ui.counts().begins, 0); assert.equal(ui.counts().observes, 0);
});
test('an old intent callback cannot begin after the visible entry intent changes', async () => {
  const ui = panel(); await ui.tick(); ui.render({controlsVisible: true}); const oldClick = ui.control('Create account').props.onPress;
  ui.render({intent: 'existingIdentityAddDevice'}); oldClick(); await ui.tick();
  assert.equal(ui.counts().begins, 0); ui.control('Sign in').props.onPress(); await ui.tick();
  assert.equal(ui.counts().begins, 1); assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
});
test('unmounted or background controls do not start login or cancel the original', async () => {
  const ui = panel(); await ui.tick(); ui.render({controlsVisible: true}); const click = ui.control('Create account').props.onPress;
  ui.appState.currentState = 'background'; click(); await ui.tick(); assert.equal(ui.counts().begins, 0);
  ui.appState.currentState = 'active'; ui.unmount(); click(); await ui.tick();
  assert.equal(ui.counts().begins, 0); assert.equal(ui.counts().cancels, 0);
});
