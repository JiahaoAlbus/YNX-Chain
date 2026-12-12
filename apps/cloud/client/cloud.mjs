#!/usr/bin/env node
import {constants} from 'node:fs';
import {open, rename, unlink, lstat} from 'node:fs/promises';
import {basename, dirname, resolve} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {CloudObjectClient, bindBytes, bindShareTarget} from './object-client.mjs';
import {readCloudSessionFile,saveCloudSessionFile,replaceCloudSessionFile,claimCloudSessionRevoke} from './session-file.mjs';
import {originalLinkWorkflow,readOriginalLinkFile} from './link-workflow.mjs';
import {downloadOriginal} from './download-original.mjs';

// Session stays in the process environment, never argv, receipt, output or logs.
const base = process.env.YNX_CLOUD_API;
const token = process.env.YNX_CLOUD_TOKEN;
const sessionFile = process.env.YNX_CLOUD_SESSION_FILE;
const [command, ...args] = process.argv.slice(2);
const MAX_BYTES = 8 * 1024 * 1024;

async function requirePrivateParent(path) { const d=await lstat(dirname(resolve(path))); if(!d.isDirectory()||d.isSymbolicLink()||(d.mode&0o077)!==0||(process.getuid&&d.uid!==process.getuid()))throw Error('Private owned receipt directory required'); }
async function syncDirectory(path) { const dir = await open(dirname(resolve(path)), 'r'); try { await dir.sync(); } finally { await dir.close(); } }
async function exclusiveWrite(path, bytes) {
  const file = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  await syncDirectory(path);
}
async function replaceReceipt(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await exclusiveWrite(temporary, JSON.stringify(value)+'\n'); await rename(temporary,path); await syncDirectory(path); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
async function readFileBounded(path, limit, privateOwned=false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error('Regular file within size limit required');
    if(privateOwned&&((stat.mode&0o077)!==0||stat.nlink!==1||process.getuid&&stat.uid!==process.getuid()))throw Error('Private original upload receipt required');
    const body = Buffer.alloc(limit + 1); let size = 0;
    while (size < body.length) { const {bytesRead} = await file.read(body, size, body.length-size, null); if (!bytesRead) break; size += bytesRead; }
    if (size > limit) throw Error('File exceeds size limit');
    return body.subarray(0,size);
  } finally { await file.close(); }
}
async function claimObjectSubmission(path, receipt) {
  if (typeof receipt.requestID !== 'string' || !/^[-A-Za-z0-9_]{16,128}$/.test(receipt.requestID)) {
    throw Error('Invalid original object request identity');
  }
  const folder = receipt.kind === 'folder-create';
  const claimPath = `${path}.${folder ? 'folder' : 'object'}-enter`;
  const selection = folder
    ? [receipt.endpoint, receipt.account, receipt.product, receipt.name, receipt.parentId]
    : [receipt.kind ?? 'file-upload', receipt.endpoint, receipt.account, receipt.product,
      receipt.name, receipt.parentId, receipt.binding, receipt.selection, receipt.resultVersion, receipt.resultBinding];
  const fingerprint = createHash('sha256').update(JSON.stringify(selection)).digest('hex');
  const claim = {schemaVersion: 1, requestID: receipt.requestID, fingerprint};
  try {
    await exclusiveWrite(claimPath, JSON.stringify(claim)+'\n');
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const existing = JSON.parse((await readFileBounded(claimPath,1024,true)).toString('utf8'));
  if (existing?.schemaVersion !== 1 || existing.requestID !== claim.requestID || existing.fingerprint !== fingerprint) {
    throw Error('Submission claim belongs to another original operation');
  }
  return false;
}
// Match encoding/json's original initiation selection exactly. The digest is
// DATA identity only; the current session and server ACL remain mandatory.
function multipartInitiationFingerprint(selection) {
  if(!selection||Object.keys(selection).sort().join(',')!=='encryption,expectedHash,expectedSize,mime,name,parentId'||typeof selection.name!=='string'||!selection.name||selection.name!==selection.name.trim()||Buffer.byteLength(selection.name)>180||/[\x00/\\]/.test(selection.name)||typeof selection.parentId!=='string'||(selection.parentId&&!/^[A-Za-z0-9_-]{1,160}$/.test(selection.parentId))||selection.mime!=='application/octet-stream'||JSON.stringify(selection.encryption)!=='{"clientSide":false}'||!Number.isSafeInteger(selection.expectedSize)||selection.expectedSize<1||selection.expectedSize>64*1024*1024||!/^[0-9a-f]{64}$/.test(selection.expectedHash??''))throw Error('Invalid original multipart selection');
  const value={Request:{parentId:selection.parentId,kind:'file',name:selection.name,mime:selection.mime,content:null,encryption:{clientSide:false}},ExpectedSize:selection.expectedSize,ExpectedHash:selection.expectedHash};
  const encoded=JSON.stringify(value).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  return 'multipart.initiate/v1:'+createHash('sha256').update(encoded).digest('hex');
}
// This marker is bound to the original private receipt path. A late observer
// cannot make an already retired upload writable by replacing its JSON state.
async function multipartRetirement(path,receipt,uploadID) {
  const markerPath=path+'.multipart-retired';
  if(uploadID!==undefined){
    const expected={schemaVersion:1,endpoint:receipt.endpoint,account:receipt.account,product:receipt.product,requestID:receipt.requestID,uploadID,fingerprint:multipartInitiationFingerprint(receipt.selection)};
    try{await exclusiveWrite(markerPath,JSON.stringify(expected)+'\n');return true;}catch(error){if(error.code!=='EEXIST')throw error;}
  }
  let actual;try{actual=JSON.parse((await readFileBounded(markerPath,2048,true)).toString('utf8'));}catch(error){if(error.code==='ENOENT')return false;throw error;}
  const fingerprint=multipartInitiationFingerprint(receipt.selection);
  if(actual?.schemaVersion!==1||actual.endpoint!==receipt.endpoint||actual.account!==receipt.account||actual.product!==receipt.product||actual.requestID!==receipt.requestID||!/^upload_[0-9a-f]{24}$/.test(actual.uploadID??'')||actual.fingerprint!==fingerprint||(receipt.uploadID!==undefined&&receipt.uploadID!==actual.uploadID)||(uploadID!==undefined&&uploadID!==actual.uploadID))throw Error('Retirement marker belongs to another original upload');
  return true;
}
async function lookupEnteredObject(requestID, client) {
  try { return await client.lookupOriginal(requestID); }
  catch (error) {
    // A failed observation is not evidence that the entered write failed.
    // Keep the server status and first cause without authorizing a resubmission.
    throw Object.assign(Error('Original object outcome UNKNOWN; query the same request', {cause:error}), {outcome:'UNKNOWN',requestID,...(Number.isInteger(error?.status)?{status:error.status}:{})});
  }
}
async function readPrivateCapability(path) {
  const file = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=await file.stat();
    if(!stat.isFile() || stat.size>8192 || (stat.mode&0o077)!==0 || stat.nlink!==1 || (process.getuid && stat.uid!==process.getuid())) throw Error('Private capability file required');
    const buffer=Buffer.alloc(8193);let size=0;
    while(size<buffer.length){const {bytesRead}=await file.read(buffer,size,buffer.length-size,null);if(!bytesRead)break;size+=bytesRead;}
    if(size>8192)throw Error('Capability file exceeds bound');const bytes=buffer.subarray(0,size);
    let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw Error('Invalid private capability file');}
    if(value.schemaVersion!==1 || value.endpoint!==new URL(base).href.replace(/\/$/,'') || typeof value.token!=='string' || !value.binding || !Number.isSafeInteger(value.version) || value.version<1)throw Error('Pinned capability belongs to another endpoint or version');
    if(value.kind==='original-link-capability'){
      const original=await readOriginalLinkFile(path);if(original.state!=='COMMITTED'||original.cancelRequested)throw Error('Original capability is unconfirmed or retired');
    }
    return value;
  } finally {await file.close();}
}
const print = data => process.stdout.write(JSON.stringify(data)+'\n');
const required = count => { if (args.length !== count) throw Error('Invalid arguments; see apps/cloud/client/README.md'); };
try {
  const linkOnly=command==='link-download';
  if(!linkOnly&&sessionFile&&token)throw Error('Choose the original session environment or its private file, not both');
  let saved=!linkOnly&&sessionFile?await readCloudSessionFile(sessionFile,base):undefined;
  const terminal=saved&&['REVOKED','UNAVAILABLE'].includes(saved.state);
  if(saved?.state==='REVOKE_UNKNOWN'&&!['session-status','session-revoke'].includes(command))throw Object.assign(Error('Reconcile the original session revocation before another file operation'),{outcome:'REVOKE_UNKNOWN'});
  if(terminal&&!['session-status','session-revoke'].includes(command))throw Error('Original Cloud session is unavailable');
  const client=terminal?undefined:new CloudObjectClient(base,linkOnly?undefined:saved?.token??token,{allowLoopbackHTTP:process.env.YNX_CLOUD_LOCAL_HTTP==='1',allowAnonymousLinks:linkOnly});
  const finishSession=async state=>{
    const {token:discard,...retained}=saved;
    saved={...retained,state};await replaceCloudSessionFile(sessionFile,saved);
    print({outcome:state,session:saved.session});
  };
  if(command==='session-save'){
    required(1);if(saved)throw Error('Session save requires the original session environment');
    const session=await client.currentSession();await saveCloudSessionFile(args[0],base,token,session);
    print({outcome:'SAVED',sessionFile:resolve(args[0]),session});
  }else if(command==='session-status'){
    required(0);
    if(terminal)print({outcome:saved.state,session:saved.session});
    else try{print({outcome:saved?.state==='REVOKE_UNKNOWN'?'REVOKE_UNKNOWN':'ACTIVE',session:await client.currentSession()});}
    catch(error){if(error.status===401&&saved)await finishSession('UNAVAILABLE');else throw error;}
  }else if(command==='session-revoke'){
    required(0);if(!saved)throw Error('A private session file is required to preserve original revocation outcome');
    if(terminal)print({outcome:saved.state,session:saved.session});
    else {
      const first=await claimCloudSessionRevoke(sessionFile,saved);
      if(first&&saved.state==='ACTIVE'){
        saved={...saved,state:'REVOKE_UNKNOWN'};await replaceCloudSessionFile(sessionFile,saved);
        try{await client.revokeSession();await finishSession('REVOKED');}
        catch(error){if(error.status===401)await finishSession('UNAVAILABLE');else throw Object.assign(Error('Original session revocation outcome is UNKNOWN; repeat only to query the same session'),{outcome:'REVOKE_UNKNOWN'});}
      }else{
        try{await client.currentSession();throw Object.assign(Error('Original session remains available; revocation outcome UNKNOWN and no DELETE was replayed'),{outcome:'REVOKE_UNKNOWN'});}
        catch(error){if(error.status===401)await finishSession('UNAVAILABLE');else throw error;}
      }
    }
  }else if(command==='list') {
    if(args.length>4)throw Error('list [PARENT_ID] [CURSOR] [LIMIT] [SNAPSHOT]');print(await client.list({parentId:args[0]??'',cursor:args[1]??'',limit:args[2]===undefined?200:Number(args[2]),snapshot:args[3]??''}));
  }else if(command==='trash-list'){
    required(0);print(await client.listTrash());
  }else if(command==='deletions'){
    required(0);print(await client.deletionStatus());
  }else if(command==='access-requests'){
    required(1);print(await client.accessRequests(args[0]));
  }else if(command==='grant-revoke-original'||command==='grant-revoke-observe'){
    const observing=command==='grant-revoke-observe';
    if(args.length!==(observing?1:4))throw Error('grant-revoke-original OBJECT GRANT CONFIRM PRIVATE_RECEIPT or grant-revoke-observe PRIVATE_RECEIPT');
    const receiptPath=observing?args[0]:args[3],endpoint=new URL(base).href.replace(/\/$/,'');await requirePrivateParent(receiptPath);
    const checkSession=async receipt=>{const s=await client.currentSession(),now=Date.now();if(s.product!=='cloud'||!s.scopes.includes('permissions.manage')||Date.parse(s.issuedAt)>now||Date.parse(s.expiresAt)<=now||receipt&&s.account!==receipt.account)throw Error('Current original permissions.manage session required');return s;};
    const session=await checkSession();let selection;
    if(!observing){const [objectId,grantId,confirmation]=args;if(!/^[A-Za-z0-9_-]{1,160}$/.test(objectId)||!/^grant_[0-9a-f]{24}$/.test(grantId)||confirmation!=='CONFIRM')throw Error('Exact object, grant and CONFIRM required');selection={objectId,grantId};}
    let receipt;try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}catch(e){if(e.code!=='ENOENT'||observing)throw e;await client.requireOriginalGrantRevokeProtocol();receipt={schemaVersion:1,kind:'grant-revoke',endpoint,account:session.account,product:session.product,selection,requestID:randomUUID(),state:'PREPARED'};await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');}
    const sel=receipt?.selection;
    if(receipt?.schemaVersion!==1||receipt.kind!=='grant-revoke'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||!/^[-A-Za-z0-9_]{16,128}$/.test(receipt.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!sel||Object.keys(sel).sort().join(',')!=='grantId,objectId'||!/^[A-Za-z0-9_-]{1,160}$/.test(sel.objectId??'')||!/^grant_[0-9a-f]{24}$/.test(sel.grantId??'')||!observing&&JSON.stringify(sel)!==JSON.stringify(selection))throw Error('Receipt belongs to another original grant revocation');
    const unknown=cause=>Object.assign(Error('Original grant revocation outcome UNKNOWN; query the same request without resending',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if(!observing&&receipt.state==='PREPARED'){
      await client.requireOriginalGrantRevokeProtocol();
      if(await claimObjectSubmission(receiptPath,receipt)){receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);try{await client.enterOriginalGrantRevoke(receipt.requestID,sel);}catch(cause){throw unknown(cause);}}
    }
    let result;try{result=await client.observeOriginalGrantRevoke(receipt.requestID);await checkSession(receipt);}catch(cause){throw unknown(cause);}
    const fingerprint='grant.revoke/v1:'+createHash('sha256').update(sel.objectId+'\0'+sel.grantId).digest('hex');
    if(result?.outcome!=='COMMITTED'||result.objectId!==sel.objectId||result.grantId!==sel.grantId||result.fingerprint!==fingerprint)throw unknown();
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED'});print({...result,requestID:receipt.requestID,currentAccess:'NOT_ASSERTED'});
  }else if(command==='access-decision-original'||command==='access-decision-observe'){
    const observing=command==='access-decision-observe';
    if(args.length!==(observing?1:5))throw Error('access-decision-original OBJECT REQUEST approved|denied CONFIRM PRIVATE_RECEIPT or access-decision-observe PRIVATE_RECEIPT');
    const receiptPath=observing?args[0]:args[4],endpoint=new URL(base).href.replace(/\/$/,'');
    await requirePrivateParent(receiptPath);
    const checkSession=async receipt=>{const s=await client.currentSession(),now=Date.now();if(s.product!=='cloud'||!s.scopes.includes('permissions.manage')||Date.parse(s.issuedAt)>now||Date.parse(s.expiresAt)<=now||receipt&&s.account!==receipt.account)throw Error('Current original permissions.manage session required');return s;};
    const session=await checkSession();let selection;
    if(!observing){const [objectId,accessRequestId,decision,confirmation]=args;if(!/^[A-Za-z0-9_-]{1,160}$/.test(objectId)||!/^access_[0-9a-f]{24}$/.test(accessRequestId)||!['approved','denied'].includes(decision)||confirmation!=='CONFIRM')throw Error('Exact object, request, decision and CONFIRM required');selection={objectId,accessRequestId,decision};}
    let receipt;try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}catch(e){if(e.code!=='ENOENT'||observing)throw e;await client.requireOriginalAccessDecisionProtocol();receipt={schemaVersion:1,kind:'access-decision',endpoint,account:session.account,product:session.product,selection,requestID:randomUUID(),state:'PREPARED'};await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');}
    const sel=receipt?.selection;
    if(receipt?.schemaVersion!==1||receipt.kind!=='access-decision'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||!/^[-A-Za-z0-9_]{16,128}$/.test(receipt.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!sel||!/^[A-Za-z0-9_-]{1,160}$/.test(sel.objectId??'')||!/^access_[0-9a-f]{24}$/.test(sel.accessRequestId??'')||!['approved','denied'].includes(sel.decision)||!observing&&JSON.stringify(sel)!==JSON.stringify(selection))throw Error('Receipt belongs to another original access decision');
    const unknown=cause=>Object.assign(Error('Original access decision outcome UNKNOWN; query the same request without resending',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if(!observing&&receipt.state==='PREPARED'){
      await client.requireOriginalAccessDecisionProtocol();
      if(await claimObjectSubmission(receiptPath,receipt)){receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);try{await client.enterOriginalAccessDecision(receipt.requestID,sel);}catch(cause){throw unknown(cause);}}
    }
    let result;try{result=await client.observeOriginalAccessDecision(receipt.requestID);await checkSession(receipt);}catch(cause){throw unknown(cause);}
    const fingerprint='access.decision/v1:'+createHash('sha256').update(sel.objectId+'\0'+sel.accessRequestId+'\0'+sel.decision).digest('hex');
    if(result?.outcome!=='COMMITTED'||result.objectId!==sel.objectId||result.accessRequestId!==sel.accessRequestId||result.decision!==sel.decision||result.fingerprint!==fingerprint||(sel.decision==='approved'?!/^grant_[0-9a-f]{24}$/.test(result.grantId??''):result.grantId!==undefined)||(receipt.grantID!==undefined&&receipt.grantID!==result.grantId))throw unknown();
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',...(result.grantId?{grantID:result.grantId}:{})});print({...result,requestID:receipt.requestID,currentAccess:'NOT_ASSERTED'});
  } else if(command==='get') {
    required(1);print(await client.get(args[0]));
  } else if (command === 'upload') {
    if(args.length!==2&&args.length!==3)throw Error('upload FILE PRIVATE_RECEIPT [PARENT_ID]');
    const [source, receiptPath] = args, bytes = await readFileBounded(source,MAX_BYTES);
    const parentId=args[2]??'';
    const session=await client.currentSession();
    const intent = {schemaVersion:2, account:session.account, product:session.product, endpoint:new URL(base).href.replace(/\/$/, ''), name:basename(source), binding:bindBytes(bytes),parentId};
    let receipt;
    try { receipt = JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      receipt = {...intent, requestID:randomUUID(), state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if (JSON.stringify(receipt.binding) !== JSON.stringify(intent.binding) || receipt.endpoint !== intent.endpoint || receipt.name !== intent.name || ![1,2].includes(receipt.schemaVersion)) throw Error('Receipt belongs to different upload bytes or endpoint');
    if(receipt.schemaVersion===2&&(receipt.account!==session.account||receipt.product!==session.product))throw Error('Receipt belongs to another original Cloud account or product');
    if((receipt.parentId??'')!==parentId)throw Error('Receipt belongs to another original parent folder');
    if(!['PREPARED','SUBMITTED','COMMITTED'].includes(receipt.state))throw Error('Invalid original upload receipt state');
    if(receipt.schemaVersion===1&&receipt.state==='PREPARED')throw Error('Legacy prepared receipt has no original account binding; preserve it for reconciliation');
    if (receipt.state !== 'PREPARED' || !(await claimObjectSubmission(receiptPath,receipt))) {
      // Query only, including after connection loss, process death or restart.
      // A 404 is an observation, never authority to submit another operation.
      const observation = await lookupEnteredObject(receipt.requestID,client);
      if(observation.selection!==undefined)throw Error('Original request is a version mutation, not this upload');
      if((observation.parentId??'')!==parentId)throw Error('Original upload parent folder differs');
      if (observation.outcome === 'COMMITTED' && !observation.deleted) {
        if (JSON.stringify(observation.binding) !== JSON.stringify(intent.binding)) throw Error('Original result binding differs');
        await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',objectID:observation.objectId});
      }
      print(observation);
    } else {
      // This durable transition happens BEFORE any HTTP write. If interrupted,
      // the next invocation observes this same request instead of re-uploading.
      receipt.state = 'SUBMITTED'; await replaceReceipt(receiptPath,receipt);
      const object = await client.create(receipt.requestID,{name:intent.name,bytes,parentId});
      await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',objectID:object.id});
      print({outcome:'COMMITTED',requestID:receipt.requestID,objectID:object.id,revision:object.revision});
    }
  } else if(command==='folder-original'){
    if(args.length!==2&&args.length!==3)throw Error('folder-original NAME PRIVATE_RECEIPT [PARENT_ID]');
    const [name,receiptPath]=args,parentId=args[2]??'',session=await client.currentSession(),endpoint=new URL(base).href.replace(/\/$/,'');
    if(!name.trim()||/[\/\0]/.test(name))throw Error('Explicit folder name required');
    const readReceipt = async () => JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));
    let receipt;
    try {
      receipt = await readReceipt();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      receipt = {schemaVersion:1,kind:'folder-create',account:session.account,product:session.product,endpoint,name,parentId,requestID:randomUUID(),state:'PREPARED'};
      try { await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n'); }
      catch (createError) {
        if (createError.code !== 'EEXIST') throw createError;
        receipt = await readReceipt();
      }
    }
    if(receipt?.schemaVersion!==1||receipt.kind!=='folder-create'||receipt.account!==session.account||receipt.product!==session.product||receipt.endpoint!==endpoint||receipt.name!==name||receipt.parentId!==parentId||typeof receipt.requestID!=='string'||!/^[-A-Za-z0-9_]{16,128}$/.test(receipt.requestID)||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state))throw Error('Receipt belongs to another original folder');
    const unknown = () => Object.assign(Error('Original folder outcome UNKNOWN; query the same request'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if (receipt.state === 'PREPARED' && await claimObjectSubmission(receiptPath,receipt)) {
      receipt = {...receipt,state:'UNKNOWN'};
      await replaceReceipt(receiptPath,receipt);
      try { await client.createFolder(receipt.requestID,name,parentId); }
      catch { throw unknown(); }
    }
    const original = await lookupEnteredObject(receipt.requestID,client);
    if(original?.outcome!=='COMMITTED'||original.selection!==undefined||original.kind!=='folder'||(original.parentId??'')!==parentId||!original.objectId||receipt.objectID&&receipt.objectID!==original.objectId)throw unknown();
    if(!original.deleted){const object=await client.get(original.objectId);if(object.id!==original.objectId||object.kind!=='folder'||(object.parentId??'')!==parentId)throw Error('Original folder scope changed');}
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',objectID:original.objectId});print(original);
  } else if (command === 'operation') {
    required(1); print(await client.lookupOriginal(args[0]));
  } else if (command === 'download') {
    if (args.length !== 2 && args.length !== 3) throw Error('download OBJECT_ID NEW_FILE [VERSION]');
    const bytes = await client.download(args[0], args[2] === undefined ? undefined : Number(args[2]));
    await exclusiveWrite(args[1],bytes); print({outcome:'VERIFIED',binding:bindBytes(bytes)});
  } else if(command==='download-original'){
    if(args.length!==3&&args.length!==4)throw Error('download-original OBJECT_ID NEW_FILE PRIVATE_RECEIPT [VERSION]');
    print(await downloadOriginal(client,base,args[0],args[1],args[2],{version:args[3]===undefined?undefined:Number(args[3])}));
  } else if (command === 'versions') {
    required(1); print(await client.versions(args[0]));
  } else if(command==='put-original'||command==='restore-original'){
    required(4);
    const put=command==='put-original',id=args[0],receiptPath=args[3];
    const expectedRevision=put?args[1]:args[2];
    if(!/^[1-9][0-9]*$/.test(expectedRevision)||BigInt(expectedRevision)>=18446744073709551615n)throw Error('Invalid expected original revision');
    const body=put?await readFileBounded(args[2],MAX_BYTES):undefined;
    const historical=put?undefined:Number(args[1]);
    if(!put&&(!Number.isSafeInteger(historical)||historical<1))throw Error('Invalid historical version');
    const selection={action:put?'put':'restore',objectId:id,expectedRevision,...(put?{contentBinding:bindBytes(body)}:{historicalVersion:historical})};
    const session=await client.currentSession(),endpoint=new URL(base).href.replace(/\/$/,'');
    let receipt;
    try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT')throw error;
      const object=await client.get(id);
      if(object.revision!==expectedRevision)throw Error('Original expected revision is stale');
      const resultBinding=put?selection.contentBinding:(await client.versions(id)).find(v=>v.number===historical)?.binding;
      if(!resultBinding)throw Error('Original historical binding unavailable');
      receipt={schemaVersion:1,kind:'object-version-mutation',endpoint,account:session.account,product:session.product,selection,resultBinding,requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt.schemaVersion!==1||receipt.kind!=='object-version-mutation'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||JSON.stringify(receipt.selection)!==JSON.stringify(selection)||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state))throw Error('Receipt belongs to another original version operation');
    if(receipt.state==='PREPARED' && await claimObjectSubmission(receiptPath,receipt)){
      receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
      try{if(put)await client.put(id,expectedRevision,body,{requestID:receipt.requestID});else await client.restore(id,historical,expectedRevision,{requestID:receipt.requestID});}
      catch{throw Object.assign(Error('Original version operation outcome UNKNOWN; query this same request without another mutation'),{outcome:'UNKNOWN',requestID:receipt.requestID});}
    }
    // Every entered original, including404 or UNKNOWN, is GET-only. Content
    // equality/current revision alone never proves which request committed.
    const observation=await lookupEnteredObject(receipt.requestID,client);
    if(observation.outcome!=='COMMITTED'||observation.objectId!==id||JSON.stringify(observation.selection)!==JSON.stringify(selection)||observation.revision!==String(BigInt(expectedRevision)+1n)||JSON.stringify(observation.binding)!==JSON.stringify(receipt.resultBinding))throw Object.assign(Error('Original version result remains UNKNOWN or differs from selection'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',originalVersion:observation.version,originalRevision:observation.revision});print(observation);
  } else if(command==='access-original'){
    required(5);
    const [id,target,decision,expectedRevision,receiptPath]=args;
    if(!['allow','deny'].includes(decision))throw Error('Explicit allow or deny required');
    if(!/^[1-9][0-9]*$/.test(expectedRevision)||BigInt(expectedRevision)>=18446744073709551615n)throw Error('Invalid expected original revision');
    const selection={action:'access',objectId:id,expectedRevision,targetSHA256:bindShareTarget(target),allow:decision==='allow'};
    const session=await client.currentSession(),endpoint=new URL(base).href.replace(/\/$/,'');
    if(!session.scopes.includes('permissions.manage'))throw Error('Current original permissions.manage scope required');
    let receipt;
    try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT')throw error;
      const object=await client.get(id);if(object.revision!==expectedRevision)throw Error('Original expected revision is stale');
      receipt={schemaVersion:1,kind:'object-access-mutation',endpoint,account:session.account,product:session.product,selection,resultVersion:object.version??0,...(object.binding?{resultBinding:object.binding}:{}),requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt.schemaVersion!==1||receipt.kind!=='object-access-mutation'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||JSON.stringify(receipt.selection)!==JSON.stringify(selection)||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state))throw Error('Receipt belongs to another original access operation');
    if(receipt.state==='PREPARED' && await claimObjectSubmission(receiptPath,receipt)){
      receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
      try{await client.setShareAccess(id,target,selection.allow,expectedRevision,{requestID:receipt.requestID});}
      catch{throw Object.assign(Error('Original access operation outcome UNKNOWN; query this same request without reapplying access'),{outcome:'UNKNOWN',requestID:receipt.requestID});}
    }
    const observation=await lookupEnteredObject(receipt.requestID,client);
    if(observation.outcome!=='COMMITTED'||observation.objectId!==id||JSON.stringify(observation.selection)!==JSON.stringify(selection)||observation.revision!==String(BigInt(expectedRevision)+1n)||(observation.version??0)!==receipt.resultVersion||JSON.stringify(observation.binding)!==JSON.stringify(receipt.resultBinding))throw Object.assign(Error('Original access result remains UNKNOWN or differs from selection'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',originalRevision:observation.revision});print({...observation,currentAccess:'NOT_ASSERTED'});
  } else if(command==='multipart-part-original'||command==='multipart-part-observe'||command==='multipart-complete-original'||command==='multipart-completion-observe'){
    const isPart=command.startsWith('multipart-part-'), observing=command.endsWith('-observe');
    if(isPart ? (observing?args.length!==1:args.length!==4) : (observing?args.length!==1:args.length<3||args.length>258))throw Error('Invalid original multipart part or completion arguments');
    const readReceipt=async path=>JSON.parse((await readFileBounded(path,128*1024,true)).toString('utf8'));
    let session;try{session=await client.currentSession();}catch(cause){if(observing)throw Object.assign(Error('Original multipart observation unavailable; outcome UNKNOWN',{cause}),{outcome:'UNKNOWN'});throw cause;}
    const endpoint=new URL(base).href.replace(/\/$/,''),now=Date.now();
    if(session.product!=='cloud'||!session.scopes.includes('files.write')||Date.parse(session.issuedAt)>now||Date.parse(session.expiresAt)<=now)throw Object.assign(Error('Current original multipart write session required'),{...(observing?{outcome:'UNKNOWN'}:{})});
    const validate=(r,kind)=>{
      if(r?.schemaVersion!==1||r.kind!==kind||r.endpoint!==endpoint||r.account!==session.account||r.product!==session.product||!/^[A-Za-z0-9_-]{16,128}$/.test(r.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(r.state)||!r.selection)throw Error('Receipt belongs to another original multipart operation');
      return r;
    };
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const unknown=cause=>Object.assign(Error('Original multipart operation outcome UNKNOWN; observe without resending',{cause}),{outcome:'UNKNOWN'});
    const recheck=async()=>{const s=await client.currentSession();if(s.account!==session.account||s.product!==session.product||!s.scopes.includes('files.write')||Date.parse(s.issuedAt)>Date.now()||Date.parse(s.expiresAt)<=Date.now())throw Error('Original multipart session changed');};
    let receiptPath,selection,receipt,bytes,init;
    if(observing){receiptPath=args[0];receipt=validate(await readReceipt(receiptPath),isPart?'multipart-part':'multipart-completion');selection=receipt.selection;}
    else {
      init=validate(await readReceipt(args[0]),'multipart-initiate');
      if(init.state!=='COMMITTED'||!/^upload_[0-9a-f]{24}$/.test(init.uploadID??''))throw Error('Committed original multipart initiation receipt required');
      if(await multipartRetirement(args[0],init))throw Error('Original multipart upload is retired');
      if(isPart){
        const number=Number(args[1]);if(!/^[1-9][0-9]*$/.test(args[1])||!Number.isSafeInteger(number)||number>256)throw Error('Invalid original part number');
        bytes=await readFileBounded(args[2],MAX_BYTES);if(bytes.length<1)throw Error('Empty multipart part');
        const hash=createHash('sha256').update(bytes).digest('hex');
        selection={action:'multipart-part',objectId:init.uploadID,expectedRevision:String(number),historicalVersion:bytes.length,targetSHA256:hash};receiptPath=args[3];
      }else{
        receiptPath=args[1];const parts=[];let total=0;
        for(const path of args.slice(2)){
          const r=validate(await readReceipt(path),'multipart-part'),p=r.selection,n=Number(p.expectedRevision);
          if(r.state!=='COMMITTED'||Object.keys(p).sort().join(',')!=='action,expectedRevision,historicalVersion,objectId,targetSHA256'||p.action!=='multipart-part'||p.objectId!==init.uploadID||!Number.isSafeInteger(n)||n<1||n>256||String(n)!==p.expectedRevision||!Number.isSafeInteger(p.historicalVersion)||p.historicalVersion<1||p.historicalVersion>MAX_BYTES||!/^[0-9a-f]{64}$/.test(p.targetSHA256)||parts.length&&n<=parts.at(-1).number)throw Error('Ordered committed original part receipts required');
          total+=p.historicalVersion;parts.push({number:n,requestID:r.requestID,selection:p});
        }
        if(total!==init.selection.expectedSize)throw Error('Part sizes differ from original initiation');
        selection={uploadID:init.uploadID,parentId:init.selection.parentId,expectedSize:init.selection.expectedSize,expectedHash:init.selection.expectedHash,parts};
      }
      try{receipt=await readReceipt(receiptPath);}catch(error){if(error.code!=='ENOENT')throw error;await client.requireMultipartProtocol(isPart?'multipart-part-once-v1':'multipart-complete-bound-v1');receipt={schemaVersion:1,kind:isPart?'multipart-part':'multipart-completion',endpoint,account:session.account,product:session.product,selection,...(isPart?{}:{protocol:'multipart-complete-bound-v1'}),requestID:randomUUID(),state:'PREPARED'};await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');}
      validate(receipt,isPart?'multipart-part':'multipart-completion');if(!same(receipt.selection,selection))throw Error('Receipt belongs to different original multipart selection');
    }
    if(!isPart&&receipt.protocol!==undefined&&receipt.protocol!=='multipart-complete-bound-v1')throw unknown();
    if(!observing&&receipt.state==='PREPARED'){
      if(!isPart&&receipt.protocol!=='multipart-complete-bound-v1')throw unknown();
      await client.requireMultipartProtocol(isPart?'multipart-part-once-v1':'multipart-complete-bound-v1');
      if(!isPart){for(const p of selection.parts){let seen;try{seen=await client.observeOriginalMultipartPart(p.requestID);}catch(cause){throw unknown(cause)}if(seen?.outcome!=='COMMITTED'||!same(seen.selection,p.selection))throw unknown();}}
      if(await multipartRetirement(args[0],init))throw Error('Original multipart upload is retired');
      if(await claimObjectSubmission(receiptPath,receipt)){
        receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
        try{if(isPart)await client.putOriginalMultipartPart(selection.objectId,Number(selection.expectedRevision),receipt.requestID,bytes,selection.targetSHA256);else await client.completeMultipartBound(selection.uploadID,receipt.requestID,selection.parts.map(p=>({number:p.number,requestId:p.requestID})));}
        catch(cause){throw unknown(cause);}
      }
    }
    let result;try{result=isPart?await client.observeOriginalMultipartPart(receipt.requestID):await client.observeMultipartCompletion(selection.uploadID);await recheck();}catch(cause){throw unknown(cause);}
    if(isPart){if(result?.outcome!=='COMMITTED'||!same(result.selection,selection)){const failure=unknown();if(result?.outcome==='UNKNOWN'&&result.cloudRecord==='INTENT_RECORDED'&&same(result.selection,selection))failure.cloudRecord='INTENT_RECORDED';throw failure;}}
    else {const orderHash=createHash('sha256').update(JSON.stringify(receipt.protocol==='multipart-complete-bound-v1'?selection.parts.map(p=>({number:p.number,requestId:p.requestID})):selection.parts.map(p=>p.number))).digest('hex');const expected={action:'multipart-complete',objectId:selection.uploadID,expectedRevision:String(selection.expectedSize),targetSHA256:selection.expectedHash,tokenSHA256:orderHash,role:receipt.requestID};if(result?.outcome!=='COMMITTED'||result.deleted||!/^obj_[0-9a-f]{24}$/.test(result.objectId??'')||(result.parentId??'')!==selection.parentId||!same(result.selection,expected)||(receipt.objectID!==undefined&&receipt.objectID!==result.objectId))throw unknown();}
    receipt={...receipt,state:'COMMITTED',...(!isPart?{objectID:result.objectId}:{})};await replaceReceipt(receiptPath,receipt);
    print({outcome:'COMMITTED',requestID:receipt.requestID,...(isPart?{uploadID:selection.objectId,part:Number(selection.expectedRevision)}:{uploadID:selection.uploadID,objectID:result.objectId})});
  } else if(command==='multipart-original'||command==='multipart-observe'){
    const observing=command==='multipart-observe';
    if(observing ? args.length!==1 : ![4,5].includes(args.length))throw Error('multipart-original NAME SIZE SHA256 PRIVATE_RECEIPT [PARENT_ID] or multipart-observe PRIVATE_RECEIPT');
    const receiptPath=observing?args[0]:args[3], endpoint=new URL(base).href.replace(/\/$/,'');
    let selection;
    if(!observing){
      const [name,sizeText,expectedHash,,parentId='']=args;
      if(name!==name.trim()||!name||Buffer.byteLength(name)>180||/[\x00/\\]/.test(name)||!/^[1-9][0-9]*$/.test(sizeText)||!Number.isSafeInteger(Number(sizeText))||Number(sizeText)>64*1024*1024||!/^[0-9a-f]{64}$/.test(expectedHash)||(parentId&&!/^[A-Za-z0-9_-]{1,160}$/.test(parentId)))throw Error('Exact bounded original multipart selection required');
      selection={name,parentId,mime:'application/octet-stream',encryption:{clientSide:false},expectedSize:Number(sizeText),expectedHash};
    }
    const checkSession=async receipt=>{
      const s=await client.currentSession(),now=Date.now();
      if(s.product!=='cloud'||!s.scopes.includes('files.write')||Date.parse(s.issuedAt)>now||Date.parse(s.expiresAt)<=now||(receipt&&(s.account!==receipt.account||s.product!==receipt.product)))throw Error('Current original multipart write session required');
      return s;
    };
    let session;
    try{session=await checkSession();}
    catch(cause){if(observing)throw Object.assign(Error('Original multipart observation unavailable; outcome UNKNOWN',{cause}),{outcome:'UNKNOWN'});throw cause;}
    let receipt;
    try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT'||observing)throw error;
      await client.requireOriginalMultipartProtocol();
      receipt={schemaVersion:1,kind:'multipart-initiate',endpoint,account:session.account,product:session.product,selection,requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt?.schemaVersion!==1||receipt.kind!=='multipart-initiate'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||!/^[A-Za-z0-9_-]{16,128}$/.test(receipt.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED','RETIRED'].includes(receipt.state)||!receipt.selection||(!observing&&JSON.stringify(receipt.selection)!==JSON.stringify(selection)))throw Error('Receipt belongs to another original multipart operation');
    const alreadyRetired=await multipartRetirement(receiptPath,receipt);
    if(!observing&&receipt.state==='PREPARED'&&!alreadyRetired){
      await client.requireOriginalMultipartProtocol();
      if(await claimObjectSubmission(receiptPath,receipt)){
        receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
        try{await client.initiateOriginalMultipart(receipt.requestID,receipt.selection);}
        catch(cause){throw Object.assign(Error('Original multipart initiation outcome UNKNOWN; query this same request without resending',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});}
      }
    }
    let observation;
    try{observation=await client.observeOriginalMultipart(receipt.requestID);await checkSession(receipt);}
    catch(cause){throw Object.assign(Error('Original multipart observation unavailable; outcome UNKNOWN',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});}
    const u=observation?.upload, wanted=receipt.selection;
    if(observation?.outcome==='UNAVAILABLE'){
      let fingerprint;try{fingerprint=multipartInitiationFingerprint(wanted);}catch{throw Object.assign(Error('Original multipart outcome UNKNOWN or selection differs'),{outcome:'UNKNOWN',requestID:receipt.requestID});}
      if(!/^upload_[0-9a-f]{24}$/.test(observation.uploadId??'')||observation.selectionFingerprint!==fingerprint||(receipt.uploadID!==undefined&&receipt.uploadID!==observation.uploadId))throw Object.assign(Error('Original multipart outcome UNKNOWN or selection differs'),{outcome:'UNKNOWN',requestID:receipt.requestID});
      await multipartRetirement(receiptPath,receipt,observation.uploadId);
      await replaceReceipt(receiptPath,{...receipt,state:'RETIRED',uploadID:observation.uploadId});
      print({outcome:'COMMITTED',requestID:receipt.requestID,uploadID:observation.uploadId,status:'UNAVAILABLE'});
    }else {
    if(receipt.state==='RETIRED'||alreadyRetired)throw Object.assign(Error('Original retired upload observation changed; outcome UNKNOWN'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if(observation?.outcome!=='COMMITTED'||!/^upload_[0-9a-f]{24}$/.test(observation.uploadId??'')||!u||u.id!==observation.uploadId||u.product!==receipt.product||u.name!==wanted.name||(u.parentId??'')!==wanted.parentId||u.mime!==wanted.mime||u.expectedSize!==wanted.expectedSize||u.expectedHash!==wanted.expectedHash||JSON.stringify(u.encryption)!==JSON.stringify(wanted.encryption)||u.artifact!==undefined||(receipt.uploadID!==undefined&&receipt.uploadID!==u.id))throw Object.assign(Error('Original multipart outcome UNKNOWN or selection differs'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if(await multipartRetirement(receiptPath,receipt))throw Object.assign(Error('Original retired upload observation changed; outcome UNKNOWN'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',uploadID:u.id});
    if(await multipartRetirement(receiptPath,receipt))throw Object.assign(Error('Original retired upload observation changed; outcome UNKNOWN'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    print({outcome:'COMMITTED',requestID:receipt.requestID,uploadID:u.id,status:u.status});
    }
  } else if(command==='share-request-original'||command==='share-request-observe'){
    const observing=command==='share-request-observe';
    if(args.length!==(observing?1:3))throw Error('share-request-original OBJECT PRIVATE_CAPABILITY PRIVATE_RECEIPT or share-request-observe PRIVATE_RECEIPT');
    const receiptPath=observing?args[0]:args[2], endpoint=new URL(base).href.replace(/\/$/,'');
    await requirePrivateParent(receiptPath);if(!observing)await requirePrivateParent(args[1]);
    const checkSession=async receipt=>{const s=await client.currentSession(),now=Date.now();if(s.product!=='cloud'||!s.scopes.includes('files.read')||Date.parse(s.issuedAt)>now||Date.parse(s.expiresAt)<=now||(receipt&&s.account!==receipt.account))throw Error('Current original share request session required');return s;};
    const session=await checkSession();let input,selection;
    if(!observing){
      const cap=JSON.parse((await readFileBounded(args[1],8192,true)).toString('utf8'));
      if(cap?.schemaVersion!==1||cap.endpoint!==endpoint||cap.objectID!==args[0]||typeof cap.token!=='string'||!/^share(?:2)?_[A-Za-z0-9_-]{16,128}$/.test(cap.token))throw Error('Private object-bound share capability required');
      input={objectId:args[0],token:cap.token,role:'viewer',message:'Requested from a time-bounded share link'};
      if(!/^[A-Za-z0-9_-]{1,160}$/.test(input.objectId))throw Error('Invalid original object');
      const hash=x=>createHash('sha256').update(x).digest('hex');
      selection={objectId:input.objectId,fingerprint:'share.request/v1:'+hash(input.objectId+'\0'+hash(input.token)+'\0'+input.role+'\0'+hash(input.message))};
    }
    let receipt;try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}catch(error){
      if(error.code!=='ENOENT'||observing)throw error;
      await client.requireOriginalShareRequestProtocol();
      receipt={schemaVersion:1,kind:'share-access-request',endpoint,account:session.account,product:session.product,selection,requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt?.schemaVersion!==1||receipt.kind!=='share-access-request'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||!/^[-A-Za-z0-9_]{16,128}$/.test(receipt.requestID??'')||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!receipt.selection||(!observing&&JSON.stringify(receipt.selection)!==JSON.stringify(selection)))throw Error('Receipt belongs to another original share request');
    const unknown=cause=>Object.assign(Error('Original share request outcome UNKNOWN; query the same request without resending',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});
    if(!observing&&receipt.state==='PREPARED'){
      await client.requireOriginalShareRequestProtocol();
      if(await claimObjectSubmission(receiptPath,receipt)){
        receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
        try{await client.createOriginalShareRequest(receipt.requestID,input);}catch(cause){throw unknown(cause);}
      }
    }
    let result;try{result=await client.observeOriginalShareRequest(receipt.requestID);await checkSession(receipt);}catch(cause){throw unknown(cause);}
    if(result?.outcome!=='COMMITTED'||result.objectId!==receipt.selection.objectId||result.fingerprint!==receipt.selection.fingerprint||!/^access_[0-9a-f]{24}$/.test(result.accessRequestId??'')||(receipt.accessRequestID&&receipt.accessRequestID!==result.accessRequestId))throw unknown();
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',accessRequestID:result.accessRequestId});
    print({outcome:'COMMITTED',requestID:receipt.requestID,objectID:result.objectId,accessRequestID:result.accessRequestId});
  } else if(command==='grant-observe'){
    required(1);
    const receipt=JSON.parse((await readFileBounded(args[0],8192,true)).toString('utf8'));
    const selection=receipt?.selection,keys=selection&&Object.keys(selection).sort().join(',');
    const hasExpiry=selection?.expiresAt!==undefined;
    if(receipt?.schemaVersion!==1||receipt.kind!=='object-grant-mutation'||receipt.endpoint!==new URL(base).href.replace(/\/$/,'')||receipt.product!=='cloud'||typeof receipt.account!=='string'||!receipt.account||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state)||!/^[A-Za-z0-9_-]{16,128}$/.test(receipt.requestID??'')||keys!==(hasExpiry?'action,expectedRevision,expiresAt,objectId,role,targetSHA256':'action,expectedRevision,objectId,role,targetSHA256')||selection.action!=='grant-create'||selection.expectedRevision!==''||!/^[A-Za-z0-9_-]{1,160}$/.test(selection.objectId??'')||!/^[0-9a-f]{64}$/.test(selection.targetSHA256??'')||!['viewer','editor'].includes(selection.role)||(hasExpiry&&(typeof selection.expiresAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(selection.expiresAt)||!Number.isFinite(Date.parse(selection.expiresAt))))||(receipt.grantId!==undefined&&!/^grant_[0-9a-f]{24}$/.test(receipt.grantId)))throw Error('Invalid original grant receipt');
    const checkSession=async()=>{try{const s=await client.currentSession(),now=Date.now();if(s.account!==receipt.account||s.product!==receipt.product||!s.scopes.includes('permissions.manage')||Date.parse(s.issuedAt)>now||Date.parse(s.expiresAt)<=now)throw Error('Current original grant session required');}catch(cause){throw Object.assign(Error('Original grant observation unavailable; outcome UNKNOWN',{cause}),{outcome:'UNKNOWN',requestID:receipt.requestID});}};
    await checkSession();
    const observation=await lookupEnteredObject(receipt.requestID,client);
    await checkSession();
    const actual=observation?.selection;
    if(observation?.outcome!=='COMMITTED'||observation.deleted||observation.objectId!==selection.objectId||!actual||Object.keys(actual).sort().join(',')!==keys||Object.keys(selection).some(k=>actual[k]!==selection[k])||!/^grant_[0-9a-f]{24}$/.test(observation.grantId??'')||(receipt.grantId!==undefined&&receipt.grantId!==observation.grantId))throw Object.assign(Error('Original grant outcome UNKNOWN or differs from receipt'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    print({...observation,currentAccess:'NOT_ASSERTED'});
  } else if(command==='grant-original'){
    required(5);
    const [id,target,role,expiryArg,receiptPath]=args;
    if(!['viewer','editor'].includes(role))throw Error('Explicit viewer or editor role required');
    let expiresAt=null;
    if(expiryArg!=='none'){
      if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(expiryArg)||!Number.isFinite(Date.parse(expiryArg)))throw Error('UTC expiry or none required');
      expiresAt=new Date(expiryArg).toISOString().replace(/\.000Z$/,'Z').replace(/(\.\d*?[1-9])0+Z$/,'$1Z');
      if(expiryArg.replace(/\.0+Z$/,'Z').replace(/(\.\d*?[1-9])0+Z$/,'$1Z')!==expiresAt)throw Error('UTC expiry must be an actual calendar time');
    }
    const selection={action:'grant-create',objectId:id,expectedRevision:'',targetSHA256:bindShareTarget(target),role,...(expiresAt?{expiresAt}:{})};
    const session=await client.currentSession(),endpoint=new URL(base).href.replace(/\/$/,'');
    if(!session.scopes.includes('permissions.manage'))throw Error('Current original permissions.manage scope required');
    let receipt;
    try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}
    catch(error){
      if(error.code!=='ENOENT')throw error;
      await client.requireOriginalGrantProtocol();
      receipt={schemaVersion:1,kind:'object-grant-mutation',endpoint,account:session.account,product:session.product,selection,requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt.schemaVersion!==1||receipt.kind!=='object-grant-mutation'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||JSON.stringify(receipt.selection)!==JSON.stringify(selection)||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state))throw Error('Receipt belongs to another original grant operation');
    if(receipt.state==='PREPARED'){
      await client.requireOriginalGrantProtocol();
      if(await claimObjectSubmission(receiptPath,receipt)){
        receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
        try{await client.createOriginalGrant(id,receipt.requestID,target,role,expiresAt);}
        catch{throw Object.assign(Error('Original grant outcome UNKNOWN; query this same request without another grant'),{outcome:'UNKNOWN',requestID:receipt.requestID});}
      }
    }
    const observation=await lookupEnteredObject(receipt.requestID,client);
    if(observation.outcome!=='COMMITTED'||observation.deleted||observation.objectId!==id||JSON.stringify(observation.selection)!==JSON.stringify(selection)||!/^grant_[0-9a-f]{24}$/.test(observation.grantId??'')||(receipt.grantId!==undefined&&receipt.grantId!==observation.grantId))throw Object.assign(Error('Original grant result remains UNKNOWN or differs from selection'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',grantId:observation.grantId});print({...observation,currentAccess:'NOT_ASSERTED'});
  } else if(command==='trash-original'||command==='restore-trash-original'){
    required(3);const [id,expectedRevision,receiptPath]=args;
    if(!/^[1-9][0-9]*$/.test(expectedRevision)||BigInt(expectedRevision)>=18446744073709551615n)throw Error('Invalid original trash revision');
    const session=await client.currentSession(),endpoint=new URL(base).href.replace(/\/$/,'');
    const selection={action:command==='trash-original'?'trash':'restore-trash',objectId:id,expectedRevision};
    let receipt,protocolChecked=false;
    try{receipt=JSON.parse((await readFileBounded(receiptPath,8192,true)).toString('utf8'));}catch(error){
      if(error.code!=='ENOENT')throw error;
      await client.requireOriginalTrashProtocol();protocolChecked=true;
      const object=await client.get(id);if(object.revision!==expectedRevision)throw Error('Original expected revision is stale');
      receipt={schemaVersion:1,kind:'object-trash-mutation',endpoint,account:session.account,product:session.product,selection,resultVersion:object.version??0,...(object.binding?{resultBinding:object.binding}:{}),requestID:randomUUID(),state:'PREPARED'};
      await exclusiveWrite(receiptPath,JSON.stringify(receipt)+'\n');
    }
    if(receipt.schemaVersion!==1||receipt.kind!=='object-trash-mutation'||receipt.endpoint!==endpoint||receipt.account!==session.account||receipt.product!==session.product||JSON.stringify(receipt.selection)!==JSON.stringify(selection)||!['PREPARED','UNKNOWN','COMMITTED'].includes(receipt.state))throw Error('Receipt belongs to another original trash operation');
    if(receipt.state==='PREPARED'){
      if(!protocolChecked)await client.requireOriginalTrashProtocol();
      if (await claimObjectSubmission(receiptPath,receipt)) {
        receipt={...receipt,state:'UNKNOWN'};await replaceReceipt(receiptPath,receipt);
        try{await client.setTrashOriginal(id,selection.action==='trash',expectedRevision,receipt.requestID);}catch{throw Object.assign(Error('Original trash outcome UNKNOWN; query same request without replay'),{outcome:'UNKNOWN',requestID:receipt.requestID});}
      }
    }
    const observation=await lookupEnteredObject(receipt.requestID,client);
    if(observation.outcome!=='COMMITTED'||observation.objectId!==id||JSON.stringify(observation.selection)!==JSON.stringify(selection)||observation.revision!==String(BigInt(expectedRevision)+1n)||(observation.version??0)!==receipt.resultVersion||JSON.stringify(observation.binding)!==JSON.stringify(receipt.resultBinding))throw Object.assign(Error('Original trash result remains UNKNOWN or differs'),{outcome:'UNKNOWN',requestID:receipt.requestID});
    await replaceReceipt(receiptPath,{...receipt,state:'COMMITTED',originalRevision:observation.revision});print({...observation,currentTrashState:'NOT_ASSERTED'});
  } else if (command === 'put') {
    required(3); print(await client.put(args[0],args[1],await readFileBounded(args[2],MAX_BYTES)));
  } else if (command === 'restore') {
    required(3); print(await client.restore(args[0],Number(args[1]),args[2]));
  } else if (command === 'access') {
    required(4); if (!['allow','deny'].includes(args[2])) throw Error('Explicit allow or deny required');
    print(await client.setShareAccess(args[0],args[1],args[2] === 'allow',args[3]));
  } else if (command === 'link-revoke') {
    required(2); const link = await client.revokeLink(args[0],args[1]); print({id:link.id,revokedAt:link.revokedAt});
  } else if(['link-prepare-original','link-create-original'].includes(command)){
    required(3);print(await originalLinkWorkflow(client,base,command==='link-prepare-original'?'prepare':'create',args[2],{objectID:args[0],expiresAt:args[1]}));
  } else if(['link-reconcile-original','link-cancel-original'].includes(command)){
    required(1);print(await originalLinkWorkflow(client,base,command==='link-cancel-original'?'cancel':'reconcile',args[0]));
  } else if (command === 'link-create') {
    // Capability token goes only to a new private file, never terminal output.
    required(3);
    const reserved = await open(args[2],constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
    try {
      const object=await client.get(args[0]);
      const result = await client.createLink(args[0],args[1]);
      const capability={schemaVersion:1,endpoint:new URL(base).href.replace(/\/$/,''),objectID:object.id,version:object.version,binding:object.binding,...result};
      await reserved.writeFile(JSON.stringify(capability)+'\n'); await reserved.sync(); print({id:result.link.id,tokenFile:resolve(args[2]),version:object.version,binding:object.binding});
    }
    finally { await reserved.close(); await syncDirectory(args[2]); }
  } else if(command==='link-download') {
    required(2);const capability=await readPrivateCapability(args[0]);
    const bytes=await client.downloadLink(capability.token,capability.binding,capability.version);
    await exclusiveWrite(args[1],bytes);print({outcome:'VERIFIED',version:capability.version,binding:bindBytes(bytes)});
  } else throw Error('Commands: session-save, session-status, session-revoke, list, get, upload, multipart-original, multipart-observe, multipart-part-original, multipart-part-observe, multipart-complete-original, multipart-completion-observe, operation, download, download-original, versions, put, put-original, restore, restore-original, access, access-original, access-requests, access-decision-original, access-decision-observe, grant-revoke-original, grant-revoke-observe, share-request-original, share-request-observe, grant-original, grant-observe, link-create, link-download, link-revoke. See apps/cloud/client/README.md');
} catch (error) {
  // Do not serialize nested fetch errors, session headers or bearer link tokens.
  process.stderr.write(JSON.stringify({error:error.message,outcome:error.outcome,requestID:error.requestID,status:error.status,...(error.cloudRecord==='INTENT_RECORDED'?{cloudRecord:'INTENT_RECORDED'}:{})})+'\n');
  process.exitCode = 1;
}
