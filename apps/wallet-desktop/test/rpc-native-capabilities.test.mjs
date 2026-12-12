import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transaction, Wallet, toQuantity } from "ethers";
import { CanonicalTransactionSender } from "../src/canonical-transaction-sender.mjs";
import { CanonicalAccountNetwork, NativeWalletService } from "../src/native-wallet-service.mjs";
import { DesktopKeyLifecycle } from "../src/key-lifecycle.mjs";
import { parseFeeModel } from "../src/rpc-capabilities.mjs";
import { FileTransactionIntentStore } from "../src/transaction-intent-store.mjs";
import { DURABILITY_MODEL } from "../src/transaction-durability.mjs";
import { PrivateFilePolicy } from "../src/platform-private-file.mjs";
import { LEGACY_RPC_URL, CANONICAL_RPC_URL } from "../src/rpc.mjs";

const W = 10n ** 18n, SECRET = "1".padStart(64, "0"), wallet = new Wallet(`0x${SECRET}`), account = wallet.address.toLowerCase(), recipient = `0x${"22".repeat(20)}`;
const MODEL = Object.freeze({ version: "ynx-ethereum-native-v1", enabled: true, chainId: "0x1917", transactionType: "0x0", feeYNXT: "1", feeWei: toQuantity(W), gas: "0x61a8", gasPrice: "0x246139ca8000", decimals: 18, amountQuantumWei: toQuantity(W), scope: "whole-YNXT plain native transfers", fullEVM: false, eip1559: false, durability: DURABILITY_MODEL });
const code = expected => error => error?.data?.code === expected;
const input = changes => ({ from: account, to: recipient, value: toQuantity(2n * W), ...changes });
const gate = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve: value => resolve(value) }; };
async function fixture(t, overrides = {}) {
  const directory = await fs.mkdtemp(join(tmpdir(), "ynx-desktop-native-rpc-")); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "transaction-intents-v1.json"), state = { model: MODEL, balance: toQuantity(4n * W), nonce: "0x0", broadcast: "ack", receipt: null, requests: [], raw: [], signs: 0, ...overrides };
  const fetchImpl = async (_url, options) => {
    const request = JSON.parse(options.body); state.requests.push(request); state.onRequest?.(request);
    let result = { eth_chainId: "0x1917", ynx_getFeeModel: state.model, ynx_getDurabilityModel: DURABILITY_MODEL, ynx_getTransactionDurability: { version: DURABILITY_MODEL.version, scope: DURABILITY_MODEL.scope, status: "not_found", transactionHash: request.params[0] }, eth_getBalance: state.balance, eth_getTransactionCount: state.nonce, eth_gasPrice: MODEL.gasPrice, eth_estimateGas: MODEL.gas, eth_getTransactionReceipt: state.receipt }[request.method];
    let error;
    if (request.method === "ynx_getFeeModel" && state.missingModel) error = { code: -32601, message: "unknown method" };
    if (request.method === "eth_estimateGas" && state.estimateError) error = state.estimateError;
    if (request.method === "eth_sendRawTransaction") {
      state.raw.push(request.params[0]); state.hash = Transaction.from(request.params[0]).hash;
      if (state.broadcast === "timeout") throw new Error("fixture lost ACK");
      if (state.broadcast === "uncertain") error = { code: -32002, message: "transaction durability needs confirmation", data: { status: "transaction_durability_uncertain", transactionHash: state.hash } };
      else if (state.broadcast === "reject") error = { code: -32003, message: "insufficient funds for value plus gas budget" };
      else result = state.hash;
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.method === "eth_sendRawTransaction" && state.wrongId ? request.id + 1 : request.id, ...(error ? { error } : { result }) })+((request.method === "eth_sendRawTransaction" && state.broadcast === "oversized") || request.method === state.oversizedMethod ? " ".repeat(1024*1024) : ""), { status: request.method === "eth_sendRawTransaction" ? state.httpStatus ?? 200 : 200 });
  };
  const store = new FileTransactionIntentStore({ filePath }), sender = new CanonicalTransactionSender({ fetchImpl, intentStore: store }); t.after(() => sender.provider.destroy());
  const life = new DesktopKeyLifecycle({ authorizer: { available: () => true, authenticate: async () => {}, method: "test-only" } }); life.setFocused(true); life.setAccount(account); await life.unlock();
  const signer = { address: wallet.address, signTransaction: async fields => { state.signs++; return wallet.signTransaction(fields); } };
  const receipt = () => ({ transactionHash: state.hash, from: account, to: recipient, blockHash: `0x${"bb".repeat(32)}`, blockNumber: "0x12", contractAddress: null, status: "0x1", type: "0x0", gasUsed: MODEL.gas, effectiveGasPrice: MODEL.gasPrice, ynxFeeWei: MODEL.feeWei, ynxNativeTransaction: { type: "transfer", amountYNXT: "2", feeYNXT: "1", nonce: "0x1" }, ynxDurability: { version: DURABILITY_MODEL.version, scope: DURABILITY_MODEL.scope, status: "durable", transactionHash: state.hash, blockNumber: "0x12", blockHash: `0x${"bb".repeat(32)}`, checkpointBlockNumber: "0x12", checkpointBlockHash: `0x${"bb".repeat(32)}`, snapshotIntegrity: `0x${"cc".repeat(32)}` } });
  const restart = () => { const next = new CanonicalTransactionSender({ fetchImpl, intentStore: new FileTransactionIntentStore({ filePath }) }); t.after(() => next.provider.destroy()); return next; };
  return { state, sender, signer, life, store, filePath, receipt, restart, fetchImpl };
}

test("nonzero legacy/wei balances use explicit fee-model units; missing or unknown models never guess", async t => {
  const f = await fixture(t); const service = new NativeWalletService({ vault: { status: async () => ({ initialized: true, account }) }, network: f.sender.network });
  f.state.model = { ...MODEL, enabled: false }; f.state.balance = "0x64";
  const legacy = await service.balance(); assert.equal(legacy.formatted, "100"); assert.equal(legacy.wei, null); assert.equal(legacy.transferEnabled, false);
  await assert.rejects(f.sender.prepare(account, input()), code("RPC_TRANSFERS_DISABLED"));
  f.state.model = MODEL; f.state.balance = toQuantity(100n * W);
  assert.equal((await service.balance()).formatted, "100.0");
  f.state.missingModel = true; f.state.requests.length = 0;
  await assert.rejects(service.balance(), code("RPC_CAPABILITIES_UNKNOWN")); assert.equal(f.state.requests.some(r => r.method === "eth_getBalance"), false);
  for (const change of [{ version: "future-unknown" }, { decimals: 8 }, { enabled: "true" }, { fullEVM: true }, { feeWei: "0x1" }, { chainId: "0x1" }]) assert.throws(() => parseFeeModel({ ...MODEL, ...change }), code("RPC_CAPABILITIES_UNKNOWN"));
});

test("unrecognized BFT observation never silently becomes the legacy balance model", async t => {
  // Chain 62ef9702fd5b2e65f061ec2c78190cdc97a1337e emits this shape
  // without the legacy durability model. These values are synthetic DATA.
  const { durability: _legacyDurability, ...feeModel } = MODEL;
  const gatewayModel = { ...feeModel, ynxBFTObservation: {
    version: "ynx-bft-original-native-observation-v1", source: "configured-abci-bootstrap",
    nativeChainId: "6423", nativeGenesisHash: "11".repeat(32), cometChainId: "ynx_6423-1",
    cometGenesisSHA256: "22".repeat(32), migrationStateHash: "33".repeat(32),
    committedHeight: "2", committedAppHash: "44".repeat(32), policyEnableAt: "1",
    accountAuthorizationRequired: true, independentFinality: false
  } };
  // Chain ed988af1e0bb69a57bef09f499deebc895cfc8b3 adds node-local
  // persistence, which does not authorize an account or prove a transaction.
  const persistence = { version: "YNX-APPLICATION-PERSISTENCE/v1", source: "ynx-abci", stateHeight: "2", stateAppHash: "44".repeat(32), storage: "block-journal-v2", persistence: true, persistenceError: "" };
  const currentModel = observation => ({ ...gatewayModel, ynxBFTObservation: { ...gatewayModel.ynxBFTObservation, persistenceObservation: observation } });
  for (const model of [gatewayModel, currentModel(persistence), currentModel({ ...persistence, persistence: false, persistenceError: "source_unavailable" }), { ...MODEL, ynxBFTObservation: { version: "future-bft", independentFinality: false } }]) {
    const f = await fixture(t, { model });
    const service = new NativeWalletService({ vault: { status: async () => ({ initialized: true, account }) }, network: f.sender.network });
    await assert.rejects(service.balance(), code("RPC_CAPABILITIES_UNKNOWN"));
    assert.equal(f.state.requests.some(r => r.method === "eth_getBalance"), false);
    assert.equal(f.state.requests.some(r => r.method === "ynx_getDurabilityModel"), false);
    assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
  }
});

test("core native quote separates actual 1 YNXT fee from 1.2 maximum budget and enforces the 3-send-2 boundary", async t => {
  const f = await fixture(t, { balance: toQuantity(3n * W) });
  await assert.rejects(f.sender.prepare(account, input()), code("INSUFFICIENT_FUNDS"));
  const exact = await f.sender.prepare(account, input({ gas: MODEL.gas }));
  assert.equal(f.sender.reviewDetails(exact).actualFee, "1.0"); assert.equal(f.sender.reviewDetails(exact).maximumFee, "1.0");
  f.state.balance = toQuantity(4n * W);
  const buffered = await f.sender.prepare(account, input());
  assert.equal(buffered.gasLimit, toQuantity(30000)); assert.equal(f.sender.reviewDetails(buffered).actualFee, "1.0"); assert.equal(f.sender.reviewDetails(buffered).maximumFee, "1.2");
  assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
});

test("native fractional/calldata/deployment/type1/type2/self transactions reject before a signable review", async t => {
  const f = await fixture(t);
  for (const changes of [{ value: "0x1" }, { value: "0x0" }, { data: "0x1234" }, { to: null, data: "0x1234" }, { type: "0x1", accessList: [] }, { type: "0x2" }, { to: account }, { gasPrice: "0x1" }]) await assert.rejects(f.sender.prepare(account, input(changes)));
  f.state.estimateError = { code: -32004, message: "transfers to contracts are unsupported by the native adapter" };
  await assert.rejects(f.sender.prepare(account, input()), error => error.data?.rpcCode === -32004 && error.data.code === "RPC_TRANSACTION_UNSUPPORTED" && /contracts/.test(error.message));
  assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
});

test("capability rollout after review invalidates the snapshot before secret signing", async t => {
  const f = await fixture(t), snapshot = await f.sender.prepare(account, input());
  f.state.model = { ...MODEL, enabled: false };
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), code("RPC_CAPABILITIES_CHANGED"));
  assert.equal(f.state.signs, 0); assert.equal((await f.store.snapshot()).length, 0);
});

test("oversized original submission response stays UNKNOWN and never resends", async t => {
  const f=await fixture(t,{broadcast:"oversized"}),snapshot=await f.sender.prepare(account,input());
  await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)),code("EXTERNAL_OUTCOME_UNKNOWN"));
  assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);const before=await fs.readFile(f.filePath,"utf8");
  const resumed=f.restart();await assert.rejects(resumed.prepare(account,input()),code("TRANSACTION_RESOLUTION_REQUIRED"));
  const row=(await resumed.submissions.list(account))[0];assert.equal(row.hash,f.state.hash);assert.equal(row.canRetryExact,false);
  assert.equal(await fs.readFile(f.filePath,"utf8"),before);assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);
});

test("oversized original receipt cannot clear UNKNOWN or trigger another submission", async t => {
  const f=await fixture(t,{broadcast:"timeout"}),snapshot=await f.sender.prepare(account,input());
  await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)),code("EXTERNAL_OUTCOME_UNKNOWN"));
  const before=await fs.readFile(f.filePath,"utf8"),resumed=f.restart();f.state.oversizedMethod="eth_getTransactionReceipt";
  await assert.rejects(resumed.submissions.check(f.state.hash,account));
  assert.equal((await resumed.submissions.list(account))[0].canRetryExact,false);assert.equal(await fs.readFile(f.filePath,"utf8"),before);
  assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);
});

test("durability uncertainty survives restart and only a matching actual-fee receipt clears the account block", async t => {
  const f = await fixture(t, { broadcast: "uncertain" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), error => error.data?.code === "TRANSACTION_DURABILITY_UNCERTAIN" && error.data.rpcCode === -32002 && error.data.transactionHash === f.state.hash);
  assert.equal((await new PrivateFilePolicy().assertPrivate(f.filePath)).private, true);
  const persisted = await fs.readFile(f.filePath, "utf8"); assert.equal(JSON.parse(persisted).records[0].raw, f.state.raw[0]); assert.equal(persisted.includes(SECRET), false);
  const resumed = f.restart(); await assert.rejects(resumed.prepare(account, input()), code("TRANSACTION_RESOLUTION_REQUIRED"));
  const observed=await resumed.submissions.check(f.state.hash, account);assert.equal(observed.confirmed, false);assert.equal(observed.canRetryExact,false);
  assert.equal((await resumed.submissions.list(account))[0].canRetryExact, false);assert.equal(await fs.readFile(f.filePath,"utf8"),persisted);assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);
  f.state.receipt = { ...f.receipt(), ynxFeeWei: "0x1" };
  await assert.rejects(resumed.submissions.check(f.state.hash, account), code("RPC_RECEIPT_INVALID")); assert.equal((await f.store.snapshot()).length, 1);assert.equal(await fs.readFile(f.filePath,"utf8"),persisted);
  f.state.receipt = f.receipt(); const confirmed = await resumed.submissions.check(f.state.hash, account);
  assert.equal(confirmed.actualFee, "1.0"); assert.equal(confirmed.confirmed, true); assert.equal((await f.store.snapshot()).length, 0);assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);
  f.state.nonce = "0x1"; assert.equal((await f.restart().prepare(account, input())).nonce, "0x1");
});

test("UNKNOWN original remains read-only across restart; neither a later rejection setting nor ACK permits another send", async t => {
  const f = await fixture(t, { broadcast: "timeout" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), code("EXTERNAL_OUTCOME_UNKNOWN"));
  const firstRaw=f.state.raw[0],before=await fs.readFile(f.filePath,"utf8"),resumed=f.restart();
  for(const mode of ["reject","ack"]){
    f.state.broadcast=mode;const requestStart=f.state.requests.length;
    await assert.rejects(f.life.run(lease=>resumed.submissions.retry(f.state.hash,account,lease)),code("EXACT_RETRY_UNAVAILABLE"));
    const methods=f.state.requests.slice(requestStart).map(request=>request.method);
    assert.ok(methods.includes("eth_getTransactionReceipt"));assert.ok(methods.includes("ynx_getTransactionDurability"));assert.equal(methods.includes("eth_sendRawTransaction"),false);
    assert.deepEqual(f.state.raw,[firstRaw]);assert.equal(f.state.signs,1);assert.equal(await fs.readFile(f.filePath,"utf8"),before);assert.equal((await f.store.snapshot())[0].attempts,1);
    await assert.rejects(resumed.prepare(account,input()),code("TRANSACTION_RESOLUTION_REQUIRED"));
  }
});

test("first matching -32003 is durably audited as rejected; it does not poison the account forever", async t => {
  const f = await fixture(t, { broadcast: "reject" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), code("RPC_TRANSACTION_REJECTED"));
  const journal = JSON.parse(await fs.readFile(f.filePath, "utf8")); assert.equal(journal.records.length, 0); assert.equal(journal.rejections.length, 1); assert.equal(journal.rejections[0].intent.attempts, 1);
  assert.equal(journal.rejections[0].proof.rpcMethod, "eth_sendRawTransaction"); await f.restart().prepare(account, input());
});

test("historical legacy-RPC rejection stays readable only when proof and intent origins match", async t => {
  const f = await fixture(t, { broadcast: "reject" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), code("RPC_TRANSACTION_REJECTED"));
  const journal = JSON.parse(await fs.readFile(f.filePath, "utf8"));
  journal.rejections[0].intent.origin = LEGACY_RPC_URL;
  journal.rejections[0].proof.rpcOrigin = LEGACY_RPC_URL;
  await fs.writeFile(f.filePath, `${JSON.stringify(journal)}\n`);
  await f.restart().prepare(account, input());
  journal.rejections[0].proof.rpcOrigin = "https://foreign.invalid";
  await fs.writeFile(f.filePath, `${JSON.stringify(journal)}\n`);
  await assert.rejects(f.restart().prepare(account, input()), code("TRANSACTION_JOURNAL_INVALID"));
});

test("journal admission failure prevents every broadcast and preserves an existing unrelated intent", async t => {
  const f = await fixture(t);
  await fs.writeFile(f.filePath, JSON.stringify({ schemaVersion: 1, rejections: [], records: [{ account: `0x${"44".repeat(20)}`, chainId: "0x1917", nonce: "0x0", hash: `0x${"33".repeat(32)}`, to: recipient, value: toQuantity(W), capabilities: parseFeeModel(MODEL), attempts: 1 }] }), { mode: 0o600 });
  const before = await f.store.snapshot();
  const broken = new FileTransactionIntentStore({ filePath: f.filePath });
  broken.filePolicy.replace = async () => { throw new Error("fixture disk failure"); };
  const sender = new CanonicalTransactionSender({ fetchImpl: f.fetchImpl, intentStore: broken }); t.after(() => sender.provider.destroy());
  const snapshot = await sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => sender.send(f.signer, snapshot, lease)), code("TRANSACTION_JOURNAL_WRITE_FAILED")); assert.equal(f.state.raw.length, 0);
  assert.deepEqual(await f.store.snapshot(), before);
});

test("lock after durable intent but before dispatch sends nothing and leaves a restart-safe blocker", async t => {
  const f = await fixture(t), add = f.store.add.bind(f.store);
  f.store.add = async (...args) => { await add(...args); f.life.lock(); };
  const snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), code("WALLET_OPERATION_CANCELLED"));
  assert.equal(f.state.raw.length, 0); assert.equal((await f.store.snapshot()).length, 1);
  await assert.rejects(f.restart().prepare(account, input()), code("TRANSACTION_RESOLUTION_REQUIRED"));
});

test("corrupt journal never becomes an empty wallet and cannot admit a new signature", async t => {
  const f = await fixture(t); await fs.writeFile(f.filePath, '{"schemaVersion":1,"records":', { mode: 0o600 });
  await assert.rejects(f.sender.prepare(account, input()), code("TRANSACTION_JOURNAL_INVALID")); assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
});

test("a receipt check cannot overlap an exact retry for the same account", async t => {
  const f = await fixture(t, { broadcast: "timeout" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)));
  const entered = gate(), pending = gate(), original = f.sender.provider.send.bind(f.sender.provider);
  f.sender.provider.send = async (method, params) => { if (method === "eth_getTransactionReceipt") { entered.resolve(); await pending.promise; } return original(method, params); };
  const checking = f.sender.submissions.check(f.state.hash, account); await entered.promise;
  await assert.rejects(f.life.run(lease => f.sender.submissions.retry(f.state.hash, account, lease)), code("TRANSACTION_CHECK_IN_PROGRESS"));
  pending.resolve(); await checking; assert.equal(f.state.raw.length, 1);
});

for (const response of [{ httpStatus: 503 }, { wrongId: true }]) test(`untrusted -32003 response (${Object.keys(response)[0]}) remains uncertain across restart`, async t => {
  const f = await fixture(t, { broadcast: "reject", ...response }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)), error => error.data?.outcomeUnknown === true);
  assert.equal((await f.store.snapshot()).length, 1); await assert.rejects(f.restart().prepare(account, input()), code("TRANSACTION_RESOLUTION_REQUIRED"));
  assert.equal(JSON.parse(await fs.readFile(f.filePath, "utf8")).rejections.length, 0);
});

for (const stage of ["file-sync", "publication-barrier"]) test(`${stage} failure cannot start a broadcast`, async t => {
  const f = await fixture(t), base = fs.open;
  const io = { ...fs, open: async (...args) => {
    const handle = await base(...args), target = String(args[0]);
    const fail = stage === "file-sync" && target.endsWith(".tmp");
    return new Proxy(handle, { get(object, name) { if (name === "sync" && fail) return async () => { throw new Error("fixture sync failure"); }; const value = Reflect.get(object, name); return typeof value === "function" ? value.bind(object) : value; } });
  } };
  const store = new FileTransactionIntentStore({ filePath: f.filePath, io }), sender = new CanonicalTransactionSender({ fetchImpl: f.fetchImpl, intentStore: store }); t.after(() => sender.provider.destroy());
  if (stage === "publication-barrier") { const replace = store.filePolicy.replace.bind(store.filePolicy); store.filePolicy.replace = async (...args) => { await replace(...args); throw new Error("fixture native publication ACK failure"); }; }
  const snapshot = await sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => sender.send(f.signer, snapshot, lease)), code("TRANSACTION_JOURNAL_WRITE_FAILED")); assert.equal(f.state.raw.length, 0);
  if (stage === "publication-barrier") {
    // The acknowledgement can fail at the earlier pre-sign reservation.
    // A cold reader must retain that exact UNKNOWN barrier, not pretend a
    // complete signed transaction necessarily exists or grant another sign.
    assert.deepEqual(await new FileTransactionIntentStore({filePath:f.filePath}).unresolvedPreparation(account),{account,kind:'native'});
    await assert.rejects(f.restart().prepare(account, input()), code("TRANSACTION_SIGNING_RESULT_UNKNOWN"));
    assert.equal(f.state.raw.length,0);
  }
});

test("receipt cleanup write failure retains the exact unresolved account and permits a later read-only recovery", async t => {
  const f = await fixture(t, { broadcast: "uncertain" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)));
  f.state.receipt = f.receipt(); const before = await f.store.snapshot();
  const replace = f.store.filePolicy.replace.bind(f.store.filePolicy);
  f.store.filePolicy.replace = async () => { throw new Error("fixture cleanup failure"); };
  await assert.rejects(f.sender.submissions.check(f.state.hash, account), code("TRANSACTION_JOURNAL_WRITE_FAILED")); assert.deepEqual(await f.store.snapshot(), before);
  await assert.rejects(f.restart().prepare(account, input()), code("TRANSACTION_RESOLUTION_REQUIRED"));
  f.store.filePolicy.replace = replace; assert.equal((await f.sender.submissions.check(f.state.hash, account)).confirmed, true); assert.equal(f.state.raw.length, 1);
});

test("fee-model change around a balance response cannot produce a mixed-generation amount", async t => {
  const f = await fixture(t); f.state.onRequest = request => { if (request.method === "eth_getBalance") f.state.model = { ...MODEL, enabled: false }; };
  await assert.rejects(f.sender.network.balanceSnapshot(account), code("RPC_CAPABILITIES_CHANGED"));
});

test("a missing durable journal adapter is not an implicit in-memory signing fallback", async t => {
  const f = await fixture(t), sender = new CanonicalTransactionSender({ fetchImpl: f.fetchImpl }); t.after(() => sender.provider.destroy());
  await assert.rejects(sender.prepare(account, input()), code("TRANSACTION_JOURNAL_UNAVAILABLE")); assert.equal(f.state.raw.length, 0);
});

test("unavailable Windows native private storage stops preparation before signing or broadcasting", async t => {
  const f = await fixture(t);
  f.store.filePolicy = new PrivateFilePolicy({ platform: "win32", windows: async () => { throw new Error("fixture unavailable native barrier"); } });
  await assert.rejects(f.sender.prepare(account, input()));
  assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
});

test("native UI prepares a 3 YNXT balance sending 2 with the exact verified 1 YNXT fixed fee", async t => {
  const f = await fixture(t, { balance: toQuantity(3n * W) });
  const native = new NativeWalletService({ vault: { status: async () => ({ initialized: true, account }) }, network: f.sender.network, sender: f.sender });
  const review = await native.prepareTransfer({ to: recipient, amount: "2" });
  assert.equal(review.transaction.gasLimit, MODEL.gas); assert.equal(review.actualFee, "1.0"); assert.equal(review.maximumFee, "1.0"); assert.equal(review.total, "3.0");
  assert.equal(f.state.signs, 0); assert.equal(f.state.raw.length, 0);
  f.state.balance = toQuantity(4n * W);
  const explicit = await f.sender.prepare(account, input({ gas: toQuantity(30000) })); assert.equal(explicit.gasLimit, toQuantity(30000)); assert.equal(f.sender.reviewDetails(explicit).maximumFee, "1.2");
});

for (const contractAddress of [undefined, `0x${"55".repeat(20)}`]) test(`plain-transfer journal rejects ${contractAddress === undefined ? "missing" : "non-null"} contractAddress`, async t => {
  const f = await fixture(t, { broadcast: "uncertain" }), snapshot = await f.sender.prepare(account, input());
  await assert.rejects(f.life.run(lease => f.sender.send(f.signer, snapshot, lease)));
  f.state.receipt = { ...f.receipt(), contractAddress };
  await assert.rejects(f.sender.submissions.check(f.state.hash, account), code("RPC_RECEIPT_INVALID"));
  await assert.rejects(f.store.resolve(f.state.hash, account, f.state.receipt), code("TRANSACTION_JOURNAL_INVALID"));
  assert.equal((await f.store.snapshot()).length, 1);
  f.state.receipt = f.receipt(); assert.equal((await f.sender.submissions.check(f.state.hash, account)).confirmed, true);
});

test("native block projection error preserves all seven known public fields and excludes arbitrary data", async () => {
  const data = { status: "native_block_projection_unsupported", blockNumber: "0x12", blockHash: `0x${"bb".repeat(32)}`, feeEquivalentGas: "0x1c9c381", projectionGasLimit: "0x1c9c380", gasSemantics: "native fixed-fee accounting; no EVM block gas scheduling", nativeBlockPath: "/blocks/18" };
  const network = new CanonicalAccountNetwork({ fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, "error"); const request = JSON.parse(options.body);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32004, message: "native block exceeds projection", data: { ...data, raw: "untrusted-extra-field" } } }));
  } });
  await assert.rejects(network.request("eth_getBlockByNumber", ["0x12", false]), error => {
    for (const [key, value] of Object.entries(data)) assert.equal(error.data[key], value);
    assert.equal("raw" in error.data, false); return error.data.rpcCode === -32004;
  });
});
test('PUBLIC original receipt arriving after account generation change retains same original for local recovery',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();
 const entered=gate(),release=gate(),send=f.sender.provider.send.bind(f.sender.provider),generation=f.life.status().revision;let receiptReads=0;
 f.sender.provider.send=async(method,params)=>{if(method==='eth_getTransactionReceipt'){receiptReads++;entered.resolve();await release.promise;}return send(method,params)};
 const current=()=>{const state=f.life.status();if(state.account!==account||state.revision!==generation)throw Object.assign(Error('PUBLIC account changed'),{code:'PUBLIC_ACCOUNT_CHANGED'});};
 const work=f.sender.submissions.check(f.state.hash,account,current);await entered.promise;assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_OPERATION_PENDING'));f.life.lock();release.resolve();await assert.rejects(work,{code:'PUBLIC_ACCOUNT_CHANGED'});
 const rows=await f.store.snapshot();assert.equal(rows.length,1);assert.equal(rows[0].hash,f.state.hash);assert.equal(f.state.raw.length,1);assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));
 const {runInNewContext}=await import('node:vm'),main=await fs.readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),line=main.split('\n').find(v=>v.startsWith('const originalAdmissionExit=')),from=line.indexOf('assertCloseSafe:')+'assertCloseSafe:'.length,to=line.indexOf(',lock:',from),safe={assertSafeToClose(){}};
 const closeContext={standalonePayNavigationSteps:undefined,agentDelegationsService:safe,nativePayProduct:undefined,originalProductContextBridge:safe,originalMainNamespaceStartup:safe,pqTransactionSubmission:undefined,walletAuthority:{transactionSender:f.sender},originalPayContextBridge:safe,pqFinalityCollection:undefined,originalPQHostCatalogReceiver:undefined,originalIDEIdentityPeerOwner:safe};runInNewContext('this.check=('+line.slice(from,to)+')',closeContext);assert.throws(()=>closeContext.check(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));
 await f.life.unlock();const restored=f.life.status().revision,nextCurrent=()=>{const state=f.life.status();if(state.account!==account||state.revision!==restored)throw Error('PUBLIC wrong generation')};const result=await f.sender.submissions.check(f.state.hash,account,nextCurrent);assert.equal(result.confirmed,true);assert.equal(result.consensusFinality,false);assert.equal(receiptReads,1);assert.equal((await f.store.snapshot()).length,0);assert.equal((await f.store.resolutions()).length,1);assert.doesNotThrow(()=>f.sender.submissions.assertSafeToClose());await closeContext.check();
});
for(const variant of ['late-lock','lost-ack'])test(`PUBLIC original receipt ${variant} after publish keeps same evidence and never rereads`,async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();
 let receiptReads=0,replaces=0;const send=f.sender.provider.send.bind(f.sender.provider);f.sender.provider.send=async(method,params)=>{if(method==='eth_getTransactionReceipt')receiptReads++;return send(method,params)};
 const originalReplace=f.store.filePolicy.replace.bind(f.store.filePolicy),cause=Error('PUBLIC receipt ACK lost');f.store.filePolicy.replace=async(...args)=>{replaces++;await originalReplace(...args);if(variant==='late-lock')f.life.lock();else throw cause;};
 const generation=f.life.status().revision,current=()=>{const status=f.life.status();if(status.account!==account||status.revision!==generation)throw Object.assign(Error('PUBLIC account changed'),{code:'PUBLIC_ACCOUNT_CHANGED'});};
 let first;await assert.rejects(f.sender.submissions.check(f.state.hash,account,current),e=>{first=e;return variant==='late-lock'?e.code==='PUBLIC_ACCOUNT_CHANGED':e.data?.code==='TRANSACTION_JOURNAL_WRITE_FAILED'&&e.cause===cause;});
 assert.equal((await f.store.snapshot()).length,0);assert.equal((await f.store.resolutions()).length,1);assert.throws(()=>f.sender.submissions.assertSafeToClose(),e=>e.data?.code==='TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'&&e.cause===first);f.store.filePolicy.replace=originalReplace;
 if(variant==='late-lock')await f.life.unlock();const restored=f.life.status().revision,result=await f.sender.submissions.check(f.state.hash,account,()=>{if(f.life.status().revision!==restored)throw Error('PUBLIC changed')});
 assert.equal(result.confirmed,true);assert.equal(result.consensusFinality,false);assert.equal(receiptReads,1);assert.equal(replaces,1);assert.equal(f.state.raw.length,1);assert.doesNotThrow(()=>f.sender.submissions.assertSafeToClose());
});
test('PUBLIC actual Main status handler binds original account generation through receipt recovery',async t=>{
 const {runInNewContext}=await import('node:vm'),source=await fs.readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=source.indexOf('handleWalletIPC("wallet:transaction-status"'),end=source.indexOf('handleWalletIPC("wallet:save-transaction-original"',start);assert.ok(start>=0&&end>start);
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();let reads=0;const entered=gate(),release=gate(),send=f.sender.provider.send.bind(f.sender.provider);
 f.sender.provider.send=async(method,params)=>{if(method==='eth_getTransactionReceipt'){reads++;entered.resolve();await release.promise;}return send(method,params)};
 const handlers=new Map(),context={handleWalletIPC:(name,fn)=>handlers.set(name,fn),safeIPC:fn=>fn(),keyAccess:f.life,walletAuthority:{accountStatus:async()=>({account}),transactionSender:f.sender}};runInNewContext(source.slice(start,end),context);
 const handler=handlers.get('wallet:transaction-status'),pending=handler({},f.state.hash);await entered.promise;f.life.lock();release.resolve();await assert.rejects(pending,e=>e.data?.code==='ACCOUNT_CHANGED');assert.equal((await f.store.snapshot()).length,1);assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));
 await f.life.unlock();const recovered=await handler({},f.state.hash);assert.equal(recovered.confirmed,true);assert.equal(recovered.consensusFinality,false);assert.equal(reads,1);assert.equal(f.state.raw.length,1);assert.doesNotThrow(()=>f.sender.submissions.assertSafeToClose());
});
test('PUBLIC Main history rejects a stale original journal read across account and lock generations',async t=>{
 const {runInNewContext}=await import('node:vm'),source=await fs.readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),start=source.indexOf('handleWalletIPC("wallet:transaction-history"'),end=source.indexOf('handleWalletIPC("wallet:transaction-status"',start);assert.ok(start>=0&&end>start);
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();await f.sender.submissions.check(f.state.hash,account);
 const handlers=new Map(),context={handleWalletIPC:(name,fn)=>handlers.set(name,fn),safeIPC:fn=>fn(),keyAccess:f.life,walletAuthority:{accountStatus:async()=>({account:f.life.status().account}),transactionSender:f.sender}};runInNewContext(source.slice(start,end),context);const handler=handlers.get('wallet:transaction-history');
 const before=await fs.readFile(f.filePath,'utf8'),original=f.store.resolutions.bind(f.store);
 for(const change of ['account-roundtrip','lock-unlock','cancel-operations']){
  const entered=gate(),release=gate();f.store.resolutions=async()=>{entered.resolve();await release.promise;return original()};const pending=handler({},null);await entered.promise;
  if(change==='account-roundtrip'){f.life.setAccount(recipient);f.life.setAccount(account);await f.life.unlock();}else if(change==='lock-unlock'){f.life.lock();await f.life.unlock();}else f.life.cancelOperations();
  release.resolve();await assert.rejects(pending,e=>e.data?.code==='ACCOUNT_CHANGED');
 }
 f.store.resolutions=original;const page=await handler({},null);assert.equal(page.records.length,1);assert.equal(page.records[0].hash,f.state.hash);assert.equal(page.records[0].consensusFinality,false);f.life.lock();assert.equal((await handler({},null)).records.length,1);assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal(f.state.raw.length,1);
});
test('PUBLIC network failure remains first cause if account changes before reply',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));const entered=gate(),release=gate(),cause=Error('PUBLIC network first'),send=f.sender.provider.send.bind(f.sender.provider),generation=f.life.status().revision;
 f.sender.provider.send=async(method,params)=>{if(method==='eth_getTransactionReceipt'){entered.resolve();await release.promise;throw cause;}return send(method,params)};const current=()=>{if(f.life.status().revision!==generation)throw Error('PUBLIC later account change')};const pending=f.sender.submissions.check(f.state.hash,account,current);await entered.promise;f.life.lock();release.resolve();await assert.rejects(pending,e=>e===cause);assert.equal((await f.store.snapshot()).length,1);assert.equal(f.state.raw.length,1);assert.doesNotThrow(()=>f.sender.submissions.assertSafeToClose());
});
test('PUBLIC account switch cannot publish a late receipt to the wrong account',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();const entered=gate(),release=gate(),send=f.sender.provider.send.bind(f.sender.provider),generation=f.life.status().revision;let reads=0;
 f.sender.provider.send=async(method,params)=>{if(method==='eth_getTransactionReceipt'){reads++;entered.resolve();await release.promise;}return send(method,params)};const current=()=>{const state=f.life.status();if(state.account!==account||state.revision!==generation)throw Object.assign(Error('PUBLIC changed account'),{code:'PUBLIC_ACCOUNT_CHANGED'});};const pending=f.sender.submissions.check(f.state.hash,account,current);await entered.promise;f.life.setAccount(recipient);release.resolve();await assert.rejects(pending,{code:'PUBLIC_ACCOUNT_CHANGED'});assert.equal((await f.store.snapshot())[0].account,account);assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));
 f.life.setAccount(account);await f.life.unlock();const next=f.life.status().revision,result=await f.sender.submissions.check(f.state.hash,account,()=>{if(f.life.status().revision!==next||f.life.status().account!==account)throw Error('PUBLIC changed')});assert.equal(result.account,account);assert.equal(reads,1);assert.equal(f.state.raw.length,1);assert.equal((await f.store.resolutions())[0].intent.account,account);
});
test('PUBLIC cold original receipt after lost save ACK reopens same local history offline without sending',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();
 const replace=f.store.filePolicy.replace.bind(f.store.filePolicy),cause=Error('PUBLIC result ACK lost');f.store.filePolicy.replace=async(...args)=>{await replace(...args);throw cause};await assert.rejects(f.sender.submissions.check(f.state.hash,account),e=>e.data?.code==='TRANSACTION_JOURNAL_WRITE_FAILED'&&e.cause===cause);assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));
 f.store.filePolicy.replace=replace;const other=new Wallet('0x'+'2'.padStart(64,'0')),otherRaw=await other.signTransaction({type:0,chainId:6423,nonce:0,gasPrice:BigInt(MODEL.gasPrice),gasLimit:BigInt(MODEL.gas),to:recipient,value:W}),otherTx=Transaction.from(otherRaw);
 await f.store.add({account:other.address.toLowerCase(),chainId:'0x1917',nonce:'0x0',hash:otherTx.hash,to:recipient,value:toQuantity(W),capabilities:parseFeeModel(MODEL),raw:otherRaw,origin:CANONICAL_RPC_URL});
 const before=await fs.readFile(f.filePath,'utf8'),cold=f.restart();let calls=0;cold.provider.send=async()=>{calls++;throw Error('PUBLIC offline')};const result=await cold.submissions.check(f.state.hash,account);
 assert.equal(result.confirmed,true);assert.equal(result.confirmationScope,'local-snapshot');assert.equal(result.consensusFinality,false);assert.equal(result.canRetryExact,false);assert.equal(result.hash,f.state.hash);assert.equal(calls,0);assert.equal(f.state.raw.length,1);assert.equal(f.state.signs,1);assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal((await f.store.snapshot())[0].hash,otherTx.hash);
 f.sender.provider.send=async()=>{throw Error('PUBLIC offline')};const same=await f.sender.submissions.check(f.state.hash,account);assert.equal(same.hash,result.hash);assert.doesNotThrow(()=>f.sender.submissions.assertSafeToClose());assert.equal(await fs.readFile(f.filePath,'utf8'),before);
});
test('PUBLIC cold original receipt rejects tampered history and another account without network',async t=>{
 for(const variant of ['receipt','intent','other-account']){
  const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();await f.sender.submissions.check(f.state.hash,account);
  if(variant!=='other-account'){const file=JSON.parse(await fs.readFile(f.filePath,'utf8'));if(variant==='receipt')file.resolutions[0].receipt.ynxFeeWei='0x1';else file.resolutions[0].intent.to='0x'+'33'.repeat(20);await fs.writeFile(f.filePath,JSON.stringify(file));}
  const before=await fs.readFile(f.filePath,'utf8'),cold=f.restart();let requests=0;cold.provider.send=async()=>{requests++;throw Error('PUBLIC unexpected network')};await assert.rejects(cold.submissions.check(f.state.hash,variant==='other-account'?recipient:account));assert.equal(requests,0);assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal(f.state.raw.length,1);
 }
});
test('PUBLIC original local receipt does not return after account changes during cold history read',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();await f.sender.submissions.check(f.state.hash,account);
 const cold=f.restart(),entered=gate(),release=gate(),read=cold.submissions.intentStore.resolutions.bind(cold.submissions.intentStore),generation=f.life.status().revision;let requests=0;cold.provider.send=async()=>{requests++;throw Error('PUBLIC unexpected network')};cold.submissions.intentStore.resolutions=async()=>{entered.resolve();await release.promise;return read()};
 const current=()=>{if(f.life.status().revision!==generation)throw Object.assign(Error('PUBLIC changed'),{code:'PUBLIC_ACCOUNT_CHANGED'})};const pending=cold.submissions.check(f.state.hash,account,current);await entered.promise;f.life.setAccount(recipient);release.resolve();await assert.rejects(pending,{code:'PUBLIC_ACCOUNT_CHANGED'});assert.equal(requests,0);assert.equal((await f.store.resolutions()).length,1);assert.equal(f.state.raw.length,1);
});
test('PUBLIC held original receipt cannot be released against a different saved checkpoint',async t=>{
 const f=await fixture(t,{broadcast:'timeout'}),snapshot=await f.sender.prepare(account,input());await assert.rejects(f.life.run(lease=>f.sender.send(f.signer,snapshot,lease)));f.state.receipt=f.receipt();const replace=f.store.filePolicy.replace.bind(f.store.filePolicy);f.store.filePolicy.replace=async(...args)=>{await replace(...args);throw Error('PUBLIC lost ACK')};await assert.rejects(f.sender.submissions.check(f.state.hash,account));f.store.filePolicy.replace=replace;
 const data=JSON.parse(await fs.readFile(f.filePath,'utf8'));data.resolutions[0].receipt.ynxDurability.snapshotIntegrity='0x'+'ee'.repeat(32);await fs.writeFile(f.filePath,JSON.stringify(data));const before=await fs.readFile(f.filePath,'utf8');let requests=0;f.sender.provider.send=async()=>{requests++;throw Error('PUBLIC unexpected network')};await assert.rejects(f.sender.submissions.check(f.state.hash,account),code('TRANSACTION_RECEIPT_ORIGINAL_CHANGED'));assert.throws(()=>f.sender.submissions.assertSafeToClose(),code('TRANSACTION_RECEIPT_SAVE_UNCONFIRMED'));assert.equal(requests,0);assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal(f.state.raw.length,1);
});
