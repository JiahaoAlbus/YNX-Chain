import assert from "node:assert/strict";
import {test} from "node:test";
import {importMobileMnemonic} from "../security/mnemonicAccount";
import {WalletRepository, MANIFEST_KEY, type SecureStorageAdapter} from "../storage/walletRepository";

// Published BIP39 zero-entropy vectors only, never real accounts or OS storage.
const PHRASE12="abandon ".repeat(11)+"about",PHRASE24="abandon ".repeat(23)+"art";
const now="2026-10-14T00:00:00.000Z",guard=()=>{};
class PublicStorage implements SecureStorageAdapter{
  readonly publicValues=new Map<string,string>();
  readonly protectedValues=new Map<string,string>();
  beforeProtectedSet?:()=>void; afterProtectedSet?:()=>void; beforeProtectedGet?:()=>void;
  assertSecretProtectionAvailable=async()=>{};
  getItem=async(key:string)=>this.publicValues.get(key)??null;
  setItem=async(key:string,value:string)=>{this.publicValues.set(key,value)};
  deleteItem=async(key:string)=>{this.publicValues.delete(key)};
  authenticatedSecrets={getItem:async(key:string)=>{this.beforeProtectedGet?.();return this.protectedValues.get(key)??null;},setItem:async(key:string,value:string)=>{this.beforeProtectedSet?.();this.protectedValues.set(key,value);this.afterProtectedSet?.();},deleteItem:async(key:string)=>{this.protectedValues.delete(key)}};
}
const input=(entropyHex="00".repeat(16))=>({entropyHex,label:"PUBLIC mnemonic QA",createdAt:now,backupConfirmed:true});
async function stored(){const storage=new PublicStorage(),repo=new WalletRepository(storage),manifest=await repo.addMnemonicAccount(input(),guard);return{storage,repo,account:manifest.accounts[0]!.account};}
test("R24 entropy stays solely inside existing authenticated secret envelope",async()=>{
  const {storage,repo,account}=await stored();const encoded=storage.protectedValues.get(`ynx.wallet.account.auth.v3.${account}`)!;
  assert.equal(JSON.parse(encoded).schemaVersion,4);
  for(const value of storage.publicValues.values()){assert.ok(!value.includes("entropyHex"));assert.ok(!value.includes("secretHex"));assert.ok(!value.includes(PHRASE12));}
  assert.equal((await repo.accountMnemonic(account,guard)).phrase,PHRASE12);
  assert.equal(await repo.accountSecret(account,guard),importMobileMnemonic({phrase:PHRASE12}).secretHex);
  storage.beforeProtectedGet=()=>{throw Error("public load must not decrypt")};assert.equal((await repo.load()).manifest.accounts[0]?.account,account);
});
test("R24 unconfirmed backup and failed strong-biometric preflight write nothing",async()=>{
  const s=new PublicStorage(),repo=new WalletRepository(s);await assert.rejects(repo.addMnemonicAccount({...input(),backupConfirmed:false},guard),/Confirm/);assert.equal(s.publicValues.size,0);assert.equal(s.protectedValues.size,0);
  s.assertSecretProtectionAvailable=async()=>{throw Error("strong biometrics required")};await assert.rejects(repo.addMnemonicAccount(input(),guard),/biometrics/);assert.equal(s.publicValues.size,0);assert.equal(s.protectedValues.size,0);
});
test("R24 losing entropy in secret readback cannot publish a successful account",async()=>{
  const s=new PublicStorage(),repo=new WalletRepository(s);s.afterProtectedSet=()=>{for(const [key,value]of s.protectedValues){const record=JSON.parse(value);s.protectedValues.set(key,JSON.stringify({schemaVersion:3,account:record.account,secretHex:record.secretHex}));}};
  await assert.rejects(repo.addMnemonicAccount(input(),guard),/readback/);assert.ok(!s.publicValues.has(MANIFEST_KEY));assert.equal(s.protectedValues.size,1);
});
test("R24 lock during secret save retains protected original but reports no success",async()=>{
  const s=new PublicStorage(),repo=new WalletRepository(s);let live=true;s.afterProtectedSet=()=>{live=false};await assert.rejects(repo.addMnemonicAccount(input(),()=>{if(!live)throw Error("locked");}),/locked/);assert.equal(s.protectedValues.size,1);assert.ok(!s.publicValues.has(MANIFEST_KEY));
});
test("R24 protected entropy/path substitution and foreign phrase cannot recover an account",async()=>{
  const {storage,repo,account}=await stored(),key=`ynx.wallet.account.auth.v3.${account}`,original=storage.protectedValues.get(key)!;
  const record=JSON.parse(original);record.derivationPath="m/44'/60'/0'/0/1";storage.protectedValues.set(key,JSON.stringify(record));await assert.rejects(repo.accountSecret(account,guard),/Mnemonic custody/);
  storage.protectedValues.set(key,original);await assert.rejects(repo.restoreAccountMnemonic(account,PHRASE24,guard),/does not match/);assert.equal(storage.protectedValues.get(key),original);
});
test("R24 legacy raw key remains exact and cannot be fabricated into a mnemonic",async()=>{
  const s=new PublicStorage(),repo=new WalletRepository(s),secret="00".repeat(31)+"01",manifest=await repo.addAccount({secretHex:secret,label:"Legacy",createdAt:now,backupConfirmed:true});const account=manifest.accounts[0]!.account;
  assert.equal(await repo.accountSecret(account),secret);await assert.rejects(repo.accountMnemonic(account,guard),/cannot be converted/);assert.equal(JSON.parse(s.protectedValues.get(`ynx.wallet.account.auth.v3.${account}`)!).schemaVersion,3);
});
test("R24 explicit same-key recovery preserves available mnemonic and UNKNOWN outbox",async()=>{
  const {storage,repo,account}=await stored(),secret=await repo.accountSecret(account),unknown=`ynx.wallet.native-outbox.v1.${account}`;storage.publicValues.set(unknown,"PUBLIC retained UNKNOWN");
  await repo.restoreAccountSecret(account,secret,guard);assert.equal((await repo.accountMnemonic(account,guard)).phrase,PHRASE12);assert.equal(storage.publicValues.get(unknown),"PUBLIC retained UNKNOWN");
});
test("R24 phrase recovers unavailable protected key without replacing public identity",async()=>{
  const {storage,repo,account}=await stored(),publicBefore=storage.publicValues.get(MANIFEST_KEY);storage.protectedValues.clear();await repo.restoreAccountMnemonic(account,PHRASE12,guard);assert.equal(storage.publicValues.get(MANIFEST_KEY),publicBefore);assert.equal((await repo.accountMnemonic(account,guard)).phrase,PHRASE12);
});
test("R24 account removal deletes whole protected phrase envelope while preserving transaction evidence",async()=>{
  const {storage,repo,account}=await stored(),unknown=`ynx.wallet.native-outbox.v1.${account}`;storage.publicValues.set(unknown,"PUBLIC UNKNOWN retained");await repo.deleteAccount(account,guard);assert.equal(storage.protectedValues.size,0);assert.equal(storage.publicValues.get(unknown),"PUBLIC UNKNOWN retained");
});
test("R24 export rejects lost operation authority after authenticated read",async()=>{
  const {storage,repo,account}=await stored();let live=true;storage.beforeProtectedGet=()=>{live=false};await assert.rejects(repo.accountMnemonic(account,()=>{if(!live)throw Error("focus lost");}),/focus lost/);
});
test("R24 followup substituted entropy cannot retain the original signing principal",async()=>{
  const {storage,repo,account}=await stored(),key=`ynx.wallet.account.auth.v3.${account}`,record=JSON.parse(storage.protectedValues.get(key)!);record.entropyHex="01".repeat(16);storage.protectedValues.set(key,JSON.stringify(record));await assert.rejects(repo.accountSecret(account,guard),/Mnemonic custody/);
});
test("R24 followup unavailable cipher-bound adapter cannot fall back to ordinary storage",async()=>{
  const publicValues=new Map<string,string>(),storage:SecureStorageAdapter={getItem:async key=>publicValues.get(key)??null,setItem:async(key,value)=>{publicValues.set(key,value)},deleteItem:async key=>{publicValues.delete(key)}};
  await assert.rejects(new WalletRepository(storage).addMnemonicAccount(input(),guard),/OS-authenticated/);assert.equal(publicValues.size,0);
});
test("R24 followup unknown seed envelope fields are refused without modifying backups",async()=>{
  const {storage,repo,account}=await stored(),key=`ynx.wallet.account.auth.v3.${account}`,record=JSON.parse(storage.protectedValues.get(key)!);record.unapprovedPath="m/0";storage.protectedValues.set(key,JSON.stringify(record));const before=new Map(storage.protectedValues);await assert.rejects(repo.accountMnemonic(account,guard),/unknown or missing fields/);assert.deepEqual(storage.protectedValues,before);
});
test("R24 captured backup approval is not reread across custody preparation",async()=>{
  const s=new PublicStorage(),repo=new WalletRepository(s),value=input();let reads=0;Object.defineProperty(value,"backupConfirmed",{enumerable:true,get:()=>++reads===1});const manifest=await repo.addMnemonicAccount(value,guard);assert.equal(reads,1);assert.equal(manifest.accounts[0]?.backupConfirmed,true);
});
test("R24 recovery selector reads each protected legacy or phrase backup only once",async()=>{
  for(const mnemonic of [false,true]){
    const s=new PublicStorage(),repo=new WalletRepository(s);const manifest=mnemonic?await repo.addMnemonicAccount(input(),guard):await repo.addAccount({secretHex:"00".repeat(31)+"01",label:"Legacy",createdAt:now,backupConfirmed:true});let reads=0;s.beforeProtectedGet=()=>{reads++};const result=await repo.accountRecoveryMaterial(manifest.accounts[0]!.account,guard);assert.equal(result.kind,mnemonic?"mnemonic":"private-key");assert.equal(reads,1);
  }
});

// The first two prompts can succeed but the readback prompt can outlive
// the setup session. Recover from the exact authenticated bytes after restart.
async function interruptedCreation(){
  const storage=new PublicStorage(),original=new WalletRepository(storage);
  const material=importMobileMnemonic({phrase:PHRASE12}),key='ynx.wallet.account.auth.v3.'+material.account;
  let live=true;
  storage.beforeProtectedGet=()=>{live=false};
  await assert.rejects(original.addMnemonicAccount(input(),()=>{if(!live)throw Error("expired")}),/expired/);
  assert.ok(!storage.publicValues.has(MANIFEST_KEY));
  storage.beforeProtectedGet=undefined;
  const serialized=storage.protectedValues.get(key)!;
  storage.beforeProtectedSet=()=>{throw Error("must not replace an interrupted import")};
  const retry={secretHex:material.secretHex,label:"Rechecked",createdAt:now,backupConfirmed:true};
  return {storage,retry,key,serialized,account:material.account,repo:new WalletRepository(storage)};
}
test("resume interrupted setup by rechecking the supplied key and existing authenticated mnemonic without rewriting it",async()=>{
  const {storage,repo,retry,key,serialized,account}=await interruptedCreation();
  const unknown="ynx.wallet.native-outbox.v1."+account;
  storage.publicValues.set(unknown,"PUBLIC UNKNOWN");
  const saved=await repo.addAccount(retry,guard);
  assert.equal(saved.selectedAccountId,account);
  assert.equal(storage.protectedValues.get(key),serialized);
  assert.equal(storage.publicValues.get(unknown),"PUBLIC UNKNOWN");
  assert.equal((await new WalletRepository(storage).accountMnemonic(account,guard)).phrase,PHRASE12);
});
for(const interruption of ["changed-cipher","expired","changed-inventory","changed-marker"] as const)
test("interrupted setup does not publish or overwrite after "+interruption,async()=>{
  const {storage,repo,key,serialized}=await interruptedCreation();
  const marker=Array.from(storage.publicValues.keys())[0]!;
  let live=true;
  storage.beforeProtectedGet=()=>{
    if(interruption==="changed-cipher")storage.protectedValues.set(key,"{");
    if(interruption==="expired")live=false;
    if(interruption==="changed-inventory")storage.publicValues.set(MANIFEST_KEY,"{");
    if(interruption==="changed-marker")storage.publicValues.delete(marker);
  };
  await assert.rejects(repo.addMnemonicAccount(input(),()=>{if(!live)throw Error("expired")}),error=>error instanceof Error&&!error.message.includes("must not replace"));
  assert.equal(storage.publicValues.get(MANIFEST_KEY),interruption==="changed-inventory"?"{":undefined);
  assert.equal(storage.protectedValues.get(key),interruption==="changed-cipher"?"{":serialized);
});
