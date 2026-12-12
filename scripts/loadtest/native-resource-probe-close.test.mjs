import test from 'node:test';
import assert from 'node:assert/strict';
import {observeClosedProbeGroup} from './native-resource-probe.mjs';

test('closed probe group is qualified only on ESRCH, without sending a termination signal',()=>{
  const calls=[],record={pid:345,error:null,groupGone:false};
  observeClosedProbeGroup(record,(pid,signal)=>{calls.push([pid,signal]);throw Object.assign(new Error('gone'),{code:'ESRCH'})});
  assert.deepEqual(calls,[[-345,0]]);
  assert.equal(record.groupGone,true);
  assert.equal(record.error,null);
});

test('remaining, inaccessible, or unknown groups cannot qualify and preserve earlier errors',()=>{
  for(const code of ['LIVE','EPERM','EIO']){
    const calls=[],record={pid:345,error:null,groupGone:false};
    observeClosedProbeGroup(record,(pid,signal)=>{calls.push([pid,signal]);if(code!=='LIVE')throw Object.assign(new Error(code),{code})});
    assert.deepEqual(calls,[[-345,0]]);
    assert.equal(record.groupGone,false);
    assert.ok(record.error,code);
  }
  const prior={pid:345,error:'original timeout',groupGone:false};
  observeClosedProbeGroup(prior,()=>{throw Object.assign(new Error('denied'),{code:'EPERM'})});
  assert.equal(prior.error,'original timeout');
  assert.equal(prior.groupGone,false);
  const unspawned={pid:null,error:'spawn error',groupGone:false};
  observeClosedProbeGroup(unspawned,()=>assert.fail('no process group should be queried'));
  assert.equal(unspawned.groupGone,true);
  assert.equal(unspawned.error,'spawn error');
});
