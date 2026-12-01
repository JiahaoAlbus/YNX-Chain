import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebugGeneration, debugStartTimedOut } from '../src/debug/session-generation.ts';
import { appendDebugLog, debugConfigurationComplete, debugResponseFailure } from '../src/debug/response.ts';

test('a delayed debug start or event cannot act after project change or a newer session', async () => {
  const generation = createDebugGeneration();
  let release;
  const health = new Promise(resolve => { release = resolve; });
  const old = generation.begin(), launched = [];
  const delayed = health.then(() => { if (old()) launched.push('old'); });
  generation.invalidate();
  const current = generation.begin();
  release(); await delayed;
  assert.deepEqual(launched, []);
  assert.equal(old(), false);
  assert.equal(current(), true);
  generation.invalidate();
  assert.equal(current(), false);
});

test('startup timeout cancels a pending health check but retains an opened session for stopping', () => {
  const generation = createDebugGeneration();
  const pending = generation.begin();
  assert.match(debugStartTimedOut(false, () => generation.invalidate()), /before a session was opened/);
  assert.equal(pending(), false);
  const active = generation.begin();
  assert.match(debugStartTimedOut(true, () => generation.invalidate()), /Stop the original session/);
  assert.equal(active(), true);
});

test('failed adapter responses expose the failed command and original reason', () => {
  assert.equal(debugResponseFailure({ type: 'response', command: 'launch', success: false, message: 'debuggee unavailable' }), 'Debug launch failed: debuggee unavailable');
  assert.equal(debugResponseFailure({ type: 'response', command: 'setBreakpoints', success: false }), 'Debug setBreakpoints failed.');
  assert.equal(debugResponseFailure({ type: 'response', command: 'initialize', success: true }), undefined);
  assert.equal(debugResponseFailure({ type: 'event', command: 'launch', success: false }), undefined);
});

test('a late configuration response does not hide an already paused or ended debuggee', () => {
  assert.equal(debugConfigurationComplete('connecting'), 'running');
  for (const state of ['stopped', 'ended', 'error', 'running']) assert.equal(debugConfigurationComplete(state), state);
});

test('bounded debug logs preserve the first failure and the latest diagnostic', () => {
  let output = appendDebugLog('', 'first failure\n' + 'a'.repeat(300), 128);
  output = appendDebugLog(output, 'b'.repeat(300) + '\nlatest failure', 128);
  assert.equal(output.length, 128);
  assert.match(output, /^first failure/);
  assert.match(output, /truncated/);
  assert.match(output, /latest failure$/);
});
