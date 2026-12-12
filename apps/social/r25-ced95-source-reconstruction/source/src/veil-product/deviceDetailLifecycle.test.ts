import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import type {VeilDevice} from './productModel';
import type {VeilProductController} from './productController';

// Reuse the root's existing host driver without importing its entire test suite.
// Only its imports and screen declaration run here. No provider enters the app.
function rootDriver() {
  const file = new URL('./conversationDrafts.test.ts', import.meta.url);
  const source = ts.createSourceFile(file.pathname, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022);
  const driver = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'screen');
  assert.ok(driver, 'missing normal root driver');
  const imports = source.statements.filter(ts.isImportDeclaration).map(node => node.getText(source));
  const program = [...imports, 'export ' + driver.getText(source)].join('\n').replaceAll('import.meta.url', JSON.stringify(file.href));
  const code = ts.transpileModule(program, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText;
  const host: {screen?: (width: number, customize: (view: any) => any) => Screen} = {};
  new Function('require', 'exports', code)(createRequire(file), host);
  assert.ok(host.screen);
  return host.screen;
}
type Screen = {
  controller: VeilProductController;
  snapshot(account?: string): any;
  publishSnapshot(snapshot: unknown): void;
  nextSnapshot(snapshot: unknown): void;
  tick(): Promise<void>;
  open(label: string): Promise<void>;
  all(filter: (node: any) => boolean): any[];
  control(label: string): any;
  commands: unknown[];
  background(): void;
  foreground(): void;
  closeOwner(): void;
  back(): boolean;
  holdReads(): void;
  resolveRead(): void;
  reads(): number;
};
const screen = rootDriver();
const original: VeilDevice = {id: 'public-device-a', label: 'Test tablet', state: 'approved'};
const review = 'Review original operation';
const hint = 'Devices & recovery';
const button = (ui: Screen, title: string) => ui.all(n => n.type === 'Pressable' && n.props.accessibilityLabel === title).length;
const text = (ui: Screen) => ui.all(n => n.type === 'Text').map(n => n.props.children.join('')).join('\n');
const changed = /device (details|information) (have )?changed/i;

async function devices(pending = false) {
  const ui = screen(390, view => ({...view, devices: [original], actions: [...view.actions, 'reviewDevice']}));
  if (pending) {
    // Seed the same historical UNKNOWN as the compatibility tests, without a native call.
    const lease = ui.controller.beginExecute({type: 'reviewDevice', viewRevision: 'public-view', deviceId: original.id});
    assert.ok(lease);
    ui.controller.completeExecute(lease, {context: lease.context, result: {
      kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-device-operation',
    }});
    ui.controller.release(lease);
    await ui.tick();
  }
  await ui.open('Profile');
  await ui.open('Personal devices');
  return ui;
}
const viewDevice = 'View device: Test tablet';
function unchanged(ui: Screen) {
  assert.deepEqual(ui.commands, []);
  assert.equal(button(ui, hint), 0);
  const pending = ui.controller.getSnapshot().pending;
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.originalOperationRef, 'public-device-operation');
  assert.equal(pending[0]?.disposition, 'unknown');
  assert.equal(pending[0]?.resolution, 'unresolved');
}

test('device detail: a label change under the same ID and revision cannot silently replace the selection', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  const old = ui.control(review).props.onPress;
  ui.publishSnapshot({...ui.snapshot(), devices: [{...original, label: 'Another tablet'}]});
  await ui.tick();
  assert.doesNotMatch(text(ui), /Another tablet|Test tablet/);
  assert.match(text(ui), changed);
  assert.equal(button(ui, review), 0);
  old(); await ui.tick();
  assert.match(text(ui), changed);
  assert.equal(ui.back(), true);
  await ui.open('View device: Another tablet');
  assert.match(text(ui), /Another tablet/);
  assert.doesNotMatch(text(ui), changed);
  unchanged(ui);
});

test('device detail: a removal and identical reappearance between renders requires explicit reselection', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  ui.publishSnapshot({...ui.snapshot(), devices: []});
  ui.publishSnapshot(ui.snapshot());
  await ui.tick();
  assert.match(text(ui), changed);
  assert.equal(button(ui, review), 0);
  unchanged(ui);
});

test('device detail: an actual revocation is visible, stale operation controls cannot follow it', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  const old = ui.control(review).props.onPress;
  ui.publishSnapshot({...ui.snapshot(), devices: [{...original, state: 'revoked'}]});
  old(); await ui.tick();
  assert.match(text(ui), /This device is revoked/);
  assert.match(text(ui), changed);
  assert.equal(button(ui, review), 0);
  assert.equal(ui.back(), true);
  await ui.open(viewDevice);
  assert.match(text(ui), /This device is revoked/);
  assert.equal(button(ui, review), 0);
  unchanged(ui);
});

test('device detail: the old original-query callback cannot act after a device change before render', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice); await ui.open(review);
  const query = ui.control(review).props.onPress;
  ui.publishSnapshot({...ui.snapshot(), devices: [{...original, state: 'pending'}]});
  query(); await ui.tick();
  unchanged(ui);
  assert.match(text(ui), changed);
  assert.equal(button(ui, review), 0);
  assert.equal(ui.back(), true);
  assert.match(text(ui), changed);
});

test('device detail: a capability refresh that loses the device cannot continue an original query', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice); await ui.open(review);
  ui.publishSnapshot({...ui.snapshot(), actions: ['reviewDevice']});
  await ui.tick();
  ui.nextSnapshot({...ui.snapshot(), devices: []});
  ui.holdReads();
  const before = ui.reads();
  await ui.open(review);
  assert.equal(ui.reads(), before + 1);
  ui.resolveRead(); await ui.tick();
  unchanged(ui);
  assert.equal(button(ui, review), 0);
});

test('device detail: same account after a different session cannot reopen the former association', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  ui.publishSnapshot(ui.snapshot('public-account-b'));
  ui.publishSnapshot(ui.snapshot());
  await ui.tick();
  assert.doesNotMatch(text(ui), /Test tablet/);
  assert.equal(button(ui, review), 0);
  unchanged(ui);
});

test('device detail: unrelated refresh and reorder preserve access to the same original only', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  ui.publishSnapshot({...ui.snapshot(), viewRevision: 'new-view',
    devices: [{...original, id: 'public-device-b', label: 'Other'}, {...original}]});
  await ui.tick();
  assert.doesNotMatch(text(ui), changed);
  await ui.open(review); await ui.open(review);
  assert.deepEqual(ui.commands, [{type: 'reviewRecovery', originalOperationRef: 'public-device-operation'}]);
});

test('device detail: old list callbacks do nothing on a replaced row, in background, after back or close', async () => {
  const ui = await devices();
  const old = ui.control(viewDevice).props.onPress;
  ui.background(); old(); await ui.tick();
  assert.equal(button(ui, viewDevice), 1);
  ui.foreground();
  ui.publishSnapshot({...ui.snapshot(), devices: [{...original, id: 'public-device-b'}]});
  old(); await ui.tick();
  assert.equal(button(ui, viewDevice), 1);
  const next = ui.control(viewDevice).props.onPress;
  assert.equal(ui.back(), true);
  next(); await ui.tick();
  assert.equal(button(ui, 'Personal devices'), 1);
  await ui.open('Personal devices');
  const closing = ui.control(viewDevice).props.onPress;
  ui.closeOwner(); closing(); await ui.tick();
  assert.doesNotMatch(text(ui), /Test tablet/);
  assert.deepEqual(ui.commands, []);
});

test('device detail: empty device projection reports missing visibility, never revocation or a grant', async () => {
  const ui = await devices();
  ui.publishSnapshot({...ui.snapshot(), devices: []});
  await ui.tick();
  assert.match(text(ui), /No devices are visible/);
  assert.doesNotMatch(text(ui), /Revoked|Authorized/);
  assert.equal(button(ui, hint), 0);
  assert.deepEqual(ui.commands, []);
});

test('device detail: an invalidation during controller admission prevents a stale native call and releases the slot', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice); await ui.open(review);
  const unsubscribe = ui.controller.subscribe(() => {
    if (!ui.controller.getSnapshot().busy) return;
    unsubscribe();
    ui.controller.deactivate();
  });
  await ui.open(review);
  unchanged(ui);
  assert.equal(ui.controller.getSnapshot().busy, false);
  assert.equal(ui.controller.getSnapshot().active, false);
});

test('device detail: a native recovery row cannot bypass revocation, and the return button drops stale pages only', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice); await ui.open(review);
  const recoveries = [{originalOperationRef: 'public-device-operation', state: 'unknown', label: 'Test operation'}];
  ui.publishSnapshot({...ui.snapshot(), recoveries});
  await ui.tick();
  assert.match(text(ui), /Test operation/);
  const old = ui.control(review).props.onPress;
  ui.publishSnapshot({...ui.snapshot(), recoveries, devices: [{...original, state: 'revoked'}]});
  old(); await ui.tick();
  assert.doesNotMatch(text(ui), /Test operation/);
  assert.match(text(ui), /This device is revoked/);
  const returnToDevices = ui.control('Back to device list').props.onPress;
  returnToDevices(); await ui.tick();
  await ui.open(viewDevice);
  returnToDevices(); await ui.tick();
  assert.match(text(ui), /This device is revoked/);
  assert.equal(ui.back(), true); assert.ok(ui.control(viewDevice));
  assert.equal(ui.back(), true); assert.ok(ui.control('Appearance'));
  unchanged(ui);
});

test('device detail: switching accounts or locking before the original query hides data without settling UNKNOWN', async () => {
  for (const locked of [false, true]) {
    const ui = await devices(true);
    await ui.open(viewDevice); await ui.open(review);
    const query = ui.control(review).props.onPress;
    ui.publishSnapshot(locked ? {kind: 'LOCKED'} : ui.snapshot('public-account-b'));
    query(); await ui.tick();
    unchanged(ui);
    assert.equal(ui.controller.getSnapshot().pending[0]?.accountViewRef, 'public-account');
    assert.equal(button(ui, review), 0);
    assert.doesNotMatch(text(ui), /Test tablet/);
  }
});

test('device detail: reselecting a reused ID cannot attach the old operation, which remains in account recovery', async () => {
  const ui = await devices(true);
  await ui.open(viewDevice);
  ui.publishSnapshot({...ui.snapshot(), devices: []});
  ui.publishSnapshot(ui.snapshot());
  await ui.tick();
  assert.equal(ui.back(), true);
  await ui.open(viewDevice);
  assert.match(text(ui), /Test tablet/);
  assert.equal(button(ui, review), 0);
  assert.doesNotMatch(text(ui), /It will not be submitted again/);
  assert.equal(ui.back(), true); assert.equal(ui.back(), true);
  await ui.open('Account & device recovery');
  await ui.open('View retained operation: Device access operation');
  unchanged(ui);
  await ui.open(review);
  assert.deepEqual(ui.commands, [{type: 'reviewRecovery', originalOperationRef: 'public-device-operation'}]);
});
