import {Transaction,keccak256} from 'ethers';
import {exactObject,multiError,validateNetwork} from '../../original-network-fields.mjs';
import {ROUTE,encodeApprove,encodeBurn,encodeMint,decodeAndValidateMessage} from './cctp-wire.mjs';
import {validateCctpBinding} from './cctp-binding.mjs';
const fail=(code,message)=>{throw multiError('CCTP_'+code,message)};
const lower=v=>typeof v==='string'?v.toLowerCase():v;
const uint=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]*)$/.test(v)&&BigInt(v)<(1n<<256n);

/** Closed protocol calldata, called only by the original main-process service. */
export function describeCctpAction(cctp){
  exactObject(cctp,['version','intentId','step','binding','proof']);
  if(cctp.version!==1||typeof cctp.intentId!=='string'||!/^[0-9a-f-]{36}$/.test(cctp.intentId)||!['approve','burn','mint'].includes(cctp.step))fail('ACTION_INVALID','Invalid CCTP action.');
  const b=validateCctpBinding(cctp.binding),mint=cctp.step==='mint';
  let data,to;
  if(cctp.step==='approve'){to=ROUTE.source.usdc;data=encodeApprove(b.amountUnits)}
  if(cctp.step==='burn'){to=ROUTE.source.tokenMessenger;data=encodeBurn(b)}
  if(mint){if(!cctp.proof)fail('ATTESTATION_REQUIRED','The original attestation is required.');to=ROUTE.destination.messageTransmitter;data=encodeMint(cctp.proof);decodeAndValidateMessage(cctp.proof.message,{...b,destinationBlockNumber:'0'});}
  if(!mint&&cctp.proof!==null)fail('ACTION_INVALID','Only mint accepts a bound attestation.');
  const network=mint?b.destinationNetwork:b.sourceNetwork;
  const {id,family,...input}=network,validated=validateNetwork(input);
  if(id!==validated.id||family!=='evm')fail('NETWORK_CHANGED','Saved network identity changed.');
  return {network,account:b.account,asset:lower(mint?ROUTE.destination.usdc:ROUTE.source.usdc),to:lower(to),amount:b.amountUnits,value:'0',data:lower(data),maximumFee:mint?b.maxDestinationGasFeeWei:b.maxSourceGasFeeWei};
}

export function validateCctpRecord(record){
  const a=describeCctpAction(record.cctp),tx=record.transaction;
  if(JSON.stringify(record.network)!==JSON.stringify(a.network)||record.account!==a.account||record.asset!==a.asset||record.to!==a.to||record.amount!==a.amount||record.nonce!==tx?.nonce)fail('ACTION_MISMATCH','The CCTP journal does not match its original review.');
  exactObject(tx,['chainId','nonce','to','value','data','gasLimit','gasPrice','type']);
  if(tx.chainId!==a.network.chainId||tx.to!==a.to||tx.value!=='0'||tx.data!==a.data||tx.type!==0||![tx.nonce,tx.gasLimit,tx.gasPrice].every(uint)||BigInt(tx.nonce)>BigInt(Number.MAX_SAFE_INTEGER)||BigInt(tx.gasLimit)<21000n||BigInt(tx.gasPrice)===0n||BigInt(tx.gasLimit)*BigInt(tx.gasPrice)>BigInt(a.maximumFee))fail('ACTION_MISMATCH','The exact CCTP calldata, nonce or maximum gas fee changed.');
  return true;
}

export function verifyCctpSignedRecord(raw,record){
  validateCctpRecord(record);const tx=record.transaction,signed=Transaction.from(raw);
  if(!signed.isSigned()||signed.hash!==keccak256(raw)||lower(signed.from)!==record.account||signed.chainId!==BigInt(tx.chainId)||signed.nonce!==Number(tx.nonce)||lower(signed.to)!==tx.to||signed.value!==0n||signed.data!==tx.data||signed.gasLimit!==BigInt(tx.gasLimit)||signed.gasPrice!==BigInt(tx.gasPrice)||signed.type!==0||record.hash&&record.hash!==signed.hash)fail('SIGNED_MISMATCH','Signed bytes do not match the original CCTP review.');
  return true;
}

