import test from 'node:test';
import assert from 'node:assert/strict';
import {readyClientModeArguments, readyPoolSpanFits} from './ready-pacing-arguments.mjs';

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

test('ready-pool span uses the client nanosecond interval and strict deadline', () => {
  for (const [count,rounds,rate,fits] of [[2,2,0.3,true],[2,2,0.2999999999,false],
    [1,2,0.1,false],[1,2,0.2,true],[1,2,1e-320,false],[1024,2,204.7,true]]) {
    assert.equal(readyPoolSpanFits(count,rounds,rate,10e9),fits,`count=${count} rounds=${rounds} rate=${rate}`);
  }
});
