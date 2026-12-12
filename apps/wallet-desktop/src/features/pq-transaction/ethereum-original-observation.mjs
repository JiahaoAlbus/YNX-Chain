import {createHash} from 'node:crypto';
import {parsePQEthereumValueOriginal} from '../../wallet-pq-ethereum-value-original.mjs';
import {PQ_PROGRESS_RESPONSE_BYTES} from '../../wallet-pq-progress.mjs';
const fail=()=>{throw Object.assign(Error('PQ_ETHEREUM_ORIGINAL_OBSERVATION_INVALID'),{code:'PQ_ETHEREUM_ORIGINAL_OBSERVATION_INVALID'});};
const hash=bytes=>'0x'+createHash('sha256').update(bytes).digest('hex');
/** A bounded configured-node observation only: never finality, permission,
 * broadcast eligibility, or a reason to clear the original journal record. */
export function inspectPQEthereumOriginalObservation(original,response){
 const saved=parsePQEthereumValueOriginal(original);
 if(!response||![200,202].includes(response.status)||typeof response.text!=='string'||Buffer.byteLength(response.text)>PQ_PROGRESS_RESPONSE_BYTES)fail();
 let v;try{v=JSON.parse(response.text)}catch{fail()}
 if(!v||typeof v!=='object'||Array.isArray(v)||v.type!=='pq_ethereum_value'||v.source!=='comet-rpc'||v.nativeTransactionHash&&v.nativeTransactionHash!==saved.hash)fail();
 const common={account:saved.account,hash:saved.hash,operationId:saved.operationId,kind:saved.kind,source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false};
 if(response.status===202){if(v.status!=='unknown'||v.committed!==false)fail();return Object.freeze({...common,observation:'unknown'});}
 const wire=Buffer.from(saved.wire,'base64url'),transport=Buffer.from(JSON.stringify({version:1,type:'pq_ethereum_value',wireHex:wire.toString('hex')}));
 const rev=saved.ethereum.review,snapshot=saved.ethereum.signingSnapshot;
 if(v.status!=='committed'||v.committed!==true||v.profile!=='ABCI-INTEGER-GAS/v1'||v.nativeTransactionHash!==saved.hash||v.abciTransactionHash!==hash(transport)||v.wire!==wire.toString('base64')||v.transport!==transport.toString('base64')||v.from!==saved.account||v.to!==rev.to||v.transactionType!==String(rev.txType)||v.value!==rev.value||v.nonce!==snapshot.ledgerNonce||v.gasLimit!==rev.gasLimit||v.gasPrice!==rev.gasPrice||v.maxPriorityFeePerGas!==rev.maxPriorityFeePerGas||v.maxFeePerGas!==rev.maxFeePerGas||! /^[1-9][0-9]*$/.test(v.executionHeight??''))fail();
 // The configured gateway's 200 read includes the original committed view.
 // Check its execution identity and integer effects before describing the RPC
 // observation. This remains a single-node report, not a finality proof.
 const price=rev.txType===2?rev.maxPriorityFeePerGas:rev.gasPrice;
 const originalView=v.original,consumed=BigInt(snapshot.ledgerNonce)+1n;
 const u32=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,9})$/.test(value)&&BigInt(value)<=4294967295n;
 if(v.submitted!==false||consumed>18446744073709551615n||v.consumedNonce!==consumed.toString()||v.effectiveGasPrice!==price||v.fee!==(BigInt(price)*BigInt(rev.gasLimit)).toString()||!u32(v.cometIndex)||BigInt(v.executionHeight)>9223372036854775807n||v.readbackUrl!=='/transactions/pq/ethereum/originals/'+saved.hash||v.abciReadbackUrl!=='/transactions/pq/ethereum/'+v.abciTransactionHash||!originalView||typeof originalView!=='object'||Array.isArray(originalView)||originalView.source!=='comet-rpc'||originalView.nativeTransactionHash!==saved.hash||originalView.abciTransactionHash!==v.abciTransactionHash||originalView.executionHeight!==v.executionHeight||originalView.wire!==v.wire||originalView.transport!==v.transport)fail();
 return Object.freeze({...common,observation:'committed-on-configured-rpc',abciHash:v.abciTransactionHash,executionHeight:v.executionHeight});
}
