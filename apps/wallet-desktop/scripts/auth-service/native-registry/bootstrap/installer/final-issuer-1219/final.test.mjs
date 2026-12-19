// No key/approval material and no Native, custody, service or signer calls.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {join} from 'node:path';
import fs from 'node:fs';
import {input,original,purpose,build} from './final.mjs';
import {pins} from '../first-operator/plan.mjs';
import {device} from '../../service-runtime/pins.mjs';
import {inventory,file,sha} from '../../../../commissioning/stage.mjs';
import {canonical,exact} from '../isolated-operator/original.mjs';
const body='PUBLIC-UNISSUED-DATA',pin=sha('PUBLIC-UNISSUED');
const stream=(...parts)=>Readable.from(parts.map(s=>Buffer.from(s)));
test('digest channel accepts exactly one lowercase digest plus LF and EOF, including split input',async()=>{
  assert.equal(await input(stream(pin.slice(0,23),pin.slice(23),'\n')),pin);
  for(const raw of [pin,'',pin+'\n\n',pin+'\r\n',pin.toUpperCase()+'\n','0'.repeat(64)+'\n',pin+'\n'+pin+'\n'])
    await assert.rejects(input(stream(raw)),/FINAL_DIGEST_FRAME/);
});
test('no new journal for a replacement decision over the same body',()=>{
  const a=original('enrollment',body,pin),b=original('enrollment',body,sha('other public text'));
  assert.equal(a.journalPath,b.journalPath);
  assert.notEqual(a.marker,b.marker);
  assert.equal(a.marker,sha(canonical({role:'enrollment',approvalDigest:pin,bodySHA256:sha(body)})));
  assert.equal(a.journalPath,join('/Library/Application Support/YNX Wallet QA/ServiceCustody/root/issuance',sha(body)));
  assert.notEqual(a.journalPath,original('profile',body,pin).journalPath);
  assert.throws(()=>original('current',body,pin),/FINAL_ORIGINAL/);
  assert.throws(()=>original('enrollment',body,'0'.repeat(64)),/FINAL_ORIGINAL/);
});
test('unreviewed or foreign selections cannot choose an issuer',()=>{
  for(const purposeName of [device,'developer',null]){
    const d={version:null,purpose:purposeName,role:'current',decision:null,sdkDigest:null,serviceDigest:null,
      firstRequest:null,receipts:null,selection:null,custody:null,notBeforeMs:null,expiresAtMs:null};
    assert.throws(()=>purpose({exact},d,0),/FINAL_RELEASE_SCOPE/);
  }
});
test('preexisting output, including incomplete output, cannot be resumed',async()=>{
  await assert.rejects(build('/a','/b','/c','/d',import.meta.dirname),/FINAL_FRESH_OUTPUT/);
});
const [empty,stopped]=process.argv.slice(2);
if(empty&&stopped)test('both frozen payloads on disk. Empty stays empty and denial creates no launch configuration',()=>{
  const ready=JSON.parse(file(join(empty,'UNINSTALLED.json')));
  assert.equal(ready.stage,'unselected');
  assert.deepEqual(inventory(join(empty,'release')),{count:10433,digest:pins.release});
  assert.equal(sha(file(join(empty,'host.mjs'))),pins.host);
  const selector='release/packages/wallet-auth/src/original-auth-identity-source-current.js';
  const raw=file(join(empty,selector)).toString();
  for(const name of ['admittedSourceIssuance','admittedSourceServices'])
    assert.ok(raw.includes('const '+name+'=Object.freeze([]);'));
  assert.ok(raw.includes('export function requireSealedSourceSelection(role,purpose)'));
  assert.equal(sha(file(join(stopped,'host.mjs'))),pins.host);
  for(const folder of [empty,stopped])assert.equal(fs.existsSync(join(folder,'selection.json')),false);
  for(const rel of [selector,'release/packages/wallet-auth/src/sealed-release.mjs','UNINSTALLED.json'])
    assert.equal(fs.existsSync(join(stopped,rel)),false);
});
