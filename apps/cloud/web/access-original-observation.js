const requestPattern=/^[A-Za-z0-9_-]{16,128}$/;
const objectPattern=/^[A-Za-z0-9_-]{1,160}$/;
const digestPattern=/^[0-9a-f]{64}$/;
const bindingPattern=/^[0-9a-f]{128}$/;
const unknown=()=>({outcome:'UNKNOWN',currentAccess:'NOT_ASSERTED'});
const unchanged=current=>{if(!current())throw Error('Original observation unavailable; outcome UNKNOWN.')};

function validBinding(b){return b&&typeof b==='object'&&Object.keys(b).sort().join(',')==='bytes,sha3_512,sha512'&&typeof b.bytes==='string'&&/^(0|[1-9][0-9]*)$/.test(b.bytes)&&bindingPattern.test(b.sha3_512)&&bindingPattern.test(b.sha512)}
function sameBinding(a,b){if(a===undefined&&b===undefined)return true;return validBinding(a)&&validBinding(b)&&a.bytes===b.bytes&&a.sha3_512===b.sha3_512&&a.sha512===b.sha512}

async function readJSON(response,current){
 if(!response.body||typeof response.body.getReader!=='function')throw Error('Original observation unavailable; outcome UNKNOWN.');
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{for(;;){const part=await reader.read();unchanged(current);if(part.done)break;if(!(part.value instanceof Uint8Array)||(total+=part.value.byteLength)>32768)throw Error('Original observation unavailable; outcome UNKNOWN.');chunks.push(part.value)}}catch(e){try{void reader.cancel().catch(()=>{})}catch{}throw e}finally{reader.releaseLock()}
 const all=new Uint8Array(total);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.byteLength}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));
}

async function observeOriginalDecisionReceipt(receipt,context,current){
 unchanged(current);
 const {token,account,objectID}=context,endpoint=new URL(context.endpoint),base=endpoint.href.replace(/\/$/,'');
 const sel=receipt?.selection;
 if(typeof token!=='string'||!token||typeof account!=='string'||!account||!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!endpoint.pathname.endsWith('/api/v1')||receipt?.schemaVersion!==1||receipt.kind!=='access-decision'||receipt.endpoint!==base||receipt.account!==account||receipt.product!=='cloud'||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!requestPattern.test(receipt.requestID??'')||!objectPattern.test(objectID??'')||!sel||Object.keys(sel).sort().join(',')!=='accessRequestId,decision,objectId'||sel.objectId!==objectID||!/^access_[0-9a-f]{24}$/.test(sel.accessRequestId??'')||!['approved','denied'].includes(sel.decision)||(receipt.grantID!==undefined&&!/^grant_[0-9a-f]{24}$/.test(receipt.grantID)))throw Error('Original receipt does not match this Cloud selection.');
 const requestID=receipt.requestID,accessRequestId=sel.accessRequestId,decision=sel.decision,grantID=receipt.grantID;
 const session=async()=>{unchanged(current);const url=base+'/session',response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',redirect:'error'});unchanged(current);if(response.status!==200||response.url!==url||response.headers.has('content-range')||(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json'||!(response.headers.get('X-Cloud-Object-Protocols')||'').trim().split(/\s+/).includes('access-decision-once-v1'))throw Error('Original observation unavailable; outcome UNKNOWN.');const data=await readJSON(response,current),issued=Date.parse(data?.issuedAt),expires=Date.parse(data?.expiresAt),now=Date.now();if(data?.schemaVersion!==1||data.product!=='cloud'||data.account!==account||!Array.isArray(data.scopes)||!data.scopes.includes('permissions.manage')||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error('Original observation unavailable; outcome UNKNOWN.');unchanged(current)};
 await session();const url=base+'/access-decision-operations/'+encodeURIComponent(requestID),response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',redirect:'error'});unchanged(current);
 if(response.url!==url||response.headers.has('content-range')||(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json')throw Error('Original observation unavailable; outcome UNKNOWN.');
 let observed;if(response.status===200)observed=await readJSON(response,current);else if(![401,403,404,503].includes(response.status))throw Error('Original observation unavailable; outcome UNKNOWN.');
 await session();unchanged(current);if(response.status!==200||observed?.outcome==='UNKNOWN')return unknown();
 const raw=new TextEncoder().encode(objectID+'\0'+accessRequestId+'\0'+decision),hash=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));unchanged(current);const fingerprint='access.decision/v1:'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
 if(observed?.outcome!=='COMMITTED'||observed.objectId!==objectID||observed.accessRequestId!==accessRequestId||observed.decision!==decision||observed.fingerprint!==fingerprint||(decision==='approved'?!/^grant_[0-9a-f]{24}$/.test(observed.grantId??''):observed.grantId!==undefined)||(grantID!==undefined&&grantID!==observed.grantId))return unknown();
 return {outcome:'COMMITTED',currentAccess:'NOT_ASSERTED',decision:{accessRequestId,decision,...(observed.grantId?{grantId:observed.grantId}:{})}};
}

// Receipt is user-selected DATA. This function only observes the recorded ID;
// it creates no holder, makes no mutation and never treats a result as a grant.
export async function observeOriginalAccessReceipt(receipt,context,current){
 if(receipt?.kind==='access-decision')return observeOriginalDecisionReceipt(receipt,context,current);
 unchanged(current);
 const {token,account,objectID}=context,endpoint=new URL(context.endpoint),base=endpoint.href.replace(/\/$/,'');
 const grant=receipt?.kind==='object-grant-mutation';
 if(typeof token!=='string'||!token||typeof account!=='string'||!account||!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!endpoint.pathname.endsWith('/api/v1')||receipt?.schemaVersion!==1||(!grant&&receipt.kind!=='object-access-mutation')||receipt.endpoint!==base||receipt.account!==account||receipt.product!=='cloud'||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!requestPattern.test(receipt.requestID??'')||!objectPattern.test(objectID??'')||(!grant&&(!Number.isSafeInteger(receipt.resultVersion)||receipt.resultVersion<0)))throw Error('Original receipt does not match this Cloud selection.');
 const sel=receipt.selection;
 if(!sel||sel.objectId!==objectID||!digestPattern.test(sel.targetSHA256??'')||(grant?(Object.keys(sel).sort().join(',')!==(sel.expiresAt===undefined?'action,expectedRevision,objectId,role,targetSHA256':'action,expectedRevision,expiresAt,objectId,role,targetSHA256')||sel.action!=='grant-create'||sel.expectedRevision!==''||!['viewer','editor'].includes(sel.role)||(sel.expiresAt!==undefined&&(typeof sel.expiresAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(sel.expiresAt)||!Number.isFinite(Date.parse(sel.expiresAt))))||(receipt.grantId!==undefined&&!/^grant_[0-9a-f]{24}$/.test(receipt.grantId))):(Object.keys(sel).sort().join(',')!=='action,allow,expectedRevision,objectId,targetSHA256'||sel.action!=='access'||typeof sel.allow!=='boolean'||typeof sel.expectedRevision!=='string'||!/^[1-9][0-9]*$/.test(sel.expectedRevision)||BigInt(sel.expectedRevision)>=18446744073709551615n||(receipt.resultBinding!==undefined&&!validBinding(receipt.resultBinding)))))throw Error('Original receipt does not match this Cloud selection.');
 const expected=grant?{action:sel.action,objectId:sel.objectId,expectedRevision:sel.expectedRevision,targetSHA256:sel.targetSHA256,role:sel.role,...(sel.expiresAt===undefined?{}:{expiresAt:sel.expiresAt})}:{action:sel.action,objectId:sel.objectId,expectedRevision:sel.expectedRevision,targetSHA256:sel.targetSHA256,allow:sel.allow},requestID=receipt.requestID,resultVersion=receipt.resultVersion,resultBinding=receipt.resultBinding===undefined?undefined:{...receipt.resultBinding},grantId=receipt.grantId;
 const session=async()=>{unchanged(current);const url=base+'/session',response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',redirect:'error'});unchanged(current);if(response.status!==200||response.url!==url||response.headers.has('content-range')||(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json'||!(response.headers.get('X-Cloud-Object-Protocols')||'').trim().split(/\s+/).includes(grant?'grant-once-v1':'access-once-v1'))throw Error('Original observation unavailable; outcome UNKNOWN.');const data=await readJSON(response,current);const issued=Date.parse(data?.issuedAt),expires=Date.parse(data?.expiresAt),now=Date.now();if(data?.schemaVersion!==1||data.product!=='cloud'||data.account!==account||!Array.isArray(data.scopes)||!data.scopes.includes('permissions.manage')||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued)throw Error('Original observation unavailable; outcome UNKNOWN.');unchanged(current)};
 await session();unchanged(current);
 const url=base+'/object-operations/'+encodeURIComponent(requestID),response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',redirect:'error'});unchanged(current);
 if(response.url!==url||response.headers.has('content-range')||(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json')throw Error('Original observation unavailable; outcome UNKNOWN.');
 let observed;if(response.status===200)observed=await readJSON(response,current);else if(response.status!==404&&response.status!==503&&response.status!==401&&response.status!==403)throw Error('Original observation unavailable; outcome UNKNOWN.');
 await session();unchanged(current);
 if(response.status!==200||observed?.outcome==='UNKNOWN')return unknown();
 const selection=observed?.selection;
 if(observed?.outcome!=='COMMITTED'||observed.deleted||observed.objectId!==objectID||!selection||Object.keys(selection).sort().join(',')!==Object.keys(expected).sort().join(',')||Object.keys(expected).some(k=>selection[k]!==expected[k])||(grant?(!/^grant_[0-9a-f]{24}$/.test(observed.grantId??'')||(grantId!==undefined&&grantId!==observed.grantId)):(observed.revision!==(BigInt(expected.expectedRevision)+1n).toString()||(observed.version??0)!==resultVersion||!sameBinding(observed.binding,resultBinding))))return unknown();
 return grant?{outcome:'COMMITTED',currentAccess:'NOT_ASSERTED',grant:{grantId:observed.grantId,role:expected.role,expiresAt:expected.expiresAt??null,targetSHA256:expected.targetSHA256}}:{outcome:'COMMITTED',currentAccess:'NOT_ASSERTED'};
}
