// Main only. Match the original outbound registration before any callback or
// device read. This local store cannot authorize a transaction or issue a role.
import {join,resolve} from 'node:path';
import {lstatSync,realpathSync} from 'node:fs';
import {opendir} from 'node:fs/promises';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {canonicalJSON,prepareWalletAttempt,parseProductSessionWalletURL,productSessionRequestDigest} from '@ynx-chain/wallet-auth';
import {inspectProductSessionDeviceRegistrationOriginalV4Data} from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {PasswordVaultFile} from './password-vault-file.mjs';
import {privateFileObservation} from './private-file-observation.mjs';
import {walletApplication,installedClientRegistry,clientNetwork,sha256} from './wallet-client-application.mjs';
import {originalJournal,readWalletJournalRecord} from './wallet-client-ledger.mjs';
import {consumeWalletClientReturn,isWalletClientReturn} from './wallet-client-return.mjs';
import {walletV4StorageKey,prepareWalletTransferObservation,readWalletCurrent,inspectWalletClientOriginalDATA} from './wallet-v4-current.mjs';

const binding=['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback','deviceId'];
const immutable=Object.freeze({transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false});
const fail=code=>{throw Object.assign(Error(code),{code,data:{code}});};
const check=ok=>{if(!ok)fail('WALLET_CLIENT_ORIGINAL_MISMATCH');};
const digest=s=>{check(typeof s==='string'&&/^[a-f0-9]{64}$/.test(s));return s;};
const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function bytes(text,size,max){
  check(typeof text==='string'&&text.length>0&&text.length<=max&&/^[\w-]+$/.test(text));
  const data=Buffer.from(text,'base64url');
  check(data.toString('base64url')===text&&(!size||data.length===size));
  return data;
}
function indexKey(nonce,state){
  check([nonce,state].every(v=>typeof v==='string'&&v.length>0&&v.length<=512));
  return sha256(canonicalJSON(['wallet-device-return/v1',nonce,state]));
}
function seal(safe,key,row){
  check(safe.isEncryptionAvailable()===true);
  const raw=randomBytes(32),iv=randomBytes(12);
  try{
    const encrypted=safe.encryptString(raw.toString('base64url'));
    check(Buffer.isBuffer(encrypted)&&encrypted.length>0&&encrypted.length<=4096);
    const cipher=createCipheriv('aes-256-gcm',raw,iv);
    cipher.setAAD(Buffer.from(key));
    const body=Buffer.concat([cipher.update(canonicalJSON(row),'utf8'),cipher.final()]);
    return {version:1,encrypted:encrypted.toString('base64url'),iv:iv.toString('base64url'),
      ciphertext:body.toString('base64url'),tag:cipher.getAuthTag().toString('base64url')};
  }finally{raw.fill(0);}
}
function open(safe,key,original){
  check(safe.isEncryptionAvailable()===true);
  const packet=JSON.parse(original);
  check(packet.version===1&&JSON.stringify(packet)+'\n'===original&&
    Object.keys(packet).sort().join()==='ciphertext,encrypted,iv,tag,version');
  const raw=bytes(safe.decryptString(bytes(packet.encrypted,0,5500)),32,43);
  try{
    const cipher=createDecipheriv('aes-256-gcm',raw,bytes(packet.iv,12,16));
    cipher.setAAD(Buffer.from(key));cipher.setAuthTag(bytes(packet.tag,16,22));
    const body=Buffer.concat([cipher.update(bytes(packet.ciphertext,0,2097152)),cipher.final()]);
    const row=JSON.parse(body.toString('utf8'));
    check(Buffer.from(canonicalJSON(row)).equals(body)&&row.requestDigest===key);
    return row;
  }finally{raw.fill(0);}
}

// Preserve originalJournal's parent policy without creating a directory
// during a read, including on a device with no previous applications.
function assertProfile(profilePath){
  check(process.getuid()!==0&&resolve(profilePath)===profilePath);
  const parent=lstatSync(profilePath);
  check(parent.isDirectory()&&parent.uid===process.getuid()&&!(parent.mode&0o022)&&
    realpathSync.native(profilePath)===profilePath);
}

// The caller supplies Electron's safeStorage in the installed macOS Main.
// There is no portable plaintext fallback, even for a local stop.
export function walletDeviceLedger(profilePath,safe){
  const root=join(profilePath,'wallet-device-sessions-v1');
  const index=()=>originalJournal(root);
  const file=key=>new PasswordVaultFile(join(root,'state-'+digest(key)+'.json'));
  // Reading history must never create a missing directory or publish an index.
  function existingRoot(){
    assertProfile(profilePath);
    // Keep process-local loss distinct from an initial read, including if
    // the session owner was closed and re-created. This is no recovery proof
    // across an OS restart or after loss of the whole profile.
    const seen=privateFileObservation(root);
    const stat=lstatSync(root,{throwIfNoEntry:false});
    if(!stat){
      if(seen.required())fail('WALLET_CLIENT_RECORD_UNAVAILABLE');
      return null;
    }
    check(stat.isDirectory()&&stat.uid===process.getuid()&&!(stat.mode&0o077)&&realpathSync.native(root)===root);
    seen.observe();return stat;
  }
  // A stop is a non-authoritative veto. It must survive a process death
  // or a stale state file between the claim and the encrypted state update.
  function isStopped(key){
    check(existingRoot());
    const marker=readWalletJournalRecord(root,'stop',digest(key));
    if(marker===null)return false;
    check(marker===key);
    return true;
  }
  async function readState(key,guard){
    guard.assert();
    if(!existingRoot())return null;
    const saved=await file(key).read();guard.assert();
    if(!saved)return null;
    const row=open(safe,key,saved.text);guard.assert();
    // Only the durable, OS-encrypted explicit null is an observed absence
    // of a local veto. An older or damaged state never supplies this field.
    check(Object.hasOwn(row,'localRevocation')&&
      (row.phase==='stopped'?row.localRevocation===key:row.localRevocation===null));
    check(['review','finalizing','bound','stopped'].includes(row.phase)&&
      row.networkId===clientNetwork&&row.version===1);
    if(isStopped(key))row.phase='stopped';
    return {row,digest:saved.digest};
  }
  async function load(key,guard){
    const saved=await readState(key,guard);
    guard.assert();
    if(saved)check(saved.row.account===guard.account);
    return saved;
  }
  async function save(row,expected,guard){
    guard.assert();const key=digest(row.requestDigest);
    if(row.phase==='stopped')index().claim('stop',key,key);
    else if(isStopped(key))fail('WALLET_V4_REVOCATION_UNRESOLVED');
    const encrypted=seal(safe,key,row);
    const revision=await file(key).publish(encrypted,expected,guard,async text=>check(same(open(safe,key,text),row)));
    guard.assert();
    if(row.phase!=='stopped'&&isStopped(key))fail('WALLET_V4_REVOCATION_UNRESOLVED');
    return revision;
  }
  async function remember(row,guard){
    check(row.phase==='review'&&row.account===guard.account&&row.networkId===clientNetwork);
    const request=JSON.parse(row.requestOriginal),id=indexKey(request.nonce,request.state);
    const saved=await load(row.requestDigest,guard);
    if(saved||index().read('return',id)!==null)fail('WALLET_CLIENT_QUERY_ONLY');
    // Reserve the nonce before publishing. Lost acknowledgements never reopen delivery.
    guard.assert();check(index().claim('return',id,digest(row.requestDigest)));
    await save({...row,localRevocation:null},null,guard);
  }
  function assertIndex(row){
    assertProfile(profilePath);
    const {nonce,state}=JSON.parse(row.requestOriginal);
    check(readWalletJournalRecord(root,'return',indexKey(nonce,state))===row.requestDigest);
  }
  async function find(nonce,state,guard){
    guard.assert();if(!existingRoot())return null;
    const key=readWalletJournalRecord(root,'return',indexKey(nonce,state));
    if(!key)return null;
    const saved=await load(digest(key),guard);
    if(!saved)return null;
    const request=JSON.parse(saved.row.requestOriginal);
    check(request.nonce===nonce&&request.state===state);
    assertIndex(saved.row);
    return saved;
  }
  async function lookup(nonce,state,guard){
    return (await find(nonce,state,guard))?.row??null;
  }
  // The historical layout has no account in its filenames. Resolve existing
  // nonce claims against encrypted originals inside Main only. Never pass a
  // different owner's data, a filename, a callback or a token to the visitor.
  async function visitReferences(guard,known,visit){
    guard.assert();
    const before=existingRoot();
    if(!before)return true;
    const claims=new Map(),states=new Set();
    let count=0,complete=true;
    for await(const entry of await opendir(root)){
      guard.assert();
      // Bound work even if a damaged directory is filled with unrelated files.
      // A partial listing never proves absence or authorizes a new review.
      if(++count>256){complete=false;break;}
      const name=/^(return|state)-([a-f0-9]{64})\.json$/.exec(entry.name);
      if(!name)continue;
      if(!entry.isFile()){complete=false;continue;}
      if(name[1]==='state'){states.add(name[2]);continue;}
      try{
        const key=digest(readWalletJournalRecord(root,'return',name[2]));
        if(claims.has(key)){complete=false;claims.set(key,null);}
        else claims.set(key,name[2]);
      }catch{complete=false;}
    }
    for(const key of states){
      guard.assert();
      if(known.has(key))continue;
      const claim=claims.get(key);
      if(!claim){complete=false;continue;}
      try{
        const saved=await readState(key,guard);
        guard.assert();check(saved);
        if(saved.row.account!==guard.account)continue;
        const {nonce,state}=JSON.parse(saved.row.requestOriginal);
        check(indexKey(nonce,state)===claim);
        await visit(saved);
      }catch{guard.assert();complete=false;}
    }
    for(const key of claims.keys())if(!states.has(key))complete=false;
    guard.assert();
    const after=existingRoot();
    return complete&&!!after&&before.dev===after.dev&&before.ino===after.ino&&before.ctimeMs===after.ctimeMs;
  }
  async function transition(saved,phase,sessionOriginal,guard){
    const {row}=saved;
    check(row.account===guard.account&&row.networkId===clientNetwork);
    if(phase==='stopped')check(sessionOriginal===null&&row.phase!=='stopped');
    else if(phase==='finalizing')check(row.phase==='review'&&(sessionOriginal===null||typeof sessionOriginal==='string'&&sessionOriginal.length>0));
    else check(phase==='bound'&&row.phase==='finalizing'&&typeof sessionOriginal==='string'&&sessionOriginal.length>0&&
      (!row.sessionOriginal||sessionOriginal===row.sessionOriginal));
    const next={...row,phase,sessionOriginal:sessionOriginal??row.sessionOriginal,
      localRevocation:phase==='stopped'?row.requestDigest:row.localRevocation};
    const revision=await save(next,saved.digest,guard);
    return {row:next,digest:revision};
  }
  return Object.freeze({load,remember,lookup,find,assertIndex,visitReferences,transition,isStopped});
}

function pendingView(row,current){
  return Object.freeze({requestOriginal:row.requestOriginal,requestDigest:row.requestDigest,
    registrationOriginal:row.registrationOriginal,account:row.account,networkId:clientNetwork,
    assertCurrent:current});
}
export function walletClientSession({vault,store,finalization,profilePath,safe,checkInstallation}){
  const ledger=walletDeviceLedger(profilePath,safe),busy=new Map(),stopped=new Set();
  const checked=()=>{
    checkInstallation();
    const guard=vault.authorization.current();guard.assert();
    return guard;
  };
  async function selected(guard){
    guard.assert();
    const {deviceId,publicBinding}=await vault.readWalletApplicationBinding(clientNetwork,'installed-application');
    guard.assert();check(publicBinding.owner===guard.account);
    const application=walletApplication(publicBinding,deviceId,'installed-application');
    assertApplication(application);
    return application;
  }
  function assertApplication({operationId,digest,original}){
    assertProfile(profilePath);
    const inbox=join(profilePath,'wallet-client-applications-v1');
    check(readWalletJournalRecord(inbox,'request',operationId)===original&&
      readWalletJournalRecord(inbox,'receipt',operationId)===canonicalJSON({version:1,operationId,digest,received:true}));
  }
  function match(row,application){
    const {identity}=application.body,request=JSON.parse(row.requestOriginal);
    const {record,registrationDigest}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(row.registrationOriginal));
    check(row.application===application.operationId&&row.account===identity.canonicalOwner&&
      canonicalJSON(request)===row.requestOriginal&&request.version==='4'&&same(request.scopes,['account:read'])&&
      request.chainId===application.body.chainId&&record.networkId===clientNetwork&&
      record.canonicalOwner===identity.canonicalOwner&&record.revokedAt===null&&
      binding.every(key=>request[key]===identity[key]&&record[key]===identity[key])&&
      request.deviceRegistrationDigest===registrationDigest&&request.deviceRegistrationId===record.registrationId&&
      request.deviceRegistrationRevision===record.revision&&record.registeredAt<=request.issuedAt&&record.expiresAt>=request.expiresAt);
    return request;
  }
  async function remember(pending){
    const guard=checked();
    pending.assertCurrent();const application=await selected(guard);pending.assertCurrent();
    const row={version:1,phase:'review',application:application.operationId,account:guard.account,networkId:clientNetwork,
      requestOriginal:pending.requestOriginal,requestDigest:digest(pending.requestDigest),registrationOriginal:pending.registrationOriginal,
      sessionOriginal:null};
    check(pending.account===guard.account&&pending.networkId===clientNetwork);
    const registry=installedClientRegistry(),at=new Date(),request=match(row,application);
    const attempt=prepareWalletAttempt(registry,request,at);
    check(attempt.automatic===false&&request.issuedAt<=at.toISOString()&&
      canonicalJSON(parseProductSessionWalletURL(registry,attempt.url,at))===row.requestOriginal&&
      productSessionRequestDigest(registry,request,at)===row.requestDigest);
    // Wallet is both initiator and reviewer. Deliver the same validated
    // request in-process. No self-openURL, web redirect or second approval.
    pending.assertCurrent();await ledger.remember(row,guard);pending.assertCurrent();guard.assert();
    return row.requestDigest;
  }
  let attemptEpoch=0;
  function liveLease(guard){
    const epoch=attemptEpoch;
    return ()=>{
      guard.assert();checkInstallation();
      if(epoch!==attemptEpoch)fail('WALLET_CLIENT_NOT_CURRENT');
    };
  }
  async function unchanged(saved,guard,application,live){
    live();
    const latest=await ledger.load(saved.row.requestDigest,guard);
    live();
    check(latest&&latest.digest===saved.digest&&latest.row.phase===saved.row.phase);
    ledger.assertIndex(saved.row);assertApplication(application);
    live();
  }
  async function callback(raw){
    if(!isWalletClientReturn(raw)||Buffer.byteLength(raw)>4096)return consumeWalletClientReturn(raw);
    const guard=checked(),lease=liveLease(guard),params=new URL(raw).searchParams;
    const saved=await ledger.find(params.get('nonce'),params.get('state'),guard);
    if(!saved||saved.row.phase==='stopped')return consumeWalletClientReturn(raw);
    const {row}=saved;
    lease();
    const application=await selected(guard);
    match(row,application);
    const live=()=>{
      lease();
      if(stopped.has(row.requestDigest)||ledger.isStopped(row.requestDigest))
        fail('WALLET_CLIENT_NOT_CURRENT');
      ledger.assertIndex(row);
    };
    const result=await consumeWalletClientReturn(raw,pendingView(row,live));
    if(result.matched||result.code==='WALLET_CLIENT_REFERENCE_UNKNOWN'){
      try{await unchanged(saved,guard,application,live);live();}
      catch{return consumeWalletClientReturn(raw);}
    }
    return result;
  }
  // Read an original application even after its review window has closed.
  // Using its issuance time here reconstructs a historical digest only. It
  // can never select a live session, offer approval, or enter finalization.
  async function reference(saved,guard,application,live){
    const {row}=saved;
    const request=match(row,application);
    const issued=new Date(request.issuedAt);
    check(issued.toISOString()===request.issuedAt&&
      productSessionRequestDigest(installedClientRegistry(),request,issued)===row.requestDigest);
    await unchanged(saved,guard,application,live);
    return Object.freeze({...immutable,localReferenceOnly:true,productId:'wallet',
      requestDigest:row.requestDigest,applicationOperationId:application.operationId,
      createdAt:request.issuedAt,expiresAt:request.expiresAt,queryOnly:true,
      registered:false,newSession:false,outcomeUnknown:true,
      phase:row.phase==='stopped'?'stopped':'unknown'});
  }
  async function localReferences(known){
    const guard=checked(),live=liveLease(guard),rows=[];
    let application;
    const complete=await ledger.visitReferences(guard,known,async saved=>{
      live();
      application??=await selected(guard);
      live();
      rows.push(await reference(saved,guard,application,live));
    });
    live();
    return Object.freeze({rows:Object.freeze(rows),complete});
  }
  let selectedSession=null;
  async function manage(action,requestDigest){
    if(arguments.length!==2)fail('WALLET_CLIENT_BAD_ACTION');
    if(action==='reference'){
      const guard=checked(),live=liveLease(guard);
      const saved=await ledger.load(digest(requestDigest),guard);
      live();check(saved);
      const application=await selected(guard);
      live();
      const row=await reference(saved,guard,application,live);
      live();return Object.freeze({...row,account:guard.account});
    }
    return processSession(action,requestDigest,null);
  }
  // A completed IPC lease must expire. Carry only a selector across IPCs,
  // bound to this unlock generation and the exact encrypted record revision.
  // Every use must borrow the caller's current lease. The independent device
  // proof and live service are still required before any approval.
  function security(guard){
    guard.assert();checkInstallation();
    const state=vault.authorization.status();
    if(!state||state.locked!==false||state.authenticating!==false||state.account!==guard.account||
       !Number.isSafeInteger(state.revision)||state.revision<0)
      fail('WALLET_CLIENT_CHECK_CURRENT_FIRST');
    guard.assert();return state.revision;
  }
  function assertSelection(existing,guard){
    const now=Date.now();
    if(!existing||existing!==selectedSession||existing.account!==guard.account||
       now>=existing.expires||now<existing.observedAt||security(guard)!==existing.generation)
      fail('WALLET_CLIENT_CHECK_CURRENT_FIRST');
    if(stopped.has(existing.requestDigest)||ledger.isStopped(existing.requestDigest))
      fail('WALLET_V4_REVOCATION_UNRESOLVED');
    guard.assert();
  }
  function assertTransferDevice(){assertSelection(selectedSession,checked());}
  async function prepareTransfer(marker,assertCurrent){
    const guard=checked(),existing=selectedSession;
    assertSelection(existing,guard);
    if(!existing||existing.account!==marker?.account||Date.now()>=existing.expires)
      fail('WALLET_CLIENT_CHECK_CURRENT_FIRST');
    const check=()=>{
      assertSelection(existing,guard);assertCurrent();
    };
    try{
      check();
      const proof=await processSession('current',existing.requestDigest,{marker,check});
      check();return proof;
    }catch(error){
      // A failed device observation must not leave the earlier read selected.
      // Never erase a newer selection if this operation finished late.
      if(selectedSession===existing)selectedSession=null;
      throw error;
    }
  }
  async function processSession(action,requestDigest,stage){
    const guard=checked(),key=digest(requestDigest);
    if(!['finish','current','stop','status'].includes(action))fail('WALLET_CLIENT_BAD_ACTION');
    // Choosing another original invalidates the last observation before
    // disk access, including missing, unreadable or locally stopped records.
    // A transfer rechecks its own selection and must keep it until cleanup.
    if(action==='current'&&!stage)selectedSession=null;
    if(action==='stop'){
      if(selectedSession?.requestDigest===key)selectedSession=null;
      stopped.add(key);busy.get(key)?.abort();
    }else if(busy.has(key))fail('WALLET_CLIENT_BUSY');
    const ctrl=new AbortController();
    const pause=()=>{guard.assert();checkInstallation();};
    const live=()=>{pause();stage?.check();if(stopped.has(key)||ctrl.signal.aborted||ledger.isStopped(key))fail('WALLET_V4_REVOCATION_UNRESOLVED');};
    if(action!=='stop')busy.set(key,ctrl);
    try{
      let saved=await ledger.load(key,guard);check(saved);
      const view=phase=>Object.freeze({...immutable,phase,requestDigest:key,account:guard.account});
      if(action==='stop'){
        if(saved.row.phase!=='stopped')await ledger.transition(saved,'stopped',null,guard);
        pause();return view('stopped');
      }
      if(saved.row.phase==='stopped')return view('stopped');
      if(action==='status')return view(saved.row.phase);
      live();
      const original=await store.readSessionOriginal(guard.account,key,live);
      const expectedOriginal=original&&canonicalJSON(original);
      const application=await selected(guard);
      const request=match(saved.row,application);live();
      check(original&&canonicalJSON(original.request)===saved.row.requestOriginal&&
        original.registrationOriginal===saved.row.registrationOriginal);
      const observation=await inspectWalletClientOriginalDATA(store,guard.account,key,live,expectedOriginal);
      live();
      check(!observation.outcomeUnknown&&Date.parse(observation.expiresAt)>Date.now()&&
        canonicalJSON(original)===expectedOriginal);
      const raw=original.completionSubmission.responseOriginal;
      // The same account and device can survive a PQ key rotation. Match
      // both ACCOUNT keys, never the registration's separate device keys.
      // This check precedes reservation, association and device proof use.
      const session=JSON.parse(raw),auth=session.accountAuthorization;
      const {pkA,pkB}=pqPublicBindingToRegistrationKeys(application.body.publicBinding);
      check(canonicalJSON(session)===raw&&session.deviceId===application.body.identity.deviceId&&
        session.requestDigest===key&&session.account===application.body.identity.account&&
        auth?.canonicalOwner===guard.account&&auth.networkId===clientNetwork);
      if(auth.pkA!==pkA||auth.pkB!==pkB)fail('WALLET_CLIENT_ACCOUNT_PAIR_CHANGED');
      if(action==='finish'){
        if(saved.row.phase!=='review')fail('WALLET_CLIENT_QUERY_ONLY');
        saved=await ledger.transition(saved,'finalizing',raw,guard);live();
        const {record}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(saved.row.registrationOriginal));
        const result=await finalization.finalizeWalletOriginal(request,record.generation);live();
        check(result.phase==='original-local-association-retained'&&result.account===guard.account&&
          result.outcome?.localAssociationFinalized===true&&!result.cleanupUnresolved&&!result.cleanupFailureRetained);
        const latest=await store.readSessionOriginal(guard.account,key,live);
        check(latest&&canonicalJSON(latest)===expectedOriginal);
        await ledger.transition(saved,'bound',raw,guard);live();
        return view('bound');
      }
      // A lost Native acknowledgement is recoverable only by an authenticated
      // current read of BOTH exact originals. Never re-enter finalization.
      const recovering=saved.row.phase==='finalizing';
      check((recovering||saved.row.phase==='bound')&&saved.row.sessionOriginal===raw);
      const storage=Object.freeze({securityLevel:'os-protected',revocationRequested(){live();return false;},
        async get(name){
          live();const now=await ledger.load(key,guard);live();
          check(now&&now.digest===saved.digest&&now.row.phase===saved.row.phase&&now.row.sessionOriginal===raw);
          if(name===walletV4StorageKey)return now.row.sessionOriginal;
          if(name===walletV4StorageKey+':revoke')return now.row.localRevocation;
          fail('WALLET_V4_STORAGE_KEY');
        }});
      const options={store,account:guard.account,requestDigest:key,assertCurrent:live,storage,signal:ctrl.signal,expectedOriginal};
      if(stage){
        check(!recovering&&saved.digest===selectedSession.revision);
        const proof=await prepareWalletTransferObservation(options,stage.marker);
        live();return proof;
      }
      const result=await readWalletCurrent(options);
      live();check(result.currentObserved===true&&result.requestDigest===key&&result.transactionAuthorized===false);
      if(recovering){saved=await ledger.transition(saved,'bound',raw,guard);live();}
      check(Date.parse(result.expiresAt)>Date.now());
      live();
      const generation=security(guard),observedAt=Date.now();
      check(Number.isSafeInteger(observedAt)&&observedAt<Date.parse(result.expiresAt));
      selectedSession=Object.freeze({requestDigest:key,account:guard.account,revision:saved.digest,generation,
        expires:Date.parse(result.expiresAt),observedAt});
      return Object.freeze({...view('observed'),expiresAt:result.expiresAt,checkedAt:new Date(observedAt).toISOString()});
    }finally{if(busy.get(key)===ctrl)busy.delete(key);}
  }
  return Object.freeze({remember,callback,manage,localReferences,assertTransferDevice,prepareTransfer,cancel(){attemptEpoch++;selectedSession=null;for(const ctrl of busy.values())ctrl.abort();}});
}
