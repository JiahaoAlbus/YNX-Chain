import {parseAccountJSON} from './wallet-committed-account-data.mjs';

// Chain 8af259bff0f5227b41bb7577324cea2589dadc31 DATA only. Matching
// caller-supplied values does not authenticate a Source or authorize signing.
const invalid=()=>{throw Object.assign(Error('PQ_CONTRACT_OBSERVATION_INVALID'),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});};
const hash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&!/^0{64}$/.test(v);
const nodeId=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v)&&!/^0{40}$/.test(v);
const address=v=>typeof v==='string'&&/^0x[0-9a-f]{40}$/.test(v);
const printable=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&/^[\x20-\x7e]+$/.test(v);
const uint=(v,max)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(v))invalid();const n=BigInt(v);if(n>max)invalid();return n;};
function exact(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.getPrototypeOf(v)!==Object.prototype)invalid();const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);if(names.length!==keys.length||names.some(k=>typeof k!=='string'||!keys.includes(k)||!d[k].enumerable||!Object.hasOwn(d[k],'value')))invalid();}
const maxHeight=9223372036854775807n;

export function inspectPQContractObservationDATA(response,expected){
 try{
  exact(expected,['target','height','gatewayCommit','cometNodeId','nativeGenesisHash','cometGenesisSHA256','migrationStateHash']);
  if(!address(expected.target)||!nodeId(expected.cometNodeId)||!hash(expected.nativeGenesisHash)||!hash(expected.cometGenesisSHA256)||!hash(expected.migrationStateHash)||!nodeId(expected.gatewayCommit)||uint(expected.height,maxHeight-1n)===0n)invalid();
  exact(response,['status','text']);if(response.status!==200||typeof response.text!=='string'||Buffer.byteLength(response.text)>65536)invalid();
  const v=parseAccountJSON(response.text);exact(v,['version','source','gatewayBuild','cometNodeId','identity','executionState']);
  exact(v.gatewayBuild,['commit','release','buildTime']);exact(v.identity,['version','source','recordsView','hashAlgorithm','nativeChainId','nativeGenesisHash','cometChainId','cometGenesisSHA256','migrationStateHash','migrationHeight','initialHeight','currentStateHeight','currentStateAppHash']);
  exact(v.executionState,['height','appHash','nativeGenesisHash','target','name','sourceHash','deployedBytecodeHash','compilerConfigHash','expectedStorageCommitment']);
  const i=v.identity,s=v.executionState,b=v.gatewayBuild;
  if(v.version!=='ynx-pq-contract-execution-observation-v1'||v.source!=='configured-comet-rpc'||v.cometNodeId!==expected.cometNodeId||b.commit!==expected.gatewayCommit||!printable(b.release,128)||!printable(b.buildTime,128)||i.version!=='ynx-pq-wallet-identity-v1'||i.source!=='configured-abci-bootstrap'||i.recordsView!=='committed'||i.hashAlgorithm!=='sha256'||i.nativeChainId!=='6423'||i.cometChainId!=='ynx_6423-1'||i.nativeGenesisHash!==expected.nativeGenesisHash||i.cometGenesisSHA256!==expected.cometGenesisSHA256||i.migrationStateHash!==expected.migrationStateHash||i.currentStateHeight!==expected.height||!hash(i.currentStateAppHash))invalid();
  const migration=uint(i.migrationHeight,maxHeight-1n),initial=uint(i.initialHeight,maxHeight),height=uint(i.currentStateHeight,maxHeight-1n);if(initial!==migration+1n||height<migration||height===0n)invalid();
  if(s.height!==expected.height||s.appHash!==i.currentStateAppHash||s.nativeGenesisHash!==expected.nativeGenesisHash||s.target!==expected.target||!printable(s.name,128)||![s.sourceHash,s.deployedBytecodeHash,s.compilerConfigHash,s.expectedStorageCommitment].every(hash))invalid();
  return Object.freeze({target:s.target,height:s.height,appHash:s.appHash,name:s.name,sourceHash:s.sourceHash,deployedBytecodeHash:s.deployedBytecodeHash,compilerConfigHash:s.compilerConfigHash,expectedStorageCommitment:s.expectedStorageCommitment,source:'configured-rpc',sourceAdmission:false,accountAuthorized:false,independentFinality:false,signingAuthorized:false});
 }catch{invalid();}
}
