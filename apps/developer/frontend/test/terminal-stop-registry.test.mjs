import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareRuntimeTerminalStop, registerOriginalTerminalStop } from '../src/terminal/stop-registry.ts';

test('runtime preparation only reaches the exact live original connection', async () => {
  const session = { sessionId: 'original', runtimeId: 'runtime' }; let ready = false, calls = 0;
  const check = () => { if (!ready) throw Error('missing proof'); };
  const unregister = registerOriginalTerminalStop('project', session, async () => { calls++; ready = true; });
  await assert.rejects(prepareRuntimeTerminalStop('other', session, check), /missing proof/);
  await assert.rejects(prepareRuntimeTerminalStop('project', { ...session, sessionId: 'other' }, check), /missing proof/);
  assert.throws(() => registerOriginalTerminalStop('project', session, async () => {}), /already registered/);
  await prepareRuntimeTerminalStop('project', session, check); assert.equal(calls, 1);
  unregister(); ready = false;
  await assert.rejects(prepareRuntimeTerminalStop('project', session, check), /missing proof/);
});
