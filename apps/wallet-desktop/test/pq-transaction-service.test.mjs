// Isolated public protocol checks. Nothing here is a registered service,
// approved wallet, enrolled device, or credential for a real payer.
import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {deviceObservation} from './helpers/isolated-wallet-observation.mjs';
import {V,N,A,S,REG,registration,request,acquired,step,checkPeer,published} from '../scripts/auth-service/transaction-profile/wire.mjs';
import {sha} from '../scripts/auth-service/transaction-profile/ledger.mjs';
import {confirmationMessage,inspectReviewDATA,checkLiveAccount} from '../scripts/auth-service/transaction-profile/review.mjs';
import {sameDeviceDATA} from '../scripts/auth-service/transaction-profile/live.mjs';
import {profileChannel} from '../scripts/auth-service/transaction-profile/channel.mjs';
import {serve} from '../scripts/auth-service/transaction-profile/entry.mjs';
const line=t=>Buffer.from(JSON.stringify(t)+'\n');
const h=sha('approved release');
const uid='501',cd='1'.repeat(40),challenge=sha('c'),lease=sha('lease');
const record=[V,'registration',uid,A,cd,S,'2'.repeat(40),'502',sha('r'),sha('e'),sha('p'),sha('i'),REG,N,'6423','333','123'];
const reg=registration(line(record));
const {registrationDigest:regId}=reg;
const frame=(packet,pid='109')=>line([uid,pid,cd,A,regId,packet.toString('base64url')]);
const requestFor=(f,pid)=>request(frame(line(f),pid));
function key(){
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const {x,y}=publicKey.export({format:'jwk'});
 return {privateKey,point:Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]).toString('hex')};
}
test('fixed runtime refuses a shell caller, invalid frames and caller-selected roles',async()=>{
 await assert.rejects(serve(),{code:'PQ_PROFILE_LAUNCH'});
 const q=[V,'acquire','1','hold',challenge,regId];
 const channel=profileChannel();channel.close();
 await assert.rejects(channel.handle(requestFor(q)),{code:'PQ_PROFILE_CHANNEL_CLOSED'});
 for(const bad of [[...q,'extra'],[V,'acquire','0',...q.slice(3)],[V,'acquire','1','','1',regId],[...q.slice(0,5),h]])
   assert.throws(()=>requestFor(bad));
 for(const raw of [line(q).subarray(0,-1),Buffer.concat([line(q),line(q)]),Buffer.from(' '+line(q)),Buffer.from('null\n')])
   assert.throws(()=>request(frame(raw)));
 for(const [at,value] of [[2,'0'],[3,'com.ynxweb4.wallet.accountqa'],[6,cd],[7,uid],[12,h],[13,h],[14,'1'],[16,'0']])
   assert.throws(()=>registration(line(record.with(at,value))));
 assert.throws(()=>checkPeer({...reg,cdHash:'3'.repeat(40)},requestFor(q).peer));
});
test('actual isolated device math and separate confirmation bind original review, session, process and operands',async()=>{
 const o=await deviceObservation(),op=o.data.original.operationId,{privateKey,point}=key();
 const selection={...reg,consentPoint:point,priorRegistrations:[]};
 const message=confirmationMessage(reg,op,o.bytes);
 const signature=sign('sha256',message,privateKey).toString('base64url');
 const packet=Buffer.from(canonicalJSON({approval:signature,proposal:o.data}));
 const owner=o.data.original.intent.principal,snap=o.data.original.signingSnapshot;
 const {revision,pkA,pkB,algorithmVersion}=snap.records[0];
 const session=JSON.parse(o.session);
 const scope={sessionOriginal:canonicalJSON({...session,accountAuthorization:{...session.accountAuthorization,
   revision,pkA,pkB,algorithmVersion}}),registrationOriginal:o.registration,
   expected:{canonicalOwner:owner,registrationDigest:session.deviceRegistrationDigest}};
 const check=(b=packet,x=selection,id=op,when=o.at,m='1',source=scope,r=regId)=>inspectReviewDATA(b,id,x,source,when,m,r);
 const {operands,data}=check();
 assert.deepEqual(operands.review_original,Buffer.from(o.data.original.reviewOriginal));
 assert.deepEqual(operands.policy_original,Buffer.from(o.data.original.policyOriginal));
 assert.equal(operands.expected.pk_a.toString('hex'),pkA);
 assert.equal(data.unsigned.nonce.length,43);
 assert.throws(()=>check(o.bytes));
 assert.throws(()=>check(packet,{...selection,consentPoint:key().point}));
 assert.throws(()=>check(packet,selection,'changed'));
 assert.throws(()=>check(packet,selection,op,o.at+30001));
 const changed={...o.data,salt:Buffer.alloc(32).toString('base64url')};
 assert.throws(()=>check(Buffer.from(canonicalJSON({proposal:changed,approval:signature}))));
 const wrong={...scope,sessionOriginal:canonicalJSON({...session,sessionBinding:sha('other')})};
 assert.throws(()=>check(packet,selection,op,o.at,'1',wrong));
 const restored={...selection,registrationDigest:h,priorRegistrations:[regId]};
 assert.throws(()=>check(packet,restored));
 const prior=check(packet,restored,op,o.at+999999,'2');
 assert.deepEqual(prior.operands,operands);
 assert.throws(()=>check(packet,{...restored,priorRegistrations:[]},op,o.at,'2'));
 const readRequest=requestFor([V,'acquire','2',op,challenge,regId]);
 const pub=requestFor([V,'publish',op,challenge,regId,packet.toString('base64url')]);
 assert.deepEqual(JSON.parse(published(pub)),[V,'published',op,challenge,regId,sha(packet)]);
 const bytes=acquired(readRequest,reg,operands,lease,o.at+5000);
 const hold={lease,peerKey:readRequest.peer.peerKey,next:1,challenge,digest:sha(bytes)};
 const advance=[V,'current',lease,challenge,'1',sha(bytes)];
 assert.deepEqual(JSON.parse(step(requestFor(advance),hold)),advance.with(1,'current-ok'));
 assert.throws(()=>step(requestFor(advance,'110'),hold));
 for(const [i,v] of [[2,h],[3,h],[4,'2'],[5,h]])assert.throws(()=>step(requestFor(advance.with(i,v)),hold));
 const expected={owner,chainId:N,nativeChainId:'6423'};
 const now=parsePQAccountAuthorization({...snap,executionHeight:'7'},expected);
 checkLiveAccount({operands,data},now,'1');
 const later=parsePQAccountAuthorization({...snap,executionHeight:'8',ledgerNonce:'2'},expected);
 assert.throws(()=>checkLiveAccount({operands,data},later,'1'));
 checkLiveAccount(prior,later,'2');
});
test('a current image and a current read must select the exact same device',()=>{
 const selection={source:{profileRaw:'final'},device:{profileRaw:'current'},binding:{version:'1'}};
 const owner='0x'+'3'.repeat(40),account='bound',registrationDigest=sha('reg');
 const at=1782395089120;
 const expected={networkId:N,canonicalOwner:owner,applicationId:A,productId:'wallet',platform:'macos',
   clientId:'ynx-wallet-macos-v1',account,registrationDigest,sessionBinding:h};
 const scope={expected,context:{scopes:['account:read']},registrationOriginal:'r',
   sessionOriginal:canonicalJSON({sessionBinding:h,accountAuthorization:{revision:'1',canonicalOwner:owner},
     issuedAt:new Date(at-10).toISOString(),expiresAt:new Date(at+10).toISOString()})};
 const common={status:'active',subjectOwner:owner,subjectKeyVersion:'1',principalId:account,dataOnly:true,
  nativeAdmission:false,executionHeight:'4',timeFloor:at,expiresAtMs:at+50};
 const association={account};
 const a={...common,profileDigest:sha('final'),runtimeImageBindingV1DATA:selection.binding,
   selection:{association,productSessionDeviceV4RegisteredFinalization:{registrationOriginal:'r',expected}}};
 const b={...common,profileDigest:sha('current'),selection:{association,productSessionDeviceV4:scope}};
 assert.equal(sameDeviceDATA(selection,a,b,at),scope);
 for(const change of [{status:'revoked'},{historical:true},{executionHeight:'5'},{profileDigest:sha('final')},
   {subjectOwner:'other'},{expiresAtMs:at},{selection:{...b.selection,productSessionDeviceV4:{...scope,registrationOriginal:'other'}}}])
   assert.throws(()=>sameDeviceDATA(selection,a,{...b,...change},at));
 assert.throws(()=>sameDeviceDATA(selection,a,b,at+10));
});
