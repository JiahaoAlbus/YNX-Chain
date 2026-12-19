import {uint64} from "./transaction-durability.mjs";

const HASH=/^0x[0-9a-f]{64}$/,ACCOUNT=/^0x[0-9a-f]{40}$/;
function values(value,fields){
  if(!value||typeof value!=="object"||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error("Invalid transaction display");
  const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
  if(keys.length!==fields.length||keys.some(key=>!fields.includes(key)||!Object.hasOwn(descriptors[key],"value")))throw Error("Invalid transaction display");
  return Object.fromEntries(fields.map(key=>[key,descriptors[key].value]));
}
export function projectPendingTransactions(response,account){
  const ok=Object.getOwnPropertyDescriptor(response??{},"ok");
  if(!ok||!Object.hasOwn(ok,"value"))throw Error("Invalid pending display");
  if(ok.value===false){values(response,["ok","error"]);return null;}
  const envelope=values(response,["ok","value"]);
  if(envelope.ok!==true||typeof account!=="string"||!ACCOUNT.test(account))throw Error("Invalid pending display");
  const rows=envelope.value;
  if(!Array.isArray(rows)||Object.getPrototypeOf(rows)!==Array.prototype)throw Error("Invalid pending rows");
  const descriptors=Object.getOwnPropertyDescriptors(rows),length=descriptors.length?.value;
  // One active original plus at most 64 authenticated terminal history rows.
  // The Main journal remains the authority; these checks are display only.
  if(!Number.isSafeInteger(length)||length<0||length>65||Reflect.ownKeys(descriptors).length!==length+1)throw Error("Invalid pending rows");
  const records=[],hashes=new Set();let activePQ=0,nonPQ=0;
  for(let index=0;index<length;index++){
    if(!descriptors[index]||!Object.hasOwn(descriptors[index],"value"))throw Error("Invalid pending row");
    const source=descriptors[index].value,local=Object.getOwnPropertyDescriptor(source??{},"localRetention"),unknown=Object.getOwnPropertyDescriptor(source??{},"signingUnknown");
    if(Object.getOwnPropertyDescriptor(source??{},'kind')){
      const hasEthereumIntent=Object.hasOwn(source,'ethereumIntent');
      const capture=Object.hasOwn(source,'resultCaptureUnconfirmed');
      const progress=Object.hasOwn(source,'resultStorageConfirmed')||Object.hasOwn(source,'resultHeldInMemory');
      const terminal=['pq-finality-save-unknown','pq-finalized-succeeded','pq-finalized-rejected'].includes(Object.getOwnPropertyDescriptor(source,'status')?.value);
      const row=values(source,['hash','account','status','canRetryExact','kind','operationId',...(hasEthereumIntent?['ethereumIntent']:[]),...(progress?['resultStorageConfirmed','resultHeldInMemory']:[]),...(capture?['resultCaptureUnconfirmed']:[]),...(terminal?['consensusFinality','nativeGrant']:[])]);
      if(row.account!==account||typeof row.hash!=='string'||!HASH.test(row.hash)||hashes.has(row.hash)||!['pq-transfer','pq-migration','pq-revocation','pq-typed-action','pq-account-initial','pq-ethereum-value'].includes(row.kind)||!['pq-signed-unsubmitted','pq-save-unconfirmed','pq-submission-unknown','pq-inclusion-observed','pq-rejection-observed','pq-finality-save-unknown','pq-finalized-succeeded','pq-finalized-rejected'].includes(row.status)||row.canRetryExact!==false||typeof row.operationId!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(row.operationId))throw Error('Invalid PQ pending display');
      if(hasEthereumIntent){
        if(row.kind!=='pq-ethereum-value')throw Error('Unexpected Ethereum original facts');
        const facts=values(row.ethereumIntent,['networkId','recipient','value','maximumFee','nonce']);
        const integer=(v,max=9223372036854775807n)=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v)&&BigInt(v)<=max;
        if(typeof facts.networkId!=='string'||!/^[0-9a-f]{64}$/.test(facts.networkId)||typeof facts.recipient!=='string'||!ACCOUNT.test(facts.recipient)||!integer(facts.value)||facts.value==='0'||!integer(facts.maximumFee)||!integer(facts.nonce,18446744073709551615n))throw Error('Invalid Ethereum original facts');
        row.ethereumIntent=Object.freeze(facts);
      }
      if(row.kind==='pq-ethereum-value'&&!['pq-signed-unsubmitted','pq-save-unconfirmed'].includes(row.status))throw Error('Unsupported Ethereum original status');
      if(progress&&(typeof row.resultStorageConfirmed!=='boolean'||typeof row.resultHeldInMemory!=='boolean'))throw Error('Invalid PQ progress storage display');
      if(capture&&(!['pq-transfer','pq-migration','pq-account-initial','pq-typed-action'].includes(row.kind)||row.kind==='pq-transfer'&&row.status!=='pq-submission-unknown'||!progress||terminal||row.resultCaptureUnconfirmed!==true||row.resultStorageConfirmed!==false||row.resultHeldInMemory!==true))throw Error('Invalid original response capture display');
      if(terminal){
        const saved=row.status!=='pq-finality-save-unknown';
        if(!progress||row.resultStorageConfirmed!==saved||row.resultHeldInMemory===saved||row.consensusFinality!==saved||row.nativeGrant!==false)throw Error('Unverified PQ terminal display');
      }
      if(!terminal||row.status==='pq-finality-save-unknown')activePQ++;
      hashes.add(row.hash);records.push(Object.freeze(row));continue;
    }
    nonPQ++;
    if(unknown){
      const hasIntent=Object.hasOwn(source,'signingIntent'),hasTypedIntent=Object.hasOwn(source,'typedSigningIntent');
      if(hasIntent&&hasTypedIntent)throw Error('Ambiguous original signing intent');
      const hasUnverified=Object.hasOwn(source,'unverifiedResultInMemory'),hasOperation=Object.hasOwn(source,'signingOperation');
      if(hasOperation&&(hasIntent||hasTypedIntent))throw Error('Ambiguous original signing operation');
      const held=Object.hasOwn(source,'originalReadHeld');
      const row=values(source,["hash","account","status","canRetryExact","to","amount","signingUnknown",...(held?['originalReadHeld']:[]),...(hasIntent?['signingIntent']:[]),...(hasTypedIntent?['typedSigningIntent']:[]),...(hasUnverified?['unverifiedResultInMemory']:[]),...(hasOperation?['signingOperation']:[]),...(Object.hasOwn(source,'originalQuery')?['originalQuery']:[])]);
      if(held&&(!hasIntent||row.originalReadHeld!==true||Object.hasOwn(row,'originalQuery')))throw Error('Invalid held transfer');
      if(Object.hasOwn(row,'originalQuery')&&!hasIntent)throw Error('Missing original transfer');
      if(row.account!==account||row.hash!==null||row.to!==null||row.amount!==null||row.status!=="signing_unknown"||row.canRetryExact!==false||row.signingUnknown!==true)throw Error("Invalid unknown signing display");
      if(hasUnverified&&row.unverifiedResultInMemory!==true)throw Error('Invalid original memory retention display');
      if(hasOperation){const operation=values(row.signingOperation,['kind','operationId']);if(!['pq-revocation','pq-migration','pq-account-initial'].includes(operation.kind)||typeof operation.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(operation.operationId))throw Error('Invalid original signing operation');row.signingOperation=Object.freeze(operation);}
      if(hasIntent){
        const intent=values(row.signingIntent,['operationId','networkId','nativeChainId','recipient','amountAtoms','feeAtoms','nonce']);
        const decimal=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=18446744073709551615n;
        if(typeof intent.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(intent.operationId)||typeof intent.networkId!=='string'||!/^[0-9a-f]{64}$/.test(intent.networkId)||typeof intent.recipient!=='string'||!ACCOUNT.test(intent.recipient)||![intent.nativeChainId,intent.amountAtoms,intent.feeAtoms,intent.nonce].every(decimal)||intent.nativeChainId==='0'||intent.amountAtoms==='0')throw Error('Invalid original signing intent display');
        if(Object.hasOwn(row,'originalQuery')){
          const read=values(row.originalQuery,['operationId','queryOnly','hash']);
          if(read.operationId!==intent.operationId||read.queryOnly!==true||
            (read.hash!==null&&(typeof read.hash!=='string'||!HASH.test(read.hash))))throw Error('Invalid original reference');
          row.originalQuery=Object.freeze(read);
        }
        row.signingIntent=Object.freeze(intent);
      }
      if(hasTypedIntent){
        const intent=values(row.typedSigningIntent,['version','operationId','account','networkId','nativeChainId','nonce','intentDigest']);
        if(intent.version!==1||intent.account!==account||typeof intent.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(intent.operationId)||typeof intent.networkId!=='string'||!/^[0-9a-f]{64}$/.test(intent.networkId)||intent.nativeChainId!=='6423'||typeof intent.nonce!=='string'||!/^[1-9][0-9]{0,19}$/.test(intent.nonce)||BigInt(intent.nonce)>18446744073709551615n||typeof intent.intentDigest!=='string'||!/^[0-9a-f]{64}$/.test(intent.intentDigest))throw Error('Invalid typed original signing intent display');
        row.typedSigningIntent=Object.freeze(intent);
      }
      records.push(Object.freeze(row));continue;
    }
    const record=values(source,["hash","account","status","canRetryExact","to","amount",...(local?["localRetention"]:[])]);
    if(local){
      const flags=Object.hasOwn(record.localRetention,'originalCausePresent')||Object.hasOwn(record.localRetention,'storageCausePresent');
      const retention=values(record.localRetention,["scope","durable","originalCause","storageCause",...(flags?['originalCausePresent','storageCausePresent']:[])]);
      if(flags&&(typeof retention.originalCausePresent!=='boolean'||typeof retention.storageCausePresent!=='boolean'||retention.originalCause!==null&&!retention.originalCausePresent||retention.storageCause!==null&&!retention.storageCausePresent))throw Error('Invalid local cause presence');
      if(retention.scope!=="operation-memory"||retention.durable!==false||record.status!=="signed_unpersisted"||record.canRetryExact!==false)throw Error("Invalid local original");
      for(const cause of [retention.originalCause,retention.storageCause])if(cause!==null){const c=values(cause,["name","code","message"]);if(typeof c.name!=="string"||c.name.length>128||typeof c.message!=="string"||c.message.length>2048||c.code!==null&&(typeof c.code!=="string"||c.code.length>128))throw Error("Invalid local cause")}
      record.localRetention=Object.freeze(retention);
    }
    if(record.account!==account||typeof record.hash!=="string"||!HASH.test(record.hash)||typeof record.to!=="string"||!ACCOUNT.test(record.to)||record.to===account||typeof record.canRetryExact!=="boolean"||
      !["broadcasting","submitted","uncertain","confirmed","failed",...(local?["signed_unpersisted"]:[])].includes(record.status)||typeof record.amount!=="string"||!/^[1-9][0-9]{0,18}\.0$/.test(record.amount)||BigInt(record.amount.slice(0,-2))>9223372036854775807n)throw Error("Unbound pending row");
    if(hashes.has(record.hash))throw Error('Duplicate original hash');
    hashes.add(record.hash);records.push(Object.freeze(record));
  }
  if(activePQ>1||nonPQ>1||nonPQ>0&&activePQ>0)throw Error("Invalid pending rows");
  return Object.freeze(records);
}
// Presentation of the existing TransactionSubmissions DTO only. This neither
// proves a receipt nor authorizes retry, signing, or clearing the private journal.
export function projectPQOriginalObservation(response,{account,hash,kind}){
  const ok=Object.getOwnPropertyDescriptor(response??{},'ok');if(!ok||!Object.hasOwn(ok,'value'))throw Error('Invalid PQ observation');
  if(ok.value===false){values(response,['ok','error']);return null;}
  const envelope=values(response,['ok','value']),value=envelope.value;
  if(kind!=='pq-typed-action'&&Object.getOwnPropertyDescriptor(value??{},'outcome')?.value==='original-retained-locally'){
    const row=values(value,['account','hash','kind','outcome','networkQueryPerformed','signatureVerified','retryAuthorized','clearsOriginal','consensusFinality']);
    if(envelope.ok!==true||row.account!==account||row.hash!==hash||row.kind!==kind||!ACCOUNT.test(account??'')||!HASH.test(hash??'')||!['pq-transfer','pq-migration','pq-revocation','pq-account-initial','pq-ethereum-value'].includes(kind)||['networkQueryPerformed','signatureVerified','retryAuthorized','clearsOriginal','consensusFinality'].some(k=>row[k]!==false))throw Error('Unbound retained original');
    return Object.freeze({outcome:row.outcome});
  }
  if(kind==='pq-typed-action'){
    const row=values(value,['account','kind','operationId','hash','memberHash','networkId','actionKind','nonce','reviewExecutionHeight','executionHeight','status','outcome','signatureVerified','classicWitnessValidationRequired','networkQueryPerformed','dataOnly','nativeAdmission','permissionGranted','submitted','canRetryExact','canRetry','clearsOriginal','consensusFinality']);
    const decimal=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n;
    const networkObservation=['typed-commit-observed','typed-rejection-observed','typed-outcome-unknown'].includes(row.outcome);
    const statusMatches=row.outcome==='typed-commit-observed'?row.status==='pq-inclusion-observed':row.outcome==='typed-rejection-observed'?row.status==='pq-rejection-observed':row.outcome==='typed-outcome-unknown'?['pq-signed-unsubmitted','pq-submission-unknown'].includes(row.status):row.status==='pq-signed-unsubmitted';
    if(envelope.ok!==true||row.account!==account||row.hash!==hash||row.kind!==kind||(!networkObservation&&row.outcome!=='original-verified-locally')||row.networkQueryPerformed!==networkObservation||!statusMatches||row.signatureVerified!==true||row.dataOnly!==true||typeof row.classicWitnessValidationRequired!=='boolean'||!HASH.test(row.memberHash??'')||!/^[0-9a-f]{64}$/.test(row.networkId??'')||!/^[A-Za-z0-9_-]{1,128}$/.test(row.operationId??'')||!/^[a-z_]{1,64}$/.test(row.actionKind??'')||![row.nonce,row.reviewExecutionHeight,row.executionHeight].every(decimal)||['nativeAdmission','permissionGranted','submitted','canRetryExact','canRetry','clearsOriginal','consensusFinality'].some(k=>row[k]!==false))throw Error('Unbound local typed original');
    return Object.freeze({outcome:row.outcome});
  }
  const row=values(value,['account','hash','kind','outcome','retryAuthorized','clearsOriginal','consensusFinality',...(Object.hasOwn(value??{},'decimalFields')?['decimalFields']:[]),...(Object.hasOwn(value??{},'durability')?['durability']:[])]);
  if(envelope.ok!==true||row.account!==account||row.hash!==hash||row.kind!==kind||!['pending-local-durable','local-inclusion-durable','not-found-observed','outcome-unknown'].includes(row.outcome)||row.retryAuthorized!==false||row.clearsOriginal!==false||row.consensusFinality!==false)throw Error('Unbound PQ observation');
  return Object.freeze({outcome:row.outcome});
}
export function projectTransactionResolution(response,{account,hash,retry=false}){
  const ok=Object.getOwnPropertyDescriptor(response??{},"ok");
  if(!ok||!Object.hasOwn(ok,"value"))throw Error("Invalid transaction display");
  if(ok.value===false){values(response,["ok","error"]);return null;}
  const envelope=values(response,["ok","value"]);
  if(envelope.ok!==true)throw Error("Invalid transaction display");
  const value=envelope.value,confirmed=Object.getOwnPropertyDescriptor(value??{},"confirmed");
  if(!confirmed||!Object.hasOwn(confirmed,"value")||typeof confirmed.value!=="boolean")throw Error("Invalid transaction display");
  const submitted=retry&&Object.getOwnPropertyDescriptor(value,"status")?.value==="submitted";
  const localRejection=!retry&&Object.getOwnPropertyDescriptor(value,"status")?.value==="local-rejection-saved";
  const fields=confirmed.value
    ?["hash","account","status","confirmed","successful","actualFee","blockNumber","confirmationScope","consensusFinality","canRetryExact"]
    :submitted?["hash","account","status","confirmed","retriedExactBytes"]:localRejection?["hash","account","status","confirmed","consensusFinality","canRetryExact"]
      :["hash","account","status","durabilityStatus","confirmed","consensusFinality","canRetryExact"];
  const record=values(value,fields);
  if(typeof hash!=="string"||!HASH.test(hash)||typeof account!=="string"||!ACCOUNT.test(account)||record.hash!==hash||record.account!==account)throw Error("Unbound transaction display");
  if(record.confirmed){
    if(typeof record.successful!=="boolean"||record.status!==(record.successful?"confirmed":"failed")||record.confirmationScope!=="local-snapshot"||record.consensusFinality!==false||record.canRetryExact!==false||
      typeof record.actualFee!=="string"||record.actualFee.length>128||!/^(?:0|[1-9][0-9]*)\.(?:0|[0-9]{0,17}[1-9])$/.test(record.actualFee))throw Error("Unverified transaction display");
    uint64(record.blockNumber,{positive:true});
  }else if(localRejection){
    if(record.consensusFinality!==false||record.canRetryExact!==false)throw Error("Invalid local rejection readback");
  }else if(submitted){
    if(record.retriedExactBytes!==true)throw Error("Unverified exact retry display");
  }else if(!["durable","pending_durable","uncertain","memory_only","not_found"].includes(record.durabilityStatus)||record.status!==(record.durabilityStatus==="pending_durable"?"pending_durable":"uncertain")||record.consensusFinality!==false||typeof record.canRetryExact!=="boolean")throw Error("Unverified pending display");
  return Object.freeze(record);
}
// Read-only Main DTO: the configured RPC observation cannot confer finality,
// authorize a retry, or clear the original retained record.
export function projectPQEthereumNodeObservation(response,{account,hash,operationId}){
  const ok=Object.getOwnPropertyDescriptor(response??{},'ok');if(!ok||!Object.hasOwn(ok,'value'))throw Error('Invalid Ethereum observation');
  if(ok.value===false){values(response,['ok','error']);return null;}
  const envelope=values(response,['ok','value']),value=envelope.value,observation=Object.getOwnPropertyDescriptor(value??{},'observation')?.value;
  const fields=['account','hash','operationId','kind','source','independentFinality','consensusFinality','canRetry','clearsOriginal','observation',...(observation==='committed-on-configured-rpc'?['abciHash','executionHeight']:[])];
  const row=values(value,fields);
  if(envelope.ok!==true||!ACCOUNT.test(account??'')||!HASH.test(hash??'')||row.account!==account||row.hash!==hash||row.operationId!==operationId||row.kind!=='pq-ethereum-value'||row.source!=='configured-rpc'||!['unknown','committed-on-configured-rpc'].includes(row.observation)||['independentFinality','consensusFinality','canRetry','clearsOriginal'].some(k=>row[k]!==false))throw Error('Unbound Ethereum observation');
  if(row.observation==='committed-on-configured-rpc'&&(!HASH.test(row.abciHash??'')||! /^[1-9][0-9]{0,19}$/.test(row.executionHeight??'')||BigInt(row.executionHeight)>18446744073709551615n))throw Error('Invalid Ethereum observation identity');
  return Object.freeze({observation:row.observation});
}


export function projectOriginalSignatureRead(response,account,intent){
  const result=values(response,['ok','value']);
  if(result.ok!==true)throw Error('Original read unavailable');
  const item=values(result.value,['account','operationId','networkId','observation','hash','queryOnly','canRetry','submissionUnknown']);
  if(item.account!==account||item.operationId!==intent.operationId||item.networkId!==intent.networkId||
    item.queryOnly!==true||item.canRetry!==false||item.submissionUnknown!==true||
    !['unknown','recorded-member','recorded-failure'].includes(item.observation)||
    (item.observation==='recorded-member'?typeof item.hash!=='string'||!HASH.test(item.hash):item.hash!==null))
    throw Error('Unbound original read');
  return Object.freeze(item);
}
