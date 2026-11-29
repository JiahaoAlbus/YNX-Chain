import test from 'node:test';
import assert from 'node:assert/strict';
import {readyClientModeArguments} from './ready-pacing-arguments.mjs';

test('legacy default omits the pacing flag while explicit modes preserve it', () => {
  const base = {senderMode:'ready-pool', inclusionMode:'block-scan', terminalStream:false,
    reuseResultSlots:false, segmentedIntents:false, pacingMode:'relative', pacingModeExplicit:false};
  const legacy = ['-sender-mode','ready-pool','-inclusion-mode','block-scan'];
  assert.deepEqual(readyClientModeArguments(base), legacy);
  assert.deepEqual(readyClientModeArguments({...base,pacingModeExplicit:true}), [...legacy,'-pacing-mode','relative']);
  assert.deepEqual(readyClientModeArguments({...base,pacingMode:'bounded-cadence',pacingModeExplicit:true}), [...legacy,'-pacing-mode','bounded-cadence']);
});

test('optional flags retain their original order without changing the default', () => {
  assert.deepEqual(readyClientModeArguments({senderMode:'ready-pool',inclusionMode:'tx-query',
    terminalStream:true,reuseResultSlots:true,segmentedIntents:true,pacingMode:'relative',pacingModeExplicit:false}),
  ['-sender-mode','ready-pool','-terminal-stream','-reuse-result-slots','-segmented-intents']);
  assert.deepEqual(readyClientModeArguments({senderMode:'rounds',inclusionMode:'tx-query',
    terminalStream:false,reuseResultSlots:false,segmentedIntents:false,pacingMode:'relative',pacingModeExplicit:false}), []);
});
