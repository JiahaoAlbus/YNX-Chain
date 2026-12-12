// Native owner DATA codec, exact source 78afd692; no signer or network access.
// Canonical DATA construction only. This function does not authenticate the
// snapshot, approve a transaction, sign, persist, submit or recover a result.
const MAX_U64=(1n<<64n)-1n, MAX_I64=(1n<<63n)-1n;
const fail=()=>{throw Object.assign(new Error('PQ_ETHEREUM_VALUE_INVALID'),{code:'PQ_ETHEREUM_VALUE_INVALID'});};
function uint(value){if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value))fail();const n=BigInt(value);if(n>MAX_U64)fail();return n;}
function address(value){if(typeof value!=='string'||!/^0x[0-9a-f]{40}$/.test(value))fail();return Buffer.from(value,'ascii');}
function u32(value){const out=Buffer.alloc(4);out.writeUInt32BE(Number(value));return out;}
function pair(value){return [u32(value>>32n),u32(value&0xffffffffn)];}
function frame(fields){const pieces=[u32(fields.length)];for(const field of fields)pieces.push(u32(field.length),field);return Buffer.concat(pieces);}
export function encodePQEthereumValueIntent(snapshot,review){
 if(!snapshot||!review||typeof snapshot.networkId!=='string'||!/^[0-9a-f]{64}$/.test(snapshot.networkId))fail();
 const reviewKeys=['to','txType','value','gasLimit','gasPrice','maxPriorityFeePerGas','maxFeePerGas','data','accessList'];
 if(Object.keys(review).length!==reviewKeys.length||reviewKeys.some(key=>!Object.hasOwn(review,key)))fail();
 const owner=address(snapshot.owner),to=address(review.to);if(owner.equals(to))fail();
 const chain=uint(snapshot.nativeChainId),nonce=uint(snapshot.ledgerNonce),value=uint(review.value),gas=uint(review.gasLimit),gasPrice=uint(review.gasPrice),priority=uint(review.maxPriorityFeePerGas),maxFee=uint(review.maxFeePerGas);
 if(chain===0n||chain>MAX_I64||value===0n||value>MAX_I64||gas!==21000n||!Number.isInteger(review.txType)||review.txType<0||review.txType>2||review.data!==''||review.accessList!=='')fail();
 if(review.txType===2){if(gasPrice!==0n||priority===0n||priority>maxFee)fail();}
 else if(gasPrice===0n||priority!==0n||maxFee!==0n)fail();
 const price=review.txType===2?maxFee:gasPrice;if(price>MAX_I64/gas||value>MAX_I64-price*gas)fail();
 const fields=[Buffer.from('YNX-ETHEREUM-VALUE/v1'),u32(1),Buffer.from('ABCI-INTEGER-GAS/v1'),Buffer.from(snapshot.networkId,'hex'),...pair(chain),owner,u32(review.txType),to];
 for(const n of [value,nonce,gas,gasPrice,priority,maxFee])fields.push(...pair(n));
 fields.push(Buffer.alloc(0),Buffer.alloc(0));const result=frame(fields);if(result.length!==316)fail();return result;
}
