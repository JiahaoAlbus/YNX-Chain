// Ephemeral PUBLIC math for device authentication only. No Wallet session,
// DeviceV4 registration or transaction authority is created.
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {canonicalJSON,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {encodePQNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {encodeProductSessionProofHeaderV4,encodeProductSessionHTTPProofV4Message} from '@ynx-chain/wallet-auth/product-session-proof-v4';
import {inspectProductSessionDeviceRegistrationOriginalV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {createPQTransferPreview} from '../../src/wallet-pq-transfer-preview.mjs';
import {capturePQTransferV2OriginalDATA} from '../../src/wallet-pq-v2-original.mjs';
import {deviceNonce} from '../../src/wallet-pq-transfer-device-proof.mjs';
import {publicTransfer} from './isolated-transfer-member.mjs';
const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const require=createRequire(import.meta.resolve('@ynx-chain/wallet-auth/pq-registered-member'));
const {keyGen,batchSign,extract,encodeMember,discardBatch,destroyKey}=await import(pathToFileURL(require.resolve('@ynx/batch-v01-candidate')));
const time=n=>new Date(n).toISOString();
const hash=v=>createHash('sha256').update(v).digest('hex');
export async function deviceObservation(){
 const {account,snapshot,transfer}=await publicTransfer({networkId});
 const publicKey=keyGen({provider:'portable'});
 let batch;
 try{
  const at=Date.now(),operationId=randomUUID(),origin='ynx-wallet:local-pq',policyRevision='1';
  const intent=createPQTransferPreview({id:operationId,origin,method:'ynx_signPQNativeTransfer',params:[],
    createdAt:time(at-2000),review:{title:'Public',account,...transfer,policyRevision,
      expiresAt:time(at+45000),warning:'Public test only'}},{account,networkId});
  const review={action:'sign',networkId,nativeChainId:'6423',account,operationId,origin,transfer,
    requestDigest:hash(encodePQNativeTransfer(transfer)),policyRevision,issuedAt:time(at-1000),expiresAt:time(at+29000)};
  const policyOriginal=Buffer.from(JSON.stringify({version:snapshot.policyVersion,networkId,enableAt:snapshot.enableAt,records:snapshot.records}));
  const original=capturePQTransferV2OriginalDATA({intent,review,policyOriginal,signingSnapshot:snapshot});
  const identity={productId:'wallet',clientId:'ynx-wallet-macos-v1',applicationId:'com.ynxweb4.wallet.macos',
    bundleId:'com.ynxweb4.wallet.macos',packageId:null,origin:'app://macos/com.ynxweb4.wallet.macos',callback:'ynxwallet://wallet-auth/callback',
    canonicalOwner:account,deviceId:'public-case-'+randomUUID()};
  const registrationId=randomUUID();
  const registration=canonicalJSON({...identity,networkId,platform:'macos',registrationId,version:'4',generation:'1',revision:'1',
    pkA:publicKey.publicKey.pkA.toString('hex'),pkB:publicKey.publicKey.pkB.toString('hex'),
    registeredAt:time(at-60000),expiresAt:time(at+90000),revokedAt:null});
  const {registrationDigest}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(registration));
  const salt=randomBytes(32).toString('base64url'),sessionBinding=hash(randomBytes(32));
  const unsigned={version:'4',...identity,sessionBinding,deviceRegistrationId:registrationId,
    deviceRegistrationRevision:'1',deviceRegistrationDigest:registrationDigest,account:ynxAddressFromEVM(account),
    method:'GET',path:'/v4/product-sessions/current',bodyDigest:hash(''),nonce:deviceNonce(original,sessionBinding,salt),
    issuedAt:time(at),expiresAt:time(at+30000)};
  const session=canonicalJSON({version:'4',sessionBinding,account:unsigned.account,deviceId:identity.deviceId,
    deviceRegistrationDigest:registrationDigest,accountAuthorization:{networkId,canonicalOwner:account},
    issuedAt:time(at-45000),expiresAt:time(at+60000),scopes:['account:read']});
  ({batch}=batchSign(publicKey.privateKey,{chainId:Buffer.from(networkId,'hex'),owner:account,purpose:'PRODUCT-SESSION-HTTP-PROOF'},
    [Buffer.from(encodeProductSessionHTTPProofV4Message(unsigned,networkId))]));
  const proofHeader=encodeProductSessionProofHeaderV4(unsigned,encodeMember(extract(batch,0)));
  const data={version:2,original,salt,proofHeader};
  return {at,session,registration,data,bytes:Buffer.from(canonicalJSON(data))};
 }finally{if(batch)discardBatch(batch);destroyKey(publicKey.privateKey);}
}
