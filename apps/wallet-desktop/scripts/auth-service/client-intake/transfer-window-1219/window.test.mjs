// Non-privileged startup, schedule and refusal tests only. No identity or
// approved dossier is created. A rehearsal never returns live code or a grant.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {sha} from '../../commissioning/stage.mjs';
import {readPins} from './window.mjs';
import {compareOriginals,registrationClock,sameExecutionHeight,finishOriginals} from './fresh.mjs';
import {retainCode} from './snapshot.mjs';
import {rehearsal} from './warm.mjs';

const [work]=process.argv.slice(2);
assert.equal(process.argv.length,3);
assert.ok(process.getuid()>0&&process.geteuid()===process.getuid());
assert.equal(fs.realpathSync.native(work),work);
const wd=fs.lstatSync(work);
assert.ok(wd.isDirectory()&&wd.uid===process.getuid()&&(wd.mode&0o7777)===0o700);
assert.deepEqual(fs.readdirSync(work),[]);
const pins=Array.from({length:6},(_,i)=>sha('PUBLIC MESSAGE LABEL '+i));
const message=Buffer.from(pins.join(' ')+'\n');
function temporary(tag){
  const path=join(work,tag);
  fs.mkdirSync(path,{mode:0o700});
  const leaf=join(path,'public-data');
  fs.writeFileSync(leaf,'PUBLIC-A',{flag:'wx',mode:0o600});
  return {path,leaf};
}

test('the exact graph and frozen dynamic checks can preload, but rehearsal cannot perform a review',async()=>{
  const view=await rehearsal();
  assert.ok(view.staticEntries>=10447+10427&&view.preloadedModules===6);
  assert.equal(view.phase,'isolated-preflight-only');
  assert.equal(view.registered,false);assert.equal(view.currentObserved,false);
  assert.equal(view.approved,false);assert.equal(view.maySign,false);
  assert.equal(view.authorized,false);assert.equal(view.retryAuthorized,false);
  assert.equal(view.installed,false);
  assert.equal(Object.hasOwn(view,'records'),false);
  assert.equal(Object.hasOwn(view,'selection'),false);
  console.log('PUBLIC measurement',JSON.stringify(view));
  await assert.rejects(compareOriginals(view,pins),{code:'CURRENT_WINDOW_NOT_HELD'});
  await assert.rejects(compareOriginals(structuredClone(view),pins),{code:'CURRENT_WINDOW_NOT_HELD'});
});
test('one operator input, fragmented, exact length and six distinct independent pins',async()=>{
  const list=await readPins(Readable.from([message.subarray(0,1),message.subarray(1,190),message.subarray(190)]));
  assert.deepEqual(list,pins);
  assert.ok(Object.isFrozen(list));
  for(const data of [Buffer.alloc(0),message.subarray(0,-1),Buffer.concat([message,message]),
    Buffer.from(message.toString().toUpperCase()),Buffer.from(message.toString().replace(' ','\t')),
    Buffer.from(message.toString().replace(pins[2],pins[3]))])
    await assert.rejects(readPins(Readable.from([data])));
});
test('every current registration interval must open after READY and already be live at input',()=>{
  const t=Date.now();
  const row=(a,b)=>({registrationWindow:{notBeforeMs:t+a,expiresAtMs:t+b}});
  const valid=row(-25,29975),inside=row(-10,25000);
  registrationClock([valid,inside],t-25,t)();
  for(const other of [row(-26,28000),row(-24,29977),row(1,24000),row(-5,0),row(-1,-2)])
    assert.throws(()=>registrationClock([valid,other],t-25,t),{code:'CURRENT_FRESH_WINDOW'});
  assert.throws(()=>registrationClock([],t-25,t),{code:'CURRENT_WINDOW_SUBJECTS'});
  assert.throws(()=>registrationClock([valid],t+4,t),{code:'CURRENT_WINDOW_SUBJECTS'});
  // The approval may expire between the input and verification.
  const expired=registrationClock([row(-20,-1)],t-30,t-10);
  assert.throws(expired,{code:'CURRENT_WINDOW'});
});
test('cross-subject snapshot height is exact, including uint64 above JS safe integer',()=>{
  const check=sameExecutionHeight();
  for(let i=0;i<8;i++)check('18446744073709551615');
  assert.throws(()=>check('18446744073709551614'),{code:'CURRENT_WINDOW_HEIGHT'});
  for(const value of [2,'',null,'04','18446744073709551616','-1'])
    assert.throws(()=>sameExecutionHeight()(value),{code:'CURRENT_WINDOW_HEIGHT'});
});
test('same-length file replacement invalidates the warm graph permanently',()=>{
  const {path,leaf}=temporary('replacement'),other=join(work,'alternate');
  const held=retainCode([path]);
  held.current();
  fs.writeFileSync(other,'PUBLIC-B',{flag:'wx',mode:0o600});
  fs.renameSync(other,leaf);
  let first;
  assert.throws(()=>held.current(),e=>{first=e;return e.code==='CURRENT_CODE_CHANGED';});
  assert.throws(()=>held.current(),e=>e===first);
  held.close();held.close();
  assert.throws(()=>held.current(),{code:'CURRENT_CODE_CLOSED'});
});
test('edited isolated source, changed parent contents, and unexpected link cannot remain selected',()=>{
  const one=temporary('edited'),two=temporary('extra'),three=temporary('link');
  const a=retainCode([one.path]),b=retainCode([two.path]);
  try{
    fs.writeFileSync(one.leaf,'PUBLIC-B');
    fs.writeFileSync(join(two.path,'public-extra'),'PUBLIC',{flag:'wx'});
    fs.symlinkSync('public-data',join(three.path,'unreviewed'));
    assert.throws(()=>a.current(),{code:'CURRENT_CODE_CHANGED'});
    assert.throws(()=>b.current());
    assert.throws(()=>retainCode([three.path]),{code:'CURRENT_CODE_ALIAS'});
  }finally{a.close();b.close();}
});
test('real close failure suppresses release, retains first error and closes the other original',()=>{
  const {leaf}=temporary('cleanup');
  function two(){
    const a=fs.openSync(leaf,'r'),b=fs.openSync(leaf,'r');
    fs.closeSync(b);
    return {a,handles:[{close(){fs.closeSync(a);}}, {close(){fs.closeSync(b);}}]};
  }
  let first=two(),done=0;
  const checked=()=>{done++;};
  assert.throws(()=>finishOriginals(first.handles,undefined,checked),{code:'EBADF'});
  assert.throws(()=>fs.fstatSync(first.a),{code:'EBADF'});
  const other=two(),prior=Error('PUBLIC REFUSAL');
  assert.throws(()=>finishOriginals(other.handles,{cause:prior},checked),e=>e===prior);
  assert.throws(()=>fs.fstatSync(other.a),{code:'EBADF'});
  assert.equal(done,0);
  const c=fs.openSync(leaf,'r'),expired=Error('PUBLIC TIMEOUT');
  assert.throws(()=>finishOriginals([{close(){fs.closeSync(c);}}],undefined,()=>{
    assert.throws(()=>fs.fstatSync(c),{code:'EBADF'});
    throw expired;
  }),e=>e===expired);
});
