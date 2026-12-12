import {exactObject,multiError,validateNetwork} from './original-network-fields.mjs';
import {verifySignedRecord} from './evm-original-read.mjs';
import {validateCctpRecord,verifyCctpSignedRecord} from './features/cross-chain/cctp-record.mjs';

const states=new Set(['prepared','signing-unknown','signed','unknown','submitted','included','reverted','cancelled','local-cancelled-before-broadcast']);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const quantity=value=>typeof value==='string'&&/^(?:0|[1-9][0-9]*)$/.test(value)&&BigInt(value)<(1n<<256n);
export const maxPriorReceiptObservations=32;
function validateReceiptObservation(receipt,transactionHash){
  exactObject(receipt,['hash','blockHash','blockNumber','status','confirmationScope']);
  if(!hash(receipt.hash)||receipt.hash!==transactionHash||!hash(receipt.blockHash)||!quantity(receipt.blockNumber)||![0,1].includes(receipt.status)||receipt.confirmationScope!=='rpc-block-inclusion')throw Error('Invalid receipt observation');
}
export const sameReceiptObservation=(a,b)=>a?.hash===b?.hash&&a?.blockHash===b?.blockHash&&a?.blockNumber===b?.blockNumber&&a?.status===b?.status&&a?.confirmationScope===b?.confirmationScope;
export function validateJournal(value){
  exactObject(value,['version','records']);if(value.version!==1||!Array.isArray(value.records)||value.records.length>512)throw Error('Invalid journal');
  for(const r of value.records){
    const cctp=Object.hasOwn(r,'cctp'),hasPrior=Object.hasOwn(r,'priorReceiptObservations');
    exactObject(r,['id','network','account','nonce','asset','to','amount','transaction','state','raw','hash','createdAt','updatedAt','receipt',...(cctp?['cctp']:[]),...(hasPrior?['priorReceiptObservations']:[])]);
    const {id,family,...network}=r.network;const checked=validateNetwork(network);if(checked.id!==id||family!=='evm'||typeof r.id!=='string'||! /^[0-9a-f-]{36}$/.test(r.id)||! /^0x[0-9a-f]{40}$/.test(r.account)||! /^0x[0-9a-f]{40}$/.test(r.to)||!quantity(r.nonce)||!quantity(r.amount)||BigInt(r.amount)===0n||!(r.asset==='native'||/^0x[0-9a-f]{40}$/.test(r.asset))||!states.has(r.state)||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.updatedAt)||r.createdAt<0||r.updatedAt<r.createdAt)throw Error('Invalid transaction record');
    if(cctp)validateCctpRecord(r);
    else {
    exactObject(r.transaction,['chainId','nonce','to','value','data','gasLimit','gasPrice','type']);
    const tx=r.transaction;if(tx.chainId!==checked.chainId||tx.nonce!==r.nonce||! /^0x[0-9a-f]{40}$/.test(tx.to)||![tx.value,tx.gasLimit,tx.gasPrice].every(quantity)||BigInt(tx.gasLimit)<21000n||BigInt(tx.gasPrice)===0n||tx.type!==0||typeof tx.data!=='string'||! /^0x(?:[0-9a-f]{2})*$/.test(tx.data)||tx.data.length>1000)throw Error('Invalid reviewed transaction');
    if((r.asset==='native'&&(tx.to!==r.to||tx.value!==r.amount||tx.data!=='0x'))||(r.asset!=='native'&&(tx.to!==r.asset||tx.value!=='0')))throw Error('Invalid asset transaction');
    }
    if(r.raw!==null&&(typeof r.raw!=='string'||! /^0x(?:[0-9a-f]{2})+$/.test(r.raw)||r.raw.length>32768)||r.hash!==null&&!hash(r.hash)||['prepared','signing-unknown','cancelled'].includes(r.state)&&(r.raw!==null||r.hash!==null)||!['prepared','signing-unknown','cancelled'].includes(r.state)&&(r.raw===null||r.hash===null))throw Error('Invalid signed intent');
    if(r.raw!==null)(cctp?verifyCctpSignedRecord:verifySignedRecord)(r.raw,r);
    if(r.receipt!==null)validateReceiptObservation(r.receipt,r.hash);
    if(hasPrior){
      if(!Array.isArray(r.priorReceiptObservations)||r.priorReceiptObservations.length<1||r.priorReceiptObservations.length>maxPriorReceiptObservations)throw Error('Invalid prior receipt observations');
      const unique=[];for(const prior of r.priorReceiptObservations){validateReceiptObservation(prior,r.hash);if(unique.some(existing=>sameReceiptObservation(existing,prior)))throw Error('Duplicate prior receipt observation');unique.push(prior);}
    }
    if(['included','reverted'].includes(r.state)&&!r.receipt)throw Error('Missing inclusion receipt');
    if(r.state==='included'&&r.receipt.status!==1||r.state==='reverted'&&r.receipt.status!==0)throw Error('Receipt outcome contradicts the recorded state');
    if(r.state==='local-cancelled-before-broadcast'&&r.receipt!==null)throw Error('Local cancellation is not an inclusion receipt');
    if(r.state==='signing-unknown'&&r.receipt!==null)throw Error('Unknown signing has no verified receipt');
  }
  if(new Set(value.records.map(r=>r.id)).size!==value.records.length)throw Error('Duplicate intent');
  return value;
}
