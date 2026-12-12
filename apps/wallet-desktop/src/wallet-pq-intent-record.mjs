import {exactPQRecord} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {decodePQMigrationRequest,preparePQMigrationTransport,decodePQTransferRequest,preparePQTransferTransport,decodePQRevocationRequest,preparePQRevocationTransport} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQTypedOriginalRecord} from './wallet-pq-typed-original.mjs';
import {parsePQAccountInitialOriginal,createPQAccountInitialOriginalFromMember} from './wallet-pq-account-initial-original.mjs';
import {types} from 'node:util';
import {parsePQEthereumValueOriginal} from './wallet-pq-ethereum-value-original.mjs';
const fail=()=>{throw Object.assign(new Error('The original PQ journal record cannot be verified.'),{code:'PQ_ORIGINAL_RECORD_INVALID'});};
export const PQ_ORIGINAL_RESERVE_BYTES=350_000;
export const PQ_ORIGINAL_KINDS=Object.freeze(['pq-migration','pq-transfer','pq-revocation','pq-typed-action','pq-account-initial','pq-ethereum-value']);
function originalCodec(kind){
 if(kind==='pq-migration')return {decode:decodePQMigrationRequest,transport:preparePQMigrationTransport,owner:value=>value.intent.owner};
 if(kind==='pq-transfer')return {decode:decodePQTransferRequest,transport:preparePQTransferTransport,owner:value=>value.transfer.from};
 if(kind==='pq-revocation')return {decode:decodePQRevocationRequest,transport:preparePQRevocationTransport,owner:value=>value.intent.owner};
 fail();
}
/** Public signed output only, never private keys or authorization. The SDK
 * owns wire parsing; a journal read does not verify chain policy or finality. */
export function parsePQOriginalRecord(value){
 try{
  if(value&&typeof value==='object'&&!types.isProxy(value)&&Object.getOwnPropertyDescriptor(value,'kind')?.value==='pq-ethereum-value')return parsePQEthereumValueOriginal(value);
  if(value&&typeof value==='object'&&!types.isProxy(value)&&Object.getOwnPropertyDescriptor(value,'kind')?.value==='pq-account-initial')return parsePQAccountInitialOriginal(value);
  if(value&&typeof value==='object'&&!types.isProxy(value)&&Object.getOwnPropertyDescriptor(value,'kind')?.value==='pq-typed-action')return parsePQTypedOriginalRecord(value);
  exactPQRecord(value,['version','account','kind','operationId','hash','wire','status']);
  if(value.version!==1||!PQ_ORIGINAL_KINDS.includes(value.kind)||value.status!=='signed-unsubmitted'||typeof value.operationId!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(value.operationId)||typeof value.wire!=='string'||value.wire.length>349526||! /^[A-Za-z0-9_-]+$/.test(value.wire))fail();
  const wire=Buffer.from(value.wire,'base64url');if(!wire.length||wire.length>262144||wire.toString('base64url')!==value.wire)fail();
  const codec=originalCodec(value.kind),decoded=codec.decode(wire),request=codec.transport(wire);
  if(codec.owner(decoded)!==value.account||request.transportHash!==value.hash)fail();
  return Object.freeze({...value});
 }catch{fail();}
}
export function createPQOriginalRecord({account,kind,operationId,request,expected:initialExpected}){
 if(!request||request.method!=='POST'||request.contentType!=='application/octet-stream'||request.admissionIsFinality!==false)fail();
 const wire=request.body;if(!(wire instanceof Uint8Array)||wire.buffer instanceof SharedArrayBuffer)fail();
 if(kind==='pq-account-initial'){
  const original=createPQAccountInitialOriginalFromMember(wire,{expected:initialExpected,operationId});
  if(original.account!==account||request.path!=='/accounts/'+account+'/authorization/register'||request.transportHash!==original.hash||request.abciTransactionHash!==original.abciTransactionHash)fail();
  return original;
 }
 if(!PQ_ORIGINAL_KINDS.includes(kind))fail();
 const expected=originalCodec(kind).transport(wire);
 if(request.path!==expected.path||request.transportHash!==expected.transportHash)fail();
 return parsePQOriginalRecord({version:1,account,kind,operationId,hash:expected.transportHash,wire:Buffer.from(wire).toString('base64url'),status:'signed-unsubmitted'});
}
