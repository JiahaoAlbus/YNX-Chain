// Account presence, the identity GET and original transaction consent are
// three distinct checks. No consent key here can make a native chain member.
import {createPublicKey,verify} from 'node:crypto';
import {canonicalJSON} from '../../../src/wallet-canonical.mjs';
import {inspectProductSessionHTTPProofForDeviceRecordV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {parsePQAccountAuthorization,assertPQAuthorizationCurrent,inspectPQAuthorizationView} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {decodePublishedTransferDATA,inspectPublishedTransferDATA} from '../../../src/wallet-pq-transfer-device-proof.mjs';
import {pqTransferV2PublicOperandsDATA} from '../../../src/wallet-pq-v2-original.mjs';
import {A,N,MAX,hex,decode} from './wire.mjs';
import {check,sha} from './ledger.mjs';
export function publicConsentKey(point){
 check(hex(point,130)&&point.startsWith('04'),'PQ_PROFILE_CONSENT_KEY');
 const bytes=Buffer.from(point,'hex');
 const k=createPublicKey({key:{kty:'EC',crv:'P-256',x:bytes.subarray(1,33).toString('base64url'),
   y:bytes.subarray(33,65).toString('base64url')},format:'jwk'});
 check(k.asymmetricKeyType==='ec'&&k.asymmetricKeyDetails.namedCurve==='prime256v1','PQ_PROFILE_CONSENT_KEY');
 return k;
}
// The independent OS confirmation signs exactly these bytes. The private
// key is neither an account key nor a credential that can approve a GET.
export function confirmationMessage(reg,op,raw){
 return Buffer.from(JSON.stringify(['YNX-DESKTOP-APPROVE-TRANSFER/v1',A,reg.uid,reg.registrationDigest,op,sha(raw)]));
}
function confirmed(packet,reg,op,point){
 check(Buffer.isBuffer(packet)&&packet.length>0&&packet.length<=MAX,'PQ_PROFILE_PACKET_SIZE');
 const item=JSON.parse(packet.toString());
 check(item&&Object.keys(item).join(',')==='approval,proposal'&&packet.equals(Buffer.from(canonicalJSON(item))),
    'PQ_PROFILE_PACKET');
 const bytes=Buffer.from(canonicalJSON(item.proposal)),sig=decode(item.approval,72);
 check(sig.length>=8&&verify('sha256',confirmationMessage(reg,op,bytes),publicConsentKey(point),sig),'PQ_PROFILE_APPROVAL');
 return bytes;
}
function checkSubject(scope,owner,operands){
 const subject=JSON.parse(scope.sessionOriginal).accountAuthorization;
 check(subject.networkId===N&&subject.canonicalOwner===owner&&subject.algorithmVersion==='YNX-BATCH/v0.1'&&
    subject.pkA===operands.pk_a.toString('hex')&&subject.pkB===operands.pk_b.toString('hex')&&
    subject.revision===operands.key_version.toString()&&operands.owner.toString()===owner,'PQ_PROFILE_PAIR');
}
// Only called with the device scope of the supervisor-selected, freshly
// verified current profile. This returns public DATA, never an approval.
export function inspectReviewDATA(packet,op,selection,scope,at,mode,originalRegistration){
 check(mode==='1'||mode==='2','PQ_PROFILE_MODE');
 const archived=originalRegistration!==selection.registrationDigest;
 check(!archived||(mode==='2'&&selection.priorRegistrations.includes(originalRegistration)),'PQ_PROFILE_ARCHIVE');
 const bytes=confirmed(packet,{uid:selection.uid,registrationDigest:originalRegistration},op,selection.consentPoint);
 let data;
 if(mode==='1'){
   data=inspectPublishedTransferDATA(bytes,scope.registrationOriginal,scope.sessionOriginal,at);
 }else{
   // A later session can read the historical operation of this same device
   // and pair. Never send a historical GET back to the issuer.
   data=decodePublishedTransferDATA(bytes);
   const {unsigned,proofHeader}=data;
   const math=inspectProductSessionHTTPProofForDeviceRecordV4Data(proofHeader,Buffer.from(scope.registrationOriginal),
     {networkId:N,unsigned,at:unsigned.issuedAt});
   check(math.signatureVerified===true&&math.authorized===false&&math.current===false,'PQ_PROFILE_HISTORICAL_PROOF');
 }
 const {marker,review}=data;
 check(marker.operationId===op&&review.account===scope.expected.canonicalOwner&&
   data.unsigned.deviceRegistrationDigest===scope.expected.registrationDigest,'PQ_PROFILE_OPERATION');
 const operands=pqTransferV2PublicOperandsDATA(marker,marker.v2Original);
 checkSubject(scope,marker.account,operands.expected);
 return Object.freeze({operands,data});
}
export function checkLiveAccount(parsed,liveSnapshot,mode){
 const expected=parsed.operands.expected;
 const owner=expected.owner.toString();
 const active=inspectPQAuthorizationView(liveSnapshot).activeRecord;
 check(liveSnapshot.owner===owner&&active&&active.pkA===expected.pk_a.toString('hex')&&
   active.pkB===expected.pk_b.toString('hex')&&active.revision===expected.key_version.toString()&&
   BigInt(liveSnapshot.executionHeight)>=BigInt(expected.execution_height.toString()),'PQ_PROFILE_ACCOUNT_CHANGED');
 if(mode==='1'){
   const reviewed=parsePQAccountAuthorization(parsed.data.marker.v2Original.signingSnapshot,
     {chainId:N,nativeChainId:'6423',owner});
   assertPQAuthorizationCurrent(reviewed,liveSnapshot);
 }else check(mode==='2','PQ_PROFILE_MODE');
}
