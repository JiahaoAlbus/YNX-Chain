// PUBLIC shape and storage exercise only. No keys are opened, no current
// service, issued signature, approved profile or real registration is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {canonicalJSON as canonical} from '../../../src/wallet-canonical.mjs';
import {A,N,S,V,REG,registration} from './wire.mjs';
import {sha} from './ledger.mjs';
import {currentURL,devicePurpose,finalPurpose,approvalRecord} from './selection.mjs';
import {purpose,validateFirstDecisionDATA,localSystemStoreDATA} from './commission.mjs';

const point='046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'+
 '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
const id=i=>'0x'+String(i).repeat(40);
function documentFor(family,subject=id(4)){
 const node={origin:'https://untrusted.invalid',nativeChainId:'6423',spki:sha('node')};
 const root={version:2,purpose:family,algorithmVersion:'YNX-BATCH/v0.1',networkId:N,
   rootOwner:id(1),rootId:'PUBLIC'};
 const rootRaw=canonical(root);
 const body={version:2,purpose:family,sourceId:'public-projection'};
 const frame=(role,owner,fields)=>canonical({role,owner,version:2,networkId:N,
   algorithmVersion:root.algorithmVersion,keyVersion:'1',executionHeight:'34',
   body:Buffer.from(canonical({...body,...fields})).toString('base64url'),
   member:Buffer.from('PUBLIC not a signature').toString('base64url')});
 const policy={signatureContract:{purpose:family,enrollmentFrame:'public-enroll',
   profileFrame:'public-profile',currentFrame:'public-current'},productId:'wallet',applicationId:A,
   rootDigest:sha(rootRaw),endpoint:currentURL,spki:sha('endpoint')};
 const enrollmentRaw=frame('enrollment',id(1),{service:family,rootId:root.rootId,rootOwner:id(1),
   profileOwner:id(2),currentOwner:id(3),productId:'wallet',applicationId:A,registryDigest:REG,
   platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',endpoint:currentURL,spki:policy.spki});
 const x={enrollmentDigest:sha(enrollmentRaw),subjectOwner:subject,instanceId:'PUBLIC',generation:1};
 policy.enrollmentDigest=x.enrollmentDigest;
 const profileRaw=frame('profile',id(2),x);
 const headRaw=frame('current',id(3),{...x,profileDigest:sha(profileRaw)});
 return {policy,node,rootRaw,enrollmentRaw,profileRaw,headRaw};
}
function selection(){
 const source=documentFor(finalPurpose),device=documentFor(devicePurpose);
 const binding={publicMarker:'not a registered image'};
 const uid='2001',serviceUid='2002',traversalGid='3001';
 const header=Buffer.from(JSON.stringify([V,'registration',uid,A,'1'.repeat(40),S,'2'.repeat(40),serviceUid,
    sha(source.rootRaw),sha(source.enrollmentRaw),sha(source.profileRaw),sha(canonical(binding)),REG,N,'6423','101','204'])+'\n');
 const record=approvalRecord(registration(header),point);
 const directory={device:'101',inode:'206',birthtimeNs:'1797130000000000001',changeNs:'1797130000000000011',serviceUid};
 const context={uid,serviceUid,directory:{...directory},traversalGid,runtimeDigest:sha('runtime'),roleDigest:sha('role')};
 const original={purpose,action:'create-service-journal-once',client:A,networkId:N,operationId:sha('operation'),
   realmId:sha('realm'),directory,traversalGid,runtimeDigest:context.runtimeDigest,roleDigest:context.roleDigest,
   registrationDigest:sha(header),notBeforeMs:1000,expiresAtMs:2000,consentPoint:point,binding,source,device};
 return {original,record,header,context};
}
function inspect(x,time=1500,digest){
 const data=Buffer.from(canonical(x.original));
 return validateFirstDecisionDATA(data,digest??sha(data),x.header,x.record,x.context,time);
}
test('one decision binds the actual prepared locations, two distinct profile purposes, device and installation',()=>{
 const x=selection(),start=inspect(x,1000);
 assert.equal(start.expired,false);assert.equal(start.x.registrationDigest,sha(x.header));
 assert.equal(Object.hasOwn(start.x,'database'),false);
 assert.equal(inspect(x,2000).expired,true);
 assert.throws(()=>inspect(x,999));assert.throws(()=>inspect(x,1500,sha('unrelated')));
 const edits=[
  x=>x.original.directory.inode='205',
  x=>x.original.runtimeDigest=sha('other'),x=>x.context.roleDigest=sha('other'),
  x=>x.original.networkId=sha('other'),x=>x.original.binding.publicMarker='another app',
  x=>x.original.device=documentFor(finalPurpose),
  x=>x.original.device=documentFor(devicePurpose,id(5)),
  x=>x.original.device.node.spki=sha('wrong chain'),
  x=>x.original.device.policy.signatureContract.currentFrame='public-enroll',
  x=>x.original.source.policy.signatureContract.currentFrame='',
  x=>x.original.device.policy.signatureContract.currentFrame='invalid\x00frame',
  x=>x.original.device.headRaw=x.original.source.headRaw,
  x=>x.original.device.profileRaw=x.original.device.headRaw,
  x=>x.original.device.enrollmentRaw='{}',
  x=>x.record=x.record.subarray(0,x.record.length-1),x=>x.original.extra=true,
  x=>x.original.operationId=x.original.realmId,x=>x.original.expiresAtMs=86401001
 ];
 for(const change of edits){
   const row=selection();change(row);
   assert.throws(()=>inspect(row),undefined,String(change));
 }
});
test('uninstalled runtime cannot provision from an application path or an environment override',()=>{
 const file=fileURLToPath(new URL('./commission.mjs',import.meta.url));
 const result=spawnSync(process.execPath,['--no-global-search-paths','--no-addons',file,'initialize','1234',sha('PUBLIC')],
   {cwd:'/',encoding:'utf8',env:{LANG:'C',TZ:'UTC',HOME:'/'},timeout:7000});
 assert.equal(result.status,1);assert.equal(result.stdout,'');
 const status=JSON.parse(result.stderr);
 assert.equal(status.code,'PQ_COMMISSION_LAUNCH');
 assert.equal(status.unknown,false);assert.equal(status.authorized,false);assert.equal(status.mayRetry,false);
 assert.ok(readFileSync(file).length>0);
});
test('commissioning checks the real macOS local volume',{skip:process.platform!=='darwin'},()=>{
 assert.equal(localSystemStoreDATA(import.meta.dirname),true);
});
