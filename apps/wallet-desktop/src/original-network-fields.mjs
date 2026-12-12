import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {types} from 'node:util';

export function multiError(code,message){return Object.assign(new Error(message),{code,data:{code}})}
// Public journal evidence may retain only a bounded own DATA code, never a
// transport message, accessor, Proxy trap or secret-bearing thrown value.
export function publicMultiErrorCode(error,fallback){
 if(error===null||!['object','function'].includes(typeof error)||types.isProxy(error))return fallback;
 const code=Object.getOwnPropertyDescriptor(error,'code')?.value;
 return typeof code==='string'&&/^[A-Z0-9_]{1,80}$/.test(code)?code:fallback;
}
export function exactObject(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).some(k=>typeof k!=='string'||!keys.includes(k)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),'value')))throw multiError('MULTICHAIN_INVALID_INPUT','Invalid network or asset input.');
}
export function publicAddress(address){
  const version=isIP(address);
  if(version===4){const [a,b,c]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)}
  // Only global-unicast IPv6; no mapped IPv4, loopback, link-local or ULA.
  if(version===6)return /^[23][0-9a-f]{3}:/i.test(address)&&!/^2001:(?:db8|0):/i.test(address);
  return false;
}
export function rpcURL(value){
  let url;try{url=new URL(value)}catch{throw multiError('MULTICHAIN_INVALID_RPC','Enter a public HTTPS RPC URL.')}
  const host=url.hostname.replace(/^\[|\]$/g,'').toLowerCase();
  if(typeof value!=='string'||value.length>2048||url.protocol!=='https:'||url.username||url.password||url.hash||url.search||!host||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||!isIP(host)&&!host.includes('.')||isIP(host)&&!publicAddress(host))throw multiError('MULTICHAIN_INVALID_RPC','Use a public HTTPS RPC without credentials, query parameters or redirects.');
  return url.href;
}
export function chainQuantity(value){try{if(typeof value!=='string'||! /^(?:[1-9][0-9]*|0x[0-9a-f]+)$/i.test(value))throw Error();const n=BigInt(value);if(n<=0n||n>=(1n<<256n)||n===6423n)throw Error();return '0x'+n.toString(16)}catch{throw multiError('MULTICHAIN_INVALID_CHAIN','Enter another EVM chain ID. YNX Testnet stays in its original view.')}}
export function boundedText(value,max=80){if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))throw multiError('MULTICHAIN_INVALID_TEXT','Enter a valid display name.');return value.trim()}
export function validateNetwork(input){
  exactObject(input,['name','rpcUrl','chainId','symbol','decimals','genesis']);
  const chainId=chainQuantity(input.chainId),genesis=input.genesis;
  if(typeof genesis!=='string'||!/^0x[0-9a-f]{64}$/.test(genesis)||genesis==='0x'+'0'.repeat(64)||input.decimals!==18)throw multiError('MULTICHAIN_INVALID_NETWORK','Verify the network identity and its native asset units.');
  const id=createHash('sha256').update('evm:'+chainId+':'+genesis).digest('hex');
  return Object.freeze({id,family:'evm',name:boundedText(input.name),rpcUrl:rpcURL(input.rpcUrl),chainId,genesis,symbol:boundedText(input.symbol,16),decimals:18});
}
export function validateToken(input){
  exactObject(input,['networkId','address','symbol','name','decimals']);
  if(typeof input.networkId!=='string'||! /^[0-9a-f]{64}$/.test(input.networkId)||typeof input.address!=='string'||! /^0x[0-9a-f]{40}$/.test(input.address)||input.address==='0x'+'0'.repeat(40)||!Number.isInteger(input.decimals)||input.decimals<0||input.decimals>255)throw multiError('MULTICHAIN_INVALID_TOKEN','Check the token contract and its decimals.');
  return Object.freeze({networkId:input.networkId,address:input.address,symbol:boundedText(input.symbol,24),name:boundedText(input.name,120),decimals:input.decimals});
}
/** Serialized, atomic new-profile files only. Invalid existing data is never reset. */
