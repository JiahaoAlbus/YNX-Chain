import https from 'node:https';
import {lookup} from 'node:dns';
import {isIP} from 'node:net';
import {Interface,Transaction,keccak256,getAddress} from 'ethers';
import {rpcURL,publicAddress,multiError} from './original-network-fields.mjs';

const tokenABI=new Interface(['function balanceOf(address) view returns (uint256)','function decimals() view returns (uint8)','function symbol() view returns (string)','function name() view returns (string)','function transfer(address,uint256) returns (bool)','event Transfer(address indexed from,address indexed to,uint256 value)']);
export function address(value){try{const result=getAddress(value).toLowerCase();if(result==='0x'+'0'.repeat(40))throw Error();return result}catch{throw multiError('MULTICHAIN_ADDRESS_INVALID','Enter a valid nonzero EVM address.')}}
export function quantity(value){if(typeof value!=='string'||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)||BigInt(value)>=(1n<<256n))throw multiError('MULTICHAIN_RPC_INVALID','RPC returned an invalid quantity.');return BigInt(value)}
export function units(value,decimals){
  if(typeof value!=='string'||value.length>400||!Number.isInteger(decimals)||decimals<0||decimals>255||! /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value))throw multiError('MULTICHAIN_AMOUNT_INVALID','Enter a positive decimal amount without rounding.');
  const [whole,fraction='']=value.split('.');if(fraction.length>decimals)throw multiError('MULTICHAIN_PRECISION','Amount has more decimals than this asset.');const result=BigInt(whole+fraction.padEnd(decimals,'0'));if(result===0n||result>=(1n<<256n))throw multiError('MULTICHAIN_AMOUNT_INVALID','Amount is outside the asset range.');return result;
}
export function displayUnits(value,decimals){const n=BigInt(value);if(n<0n||n>=(1n<<256n)||!Number.isInteger(decimals)||decimals<0||decimals>255)throw Error('Invalid asset units');if(!decimals)return n.toString();const padded=n.toString().padStart(decimals+1,'0'),tail=padded.slice(-decimals).replace(/0+$/,'');return padded.slice(0,-decimals)+(tail?'.'+tail:'')}
const hex=n=>'0x'+BigInt(n).toString(16);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value);
export function verifySignedRecord(raw,record){const signed=Transaction.from(raw),tx=record.transaction;if(!signed.isSigned()||signed.hash!==keccak256(raw)||signed.from?.toLowerCase()!==record.account||signed.chainId!==BigInt(tx.chainId)||signed.nonce!==Number(tx.nonce)||signed.to?.toLowerCase()!==tx.to||signed.value!==BigInt(tx.value)||signed.data!==tx.data||signed.gasLimit!==BigInt(tx.gasLimit)||signed.gasPrice!==BigInt(tx.gasPrice)||signed.type!==0)throw multiError('MULTICHAIN_SIGNED_MISMATCH','Signed bytes do not match the approved transaction.');
  if(record.asset==='native'){if(tx.to!==record.to||tx.value!==record.amount||tx.data!=='0x')throw multiError('MULTICHAIN_SIGNED_MISMATCH','Native transfer details changed.')}else{const transfer=tokenABI.parseTransaction({data:tx.data});if(tx.to!==record.asset||tx.value!=='0'||transfer?.name!=='transfer'||transfer.args[0].toLowerCase()!==record.to||transfer.args[1]!==BigInt(record.amount))throw multiError('MULTICHAIN_SIGNED_MISMATCH','Token transfer details changed.')}if(record.hash&&record.hash!==signed.hash)throw multiError('MULTICHAIN_SIGNED_MISMATCH','Recorded transaction hash changed.');return true;
}

/** Each socket uses the validated DNS result. No redirects, proxy, credential URLs or retries. */
export function publicRPCTransport({request=https.request,dnsLookup=lookup,timeout=12000}={}){
  let nextId=0;
  return async (url,method,params=[])=>{
    const target=new URL(rpcURL(url)),id=++nextId,body=JSON.stringify({jsonrpc:'2.0',id,method,params});
    return new Promise((resolve,reject)=>{
      let settled=false;const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value)};
      const lookupPublic=(hostname,options,callback)=>dnsLookup(hostname,{all:true,verbatim:true},(error,records)=>{if(error)return callback(error);if(!records?.length||records.some(r=>!publicAddress(r.address)))return callback(multiError('MULTICHAIN_RPC_PRIVATE','RPC resolved to a non-public address.'));const family=typeof options==='number'?options:options?.family;const filtered=records.filter(r=>!family||r.family===family);if(!filtered.length)return callback(multiError('MULTICHAIN_RPC_PRIVATE','No public RPC address is available.'));if(options?.all)return callback(null,filtered);callback(null,filtered[0].address,filtered[0].family)});
      let req;const timer=setTimeout(()=>{req?.destroy();finish(multiError('MULTICHAIN_RPC_TIMEOUT','RPC outcome is unknown; do not resend a recorded transaction.'))},timeout);
      try{
        const host=target.hostname.replace(/^\[|\]$/g,'');if(isIP(host)&&!publicAddress(host))throw Error('Private RPC');
        req=request(target,{method:'POST',lookup:lookupPublic,agent:false,headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},response=>{
          if(response.statusCode!==200){response.resume();finish(multiError('MULTICHAIN_RPC_HTTP','RPC must return HTTP 200 without redirects.'));return}
          let text='',bytes=0;response.on('data',chunk=>{bytes+=chunk.length;if(bytes>1000000){response.destroy();finish(multiError('MULTICHAIN_RPC_INVALID','RPC response is too large.'))}else text+=chunk});
          response.on('error',()=>finish(multiError('MULTICHAIN_RPC_UNAVAILABLE','RPC response was interrupted.')));
          response.on('end',()=>{try{const result=JSON.parse(text);if(result.jsonrpc!=='2.0'||result.id!==id||Array.isArray(result)||Object.hasOwn(result,'error')===Object.hasOwn(result,'result'))throw Error();if(result.error)throw multiError('MULTICHAIN_RPC_REJECTED','RPC rejected this request.');finish(null,result.result)}catch(e){finish(e.code?e:multiError('MULTICHAIN_RPC_INVALID','RPC returned an invalid envelope.'))}});
        });
        req.on('error',()=>finish(multiError('MULTICHAIN_RPC_UNAVAILABLE','RPC request failed. Recorded sends must be checked, not repeated.')));req.end(body);
      }catch(e){finish(e)}
    });
  };
}

export class OriginalReadAdapter{
  constructor({rpc=publicRPCTransport()}={}){this.rpc=rpc}
  call(network,method,params=[]){
    if(!['eth_chainId','eth_getBlockByNumber','eth_getCode','eth_call','eth_getTransactionReceipt',
        'eth_getTransactionByHash','eth_blockNumber'].includes(method))throw multiError('ORIGINAL_READ_ONLY','Only original queries are available.');
    return this.rpc(network.rpcUrl,method,params);
  }
  async verify(network){const chain=await this.call(network,'eth_chainId'),genesis=await this.call(network,'eth_getBlockByNumber',['0x0',false]);if(hex(quantity(chain))!==network.chainId||!hash(genesis?.hash)||genesis.hash.toLowerCase()!==network.genesis)throw multiError('MULTICHAIN_NETWORK_MISMATCH','RPC chain ID or genesis does not match the saved network.');return true}
}
