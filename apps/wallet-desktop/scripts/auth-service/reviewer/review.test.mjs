import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {verifiedStage,sha} from '../commissioning/stage.mjs';
import {review} from './review.mjs';

const stage=process.env.SERVICE6;
const {canonical}=await verifiedStage(stage);
const parent=mkdtempSync(join(process.env.REVIEW_PRIVATE_QA,'case-'));
function write(path,value){const raw=canonical(value);writeFileSync(path,raw,{mode:0o600,flag:'wx'});return sha(raw);}
function saveInput(base,op){
  // Public RFC 8032 vectors only. No custody or enrollment material.
  const key=createPublicKey({key:Buffer.from('302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex'),type:'spki',format:'der'});
  const root={version:1,rootId:'public-test',rootKeyId:'test-key',purpose:'wallet-product-session-v2-admission-publisher/v1',
    publicKey:key.export({format:'pem',type:'spki'})};
  const holderPublicKey=Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c','hex').toString('base64url');
  const out=join(base,sha(op)),input=join(base,'proposal.json');
  const readbackSHA256=write(join(base,'readback.json'),{version:1,rootAnchor:null,operations:[],history:[],holderPublicKey});
  const selectionPin=write(join(base,'selection.json'),{account:'0x'+'A'.repeat(40),vaultId:'b'.repeat(32),
    snapshotDigest:sha('public-data'),readbackSHA256});
  const issuedAt=Date.now()+600000,gateway=sha('public-gateway'),consumer=sha('public-consumer');
  const inputPin=write(input,{version:1,root,operationId:op,issuedAt,expiresAt:issuedAt+30000,
    gatewayManifestDigest:gateway,targetConsumerManifestDigest:consumer,roleExpiresAt:issuedAt+60000,
    publisher:501,issuer:502,group:503,keyId:'public-key'});
  const res=spawnSync(process.execPath,['--no-addons',join(import.meta.dirname,'../exchange/prepare.mjs'),
    stage,input,inputPin,base,selectionPin,out],{encoding:'utf8'});
  assert.equal(res.status,0,res.stderr);
  return [out,sha(readFileSync(join(out,'REVIEW-INDEX.json'))),input,inputPin,base,selectionPin,
    sha(key.export({type:'spki',format:'der'})),consumer,gateway];
}
const args=saveInput(parent,'public-preflight');
test('actual preflight to read-only worksheet, no ready-to-install policy',async()=>{
  const before=readFileSync(join(args[0],'selection.unsigned'));
  const sheet=await review(stage,args);
  assert.match(sheet,/原操作号  public-preflight/);
  assert.match(sheet,/留空即暂缓/);
  assert.match(sheet,/不登记 Wallet 客户端/);
  assert.ok(!sheet.includes('"decision"'));
  assert.deepEqual(readFileSync(join(args[0],'selection.unsigned')),before);
  assert.match(await review(stage,[]),/尚未核对申请/);
});
test('rejects unbound public input and substituted root and manifest pins',async()=>{
  for(const [index,code] of [[1,'REVIEW_CHANGED'],[6,'REVIEW_ROOT_PIN'],[7,'REVIEW_BINDING'],[8,'REVIEW_BINDING']]){
    const changed=args.slice();changed[index]=sha('other');
    await assert.rejects(review(stage,changed),{code});
  }
});
test('a recomputed packet index cannot introduce an operator decision',async()=>{
  const [dir]=args;
  const root=mkdtempSync(join(parent,'negative-')),alternate=join(root,sha('public-preflight'));
  mkdirSync(alternate,{mode:0o700});
  const index=JSON.parse(readFileSync(join(dir,'REVIEW-INDEX.json')));
  for(const name of Object.keys(index.files)){
    const item=JSON.parse(readFileSync(join(dir,name)));
    if(name==='selection.unsigned')item.decision='not-a-choice';
    index.files[name]=write(join(alternate,name),item);
  }
  const pin=write(join(alternate,'REVIEW-INDEX.json'),index);
  await assert.rejects(review(stage,[alternate,pin,...args.slice(2)]),{code:'REVIEW_BINDING'});
});
test('interrupted preflight recovers same five inputs without finalization or changing operation',async()=>{
  const [dir]=args;
  const root=mkdtempSync(join(parent,'orphan-')),alternate=join(root,sha('public-preflight'));
  mkdirSync(alternate,{mode:0o700});
  const index=JSON.parse(readFileSync(join(dir,'REVIEW-INDEX.json')));
  for(const name of Object.keys(index.files))
    writeFileSync(join(alternate,name),readFileSync(join(dir,name)),{flag:'wx',mode:0o600});
  const pending=[alternate,index.reviewDigest,...args.slice(2)];
  const report=await review(stage,pending,{interrupted:true});
  assert.ok(report.includes(args[1]));
  assert.match(report,/预审未完成/);
  assert.throws(()=>readFileSync(join(alternate,'REVIEW-INDEX.json')),{code:'ENOENT'});
  await assert.rejects(review(stage,args,{interrupted:true}),{code:'REVIEW_INDEX_EXISTS'});
});
