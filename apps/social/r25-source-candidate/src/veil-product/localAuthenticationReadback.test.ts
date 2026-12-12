import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {LocalAuthenticationGate, canContinueLocalAuthentication} from './localDeviceSetup';
import {VeilProductController} from './productController';

// PUBLIC replies only: actual JS controller/gate/production handlers, no native grant.
const source = fs.readFileSync(new URL('../VeilSocialApp.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('VeilSocialApp.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function expression(name: string) {
  let found: string | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node.initializer?.getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(found, name); return found;
}
const result = (status: string) => ({status, nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'});
const unavailable = () => ({kind: 'UNAVAILABLE', gaps: []});
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function setup(timeout = 31_000) {
  const c = new VeilProductController(); c.activate();
  const first = c.beginRead()!; assert.ok(first);
  c.completeRead(first, {context: first.context, snapshot: unavailable()}); c.release(first);
  let resolve!: (reply: unknown) => void;
  let calls = 0;
  const flight = new Promise<unknown>(done => {resolve = done;});
  const gate = new LocalAuthenticationGate(async () => ({
    readLocalDeviceAuthenticationEligibility: async () => result('AUTHENTICATION_ELIGIBLE'),
    continueLocalDevice: async () => {calls++; return flight;},
    observeLocalDeviceAuthentication: async () => {throw Error('MUST_NOT_START_ANOTHER_NATIVE_CALL');},
  }));
  let observation: Promise<unknown> | null = null;
  const ref: {current: (() => void) | null} = {current: null};
  const ctx: any = {controller: c, flow: c.getSnapshot(), Platform: {OS: 'android'}, alive: {current: true},
    AppState: {currentState: 'active'}, ownerIsClosing: () => false,
    navigationRevision: {current: 0}, renderedNavigation: 0, activeEntryIntent: {current: 'restoreAccess'}, entryIntent: 'restoreAccess',
    accountLoginGate: {isPending: () => false, getSnapshot: () => ({intent: null}), canSelectIntent: () => true},
    localDeviceSetupGate: {isPending: () => false}, localEntryPresentation: () => ({showOriginal: true}),
    canContinueLocalAuthentication, localAuthenticationReadback: ref, locale: 'en', productNativeLocale: () => 'en',
    localAuthenticationGate: {getSnapshot: gate.getSnapshot, subscribe: gate.subscribe,
      inspect: (locale: 'en' | 'zh') => (observation = gate.inspect(locale, timeout))},
    refresh: () => { // Original handler's real admission rule, including refusal while busy.
      const read = c.beginRead(); if (!read) return;
      c.completeRead(read, {context: read.context, snapshot: unavailable()}); c.release(read);
    },
  };
  const context = vm.createContext(ctx);
  for (const name of ['currentLocalEntry', 'inspectLocalDevice']) vm.runInContext(ts.transpile('var ' + name + ' = (' + expression(name) + ');', {target: ts.ScriptTarget.ES2022}), context);
  return {c, gate, ctx, ref, resolve, press: ctx.inspectLocalDevice as () => void,
    calls: () => calls, observation: () => observation};
}
test('success invalidates an older admitted read and queues one normal read after its release', async () => {
  const x = setup(); x.press(); await tick();
  const old = x.c.beginRead()!; assert.ok(old); const epoch = x.c.getSnapshot().epoch;
  x.resolve(result('LOCAL_KEYS_AUTHENTICATED')); await x.observation(); await tick();
  assert.equal(x.c.getSnapshot().busy, true); assert.equal(x.c.getSnapshot().needsRead, true);
  assert.equal(x.c.getSnapshot().epoch, epoch + 1); assert.equal(x.c.beginRead(), null);
  assert.equal(x.c.completeRead(old, {context: old.context, snapshot: unavailable()}), null);
  x.c.release(old); assert.equal(x.c.getSnapshot().busy, false); assert.equal(x.c.getSnapshot().needsRead, true);
  const next = x.c.beginRead()!; assert.ok(next); assert.equal(next.context.epoch, epoch + 1);
  x.c.completeRead(next, {context: next.context, snapshot: unavailable()}); x.c.release(next);
  assert.equal(x.c.getSnapshot().needsRead, false); assert.equal(x.calls(), 1); assert.equal(x.ref.current, null);
});
test('late completion after observation timeout still queues one read without native restart', async () => {
  const x = setup(1); x.press();
  assert.equal((await x.observation() as {status: string}).status, 'AUTHENTICATION_PENDING');
  const epoch = x.c.getSnapshot().epoch;
  x.resolve(result('LOCAL_KEYS_AUTHENTICATED')); await tick();
  assert.equal(x.c.getSnapshot().needsRead, true); assert.equal(x.c.getSnapshot().epoch, epoch + 1);
  assert.equal(x.calls(), 1); assert.equal(x.ref.current, null);
  x.press(); await tick(); assert.equal(x.c.getSnapshot().epoch, epoch + 1); assert.equal(x.calls(), 1);
});
test('cancel, recovery and malformed replies leave an old read owned and publishable', async () => {
  for (const reply of [result('AUTHENTICATION_CANCELLED'), result('RECOVERY_REQUIRED'), {...result('LOCAL_KEYS_AUTHENTICATED'), extra: true}]) {
    const x = setup(); x.press(); await tick(); const old = x.c.beginRead()!; const epoch = x.c.getSnapshot().epoch;
    x.resolve(reply); await x.observation(); await tick();
    assert.equal(x.c.getSnapshot().epoch, epoch); assert.equal(x.c.getSnapshot().needsRead, false);
    assert.ok(x.c.completeRead(old, {context: old.context, snapshot: unavailable()})); x.c.release(old);
    assert.equal(x.calls(), 1); assert.equal(x.ref.current, null);
  }
});
test('navigation, background, closing, epoch changes and unmount prevent late invalidation', async () => {
  for (const change of ['navigation', 'background', 'closing', 'epoch', 'unmount']) {
    const x = setup(); x.press(); await tick();
    if (change === 'navigation') x.ctx.navigationRevision.current++;
    if (change === 'background') x.ctx.AppState.currentState = 'background';
    if (change === 'closing') x.ctx.ownerIsClosing = () => true;
    if (change === 'epoch') x.c.invalidate();
    if (change === 'unmount') {x.ctx.alive.current = false; x.ref.current?.(); x.ref.current = null;}
    const before = x.c.getSnapshot(); x.resolve(result('LOCAL_KEYS_AUTHENTICATED')); await x.observation(); await tick();
    assert.equal(x.c.getSnapshot(), before); assert.equal(x.calls(), 1); assert.equal(x.ref.current, null);
  }
  assert.ok(/alive\.current = false; localAuthenticationReadback\.current\?\.\(\); localAuthenticationReadback\.current = null;/.test(source));
});
