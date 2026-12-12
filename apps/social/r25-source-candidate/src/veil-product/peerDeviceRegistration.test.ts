import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {FirstDeviceChallengeGate, challengeCopy} from './firstDeviceChallenge';
import {FirstDeviceEnrollmentGate, type EnrollmentStatus} from './firstDeviceEnrollment';
import {PeerDeviceRegistrationController} from './peerDeviceRegistration';

// PUBLIC Native projections only. These verify the real client gates/panel;
// they are not Native proof verification, device approval or installed J0.
function fixture(initial: EnrollmentStatus = 'CHALLENGE_REQUIRED') {
  let status = initial, ready = true;
  let beginReply: (() => Promise<unknown>) | null = null;
  let prepareStatus: EnrollmentStatus = 'ENROLLMENT_PENDING';
  const calls = {begin: 0, prepare: 0, cancel: 0, challengeRead: 0, enrollmentRead: 0, invalidations: 0};
  const projection = () => ({status, nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'});
  const challenge = new FirstDeviceChallengeGate(async () => ({
    async beginFirstDeviceChallenge() { calls.begin++; if (beginReply) return beginReply(); status = 'CHALLENGE_ISSUED_UNVERIFIED'; return projection(); },
    async observeFirstDeviceChallenge() { calls.challengeRead++; return projection(); },
    async cancelFirstDeviceChallenge() { calls.cancel++; status = 'CHALLENGE_CANCELED'; return projection(); },
  }), () => ready ? null : 'LOCAL_KEYS_REQUIRED');
  const enrollment = new FirstDeviceEnrollmentGate(async () => ({
    async prepareFirstDeviceEnrollment() { calls.prepare++; status = prepareStatus; return projection(); },
    async observeFirstDeviceEnrollment() { calls.enrollmentRead++; return projection(); },
  }), () => { calls.invalidations++; });
  const controller = new PeerDeviceRegistrationController(challenge, enrollment);
  return {challenge, enrollment, controller, calls, projection,
    setReady(value: boolean) { ready = value; }, setStatus(value: EnrollmentStatus) { status = value; },
    setPrepareStatus(value: EnrollmentStatus) { prepareStatus = value; },
    setBeginReply(value: () => Promise<unknown>) { beginReply = value; },
  };
}

test('T-P02-01 observation and login alone never initiate Native registration', async () => {
  const x = fixture(); x.setReady(false);
  await x.controller.observeOriginal();
  assert.equal(x.controller.getSnapshot().action, null);
  await x.controller.registerPeerDevice('challenge');
  assert.equal(x.calls.begin, 0); assert.equal(x.calls.prepare, 0);
  x.setReady(true);
  assert.equal(x.controller.getSnapshot().action, 'challenge');
});

test('T-P02-01 one normal action advances challenge then explicit registration without auto approval', async () => {
  const x = fixture(); await x.controller.observeOriginal();
  await x.controller.registerPeerDevice('challenge');
  assert.equal(x.calls.begin, 1); assert.equal(x.calls.prepare, 0);
  assert.equal(x.controller.getSnapshot().action, 'enroll');
  // A formerly rendered first-stage callback cannot authorize the next stage.
  await x.controller.registerPeerDevice('challenge');
  assert.equal(x.calls.begin, 1); assert.equal(x.calls.prepare, 0);
  const result = await x.controller.registerPeerDevice('enroll');
  assert.deepEqual(result, {status: 'ENROLLMENT_PENDING', nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'});
  assert.equal(x.calls.prepare, 1); assert.equal(x.controller.getSnapshot().action, null);
  await x.controller.registerPeerDevice('enroll');
  assert.equal(x.calls.prepare, 1);
});

test('T-P02-01 repeated presses, observation and cancel join one physical pending call', async () => {
  const x = fixture(); await x.controller.observeOriginal();
  let release!: (value: unknown) => void;
  x.setBeginReply(() => new Promise(resolve => { release = resolve; }));
  const first = x.controller.registerPeerDevice('challenge');
  assert.equal(first, x.controller.registerPeerDevice('challenge'));
  assert.equal(first, x.controller.observeOriginal());
  assert.equal(first, x.controller.cancelOriginal());
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(x.calls.begin, 1); assert.equal(x.calls.cancel, 0); assert.equal(x.calls.prepare, 0);
  x.setStatus('CHALLENGE_ISSUED_UNVERIFIED'); release(x.projection()); await first;
  assert.equal(x.controller.getSnapshot().pending, false);
  assert.equal(x.controller.getSnapshot().action, 'enroll');
});

test('T-P02-01 cancellation dominates an older issued enrollment and blocks stale prepare', async () => {
  const x = fixture(); await x.controller.observeOriginal(); await x.controller.registerPeerDevice('challenge');
  await x.controller.cancelOriginal();
  assert.equal(x.controller.getSnapshot().status, 'CHALLENGE_CANCELED');
  assert.equal(x.controller.getSnapshot().action, null);
  await x.controller.registerPeerDevice('enroll');
  assert.equal(x.calls.prepare, 0); assert.equal(x.calls.cancel, 1);
});

test('T-P02-01 an original UNKNOWN observed by fresh client gates is never restarted', async () => {
  const x = fixture('ENROLLMENT_UNKNOWN_RETAINED'); await x.controller.observeOriginal();
  await x.controller.registerPeerDevice('challenge'); await x.controller.registerPeerDevice('enroll');
  assert.equal(x.controller.getSnapshot().action, null);
  assert.equal(x.calls.begin, 0); assert.equal(x.calls.prepare, 0);
});

test('T-P02-01 Source rejection remains a retained original, not device authority or retry', async () => {
  const x = fixture(); x.setPrepareStatus('SOURCE_CHECK_REJECTED');
  await x.controller.observeOriginal(); await x.controller.registerPeerDevice('challenge');
  const result = await x.controller.registerPeerDevice('enroll');
  assert.equal(result.status, 'SOURCE_CHECK_REJECTED');
  await x.controller.registerPeerDevice('enroll');
  assert.equal(x.calls.prepare, 1); assert.equal(x.controller.getSnapshot().action, null);
  assert.equal(x.calls.invalidations, 0);
});

test('T-P02-01 product-attached projection only invalidates a read; it cannot authorize chat', async () => {
  const x = fixture(); x.setPrepareStatus('NATIVE_PRODUCT_ATTACHED_OBSERVED');
  await x.controller.observeOriginal(); await x.controller.registerPeerDevice('challenge');
  const result = await x.controller.registerPeerDevice('enroll'); await x.controller.observeOriginal();
  assert.equal(result.status, 'NATIVE_PRODUCT_ATTACHED_OBSERVED');
  assert.equal(result.deviceAuthorization, 'REQUIRED'); assert.equal(x.calls.invalidations, 1);
  assert.deepEqual(Object.keys(x.controller.getSnapshot()).sort(), ['action', 'canCancel', 'cancelUnconfirmed', 'pending', 'status']);
});

test('T-P02-01 malformed Native response cannot advance to registration', async () => {
  const x = fixture(); await x.controller.observeOriginal();
  x.setBeginReply(async () => ({...x.projection(), authorized: true}));
  await x.controller.registerPeerDevice('challenge');
  assert.equal(x.controller.getSnapshot().action, null); assert.equal(x.calls.prepare, 0);
});

function panel() {
  const x = fixture(); const slots: any[] = [], effects: Array<() => void> = [];
  let cursor = 0, dirty = false;
  const react = {
    createElement(type: unknown, props: unknown, ...children: unknown[]) { return {type, props: {...props as object, children}}; },
    useRef(value: unknown) { const i = cursor++; return slots[i] ??= {current: value}; },
    useSyncExternalStore(_subscribe: unknown, read: () => unknown) { return read(); },
    useEffect(callback: () => unknown, deps: unknown[]) {
      const i = cursor++, previous = slots[i];
      if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
        const state = {deps, cleanup: undefined as unknown}; slots[i] = state;
        effects.push(() => { if (typeof previous?.cleanup === 'function') previous.cleanup(); state.cleanup = callback(); dirty = true; });
      }
    },
  };
  const appState = {currentState: 'active', addEventListener: () => ({remove() {}})};
  const compiled = ts.transpileModule(readFileSync(new URL('./FirstDeviceChallengePanel.tsx', import.meta.url), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true}}).outputText;
  const module = {exports: {} as any};
  const imports = (name: string) => {
    if (name === 'react') return react;
    if (name === 'react-native') return {AppState: appState, Pressable: 'Pressable', Text: 'Text', View: 'View'};
    if (name === './firstDeviceChallenge') return {firstDeviceChallengeGate: x.challenge, challengeCopy};
    if (name === './firstDeviceEnrollmentModule') return {firstDeviceEnrollmentGate: x.enrollment};
    if (name === './peerDeviceRegistration') return {PeerDeviceRegistrationController};
    if (name === './accountLogin') return {accountLoginGate: {subscribe() { return () => {}; }, getSnapshot: () => ({status: 'ACCOUNT_OBSERVED'})}};
    if (name === './localDeviceSetup') return {localAuthenticationGate: {subscribe() { return () => {}; }, getSnapshot: () => ({result: {status: 'LOCAL_KEYS_AUTHENTICATED'}})}};
    if (name === './copy') return {productCopy: (_locale: string, key: string) => key};
    if (name === './useProductTheme') return {useProductTheme: () => ({styles: {}})};
    throw Error(`unexpected panel dependency ${name}`);
  };
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', compiled)(imports, module, module.exports, () => 1, () => {});
  let props = {locale: 'en', disabled: false}, tree: any;
  const render = (update: Partial<typeof props> = {}) => {
    props = {...props, ...update};
    for (let i = 0; i < 4; i++) { cursor = 0; dirty = false; tree = module.exports.FirstDeviceChallengePanel(props); for (const effect of effects.splice(0)) effect(); if (!dirty) break; }
  };
  const all = (label: string, node = tree): any[] => Array.isArray(node) ? node.flatMap(child => all(label, child)) :
    node && typeof node === 'object' ? [...node.props?.accessibilityLabel === label ? [node] : [], ...all(label, node.props?.children)] : [];
  const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); render(); };
  render();
  return {...x, render, tick, appState, all, control: (label: string) => { const nodes = all(label); assert.equal(nodes.length, 1, label); return nodes[0]; },
    unmount() { for (const slot of slots) if (typeof slot?.cleanup === 'function') slot.cleanup(); },
  };
}

test('T-P02-01 normal registration panel has one continue action for both explicit stages', async () => {
  const ui = panel(); await ui.tick();
  const old = ui.control('registrationContinue').props.onPress;
  old(); await ui.tick(); assert.equal(ui.calls.begin, 1); assert.equal(ui.calls.prepare, 0);
  assert.equal(ui.control('registrationContinue').props.disabled, false);
  old(); await ui.tick(); assert.equal(ui.calls.prepare, 0);
  ui.control('registrationContinue').props.onPress(); await ui.tick(); assert.equal(ui.calls.prepare, 1);
  ui.unmount();
});

test('T-P02-01 disabled, background and unmounted panel callbacks cannot start registration', async () => {
  const ui = panel(); await ui.tick(); const click = ui.control('registrationContinue').props.onPress;
  ui.render({disabled: true}); click(); await ui.tick(); assert.equal(ui.calls.begin, 0);
  ui.render({disabled: false}); ui.appState.currentState = 'background'; click(); await ui.tick(); assert.equal(ui.calls.begin, 0);
  ui.appState.currentState = 'active'; ui.unmount(); click(); await ui.tick(); assert.equal(ui.calls.begin, 0);
});
