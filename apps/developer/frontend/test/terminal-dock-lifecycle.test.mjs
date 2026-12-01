import test from 'node:test';
import assert from 'node:assert/strict';
import { retainTerminalDock } from '../src/terminal/dock-lifecycle.ts';

test('a live terminal remains mounted across panel changes only for its original context', () => {
  const owner = { projectId: 'a', runtimeId: 'one' };
  assert.equal(retainTerminalDock(true, owner, { ...owner }, false), true);
  assert.equal(retainTerminalDock(false, owner, { ...owner }, false), false);
  assert.equal(retainTerminalDock(true, owner, { ...owner }, true), false);
  assert.equal(retainTerminalDock(true, owner, { projectId: 'b', runtimeId: 'one' }, false), false);
  assert.equal(retainTerminalDock(true, owner, { projectId: 'a', runtimeId: 'two' }, false), false);
  assert.equal(retainTerminalDock(true, undefined, { ...owner }, false), false);
});
