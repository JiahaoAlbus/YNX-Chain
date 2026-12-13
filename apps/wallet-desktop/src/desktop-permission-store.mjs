import * as fs from "node:fs/promises";
import {constants,realpathSync,lstatSync} from "node:fs";
import {randomUUID} from "node:crypto";
import path from "node:path";
import {PrivateFilePolicy} from "./platform-private-file.mjs";
import {readBoundedPrivateFile,PRIVATE_FILE_MAX_BYTES} from "./bounded-private-file-read.mjs";
import {PermissionEpoch} from "./permission-lease.mjs";

// Identity, not a boolean: a revoke that *finished* while the file was
// open also invalidates the read. All instances share the canonical path.
const mutationRevisions=new Map();
const mutations=new Map();
const epochs=new Map();
// A validated file observed in this process cannot later become a new empty store.
// This is not a durable enrollment record and does not prove first launch.
const observedFiles=new Set();
const observedDirectories=new Map();
const empty=()=>({schemaVersion:1,origins:{}});
const refusal=()=>Object.assign(Error("Wallet account permissions cannot be verified. Existing records were retained; account access and signing are blocked."),{code:4100,data:{code:"PERMISSION_STORE_INVALID"}});
function origin(value){
  try{const parsed=new URL(value);if(typeof value!=="string"||value.length>2048||parsed.protocol!=="https:"||parsed.origin!==value||parsed.username||parsed.password)throw Error();return value}catch{throw refusal()}
}
function account(value){if(typeof value!=="string"||!/^0x[0-9a-f]{40}$/.test(value))throw refusal();return value}
function approvalTime(value){if(typeof value!=="string"||value.length>64||!Number.isFinite(Date.parse(value)))throw refusal();return value}
function validate(state){
  if(!state||Object.keys(state).sort().join()!=="origins,schemaVersion"||state.schemaVersion!==1||!state.origins||typeof state.origins!=="object"||Array.isArray(state.origins)||Object.keys(state.origins).length>1024)throw refusal();
  for(const [key,record] of Object.entries(state.origins)){
    origin(key);
    if(!record||Object.keys(record).sort().join()!=="accounts,approvedAt,parentCapability"||record.parentCapability!=="eth_accounts"||!Array.isArray(record.accounts)||record.accounts.length!==1)throw refusal();
    account(record.accounts[0]);approvalTime(record.approvedAt);
  }
  return state;
}
function canonicalDirectory(directory){
  let probe=directory;const missing=[];
  for(;;){
    try{return path.join(realpathSync.native(probe),...missing.reverse());}
    catch(error){
      if(error?.code!=='ENOENT')throw refusal();
      const parent=path.dirname(probe);if(parent===probe)throw refusal();
      missing.push(path.basename(probe));probe=parent;
    }
  }
}
function assertObservedDirectory(directory){
  const previous=observedDirectories.get(directory);let current;
  try{current=lstatSync(directory,{bigint:true});}
  catch(error){if(error?.code==='ENOENT'&&!previous)return;throw refusal();}
  if(!current.isDirectory()||current.isSymbolicLink())throw refusal();
  if(previous&&(previous.dev!==current.dev||previous.ino!==current.ino))throw refusal();
  if(!previous)observedDirectories.set(directory,{dev:current.dev,ino:current.ino});
}
// Same-process instances of this exact existing file share mutation ordering.
// No claim of a cross-process compare-and-swap or authenticated permission file.
function serialize(filePath,action){
  const current=(mutations.get(filePath)??Promise.resolve()).catch(()=>{}).then(action);
  mutationRevisions.set(filePath,Symbol());
  mutations.set(filePath,current);
  const release=()=>{if(mutations.get(filePath)===current)mutations.delete(filePath)};
  current.then(release,release);return current;
}
export class FilePermissionStore {
  constructor(filePath,{io=fs,filePolicy=new PrivateFilePolicy({io}),beforeRevoke=null}={}){
    if(!path.isAbsolute(filePath??""))throw refusal();
    let resolved=path.resolve(filePath);
    // Resolve the nearest existing directory even when this profile is new.
    // Instances therefore share ordering and revoke epochs through path aliases.
    resolved=path.join(canonicalDirectory(path.dirname(resolved)),path.basename(resolved));
    this.filePath=resolved;this.io=io;this.filePolicy=filePolicy;
    if(!epochs.has(this.filePath))epochs.set(this.filePath,new PermissionEpoch());
    this.epoch=epochs.get(this.filePath);
    if(beforeRevoke!==null)this.epoch.addBeforeRevoke(beforeRevoke);
  }
  authorizationLease(originInput){
    // Main's local PQ reviews need the same revocation epoch, not a website
    // account grant. Keep this one fixed cancellation domain separate from
    // the HTTPS-only origins accepted by every persisted permission operation.
    const key=originInput==='ynx-wallet:local-pq'?originInput:origin(originInput);
    return this.epoch.lease(key);
  }
  async grantAccount(originInput,accountInput,approvedAt,guard){
    const key=origin(originInput),selected=account(accountInput),time=approvalTime(approvedAt),lease=this.authorizationLease(key);
    const current=Object.freeze({assert(){lease.assert();guard?.assert();}});
    return serialize(this.filePath,async()=>{current.assert();const state=await this.#read();current.assert();state.origins[key]={parentCapability:"eth_accounts",accounts:[selected],approvedAt:time};await this.#write(state,current)});
  }
  async revoke(originInput){const key=origin(originInput);return this.epoch.revoke(key,assertNoUncertain=>serialize(this.filePath,async()=>{assertNoUncertain();const state=await this.#read();assertNoUncertain();delete state.origins[key];await this.#write(state)}))}
  async revokeAll(){return this.epoch.revoke(null,assertNoUncertain=>serialize(this.filePath,async()=>{assertNoUncertain();await this.#read();assertNoUncertain();await this.#write(empty())}))}
  async hasAccount(originInput,accountInput){const key=origin(originInput),selected=account(accountInput),lease=this.authorizationLease(key);const state=await this.#read();lease.assert();return state.origins[key]?.accounts.includes(selected)??false}
  // Main keeps these closures private. A subsequent mutation (even an
  // identical re-grant in another instance) retires every old selection.
  async selectedGrants(accountInput,guard){
    const revision=mutationRevisions.get(this.filePath);
    const rows=await this.localAccountGrants(accountInput,guard);
    const stable=()=>{
      guard();
      if(mutations.has(this.filePath)||mutationRevisions.get(this.filePath)!==revision)throw refusal();
    };
    stable();
    return rows.map(row=>{
      const lease=this.authorizationLease(row.origin);
      let consumed=false;
      return Object.freeze({row,revoke:cancelPending=>{
        if(consumed||typeof cancelPending!=='function')throw refusal();
        consumed=true;stable();lease.assert();
        return serialize(this.filePath,async()=>{
          guard();lease.assert();
          const state=await this.#read(),actual=state.origins[row.origin];
          guard();lease.assert();
          if(!actual||actual.approvedAt!==row.approvedAt||actual.accounts[0]!==accountInput)throw refusal();
          return this.epoch.revoke(row.origin,async assertKnown=>{
            assertKnown();guard();
            cancelPending(row.origin);
            delete state.origins[row.origin];
            await this.#write(state,{assert(){assertKnown();guard();}});
            return true;
          });
        });
      }});
    });
  }
  async localAccountGrants(accountInput,guard){
    const selected=account(accountInput),revision=mutationRevisions.get(this.filePath);
    const current=()=>{
      guard();
      if(mutations.has(this.filePath)||mutationRevisions.get(this.filePath)!==revision)throw refusal();
    };
    current();
    const {origins}=await this.#read();
    current();
    const rows=[];
    for(const [origin,record] of Object.entries(origins)){
      if(!record.accounts.includes(selected))continue;
      this.authorizationLease(origin).assert();
      rows.push(Object.freeze({origin,approvedAt:record.approvedAt}));
    }
    current();
    return Object.freeze(rows);
  }
  async list(originInput){const key=origin(originInput),lease=this.authorizationLease(key),record=(await this.#read()).origins[key];lease.assert();return record?[Object.freeze({...record,accounts:Object.freeze([...record.accounts])})]:[]}
  async #read(filePath=this.filePath){
    let handle,failed=false,stage="probe";
    try{
      assertObservedDirectory(path.dirname(this.filePath));
      await this.filePolicy.available(filePath);stage="open";
      handle=await this.io.open(filePath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));stage="inspect";
      const stat=await handle.stat();if(!stat.isFile()||stat.size>PRIVATE_FILE_MAX_BYTES)throw refusal();
      await this.filePolicy.assertPrivate(filePath,stat);
      const text=await readBoundedPrivateFile(handle);if(Buffer.byteLength(text)>PRIVATE_FILE_MAX_BYTES)throw refusal();
      const state=validate(JSON.parse(text));
      assertObservedDirectory(path.dirname(this.filePath));
      if(filePath===this.filePath)observedFiles.add(this.filePath);
      return state;
    }catch(error){failed=true;if(stage==="open"&&!handle&&error?.code==="ENOENT"&&(filePath!==this.filePath||!observedFiles.has(this.filePath)))return empty();throw refusal()}
    finally{try{await handle?.close()}catch{if(!failed)throw refusal()}}
  }
  async #write(state,guard){
    validate(state);const text=JSON.stringify(state,null,2)+"\n";if(Buffer.byteLength(text)>PRIVATE_FILE_MAX_BYTES)throw refusal();
    const temporary=`${this.filePath}.${randomUUID()}.tmp`;let handle;
    try{
      assertObservedDirectory(path.dirname(this.filePath));
      await this.filePolicy.directory(path.dirname(this.filePath));
      assertObservedDirectory(path.dirname(this.filePath));
      handle=await this.io.open(temporary,"wx",0o600);await this.filePolicy.protect(temporary);
      await handle.writeFile(text,"utf8");await handle.sync();await handle.close();handle=null;
      if(JSON.stringify(await this.#read(temporary))!==JSON.stringify(state))throw refusal();
      guard?.assert();assertObservedDirectory(path.dirname(this.filePath));
      await this.filePolicy.replace(temporary,this.filePath);
      assertObservedDirectory(path.dirname(this.filePath));
      if(JSON.stringify(await this.#read())!==JSON.stringify(state))throw refusal();
    }catch(error){if(error?.data?.code==="ACCOUNT_PERMISSION_REVOKED"||error?.data?.code==="WALLET_OPERATION_CANCELLED"||error?.data?.code==="WALLET_LOCKED")throw error;throw refusal()}
    finally{
      await handle?.close().catch(()=>{});
      // A pathname can be rebound after any directory identity check. On an
      // uncertain failure retain the private staged file; never unlink by path
      // without an owned directory-relative handle. Successful replace moves it.
    }
  }
}
