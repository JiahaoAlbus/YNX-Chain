import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "ethers";
import { walletIdentity, evmAddressFromYNX } from "@ynx-chain/wallet-auth";
import { DesktopKeyLifecycle } from "../src/key-lifecycle.mjs";
import { PasswordWalletVault } from "../src/password-wallet-vault.mjs";
import { PasswordVaultFile } from "../src/password-vault-file.mjs";
import { PrivateFilePolicy } from "../src/platform-private-file.mjs";
import {FilePermissionStore} from "../src/desktop-permission-store.mjs";
import {DesktopWalletAuthority} from "../src/desktop-wallet-authority.mjs";
import {FileTransactionIntentStore} from "../src/transaction-intent-store.mjs";
import {TransactionSubmissions} from "../src/transaction-submissions.mjs";
import {parseFeeModel} from "../src/rpc-capabilities.mjs";
import {CANONICAL_RPC_URL} from "../src/rpc.mjs";
import { createPasswordVault, decryptPasswordVaultRecord, unlockPasswordVault, closePasswordVaultSession } from "../src/password-vault-crypto.mjs";

const PASSWORD = "independent fixture password 2026", NEXT_PASSWORD = "independent next password 2026";
const SECRET = "1".padStart(64, "0"), SECOND = "2".padStart(64, "0"), THIRD = "3".padStart(64, "0");
const accountFor = secret => evmAddressFromYNX(walletIdentity(secret).account);
const cancelled = error => ["WALLET_LOCKED", "WALLET_OPERATION_CANCELLED"].includes(error?.data?.code);
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
function legacyRecord(secret) { const identity = walletIdentity(secret); return { account: evmAddressFromYNX(identity.account), ynxAccount: identity.account, publicKey: identity.accountPublicKey, encryptedSecret: Buffer.from(secret).reverse().toString("base64"), createdAt: "2026-09-06T00:00:00.000Z" }; }
async function fixture(t, { io, platform, scheduler } = {}) {
  const directory = await fs.mkdtemp(join(tmpdir(), "ynx-v3-fixture-")); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "wallet-vault-v3.json"), v2 = join(directory, "wallet-vault-v2.json"), v1 = join(directory, "wallet-vault-v1.json");
  const life = new DesktopKeyLifecycle(scheduler); life.setFocused(true);
  const calls = { decrypt: 0, fallback: 0 }, safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "fixture", decryptStringAsync: async bytes => { calls.decrypt++; return { result: Buffer.from(bytes).reverse().toString() }; }, decryptString: () => { calls.fallback++; return SECRET; } };
  const store = new PasswordVaultFile(filePath, { io, platform }), vault = new PasswordWalletVault({ filePath, legacyFilePaths: [v2, v1], safeStorage, authorization: life, fileStore: store, randomSecret: () => SECRET });
  life.authorizer = vault.authorizer(); t.after(() => life.lock());
  return { directory, filePath, v2, v1, life, vault, store, calls, safeStorage };
}
async function setup(f) { await f.life.custody(guard => f.vault.setup({ password: PASSWORD, confirmation: PASSWORD }, guard)); }
async function unlock(f, password = PASSWORD) { await f.life.unlock({ password }); }
async function create(f) { await setup(f); await unlock(f); const status = await f.life.run(() => f.vault.createAccount()); f.life.setAccount(status.account); await unlock(f); return status; }
const PUBLIC_CHAIN_PHRASE="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
async function mnemonicFixture(t){const f=await fixture(t);await setup(f);await unlock(f);const status=await f.life.run(()=>f.vault.importAccount({kind:"recovery-phrase",value:PUBLIC_CHAIN_PHRASE}));f.life.setAccount(status.account);await unlock(f);return f;}
test('chain mnemonic custody internal callback preserves encrypted account and original guard',async t=>{
  const f=await mnemonicFixture(t),before=await fs.readFile(f.filePath);let callbacks=0;
  const result=await f.life.run(()=>f.vault.withMnemonic((phrase,identity,guard)=>{callbacks++;guard.assert();assert.equal(phrase,PUBLIC_CHAIN_PHRASE);assert.equal(identity.account,f.life.status().account);assert.equal(Object.isFrozen(identity),true);return {derivedPublicOnly:true};}));
  assert.deepEqual(result,{derivedPublicOnly:true});assert.equal(callbacks,1);assert.deepEqual(await fs.readFile(f.filePath),before);
  f.life.lock();await assert.rejects(f.life.run(()=>f.vault.withMnemonic(()=>{callbacks++})),cancelled);assert.equal(callbacks,1);
});
test('chain mnemonic custody post-action lock rejects result without reopening original key lease',async t=>{
  const f=await mnemonicFixture(t),before=await fs.readFile(f.filePath);let produced=false,callbacks=0;
  await assert.rejects(f.life.run(()=>f.vault.withMnemonic((phrase,_identity,guard)=>{guard.assert();assert.equal(phrase,PUBLIC_CHAIN_PHRASE);callbacks++;produced=true;f.life.lock();return {publicResult:true};})),cancelled);
  assert.equal(produced,true);assert.equal(callbacks,1);assert.equal(f.life.status().locked,true);assert.deepEqual(await fs.readFile(f.filePath),before);
});
test('chain mnemonic custody private-key-only account cannot substitute its Ethereum key for a seed',async t=>{
  const f=await fixture(t);await create(f);let callbacks=0;
  await assert.rejects(f.life.run(()=>f.vault.withMnemonic(()=>{callbacks++})),error=>error.data?.code==='MNEMONIC_NOT_AVAILABLE');assert.equal(callbacks,0);
});
test('chain mnemonic custody lock after file-current check prevents any callback entry',async t=>{
  const f=await mnemonicFixture(t),assertCurrent=f.store.assertCurrent.bind(f.store);let callbacks=0;
  f.store.assertCurrent=async(...args)=>{await assertCurrent(...args);f.life.lock();};
  await assert.rejects(f.life.run(()=>f.vault.withMnemonic(()=>{callbacks++})),cancelled);assert.equal(callbacks,0);assert.equal(f.life.status().locked,true);
});
async function writeLegacy(f, secrets = [SECRET, SECOND], old = THIRD) {
  const accounts = secrets.map(legacyRecord), first = { schemaVersion: 2, activeAccount: accounts[0].account, accounts };
  await fs.writeFile(f.v2, JSON.stringify(first), { mode: 0o600 });
  if (old) await fs.writeFile(f.v1, JSON.stringify({ schemaVersion: 1, ...legacyRecord(old) }), { mode: 0o600 });
}

for(const resetPassword of [false,true])test(`real offline account recovery (${resetPassword?"reset":"keep"}) and cold restart retain the exact unknown signed intent without key reuse or POST`,async t=>{
  const f=await fixture(t);await create(f);
  const added=await f.life.run(()=>f.vault.importAccount({kind:"private-key",value:SECOND}));f.life.setAccount(added.account);
  const permissions=new FilePermissionStore(join(f.directory,"permissions.json")),origin="https://recovery-composition.invalid";
  await permissions.grantAccount(origin,accountFor(SECRET),"2026-10-04T00:00:00Z");
  const native=JSON.parse(await fs.readFile(new URL("./fixtures/transaction-durability/native-json-contract-fixture.json",import.meta.url),"utf8"));
  const capabilities=parseFeeModel({version:"ynx-ethereum-native-v1",enabled:true,chainId:"0x1917",transactionType:"0x0",feeYNXT:"1",feeWei:"0xde0b6b3a7640000",gas:"0x61a8",gasPrice:"0x246139ca8000",decimals:18,amountQuantumWei:"0xde0b6b3a7640000",scope:"whole-YNXT plain native transfers",fullEVM:false,eip1559:false,durability:native.capability});
  const journalPath=join(f.directory,"transactions.json"),store=new FileTransactionIntentStore({filePath:journalPath});
  // Public scalar-one signer, known synthetic bytes, real serializer and private journal.
  const raw=await new Wallet(`0x${SECRET}`).signTransaction({type:0,chainId:6423,nonce:7,to:accountFor(THIRD),value:10n**18n,gasLimit:BigInt(capabilities.gas),gasPrice:BigInt(capabilities.gasPrice)});
  const {Transaction}=await import("ethers"),hash=Transaction.from(raw).hash;
  await store.add({account:accountFor(SECRET),to:accountFor(THIRD),value:"0xde0b6b3a7640000",nonce:"0x7",chainId:"0x1917",hash,raw,origin:CANONICAL_RPC_URL,capabilities});
  const original=await fs.readFile(journalPath);f.life.lock();
  const input={account:accountFor(SECRET),kind:"private-key",value:SECRET,resetPassword,...(resetPassword?{newPassword:NEXT_PASSWORD,confirmation:NEXT_PASSWORD}:{currentPassword:PASSWORD})};
  const preview=await f.life.custody(guard=>f.vault.prepareRecovery(input,guard));
  const saved=await f.life.custody(guard=>f.vault.commitRecovery(preview.previewId,guard,{beforePublish:()=>permissions.revokeAll()}));
  f.life.setAccount(saved.account);f.life.lock();
  assert.equal(saved.accounts.length,2);assert.equal(saved.accounts.find(record=>record.account===accountFor(SECOND)).state,resetPassword?"recovery-required":"protected");
  assert.equal(await permissions.hasAccount(origin,accountFor(SECRET)),false);assert.deepEqual(await fs.readFile(journalPath),original);
  const coldLife=new DesktopKeyLifecycle();coldLife.setFocused(true);t.after(()=>coldLife.lock());
  const coldVault=new PasswordWalletVault({filePath:f.filePath,authorization:coldLife});coldLife.authorizer=coldVault.authorizer();coldLife.setAccount(saved.account);
  const coldStore=new FileTransactionIntentStore({filePath:journalPath});let posts=0;
  const submissions=new TransactionSubmissions({intentStore:coldStore,capabilities:async()=>capabilities,verifyChain:async()=>{},provider:{send:async(method)=>{
    if(method==="eth_getTransactionReceipt")return null;
    if(method==="ynx_getTransactionDurability")return{version:native.capability.version,scope:"local-snapshot",status:"not_found",transactionHash:hash};
    posts++;throw Error("No POST/nonce/signing belongs to cold recovery");
  }}});
  assert.equal((await submissions.list(saved.account))[0].hash,hash);assert.equal(coldLife.status().locked,true);
  const checked=await submissions.check(hash,saved.account);assert.equal(checked.confirmed,false);assert.equal(posts,0);
  await assert.rejects(submissions.assertResolved(saved.account),error=>error.data.code==="TRANSACTION_RESOLUTION_REQUIRED");
  await coldLife.unlock({password:resetPassword?NEXT_PASSWORD:PASSWORD});
  assert.equal(await coldLife.run(()=>coldVault.withSecret(secret=>accountFor(secret))),saved.account);
  assert.deepEqual(await fs.readFile(journalPath),original);assert.equal((await coldStore.snapshot())[0].raw,raw);assert.equal(posts,0);
});

test("real password vault and lifecycle reject permission revoked inside awaited vault entry",async t=>{
  const f=await fixture(t),status=await create(f),origin="https://permission-vault.invalid";
  const permissions=new FilePermissionStore(join(f.directory,"permissions.json"));
  await permissions.grantAccount(origin,status.account,"2026-10-04T00:00:00Z");
  const authority=new DesktopWalletAuthority({vault:f.vault,permissions});
  const review=await f.life.run(()=>authority.request({origin,method:"personal_sign",params:["0x01",status.account]}));
  const entered=deferred(),release=deferred(),read=f.store.read.bind(f.store);let held=false,readCalls=0;
  f.store.read=async(...args)=>{readCalls++;const value=await read(...args);if(readCalls===2&&!held){held=true;entered.resolve();await release.promise;}return value;};
  // First read is approval status; second is the real vault's guarded read,
  // after the permission read returned. No replacement vault/signing context.
  const pending=f.life.run(()=>authority.approve(review.request.id)).catch(error=>error);
  await entered.promise;await permissions.revoke(origin);release.resolve();
  const result=await pending;assert.equal(result?.data?.code,"ACCOUNT_PERMISSION_REVOKED");
  assert.equal(await permissions.hasAccount(origin,status.account),false);
  assert.equal((await f.vault.status()).account,status.account);
});

// Run the real host filesystem. Pretending a Windows inode is POSIX does not
// exercise another OS and incorrectly treats Windows mode bits as permissions.
test(`${process.platform} actual password AEAD unlock works without OS authentication or an OS encryption backend`, async t => {
  const f = await fixture(t); f.safeStorage.isEncryptionAvailable = () => false;
  const status = await create(f); assert.equal(status.custody, "password-encrypted-local");
  const actual = await f.life.run(() => f.vault.withSecret(secret => new Wallet(`0x${secret}`).address.toLowerCase())); assert.equal(actual, accountFor(SECRET));
  f.life.lock(); assert.equal((await f.vault.status()).account, actual); assert.equal(f.calls.decrypt, 0);
  await assert.rejects(unlock(f, "incorrect fixture password"), error => error.data.code === "PASSWORD_VAULT_UNLOCK_FAILED");
  await assert.rejects(f.life.run(() => f.vault.withSecret(() => assert.fail())), cancelled);
  assert.equal(f.life.status().hardwareBound, false);
});

test("locked custody never supplies a signing lease and a real expiry drops the password key", async t => {
  let expire;
  const f = await fixture(t, { scheduler: { schedule: callback => { expire = callback; return 1; }, unschedule: () => {} } });
  await f.life.custody(async guard => { assert.throws(() => f.life.current(), cancelled); await assert.rejects(f.life.run(() => assert.fail()), cancelled); guard.assert(); });
  await create(f); expire();
  assert.equal(f.life.status().locked, true); assert.equal((await f.vault.status()).catalogAuthenticated, false);
  await assert.rejects(f.vault.withSecret(() => assert.fail()), cancelled);
});

test("blur and return during password derivation invalidates that attempt; it is not a Touch ID focus exception", async t => {
  const f = await fixture(t); await setup(f);
  const pending = unlock(f); f.life.setFocused(false); f.life.setFocused(true);
  await assert.rejects(pending, cancelled); assert.equal(f.life.status().locked, true);
  await unlock(f); assert.equal(f.life.status().locked, false);
});

test("V3 public inventory performs no legacy decrypt and a damaged V3 never uses the old OS-only key", async t => {
  const f = await fixture(t); await create(f); f.life.lock(); await writeLegacy(f);
  const value = JSON.parse(await fs.readFile(f.filePath, "utf8")); delete value.passwordWrap;
  await fs.writeFile(f.filePath, JSON.stringify(value), { mode: 0o600 });
  const status = await f.vault.status(); assert.equal(status.account, accountFor(SECRET)); assert.equal(status.recoveryRequired, true); assert.equal(status.legacyCleanupPending, true);
  await assert.rejects(unlock(f)); assert.equal(f.calls.decrypt, 0); assert.equal(f.calls.fallback, 0);
});

test("explicit migration includes both V2 and the leftover V1 account, verifies every key and preserves exact originals", async t => {
  const f = await fixture(t); await writeLegacy(f);
  const before = await Promise.all([fs.readFile(f.v2), fs.readFile(f.v1)]);
  assert.equal((await f.vault.status()).accounts.length, 3); assert.equal(f.calls.decrypt, 0);
  await assert.rejects(setup(f), error => error.data.code === "LEGACY_MIGRATION_REQUIRED");
  const status = await f.life.custody(guard => f.vault.setup({ password: PASSWORD, confirmation: PASSWORD, migrateLegacy: true }, guard));
  assert.equal(status.accounts.length, 3); assert.equal(status.legacyCleanupPending, true); assert.equal(f.calls.decrypt, 3);
  assert.deepEqual(await Promise.all([fs.readFile(f.v2), fs.readFile(f.v1)]), before);
  const disk = JSON.parse(await fs.readFile(f.filePath, "utf8")), session = await unlockPasswordVault(disk, PASSWORD);
  for (const secret of [SECRET, SECOND, THIRD]) assert.equal(await decryptPasswordVaultRecord(disk, accountFor(secret), session), secret);
  closePasswordVaultSession(session);
  assert.equal((await new PrivateFilePolicy().assertPrivate(f.filePath)).private, true);
  assert.equal((await fs.readFile(f.filePath, "utf8")).includes(SECRET), false);
});

for (const fault of ["cancel", "wrong-key", "OS-failure", "write-failure", "readback-tamper"]) test(`migration ${fault} keeps every original and does not publish a usable partial V3`, async t => {
  const io = { ...fs }, f = await fixture(t, { io }); await writeLegacy(f);
  const before = await Promise.all([fs.readFile(f.v2), fs.readFile(f.v1)]);
  const decrypt = f.safeStorage.decryptStringAsync;
  f.safeStorage.decryptStringAsync = async bytes => {
    const result = await decrypt(bytes);
    if (f.calls.decrypt === 2) {
      if (fault === "cancel") f.life.lock();
      if (fault === "wrong-key") return { result: THIRD };
      if (fault === "OS-failure") throw new Error("fixture denied");
    }
    return result;
  };
  if (fault === "write-failure") f.store.filePolicy.replace = async () => { throw new Error("fixture disk full"); };
  if (fault === "readback-tamper") { const original = f.store.read.bind(f.store); f.store.read = async (...args) => { const result = await original(...args); return args[0]?.endsWith(".tmp") && result ? { ...result, text: result.text.replace('"schemaVersion":3', '"schemaVersion":4') } : result; }; }
  await assert.rejects(f.life.custody(guard => f.vault.setup({ password: PASSWORD, confirmation: PASSWORD, migrateLegacy: true }, guard)));
  assert.deepEqual(await Promise.all([fs.readFile(f.v2), fs.readFile(f.v1)]), before);
  if(fault==='write-failure'){
    await assert.rejects(f.store.read(),error=>error.data?.code==='PASSWORD_VAULT_STORAGE_FAILED');
    await assert.rejects(f.vault.status(),error=>error.data?.code==='PASSWORD_VAULT_STORAGE_FAILED');
    await assert.rejects(fs.stat(f.filePath),{code:'ENOENT'});
  }else{assert.equal(await f.store.read(), null);assert.equal((await f.vault.status()).accounts.length, 3);}
  assert.equal(f.calls.fallback, 0);
});

test("cancel after rename preserves the committed encrypted V3, stays locked, and restart resumes by password without deleting legacy", async t => {
  const io = { ...fs }, f = await fixture(t, { io }); await writeLegacy(f);
  const replace = f.store.filePolicy.replace.bind(f.store.filePolicy);
  f.store.filePolicy.replace = async (...args) => { await replace(...args); f.life.lock(); };
  await assert.rejects(f.life.custody(guard => f.vault.setup({ password: PASSWORD, confirmation: PASSWORD, migrateLegacy: true }, guard)), cancelled);
  assert.equal(f.life.status().locked, true); assert.equal((await f.vault.status()).accounts.length, 3);
  f.store.filePolicy.replace = replace; f.life.setAccount(accountFor(SECRET)); await unlock(f);
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECRET));
  assert.equal(f.calls.decrypt, 3); assert.equal(await f.store.exists(f.v1), true); assert.equal(await f.store.exists(f.v2), true);
});

test("selection and import remain password-encrypted, while lock during signing drops the late result", async t => {
  const f = await fixture(t); await create(f);
  const second = await f.life.run(() => f.vault.importAccount({ kind: "private-key", value: SECOND })); f.life.setAccount(second.account); await unlock(f);
  assert.equal(second.account, accountFor(SECOND));
  await assert.rejects(f.life.run(() => f.vault.importAccount({ kind: "private-key", value: SECRET })), error => error.data.code === "DUPLICATE_ACCOUNT");
  const entered = deferred(), signer = deferred(); let delivered = false;
  const pending = f.life.run(() => f.vault.withSecret(async () => { entered.resolve(); return signer.promise; })).then(() => { delivered = true; });
  await entered.promise; f.life.lock(); signer.resolve("fixture late signature"); await assert.rejects(pending, cancelled); assert.equal(delivered, false);
});

test("exact file replacement while unlocked prevents key use and locks the application", async t => {
  const f = await fixture(t); await create(f); const another = await createPasswordVault({ password: PASSWORD, accounts: [{ secretHex: SECOND }] });
  await fs.writeFile(f.filePath, JSON.stringify(another.vault), { mode: 0o600 }); closePasswordVaultSession(another.session);
  await assert.rejects(f.life.run(() => f.vault.withSecret(() => assert.fail())), error => error.data.code === "PASSWORD_VAULT_FILE_CHANGED");
  assert.equal(f.life.status().locked, true);
});

test("recovery preview verifies exact existing identity; cancel and stale preview cannot replace any key", async t => {
  const f = await fixture(t); await create(f); f.life.lock(); const before = await fs.readFile(f.filePath);
  const input = { account: accountFor(SECRET), kind: "private-key", value: SECOND, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD };
  await assert.rejects(f.life.custody(guard => f.vault.prepareRecovery(input, guard)), error => error.data.code === "PASSWORD_VAULT_IDENTITY_MISMATCH");
  input.value = SECRET;
  const preview = await f.life.custody(guard => f.vault.prepareRecovery(input, guard)); f.life.lock();
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard)), cancelled);
  assert.deepEqual(await fs.readFile(f.filePath), before);
});

test("forgotten-password recovery preserves unrecovered identities, exact old ciphertext, and independent pending transaction journal", async t => {
  const f = await fixture(t); await create(f); await f.life.run(() => f.vault.importAccount({ kind: "private-key", value: SECOND })); f.life.lock();
  const before = await fs.readFile(f.filePath, "utf8"), journal = join(f.directory, "transaction-intents-v1.json"), pending = '{"fixture":"unresolved broadcast must survive custody reset"}'; await fs.writeFile(journal, pending, { mode: 0o600 });
  const preview = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  assert.deepEqual(preview.recoveryRequiredAccounts, [accountFor(SECOND)]);
  const status = await f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard));
  assert.equal(status.accounts.length, 2); assert.equal(status.accounts.find(item => item.account === accountFor(SECOND)).state, "recovery-required");
  const archive = await fs.readdir(join(f.directory, "wallet-recovery-history")); assert.equal(archive.length, 1); assert.equal(await fs.readFile(join(f.directory, "wallet-recovery-history", archive[0]), "utf8"), before);
  assert.equal(await fs.readFile(journal, "utf8"), pending); await assert.rejects(unlock(f));
  f.life.setAccount(accountFor(SECRET)); await unlock(f, NEXT_PASSWORD);
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECRET));
  f.life.lock();
  const restore = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECOND), kind: "private-key", value: SECOND, currentPassword: NEXT_PASSWORD }, guard));
  await f.life.custody(guard => f.vault.commitRecovery(restore.previewId, guard));
  const current = JSON.parse(await fs.readFile(f.filePath, "utf8")), session = await unlockPasswordVault(current, NEXT_PASSWORD);
  for (const secret of [SECRET, SECOND]) assert.equal(await decryptPasswordVaultRecord(current, accountFor(secret), session), secret); closePasswordVaultSession(session);
  assert.equal(await fs.readFile(journal, "utf8"), pending);
});

test("malicious encrypted backup KDF is rejected before resource-intensive import without changing the stored vault", async t => {
  const f = await fixture(t); await create(f); const before = await fs.readFile(f.filePath);
  const value = JSON.stringify({ version: 3, crypto: { cipher: "aes-128-ctr", ciphertext: "11".repeat(32), cipherparams: { iv: "22".repeat(16) }, mac: "33".repeat(32), kdf: "scrypt", kdfparams: { n: 2 ** 30, r: 8, p: 1, dklen: 32, salt: "44".repeat(32) } } });
  await assert.rejects(f.life.run(() => f.vault.importAccount({ kind: "encrypted-json", value, password: PASSWORD })), error => error.data.code === "INVALID_IMPORT");
  assert.deepEqual(await fs.readFile(f.filePath), before);
});

test("cancelled KDF cannot invalidate or clear a newly entered password dialog draft when it finishes late", async () => {
  const ready = deferred(), kdf = deferred(); let discarded = 0, installed = 0;
  const life = new DesktopKeyLifecycle({ authorizer: { available: () => true, inProcess: true, method: "fixture delayed password", authenticate: async () => { ready.resolve(); await kdf.promise; return { commit: () => { installed++; }, discard: () => { discarded++; } }; } } });
  life.setFocused(true);
  let revision = life.status().revision, draft = "", clears = 0;
  life.subscribe(state => { if (state.locked && state.revision !== revision) { draft = ""; clears++; } revision = state.revision; });
  const pending = life.unlock({ password: PASSWORD }); await ready.promise;
  life.lock(); draft = "new user-owned draft"; const cancelledRevision = life.status().revision, cancelledClears = clears;
  kdf.resolve(); await assert.rejects(pending, cancelled);
  assert.equal(draft, "new user-owned draft"); assert.equal(life.status().revision, cancelledRevision); assert.equal(clears, cancelledClears);
  assert.equal(life.status().authenticating, false); assert.equal(installed, 0); assert.equal(discarded, 1);
});

test("legacy migration preserves a valid label and rejects missing/invalid creation metadata without synthesizing dates", async t => {
  const f = await fixture(t); const record = { ...legacyRecord(SECRET), label: "My existing QA account" };
  await fs.writeFile(f.v2, JSON.stringify({ schemaVersion: 2, activeAccount: record.account, accounts: [record] }), { mode: 0o600 });
  await f.life.custody(guard => f.vault.setup({ password: PASSWORD, confirmation: PASSWORD, migrateLegacy: true }, guard));
  assert.equal((await f.vault.status()).accounts[0].label, record.label);
  for (const bad of [{ createdAt: undefined }, { createdAt: "invalid" }, { label: "bad\u0000label" }]) {
    const fixturePath = join(f.directory, `invalid-${Math.random()}.json`);
    await fs.writeFile(fixturePath, JSON.stringify({ schemaVersion: 2, activeAccount: record.account, accounts: [{ ...record, ...bad }] }), { mode: 0o600 });
    const target = join(f.directory, `absent-${Math.random()}.json`), vault = new PasswordWalletVault({ filePath: target, legacyFilePaths: [fixturePath], safeStorage: f.safeStorage, authorization: f.life });
    await assert.rejects(f.life.custody(guard => vault.setup({ password: PASSWORD, confirmation: PASSWORD, migrateLegacy: true }, guard)), error => error.data.code === "LEGACY_METADATA_INVALID");
    assert.equal(await new PasswordVaultFile(target).exists(target), false);
  }
});

test("a preserved old V3 password can restore another exact existing account without replacing the current password", async t => {
  const f = await fixture(t); await create(f); await f.life.run(() => f.vault.importAccount({ kind: "private-key", value: SECOND })); f.life.lock();
  const first = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  await f.life.custody(guard => f.vault.commitRecovery(first.previewId, guard));
  const history = await f.vault.recoveryHistory(); assert.equal(history.length, 1); assert.equal(history[0].accounts.includes(accountFor(SECOND)), true);
  const second = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECOND), kind: "previous-password", value: history[0].id, backupPassword: PASSWORD, currentPassword: NEXT_PASSWORD }, guard));
  await f.life.custody(guard => f.vault.commitRecovery(second.previewId, guard));
  f.life.setAccount(accountFor(SECOND)); await unlock(f, NEXT_PASSWORD);
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECOND));
  await assert.rejects(f.store.readHistory("../../anything"), error => error.data.code === "PASSWORD_VAULT_FILE_INVALID");
});

test("a first failed password authentication owns its generation and still locks with an actionable error", async t => {
  const f = await fixture(t); await setup(f); const revision = f.life.status().revision;
  await assert.rejects(unlock(f, "this fixture password is incorrect"), error => error.data.code === "PASSWORD_VAULT_UNLOCK_FAILED");
  assert.equal(f.life.status().revision, revision + 1); assert.equal(f.life.status().locked, true); assert.equal(f.life.status().authenticating, false);
});

test("failure to durably preserve the previous encrypted generation prevents password-reset replacement", async t => {
  const io = { ...fs }, f = await fixture(t, { io }); await create(f); f.life.lock(); const before = await fs.readFile(f.filePath);
  const preview = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  io.open = async (file, ...args) => {
    const handle = await fs.open(file, ...args);
    if (String(file).includes('wallet-recovery-history') && args[0] === 'wx') return new Proxy(handle, { get(target, key) { if (key === 'sync') return async () => { throw new Error('fixture archive fsync failure'); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    return handle;
  };
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard)), error => error.data.code === "PASSWORD_VAULT_STORAGE_FAILED");
  assert.deepEqual(await fs.readFile(f.filePath), before); await unlock(f);
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECRET));
});

test("repository-only recovery cancellation invalidates a pending prepare before it can publish a new preview", async t => {
  const f = await fixture(t); await create(f); f.life.lock();
  const original = f.store.read.bind(f.store), entered = deferred(), finish = deferred(); let once = true;
  f.store.read = async (...args) => { const result = await original(...args); if (once) { once = false; entered.resolve(); await finish.promise; } return result; };
  const pending = f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  await entered.promise; const revision = f.life.status().revision; f.vault.cancelRecovery(); finish.resolve();
  await assert.rejects(pending, cancelled); assert.equal(f.life.status().revision, revision);
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery("unpublished", guard)), cancelled);
});

test("an ambiguous rename completion of an account mutation closes the app key gate and fresh status reports committed encrypted state", async t => {
  const io = { ...fs }, f = await fixture(t, { io }); await create(f);
  const replace = f.store.filePolicy.replace.bind(f.store.filePolicy);
  f.store.filePolicy.replace = async (...args) => { await replace(...args); throw new Error("fixture rename ACK loss"); };
  await assert.rejects(f.life.run(() => f.vault.importAccount({ kind: "private-key", value: SECOND })), error => error.data.code === "PASSWORD_VAULT_STORAGE_FAILED");
  assert.equal(f.life.status().locked, true); assert.equal((await f.vault.status()).account, accountFor(SECOND));
  await unlock(f); assert.equal(f.life.status().account, accountFor(SECOND));
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECOND));
});

test("archive fsync failure followed by retry republishes verified bytes through the commit barrier", async t => {
  const io = { ...fs }, f = await fixture(t, { io }); await create(f); f.life.lock(); let syncs = 0, failOnce = true;
  io.open = async (file, ...args) => {
    const handle = await fs.open(file, ...args);
    if (String(file).includes('wallet-recovery-history') && String(file).endsWith('.tmp')) return new Proxy(handle, { get(target, key) { if (key === 'sync') return async () => { syncs++; if (failOnce) { failOnce = false; throw new Error('fixture first archive sync failure'); } return target.sync(); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    return handle;
  };
  const input = { account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD };
  const first = await f.life.custody(guard => f.vault.prepareRecovery(input, guard));
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery(first.previewId, guard)), error => error.data.code === "PASSWORD_VAULT_STORAGE_FAILED");
  assert.equal(syncs, 1);
  const second = await f.life.custody(guard => f.vault.prepareRecovery(input, guard));
  await f.life.custody(guard => f.vault.commitRecovery(second.previewId, guard));
  assert.equal(syncs, 2); await unlock(f, NEXT_PASSWORD);
  assert.equal(await f.life.run(() => f.vault.withSecret(secret => accountFor(secret))), accountFor(SECRET));
});

test("recovery history capacity never silently hides a newly retained generation or replaces the current vault", async t => {
  const f = await fixture(t); await create(f); f.life.lock(); const before = await fs.readFile(f.filePath);
  f.store.history = async () => Array.from({ length: 64 }, (_, index) => index.toString(16).padStart(64, '0'));
  const preview = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard)), error => error.data.code === "PASSWORD_VAULT_HISTORY_LIMIT");
  assert.deepEqual(await fs.readFile(f.filePath), before);
});

for (const expiry of ["before-confirm", "before-publication"]) test(`a real recovery preview expiring ${expiry} cannot revoke app permissions or replace the wallet`, async t => {
  const f = await fixture(t); await create(f); f.life.lock(); let now = 10_000, revocations = 0; f.vault.now = () => now;
  const before = await fs.readFile(f.filePath), preview = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  if (expiry === "before-confirm") now += 61_000;
  else { const read = f.store.read.bind(f.store); f.store.read = async (...args) => { const result = await read(...args); if (args[0]?.endsWith('.tmp')) now += 61_000; return result; }; }
  await assert.rejects(f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard, { beforePublish: async () => { revocations++; } })), cancelled);
  assert.equal(revocations, 0); assert.deepEqual(await fs.readFile(f.filePath), before);
});

test("a live verified recovery invokes permission revocation before replacement while still exposing no signing lease", async t => {
  const f = await fixture(t); await create(f); f.life.lock(); const before = await fs.readFile(f.filePath); let revocations = 0;
  const preview = await f.life.custody(guard => f.vault.prepareRecovery({ account: accountFor(SECRET), kind: "private-key", value: SECRET, resetPassword: true, newPassword: NEXT_PASSWORD, confirmation: NEXT_PASSWORD }, guard));
  await f.life.custody(guard => f.vault.commitRecovery(preview.previewId, guard, { beforePublish: async () => { revocations++; assert.deepEqual(await fs.readFile(f.filePath), before); assert.throws(() => f.life.current(), cancelled); } }));
  assert.equal(revocations, 1); assert.notDeepEqual(await fs.readFile(f.filePath), before); await unlock(f, NEXT_PASSWORD);
});
for(const lateFailure of [false,true])test(`PUBLIC vault status holds the serialized owner through physical read and close (${lateFailure?'read failure':'success'})`,async t=>{
 const readEntered=deferred(),releaseRead=deferred(),closeEntered=deferred(),releaseClose=deferred();let target,armed=false,opens=0,closes=0;
 const io={...fs,async open(file,...args){const handle=await fs.open(file,...args);if(!armed||file!==target)return handle;armed=false;opens++;let first=true;return{stat:()=>handle.stat(),async read(options){if(first){first=false;readEntered.resolve();await releaseRead.promise;if(lateFailure)throw Error('PUBLIC synthetic read failure');}return handle.read(options);},async close(){closeEntered.resolve();await releaseClose.promise;await handle.close();closes++;}};}};
 const f=await fixture(t,{io});const initial=await create(f),added=await f.life.run(()=>f.vault.importAccount({kind:'private-key',value:SECOND}));f.life.setAccount(added.account);await unlock(f);target=f.filePath;armed=true;const before=await fs.readFile(target);
 let statusDone=false,secondDone=false,selectionDone=false;const first=f.vault.status().then(value=>{statusDone=true;return{value};},error=>{statusDone=true;return{error};});await readEntered.promise;const second=f.vault.status().then(value=>{secondDone=true;return value;});const selection=f.life.run(()=>f.vault.selectAccount(initial.account)).then(value=>{selectionDone=true;return value;});await new Promise(r=>setImmediate(r));assert.equal(opens,1);assert.equal(statusDone,false);assert.equal(secondDone,false);assert.equal(selectionDone,false);assert.deepEqual(await fs.readFile(target),before);
 releaseRead.resolve();await closeEntered.promise;await new Promise(r=>setImmediate(r));assert.equal(statusDone,false);assert.equal(secondDone,false);assert.equal(selectionDone,false);assert.equal(closes,0);assert.deepEqual(await fs.readFile(target),before);releaseClose.resolve();const firstResult=await first;if(lateFailure)assert.equal(firstResult.error?.data?.code,'PASSWORD_VAULT_STORAGE_FAILED');else assert.equal(firstResult.value.account,added.account);assert.equal((await second).account,added.account);assert.equal((await selection).account,initial.account);assert.equal(closes,1);assert.equal((await f.vault.status()).account,initial.account);
});
