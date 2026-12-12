import test from 'node:test';
import assert from 'node:assert/strict';
import {consumerPackage,requiredTops,requiredSubtests,verifyFiniteGETConsumerEvidence} from '../scripts/verify-finite-get-consumer-evidence.mjs';

// Synthetic metadata for validating the evidence gate; never Go execution.
const event=(Action,Test)=>({Action,Package:consumerPackage,...(Test?{Test}:{})});
function complete(){return [event('start'),...requiredTops.flatMap(top=>[event('run',top),...requiredSubtests.filter(s=>s.startsWith(top+'/')).flatMap(s=>[event('run',s),event('pass',s)]),event('pass',top)]),event('pass')];}
const verify=events=>verifyFiniteGETConsumerEvidence(events.map(e=>JSON.stringify(e)).join('\n'));
test('evidence gate requires all original five tops and seven rejection subtests',()=>{
  const result=verify(complete());assert.equal(result.topPassed,5);assert.equal(result.requiredRejectionSubtestsPassed,7);assert.equal(result.RootAdmission,false);
});
test('empty, partial, malformed and package-only outputs cannot become execution',()=>{
  for(const rows of [[],[event('start'),event('pass')],complete().slice(0,-1),complete().filter(e=>e.Test!==requiredSubtests[0])])assert.throws(()=>verify(rows));
  assert.throws(()=>verifyFiniteGETConsumerEvidence('not JSON'));
});
test('PASS without RUN, duplicate and wrong-package tops are rejected',()=>{
  for(const rows of [complete().filter(e=>!(e.Action==='run'&&e.Test===requiredTops[0])),[...complete(),event('run',requiredTops[0])],[...complete(),event('output',requiredTops[0]+'/PUBLIC_late')],[event('run',requiredTops[0]),...complete()],complete().map(e=>e.Test===requiredTops[0]?{...e,Package:'PUBLIC/wrong-package'}:e)])assert.throws(()=>verify(rows));
});
test('skipped, failed or unfinished rejection cases remain failures',()=>{
  for(const action of ['skip','fail'])assert.throws(()=>verify(complete().map(e=>e.Action==='pass'&&e.Test===requiredSubtests[0]?{...e,Action:action}:e)));
  assert.throws(()=>verify([...complete().slice(0,-1),event('run',requiredTops[0]+'/PUBLIC_unfinished'),event('pass')]));
});
