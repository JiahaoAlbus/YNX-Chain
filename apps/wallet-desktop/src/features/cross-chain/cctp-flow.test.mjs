import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AtomicMultiFile, multiError, validateNetwork } from '../../multichain-config.mjs';
import { CctpFlow, CctpStore, validateCctpStore, installCctpIPC } from './cctp-flow.mjs';
import { CctpHistory } from './cctp-history.mjs';
import { CctpReadonlyRecovery } from './cctp-readonly-recovery.mjs';
import { ROUTE } from './cctp-wire.mjs';

const ACCOUNT = '0x1111111111111111111111111111111111111111';
const RECIPIENT = '0x2222222222222222222222222222222222222222';
const OTHER_ACCOUNT = '0x3333333333333333333333333333333333333333';
const TX = Object.freeze({ approve: `0x${'aa'.repeat(32)}`, burn: `0x${'bb'.repeat(32)}`, mint: `0x${'cc'.repeat(32)}` });
const NONCE = `0x${'dd'.repeat(32)}`;
const INPUT = Object.freeze({ routeId: ROUTE.id, asset: 'USDC', amount: '1', recipient: RECIPIENT, maxProtocolFee: '0.0001', maxSourceGasFeeWei: '1000000000000000', maxDestinationGasFeeWei: '2000000000000000' });
const copy = value => structuredClone(value);
const code = expected => error => error?.code === expected;
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// Controlled protocol observations only. These fixtures do not represent signed
// Circle attestations, real Wallet approvals, RPC receipts or asset movement.
async function harness(t, { allowanceUnits = '0' } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ynx-cctp-flow-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'cross-chain.json');
  const calls = { prepare: [], send: [], check: [], cancel: [], quote: [], attestation: [], destination: [] };
  const current = { context: { account: ACCOUNT, revision: 1, epoch: 0, locked: false }, revision: 5, time: 1800000000000, allowanceUnits, requiredFeeUnits: '75', quoteError: null, sendError: null, sendGate: null, sendEntered: null, proof: null, destination: { state: 'pending', balanceUnits: '1000000', httpStatus: 200 }, hooks: {} };
  const networks = [ROUTE.source, ROUTE.destination].map((chain, index) => validateNetwork({ name: chain.name, chainId: String(chain.chainId), rpcUrl: `https://rpc-${index}.example.org/`, symbol: 'ETH', decimals: 18, genesis: `0x${String(index + 1).repeat(64)}` }));
  current.networks = networks;
  const original = new Map();
  const wallet = {
    async context({ unlocked = false } = {}) {
      await current.hooks.context?.({ unlocked });
      if (unlocked && current.context.locked) throw multiError('MULTICHAIN_LOCKED', 'Locked fixture.');
      return copy(current.context);
    },
    async snapshot() { return { revision: current.revision, networks: copy(current.networks), account: current.context.account }; },
    async assert(context, revision) {
      await current.hooks.assert?.(context, revision);
      if (JSON.stringify(context) !== JSON.stringify(current.context) || revision !== undefined && revision !== current.revision) throw multiError('MULTICHAIN_CONTEXT_CHANGED', 'Fixture context changed.');
    },
    async prepareCctpStep(input) {
      calls.prepare.push(copy(input));
      const review = { id: randomUUID(), intentId: input.intentId, step: input.step, expiresAt: current.time + 120000 };
      original.set(review.id, { ...review, hash: null, state: 'prepared' });
      await current.hooks.prepare?.(input, review);
      return copy(review);
    },
    async send(id, guard) {
      guard.assert();
      calls.send.push(id);
      const operation = original.get(id);
      assert.ok(operation, 'send must use an original review ID');
      Object.assign(operation, { hash: TX[operation.step], state: current.sendError ? 'unknown' : 'submitted' });
      current.sendEntered?.resolve();
      if (current.sendGate) await current.sendGate.promise;
      if (current.sendError) throw current.sendError;
      return { id, state: operation.state, hash: operation.hash };
    },
    async checkCctpStep(input) {
      calls.check.push(copy(input));
      const operation = original.get(input.id);
      assert.ok(operation, 'check must retain the original operation ID');
      return { id: input.id, hash: operation.hash, state: operation.state };
    },
    async cancel(id) { calls.cancel.push(id); return { cancelled: original.delete(id),reason:'review-only' }; },
  };
  const reader = {
    async quote(binding) { calls.quote.push(copy(binding)); await current.hooks.quote?.(binding); if (current.quoteError) throw current.quoteError; return { requiredFeeUnits: current.requiredFeeUnits, allowanceUnits: current.allowanceUnits, sourceBalanceUnits: '1000000', destinationBalanceUnits: '1000000', httpStatus: 200 }; },
    async attestation(binding) { calls.attestation.push(copy(binding)); return copy(current.proof); },
    async destination(binding) { calls.destination.push(copy(binding)); return copy(current.destination); },
  };
  const guard = { account: ACCOUNT, assert() { if (current.context.locked) throw multiError('MULTICHAIN_LOCKED', 'Fixture locked.'); } };
  const store = new CctpStore({ filePath });
  assert.ok(store.file instanceof AtomicMultiFile);
  const createFlow = (nextStore = store) => new CctpFlow({ wallet, reader, store: nextStore, now: () => current.time });
  const flow = createFlow();
  const start = async () => flow.start((await flow.quote(copy(INPUT))).quoteId);
  const confirm = (record, review, activeFlow = flow) => activeFlow.confirmStep({ id: record.id, reviewId: review.id }, guard);
  const included = review => { Object.assign(original.get(review.id), { state: 'included', hash: TX[review.step] }); };
  const proof = () => {
    const bytes=Buffer.alloc(376),word=(offset,value,size=32)=>Buffer.from(BigInt(value).toString(16).padStart(size*2,'0'),'hex').copy(bytes,offset);
    word(0,1,4);word(4,0,4);word(8,6,4);word(12,NONCE);word(44,ROUTE.source.tokenMessenger);word(76,ROUTE.destination.tokenMessenger);word(108,ACCOUNT);word(140,2000,4);word(144,2000,4);word(148,1,4);word(152,ROUTE.source.usdc);word(184,RECIPIENT);word(216,1000000);word(248,ACCOUNT);word(280,100);word(312,75);
    return {sourceTxHash:TX.burn,nonce:NONCE,message:'0x'+bytes.toString('hex'),attestation:`0x${'12'.repeat(65)}`,amountReceived:'999925',feeExecuted:'75'};
  };
  const mintReady = async () => {
    current.allowanceUnits = '1000000';
    const record = await start();
    const burn = await flow.prepareStep(record.id);
    assert.equal(burn.step, 'burn');
    await confirm(record, burn); included(burn); current.proof = proof();
    const ready = await flow.check(record.id);
    assert.equal(ready.state, 'mint-ready');
    return { record: ready, burn };
  };
  return { filePath, calls, current, original, wallet, reader, guard, store, flow, createFlow, start, confirm, included, proof, mintReady };
}

test('readonly recovery views and observes the existing burn without changing original storage or sending',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader});
  const history=await recovery.history();assert.equal(history.writes,false);assert.equal(history.canRetry,false);
  assert.equal(history.records[0].id,record.id);assert.equal(history.records[0].operations[0].id,burn.id);
  const observed=await recovery.observe({id:record.id,operationId:burn.id});
  assert.equal(observed.observation.state,'proof-observed');assert.equal(observed.transactionHash,TX.burn);
  assert.equal(observed.journalBinding,'unavailable');
  assert.equal(observed.independentFinality,false);assert.equal(observed.canRetry,false);assert.equal(observed.writes,false);
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,1);assert.equal(h.calls.prepare.length,1);
  assert.deepEqual(Object.keys(recovery),[]);
});

test('readonly recovery rejects another account, changed original, and replacement inputs',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader});
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id,transactionHash:TX.approve}),{code:'MULTICHAIN_INVALID_INPUT'});
  h.current.context.account=OTHER_ACCOUNT;
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ACCOUNT_CHANGED'});
  h.current.context.account=ACCOUNT;
  const original=h.reader.attestation;
  h.reader.attestation=async input=>{await h.store.update(record.id,record.revision,v=>{v.firstError='CONTROLLED_CHANGE'});return original(input)};
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ORIGINAL_CHANGED'});
  assert.notEqual(await readFile(h.filePath,'utf8'),before,'only the explicitly simulated concurrent owner changed the file');
  assert.equal(h.calls.send.length,1);assert.equal(h.calls.prepare.length,1);
});

test('readonly recovery observes only the original approval receipt without recording a result',async t=>{
  const h=await harness(t),record=await h.start(),review=await h.flow.prepareStep(record.id);await h.confirm(record,review);
  const before=await readFile(h.filePath,'utf8'),observations=[];
  h.reader.network=async(network,route)=>observations.push(['network',network.id,route.chainId]);
  h.reader.receipt=async(network,tx,account,to,data)=>{observations.push(['receipt',network.id,tx,account,to,data]);return {blockHash:`0x${'44'.repeat(32)}`,blockNumber:'0x64',status:'0x0'}};
  const result=await new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader}).observe({id:record.id,operationId:review.id});
  assert.equal(result.observation.state,'receipt-observed');assert.equal(result.observation.receipt.status,0);
  assert.equal(result.observation.receipt.confirmationScope,'rpc-block-inclusion');assert.equal(result.canRetry,false);
  assert.equal(observations[1][2],TX.approve);assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,1);
});

test('readonly recovery observes an UNKNOWN mint with its original hash and proof, without reconciling the journal',async t=>{
  const h=await harness(t),{record}=await h.mintReady(),review=await h.flow.prepareStep(record.id);
  h.current.sendError=multiError('FIXTURE_OFFLINE','Controlled original timeout');await h.confirm(record,review);
  const before=await readFile(h.filePath,'utf8'),calls=h.calls.send.length;
  const entry={id:review.id,account:ACCOUNT,network:record.binding.destinationNetwork,hash:TX.mint,cctp:{version:1,intentId:record.id,step:'mint',binding:record.binding,proof:record.proof}};
  const journal={list:async()=>[structuredClone(entry)]};
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal});
  const result=await recovery.observe({id:record.id,operationId:review.id});
  assert.equal(result.transactionHash,TX.mint);assert.equal(h.calls.destination.at(-1).transactionHash,TX.mint);
  assert.equal(result.journalBinding,'matched');
  assert.equal(h.calls.destination.at(-1).nonce,record.proof.nonce);assert.equal(result.writes,false);
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,calls);
  assert.equal((await h.store.get(record.id)).operations.at(-1).state,'unknown');
  entry.cctp.binding={...entry.cctp.binding,recipient:OTHER_ACCOUNT};
  await assert.rejects(recovery.observe({id:record.id,operationId:review.id}),{code:'CCTP_RECOVERY_ORIGINAL_MISMATCH'});
  entry.cctp.binding=record.binding;
  entry.cctp.proof={...record.proof,nonce:`0x${'11'.repeat(32)}`};
  await assert.rejects(recovery.observe({id:record.id,operationId:review.id}),{code:'CCTP_RECOVERY_ORIGINAL_MISMATCH'});
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,calls);
});

test('readonly recovery refuses a stored hash that differs from the same original journal operation',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const entry={id:burn.id,account:ACCOUNT,network:record.binding.sourceNetwork,hash:TX.approve,cctp:{version:1,intentId:record.id,step:'burn',binding:record.binding,proof:null}};
  const beforeReads=h.calls.attestation.length;
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal:{list:async()=>[structuredClone(entry)]}});
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ORIGINAL_MISMATCH'});
  assert.equal(h.calls.attestation.length,beforeReads);assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery rejects an incorrect ID returned by the original journal lookup',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const conflict={id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',account:ACCOUNT,network:record.binding.sourceNetwork,hash:TX.burn,cctp:{version:1,intentId:record.id,step:'burn',binding:record.binding,proof:null}};
  const beforeReads=h.calls.attestation.length,recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal:{findOriginal:async()=>structuredClone(conflict)}});
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ORIGINAL_MISMATCH'});
  assert.equal(h.calls.attestation.length,beforeReads);assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery detects the same operation ID bound to another original network',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const conflict={id:burn.id,account:ACCOUNT,network:record.binding.destinationNetwork,hash:TX.burn,cctp:{version:1,intentId:record.id,step:'burn',binding:record.binding,proof:null}};
  const journal={list:async()=>[],findOriginal:async()=>structuredClone(conflict)};
  const beforeReads=h.calls.attestation.length,recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal});
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ORIGINAL_MISMATCH'});
  assert.equal(h.calls.attestation.length,beforeReads);assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery detects a journal entry arriving during observation',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8'),entries=[];
  const entry={id:burn.id,account:ACCOUNT,network:record.binding.sourceNetwork,hash:TX.burn,cctp:{version:1,intentId:record.id,step:'burn',binding:record.binding,proof:null}};
  const read=h.reader.attestation;h.reader.attestation=async input=>{entries.push(entry);return read(input)};
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal:{list:async()=>structuredClone(entries)}});
  await assert.rejects(recovery.observe({id:record.id,operationId:burn.id}),{code:'CCTP_RECOVERY_ORIGINAL_CHANGED'});
  assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery keeps a missing journal distinct from an absent operation',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader,journal:{list:async()=>{throw multiError('MULTICHAIN_STORE_MISSING','Keep the original');}}});
  const result=await recovery.observe({id:record.id,operationId:burn.id});
  assert.equal(result.journalBinding,'unavailable');assert.equal(result.canRetry,false);assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery reports storage uncertainty and does not clear the hold',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  h.store.holdUncertain(record.id);
  const recovery=new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader});
  const history=await recovery.history(),observation=await recovery.observe({id:record.id,operationId:burn.id});
  assert.equal(history.absenceIsProof,false);assert.equal(history.records[0].storageUncertain,true);
  assert.equal(observation.storageUncertain,true);assert.equal(h.store.isUncertain(record.id),true);
  assert.equal(await readFile(h.filePath,'utf8'),before);
});

test('readonly recovery refuses account changes during network observation',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8'),original=h.reader.attestation;
  h.reader.attestation=async input=>{const proof=await original(input);h.current.context.account=OTHER_ACCOUNT;return proof};
  await assert.rejects(new CctpReadonlyRecovery({store:h.store,wallet:h.wallet,reader:h.reader}).observe({id:record.id,operationId:burn.id}),{code:'MULTICHAIN_CONTEXT_CHANGED'});
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,1);
});

test('original cross-chain store disappearance cannot be mistaken for fresh history in the same process', async t => {
  const h = await harness(t, {allowanceUnits: '1000000'});
  const original = await h.start(), review = await h.flow.prepareStep(original.id);
  h.current.sendError = multiError('FIXTURE_OFFLINE', 'Original outcome unknown');
  await h.confirm(original, review);
  const saved = await readFile(h.filePath, 'utf8'), held = h.filePath + '.held';
  await rename(h.filePath, held);
  await assert.rejects(h.flow.history(), {code:'CCTP_STORE_MISSING'});
  const quote = await h.flow.quote(copy(INPUT));
  await assert.rejects(h.flow.start(quote.quoteId), {code:'CCTP_STORE_MISSING'});
  assert.equal(await readFile(held, 'utf8'), saved);
  await assert.rejects(readFile(h.filePath, 'utf8'), {code:'ENOENT'});
  assert.deepEqual(h.calls.send, [review.id]);
  await rename(held, h.filePath);
  const [restored] = await h.flow.history();
  assert.equal(restored.id, original.id);
  assert.equal(restored.operations.at(-1).state, 'unknown');
  assert.deepEqual(h.calls.send, [review.id]);
});
test('original observation: release history reads the original UNKNOWN without changing bytes or entering effects',async t=>{
  const h=await harness(t,{allowanceUnits:'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);
  h.current.sendError=multiError('FIXTURE_OFFLINE','Original outcome unknown');await h.confirm(record,review);
  const before=await readFile(h.filePath,'utf8'),history=new CctpHistory({filePath:h.filePath});
  if(!['darwin','linux'].includes(process.platform)){await assert.rejects(history.list(ACCOUNT),{code:'CCTP_STORE_READ_UNSUPPORTED'});assert.equal(await readFile(h.filePath,'utf8'),before);return;}
  const rows=await history.list(ACCOUNT);assert.equal(rows[0].id,record.id);assert.equal(rows[0].operations[0].state,'unknown');
  assert.deepEqual(await history.list(OTHER_ACCOUNT),[]);assert.equal(await history.pendingNetwork(record.binding.sourceNetwork.id),1);
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.deepEqual(h.calls.send,[review.id]);
  for(const method of ['insert','update','quote','start','prepareStep','confirmStep','cancel','check'])assert.equal(typeof history[method],'undefined');
});
test('original observation: packaged recovery queries original burn from the read-only store without writing',async t=>{
  const h=await harness(t),{record,burn}=await h.mintReady(),before=await readFile(h.filePath,'utf8');
  const recovery=new CctpReadonlyRecovery({store:new CctpHistory({filePath:h.filePath}),wallet:h.wallet,reader:h.reader});
  if(!['darwin','linux'].includes(process.platform)){await assert.rejects(recovery.history(),{code:'CCTP_STORE_READ_UNSUPPORTED'});assert.equal(await readFile(h.filePath,'utf8'),before);return;}
  const history=await recovery.history(),result=await recovery.observe({id:record.id,operationId:burn.id});
  assert.equal(history.records[0].id,record.id);assert.equal(history.absenceIsProof,false);assert.equal(result.transactionHash,TX.burn);
  assert.equal(history.records[0].storageUncertain,null);assert.equal(result.storageUncertain,null);
  assert.equal(result.writes,false);assert.equal(result.canRetry,false);assert.equal(result.independentFinality,false);
  assert.equal(await readFile(h.filePath,'utf8'),before);assert.equal(h.calls.send.length,1);
});

for (const phase of ['directory-create', 'file-create', 'file-write', 'file-sync', 'file-close', 'rename', 'directory-sync', undefined]) test(`original cross-chain store write failure at ${phase ?? 'unknown phase'} retains the correct absence boundary`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ynx-cctp-phase-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const store = new CctpStore({filePath:join(directory, 'history.json')});
  const failed = Object.assign(new Error('controlled failure'), {writePhase:phase});
  t.mock.method(AtomicMultiFile.prototype, 'write', async () => {throw failed});
  await assert.rejects(store.file.write({version:1, records:[]}), error => error === failed);
  if (['directory-create','file-create','file-write','file-sync','file-close'].includes(phase)) {
    assert.deepEqual(await store.list(ACCOUNT), []);
  } else {
    await assert.rejects(store.list(ACCOUNT), {code:'CCTP_STORE_MISSING'});
  }
});

test('T-P01-07 lost start acknowledgement restores the original durable quote after cold expiry without a new intent', async t => {
  const h = await harness(t);
  const quote = await h.flow.quote(copy(INPUT));
  // The producer completed, but its returned intent ID did not reach the caller.
  await h.flow.start(quote.quoteId);
  const [original] = await h.store.list(ACCOUNT);
  const before = await readFile(h.filePath, 'utf8');
  h.current.time = quote.expiresAt + 1;
  const cold = h.createFlow(new CctpStore({filePath: h.filePath}));
  cold.id = () => assert.fail('Recovering an original start cannot allocate another intent ID');
  const observed = await cold.start(quote.quoteId);
  assert.deepEqual(observed, original);
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  assert.equal((await h.store.list(ACCOUNT)).length, 1);
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
});

test('T-P01-07 supplied operation ID crosses the existing IPC and cold UNKNOWN only reads the original burn and message', async t => {
  const h = await harness(t, {allowanceUnits: '1000000'});
  const quote = await h.flow.quote(copy(INPUT)), operationId = randomUUID();
  const input = {quoteId: quote.quoteId, operationId};
  const mount = flow => {
    const handlers = new Map();
    installCctpIPC({handle: (name, action) => handlers.set(name, action), safe: action => action(), sensitive: action => action(), flow, getGuard: () => h.guard});
    return (name, value) => handlers.get('wallet:cross-chain-' + name)({}, value);
  };
  h.flow.id = () => assert.fail('A supplied original operation ID must not be replaced');
  const call = mount(h.flow), record = await call('start', input);
  assert.equal(record.id, operationId);
  assert.equal(record.binding.quoteId, quote.quoteId);
  const review = await call('prepare', record.id);
  h.current.sendError = multiError('RPC_TIMEOUT_AFTER_SEND', 'Controlled post-submit disconnect.');
  const uncertain = await call('confirm', {id: record.id, reviewId: review.id});
  const before = await readFile(h.filePath, 'utf8');
  const cold = h.createFlow(new CctpStore({filePath: h.filePath}));
  cold.id = () => assert.fail('Cold recovery cannot allocate a new operation');
  const coldCall = mount(cold), recovered = await coldCall('start', input);
  assert.deepEqual(recovered, uncertain);
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  await assert.rejects(coldCall('prepare', operationId), code('CCTP_CHECK_ORIGINAL'));
  await assert.rejects(coldCall('confirm', {id: operationId, reviewId: review.id}), code('CCTP_CHECK_ORIGINAL'));
  const checked = await coldCall('check', operationId);
  assert.equal(checked.operations[0].id, review.id);
  assert.equal(checked.operations[0].hash, TX.burn);
  h.included(review); h.current.proof = h.proof();
  const ready = await coldCall('check', operationId);
  const claim = await coldCall('start', input);
  assert.equal(claim.id, operationId);
  assert.equal(claim.state, 'mint-ready');
  assert.equal(claim.proof.sourceTxHash, TX.burn);
  assert.equal(claim.proof.nonce, NONCE);
  assert.deepEqual(claim, ready);
  assert.ok(h.calls.check.every(value => value.id === review.id));
  assert.equal(h.calls.prepare.length, 1);
  assert.equal(h.calls.send.length, 1);
  assert.equal((await h.store.list(ACCOUNT)).length, 1);
});

test('T-P01-07 an operation cannot be rebound to another quote or another operation ID', async t => {
  const h = await harness(t), operationId = randomUUID(), quote = await h.flow.quote(copy(INPUT));
  const original = await h.flow.start({quoteId: quote.quoteId, operationId});
  const before = await readFile(h.filePath, 'utf8');
  const replacement = await h.flow.quote({...INPUT, recipient: OTHER_ACCOUNT});
  await assert.rejects(h.flow.start({quoteId: replacement.quoteId, operationId}), code('CCTP_BINDING_CHANGED'));
  await assert.rejects(h.flow.start({quoteId: quote.quoteId, operationId: randomUUID()}), code('CCTP_BINDING_CHANGED'));
  assert.deepEqual(await h.flow.start(quote.quoteId), original);
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  h.current.context.account = OTHER_ACCOUNT;
  const cold = h.createFlow(new CctpStore({filePath: h.filePath}));
  await assert.rejects(cold.start({quoteId: quote.quoteId, operationId}));
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
});

test('T-P01-07 Approval DATA cannot authorize start or replace a protected step review', async t => {
  const h = await harness(t), quote = await h.flow.quote(copy(INPUT)), operationId = randomUUID();
  await assert.rejects(h.flow.start({quoteId: quote.quoteId, operationId, walletApproval: {approved: true}}), code('MULTICHAIN_INVALID_INPUT'));
  await assert.rejects(h.flow.start({quoteId: quote.quoteId}), code('CCTP_INVALID_INPUT'));
  assert.deepEqual(await h.store.list(ACCOUNT), []);
  const record = await h.flow.start({quoteId: quote.quoteId, operationId});
  const before = await readFile(h.filePath, 'utf8');
  await assert.rejects(h.flow.confirmStep({id: operationId, reviewId: randomUUID()}, h.guard), code('CCTP_CHECK_ORIGINAL'));
  await assert.rejects(h.flow.confirmStep({id: operationId, reviewId: randomUUID(), walletApproval: {approved: true}}, h.guard), code('MULTICHAIN_INVALID_INPUT'));
  await assert.rejects(h.store.update(operationId, record.revision, value => {value.id = randomUUID();}), code('CCTP_BINDING_CHANGED'));
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
});

test('T-P01-07 overlapping starts share the original quote reservation', async t => {
  const h = await harness(t), quote = await h.flow.quote(copy(INPUT)), input = {quoteId: quote.quoteId, operationId: randomUUID()};
  const entered = gate(), release = gate(); let held = false;
  h.current.hooks.assert = async () => {if (!held) {held = true; entered.resolve(); await release.promise;}};
  const first = h.flow.start(input);
  await entered.promise;
  try {await assert.rejects(h.flow.start(input), code('CCTP_BUSY'));} finally {release.resolve();}
  const original = await first;
  assert.equal(original.id, input.operationId);
  assert.deepEqual(await h.flow.start(input), original);
  assert.equal((await h.store.list(ACCOUNT)).length, 1);
  assert.equal(h.calls.send.length, 0);
});

test('T-P01-07 lookup errors or an absent cold original cannot create a replacement', async t => {
  const h = await harness(t), quote = await h.flow.quote(copy(INPUT)), input = {quoteId: quote.quoteId, operationId: randomUUID()};
  const originalList = h.store.list.bind(h.store), failure = new Error('Controlled original metadata read failure');
  h.store.list = async () => {throw failure;};
  await assert.rejects(h.flow.start(input), error => error === failure);
  h.store.list = originalList;
  const cold = h.createFlow(new CctpStore({filePath: h.filePath}));
  cold.id = () => assert.fail('An absent cold original cannot be replaced');
  await assert.rejects(cold.start(input), code('CCTP_QUOTE_EXPIRED'));
  assert.deepEqual(await h.store.list(ACCOUNT), []);
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
});

for (const originalState of ['unknown', 'submitted']) test(`original mint ${originalState} remains queryable when destination finalizes before the journal lookup`, async t => {
  const h = await harness(t, {allowanceUnits: '1000000'});
  const {record} = await h.mintReady();
  const mint = await h.flow.prepareStep(record.id);
  await h.confirm(record, mint);
  Object.assign(h.original.get(mint.id), {state: originalState, hash: TX.mint});
  h.current.destination = {state: 'finalized', receipt: {hash: TX.mint, blockHash: `0x${'ef'.repeat(32)}`, blockNumber: '20', status: 1, confirmationScope: 'rpc-finalized-block', finalizedBlockHash: `0x${'fe'.repeat(32)}`, finalizedBlockNumber: '25'}, balanceUnits: '1000000'};
  const cold = h.createFlow(new CctpStore({filePath: h.filePath}));
  const first = await cold.check(record.id);
  assert.equal(first.state, 'mint-pending');
  assert.equal(first.operations.at(-1).state, originalState);
  assert.equal(first.destination.receipt.hash, TX.mint);
  // Older versions could persist completion before Main's original journal
  // observed inclusion. Keep those records recoverable after a cold restart.
  await h.store.update(first.id, first.revision, value => {value.state = 'completed';});
  h.included(mint);
  const final = await h.createFlow(new CctpStore({filePath: h.filePath})).check(record.id);
  assert.equal(final.state, 'completed');
  assert.equal(final.operations.at(-1).state, 'included');
  assert.equal(final.operations.at(-1).id, mint.id);
  assert.equal(final.proof.nonce, NONCE);
  assert.equal(h.calls.send.filter(id => id === mint.id).length, 1);
  assert.deepEqual(h.calls.check.slice(-2).map(call => call.id), [mint.id, mint.id]);
});

test('quote → exact approve → burn → attestation → mint requires a finalized target receipt and survives a new disk reader', async t => {
  const h = await harness(t);
  const quote = await h.flow.quote(copy(INPUT));
  assert.equal(quote.amountUnits, '1000000');
  assert.equal(quote.maxFeeUnits, '100');
  assert.equal(quote.minimumReceivedUnits, '999900');
  assert.equal(quote.slippageBps, 0);
  assert.equal(quote.sourceNetwork.chainId, '0xaa36a7');
  assert.equal(quote.destinationNetwork.chainId, '0x14a34');
  const record = await h.flow.start(quote.quoteId);
  assert.equal(record.state, 'ready');
  assert.equal(h.calls.send.length, 0);
  const approve = await h.flow.prepareStep(record.id);
  assert.equal(approve.step, 'approve');
  assert.equal(h.calls.prepare[0].binding.recipient, RECIPIENT);
  assert.equal(h.calls.prepare[0].binding.maxSourceGasFeeWei, INPUT.maxSourceGasFeeWei);
  const approval = await h.confirm(record, approve);
  assert.equal(approval.state, 'approval-pending');
  assert.equal(approval.operations[0].hash, TX.approve);
  assert.equal((await h.flow.check(record.id)).state, 'approval-pending');
  h.included(approve); h.current.allowanceUnits = '1000000';
  assert.equal((await h.flow.check(record.id)).state, 'burn-ready');
  const burn = await h.flow.prepareStep(record.id);
  assert.equal(burn.step, 'burn');
  await h.confirm(record, burn); h.included(burn);
  assert.equal((await h.flow.check(record.id)).state, 'attestation-pending');
  assert.equal(h.calls.attestation.at(-1).sourceTxHash, TX.burn);
  h.current.proof = h.proof();
  assert.equal((await h.flow.check(record.id)).state, 'mint-ready');
  const restartedStore = new CctpStore({ filePath: h.filePath });
  const restarted = h.createFlow(restartedStore);
  const restored = await restartedStore.get(record.id);
  assert.equal(restored.proof.nonce, NONCE);
  assert.equal(restored.proof.sourceTxHash, TX.burn);
  const mint = await restarted.prepareStep(record.id);
  assert.equal(mint.step, 'mint');
  assert.deepEqual(h.calls.prepare.at(-1).proof, restored.proof);
  await h.confirm(record, mint, restarted); h.included(mint);
  assert.equal((await restarted.check(record.id)).state, 'mint-pending', 'HTTP success plus a sufficient balance is not a destination receipt');
  h.current.destination = { state: 'finalized',receipt:{hash:TX.mint,blockHash:`0x${'ef'.repeat(32)}`,blockNumber:'20',status:1,confirmationScope:'rpc-finalized-block',finalizedBlockHash:`0x${'fe'.repeat(32)}`,finalizedBlockNumber:'25'},balanceUnits:'1000000' };
  const completed = await restarted.check(record.id);
  assert.equal(completed.state, 'completed');
  assert.deepEqual(completed.operations.map(({ step, hash }) => [step, hash]), [['approve', TX.approve], ['burn', TX.burn], ['mint', TX.mint]]);
  assert.equal(h.calls.destination.at(-1).transactionHash, TX.mint);
  assert.equal(h.calls.destination.at(-1).sourceTxHash, TX.burn);
  assert.equal(h.calls.check.at(-1).network.chainId, '0x14a34');
  assert.equal(h.calls.send.length, 3);
  assert.deepEqual((await new CctpStore({ filePath: h.filePath }).get(record.id)).destination, completed.destination);
  assert.equal(JSON.parse(await readFile(h.filePath, 'utf8')).records[0].state, 'completed');
});

test('a source send timeout persists UNKNOWN; restart only checks its original ID and hash, never signs a replacement', async t => {
  const h = await harness(t, { allowanceUnits: '1000000' });
  const record = await h.start();
  const burn = await h.flow.prepareStep(record.id);
  h.current.sendError = multiError('RPC_TIMEOUT_AFTER_SEND', 'Controlled post-submit disconnect.');
  const uncertain = await h.confirm(record, burn);
  assert.equal(uncertain.state, 'burn-pending');
  assert.equal(uncertain.operations[0].state, 'unknown');
  assert.equal(uncertain.firstError, 'RPC_TIMEOUT_AFTER_SEND');
  const restarted = h.createFlow(new CctpStore({ filePath: h.filePath }));
  await assert.rejects(restarted.prepareStep(record.id), code('CCTP_CHECK_ORIGINAL'));
  await assert.rejects(h.confirm(record, burn, restarted), code('CCTP_CHECK_ORIGINAL'));
  const checked = await restarted.check(record.id);
  assert.equal(checked.operations[0].id, burn.id);
  assert.equal(checked.operations[0].hash, TX.burn);
  assert.equal(checked.operations[0].state, 'unknown');
  h.included(burn);
  assert.equal((await restarted.check(record.id)).state, 'attestation-pending');
  assert.equal(h.calls.prepare.length, 1);
  assert.equal(h.calls.send.length, 1);
  assert.ok(h.calls.check.every(value => value.id === burn.id));
  assert.equal((await h.store.get(record.id)).firstError, 'RPC_TIMEOUT_AFTER_SEND');
});

test('overlapping confirm callbacks share one durable dispatch and one original send', async t => {
  const h = await harness(t);
  const record = await h.start();
  const review = await h.flow.prepareStep(record.id);
  h.current.sendEntered = gate(); h.current.sendGate = gate();
  const pending = h.confirm(record, review);
  try {
    await h.current.sendEntered.promise;
    const onDisk = await new CctpStore({ filePath: h.filePath }).get(record.id);
    assert.equal(onDisk.operations[0].state, 'dispatching');
    await assert.rejects(h.confirm(record, review), code('CCTP_BUSY'));
    assert.equal(h.calls.send.length, 1);
  } finally { h.current.sendGate.resolve(); }
  await pending;
  await assert.rejects(h.confirm(record, review), code('CCTP_CHECK_ORIGINAL'));
  assert.equal(h.calls.send.length, 1);
});

test('a failed persistence barrier does not enter send and preserves the original review on disk', async t => {
  const h = await harness(t);
  const record = await h.start();
  const review = await h.flow.prepareStep(record.id);
  const before = await readFile(h.filePath, 'utf8');
  const write = h.store.file.write.bind(h.store.file);
  h.store.file.write = async () => { throw multiError('ENOSPC', 'Controlled write failure.'); };
  await assert.rejects(h.confirm(record, review), code('ENOSPC'));
  assert.equal(h.calls.send.length, 0);
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  await assert.rejects(h.flow.prepareStep(record.id), code('CCTP_PERSISTENCE_UNKNOWN'));
  h.store.file.write = write;
  const restarted = h.createFlow(new CctpStore({ filePath: h.filePath }));
  await assert.rejects(h.confirm(record, review, restarted), code('CCTP_CHECK_ORIGINAL'));
  assert.equal(h.calls.send.length, 0);
});

test('a result-persistence failure after send retains dispatching across restart and checks instead of resubmitting', async t => {
  const h = await harness(t, { allowanceUnits: '1000000' });
  const record = await h.start();
  const review = await h.flow.prepareStep(record.id);
  const write = h.store.file.write.bind(h.store.file);
  h.store.file.write = async value => {
    if (value.records[0].operations[0].state === 'submitted') throw multiError('ENOSPC', 'Controlled result commit failure.');
    return write(value);
  };
  await assert.rejects(h.confirm(record,review),error=>error.code==='CCTP_PERSISTENCE_UNKNOWN'&&error.cause?.code==='ENOSPC');
  assert.equal((await h.store.get(record.id)).operations[0].state,'dispatching');
  assert.equal(h.calls.send.length, 1);
  const restarted = h.createFlow(new CctpStore({ filePath: h.filePath }));
  await assert.rejects(restarted.prepareStep(record.id), code('CCTP_CHECK_ORIGINAL'));
  const checked = await restarted.check(record.id);
  assert.equal(checked.operations[0].id, review.id);
  assert.equal(checked.operations[0].hash, TX.burn);
  assert.equal(checked.operations[0].state, 'submitted');
  assert.equal(h.calls.send.length, 1);
});

test('original post-send failure and failed UNKNOWN persistence preserve both causes without resending', async t => {
  const h=await harness(t,{allowanceUnits:'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);
  h.current.sendError=multiError('FIXTURE_SEND','Controlled original send failure');
  const write=h.store.file.write.bind(h.store.file);
  h.store.file.write=async value=>{if(value.records[0].operations[0].state==='unknown')throw multiError('ENOSPC','Controlled unknown write failure');return write(value)};
  await assert.rejects(h.confirm(record,review),error=>error.code==='CCTP_PERSISTENCE_UNKNOWN'&&error.cause?.code==='FIXTURE_SEND'&&error.cleanupCause?.code==='ENOSPC');
  assert.equal((await h.store.get(record.id)).operations[0].state,'dispatching');
  assert.equal(h.calls.send.length,1);
  const restarted=h.createFlow(new CctpStore({filePath:h.filePath}));
  await assert.rejects(restarted.prepareStep(record.id),code('CCTP_CHECK_ORIGINAL'));
  const checked=await restarted.check(record.id);
  assert.equal(checked.operations[0].id,review.id);assert.equal(checked.operations[0].hash,TX.burn);
  assert.equal(h.calls.send.length,1);
});

for(const kind of ['accessor','nonpublic-code','proxy']) test(`original observation: post-send ${kind} error cannot interrupt UNKNOWN persistence or expose error data`,async t=>{
  const h=await harness(t,{allowanceUnits:'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);let accessed=0;
  if(kind==='accessor')h.current.sendError=Object.defineProperty({},'code',{get(){accessed++;throw Error('controlled getter')}});
  else if(kind==='proxy')h.current.sendError=new Proxy({},{get(){accessed++;throw Error('controlled proxy')},getOwnPropertyDescriptor(){accessed++;throw Error('controlled proxy')}});
  else h.current.sendError={code:'PUBLIC fixture data is not an error code'};
  const result=await h.confirm(record,review);
  assert.equal(result.operations[0].state,'unknown');assert.equal(result.firstError,'CCTP_OUTCOME_UNKNOWN');
  assert.equal((await h.store.get(record.id)).firstError,'CCTP_OUTCOME_UNKNOWN');
  assert.equal(accessed,0);assert.equal(h.calls.send.length,1);
});

test('unsupported YNX routes and assets remain unavailable before a quote or Wallet action', async t => {
  const h = await harness(t);
  assert.deepEqual(h.flow.routes().map(value => [value.id, value.testnet, value.refundSupported]), [[ROUTE.id, true, false]]);
  await assert.rejects(h.flow.quote({ ...INPUT, routeId: 'ynx-base-usdc' }), code('CCTP_UNSUPPORTED_ROUTE'));
  await assert.rejects(h.flow.quote({ ...INPUT, asset: 'YNX' }), code('CCTP_UNSUPPORTED_ROUTE'));
  assert.equal(h.calls.quote.length, 0);
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
});

test('fee caps are enforced at quote and again before preparing the original contract action', async t => {
  const h = await harness(t);
  h.current.requiredFeeUnits = '101';
  await assert.rejects(h.start(), code('CCTP_FEE_LIMIT'));
  assert.equal((await h.store.list(ACCOUNT)).length, 0);
  h.current.requiredFeeUnits = '75';
  const record = await h.start();
  h.current.requiredFeeUnits = '101';
  await assert.rejects(h.flow.prepareStep(record.id), code('CCTP_FEE_LIMIT'));
  assert.equal(h.calls.prepare.length, 0);
  assert.equal((await h.store.get(record.id)).operations.length, 0);
});

test('expired quote and current account/config/lock changes cannot consume an old signing review', async t => {
  const h = await harness(t);
  const quote = await h.flow.quote(copy(INPUT));
  h.current.time = quote.expiresAt;
  await assert.rejects(h.flow.start(quote.quoteId), code('CCTP_QUOTE_EXPIRED'));
  const record = await h.start();
  h.current.context.account = OTHER_ACCOUNT;
  await assert.rejects(h.flow.prepareStep(record.id), code('CCTP_ACCOUNT_CHANGED'));
  h.current.context.account = ACCOUNT;
  const review = await h.flow.prepareStep(record.id);
  for (const mutate of [() => { h.current.revision++; }, () => { h.current.context.epoch++; }, () => { h.current.context.locked = true; }]) {
    const context = copy(h.current.context), revision = h.current.revision;
    mutate();
    await assert.rejects(h.confirm(record, review), error => ['MULTICHAIN_CONTEXT_CHANGED', 'MULTICHAIN_LOCKED'].includes(error.code));
    h.current.context = context; h.current.revision = revision;
  }
  assert.equal(h.calls.send.length, 0);
  assert.equal((await h.store.get(record.id)).operations[0].state, 'review');
});

test('an account switch between ownership lookup and current-context capture is rejected before a new review', async t => {
  const h = await harness(t);
  const record = await h.start();
  h.current.hooks.context = ({ unlocked }) => { if (unlocked) h.current.context.account = OTHER_ACCOUNT; };
  await assert.rejects(h.flow.prepareStep(record.id), error => ['CCTP_ACCOUNT_CHANGED', 'MULTICHAIN_CONTEXT_CHANGED'].includes(error.code));
  assert.equal(h.calls.prepare.length, 0);
  assert.equal((await h.store.get(record.id)).operations.length, 0);
});

test('matching chain IDs cannot authorize a replaced saved network identity', async t => {
  const h = await harness(t);
  const record = await h.start();
  h.current.networks[1] = { ...h.current.networks[1], rpcUrl: 'https://replacement.example.org/' };
  h.current.revision++;
  await assert.rejects(h.flow.prepareStep(record.id), code('CCTP_NETWORK_CHANGED'));
  assert.equal(h.calls.prepare.length, 0);
  assert.equal(h.calls.send.length, 0);
  assert.equal((await h.store.get(record.id)).binding.destinationNetwork.rpcUrl, 'https://rpc-1.example.org/');
});

test('locking after the dispatch barrier but before custody restores only the original unsigned review', async t => {
  const h = await harness(t);
  const record = await h.start();
  const review = await h.flow.prepareStep(record.id);
  const write = h.store.file.write.bind(h.store.file);
  h.store.file.write = async value => {
    await write(value);
    if (value.records[0].operations[0].state === 'dispatching') h.current.context.locked = true;
  };
  await assert.rejects(h.confirm(record, review), code('MULTICHAIN_LOCKED'));
  assert.equal(h.calls.send.length, 0);
  const result=await h.store.get(record.id);
  assert.equal(result.operations[0].state, 'review');
  assert.equal(result.firstError, 'MULTICHAIN_LOCKED');
  h.current.context.locked = false;
  const restarted = h.createFlow(new CctpStore({ filePath: h.filePath }));
  await assert.rejects(restarted.prepareStep(record.id), code('CCTP_CHECK_ORIGINAL'));
  assert.equal((await restarted.check(record.id)).operations[0].state, 'review');
  assert.equal((await restarted.cancel(record.id)).cancelled,true);
  assert.equal(h.calls.check.length,0);
  assert.equal(h.calls.send.length, 0);
});

test('original pre-custody lock with failed restoration preserves dispatching UNKNOWN', async t => {
  const h=await harness(t),record=await h.start(),review=await h.flow.prepareStep(record.id),write=h.store.file.write.bind(h.store.file);
  h.store.file.write=async value=>{
    const operation=value.records[0].operations[0];
    if(operation.state==='review'&&h.current.context.locked)throw multiError('ENOSPC','Controlled rollback failure');
    await write(value);if(operation.state==='dispatching')h.current.context.locked=true;
  };
  await assert.rejects(h.confirm(record,review),error=>error.code==='CCTP_PERSISTENCE_UNKNOWN'&&error.cause?.code==='MULTICHAIN_LOCKED'&&error.cleanupCause?.code==='ENOSPC');
  assert.equal((await h.store.get(record.id)).operations[0].state,'dispatching');
  h.current.context.locked=false;
  await assert.rejects(h.confirm(record,review),code('CCTP_CHECK_ORIGINAL'));
  assert.equal(h.calls.send.length,0);
});

test('original observation: pre-custody accessor error preserves the original unsigned review', async t => {
  const h=await harness(t),record=await h.start(),review=await h.flow.prepareStep(record.id);let guards=0,accessed=0;
  const failure=Object.defineProperty({},'code',{get(){accessed++;throw Error('controlled getter')}});
  h.guard.assert=()=>{if(++guards===3)throw failure};
  await assert.rejects(h.confirm(record,review),error=>error===failure);
  const saved=await h.store.get(record.id);
  assert.equal(saved.operations[0].state,'review');assert.equal(saved.firstError,'CCTP_OUTCOME_UNKNOWN');
  assert.equal(accessed,0);assert.equal(h.calls.send.length,0);
});

test('mint recovery does not demand the already-burned source balance or replay an approve/burn', async t => {
  const h = await harness(t);
  const { record } = await h.mintReady();
  const quoteCount = h.calls.quote.length;
  h.current.quoteError = multiError('SOURCE_BALANCE_EMPTY', 'The confirmed burn consumed the source balance.');
  const restarted = h.createFlow(new CctpStore({ filePath: h.filePath }));
  const mint = await restarted.prepareStep(record.id);
  assert.equal(mint.step, 'mint');
  assert.equal(h.calls.quote.length, quoteCount);
  await h.confirm(record, mint, restarted);
  await assert.rejects(restarted.prepareStep(record.id), code('CCTP_CHECK_ORIGINAL'));
  await assert.rejects(h.confirm(record, mint, restarted), code('CCTP_CHECK_ORIGINAL'));
  assert.deepEqual(h.calls.prepare.map(value => value.step), ['burn', 'mint']);
  assert.equal(h.calls.send.length, 2);
});

test('a changing source transaction hash or an attestation for a different burn cannot advance the transfer', async t => {
  const h = await harness(t, { allowanceUnits: '1000000' });
  const record = await h.start();
  const burn = await h.flow.prepareStep(record.id);
  await h.confirm(record, burn); h.included(burn);
  h.original.get(burn.id).hash = TX.approve;
  await assert.rejects(h.flow.check(record.id), code('CCTP_RESULT_MISMATCH'));
  assert.equal((await h.store.get(record.id)).operations[0].hash, TX.burn);
  h.original.get(burn.id).hash = TX.burn;
  h.current.proof = { ...h.proof(), sourceTxHash: TX.approve };
  await assert.rejects(h.flow.check(record.id), code('CCTP_RESULT_MISMATCH'));
  const saved = await h.store.get(record.id);
  assert.equal(saved.state, 'attestation-pending');
  assert.equal(saved.proof, null);
  assert.equal(h.calls.send.length, 1);
});

for (const storage of ['durable','unconfirmed']) test(`original observation: historical burn receipt with ${storage} UNKNOWN never grants mint readiness`, async t => {
  const h=await harness(t),{record,burn}=await h.mintReady(),oldProof=copy(record.proof),sends=h.calls.send.length,prepares=h.calls.prepare.length,attestations=h.calls.attestation.length;
  const receipt={hash:TX.burn,blockHash:`0x${'ab'.repeat(32)}`,blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'};
  h.wallet.checkCctpStep=async input=>({id:input.id,state:'unknown',hash:TX.burn,receipt:null,...(storage==='durable'?{priorReceiptObservations:[receipt]}:{currentObservationStorage:'unconfirmed',retainedReceiptObservation:receipt})});
  const checked=await h.flow.check(record.id);
  assert.equal(checked.state,'burn-pending');assert.equal(checked.operations.at(-1).state,'unknown');
  assert.equal(checked.operations.at(-1).id,burn.id);assert.equal(checked.operations.at(-1).hash,TX.burn);
  assert.deepEqual(checked.proof,oldProof);assert.equal(h.calls.attestation.length,attestations);
  const cold=h.createFlow(new CctpStore({filePath:h.filePath}));
  await assert.rejects(cold.prepareStep(record.id),code('CCTP_CHECK_ORIGINAL'));
  const again=await cold.check(record.id);assert.equal(again.state,'burn-pending');assert.deepEqual(again.proof,oldProof);
  assert.equal(h.calls.send.length,sends);assert.equal(h.calls.prepare.length,prepares);
});

test('cancel keeps a dispatched source operation query-only, while an unsigned review can be cancelled', async t => {
  const h = await harness(t);
  const record = await h.start();
  const review = await h.flow.prepareStep(record.id);
  const cancelled = await h.flow.cancel(record.id);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.record.state, 'cancelled');
  assert.equal(cancelled.record.operations[0].state, 'cancelled');
  assert.deepEqual(h.calls.cancel, [review.id]);
  const next = await h.start();
  const nextReview = await h.flow.prepareStep(next.id);
  await h.confirm(next, nextReview);
  const refused = await h.flow.cancel(next.id);
  assert.equal(refused.cancelled, false);
  assert.equal(refused.reason, 'query-original');
  assert.equal(h.calls.cancel.length, 1);
  assert.equal(refused.record.operations[0].hash, TX.approve);
});

test('durable history cannot silently change the immutable binding or claim completion with a balance alone', async t => {
  const h = await harness(t);
  const record = await h.start();
  await assert.rejects(h.store.update(record.id, record.revision, value => { value.binding.recipient = OTHER_ACCOUNT; }), code('CCTP_BINDING_CHANGED'));
  assert.equal((await h.store.get(record.id)).binding.recipient, RECIPIENT);
  await assert.rejects(h.store.update(record.id, record.revision, value => { value.state = 'completed'; value.destination = { balanceUnits: '1000000', httpStatus: 200 }; }), code('CCTP_STORE_INVALID'));
  assert.equal((await h.store.get(record.id)).state, 'ready');
  assert.throws(() => validateCctpStore({ version: 1, records: [record, copy(record)] }), code('CCTP_STORE_INVALID'));
});

test('cold unsigned review can be cancelled, but both networks stay reserved until cancellation is durable',async t=>{
  const h=await harness(t),record=await h.start();await h.flow.prepareStep(record.id);
  assert.equal(await h.store.pendingNetwork(record.binding.destinationNetwork.id),1);
  h.original.clear();
  const cold=h.createFlow(new CctpStore({filePath:h.filePath}));
  assert.equal((await cold.cancel(record.id)).cancelled,true);
  assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),0);
  assert.equal(h.calls.send.length,0);
});

test('original observation: lost cancellation write acknowledgement keeps the same account and networks fenced',async t=>{
  const h=await harness(t),record=await h.start();await h.flow.prepareStep(record.id);
  const write=h.store.file.write.bind(h.store.file);
  h.store.file.write=async value=>{await write(value);if(value.records[0].state==='cancelled')throw multiError('FIXTURE_ACK_LOST','Controlled lost acknowledgement');};
  await assert.rejects(h.flow.cancel(record.id),code('FIXTURE_ACK_LOST'));
  assert.equal((await h.store.get(record.id)).state,'cancelled');
  assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),1);
  assert.equal(await h.store.pendingNetwork(record.binding.destinationNetwork.id),1);
  await assert.rejects(h.start(),code('CCTP_UNRESOLVED'));
  h.store.file.write=write;
  const checked=await h.flow.check(record.id);assert.equal(checked.id,record.id);assert.equal(checked.state,'cancelled');
  assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),0);
  assert.equal(h.calls.send.length,0);
});

test('original observation: cancellation write in flight holds the original networks until acknowledged',async t=>{
  const h=await harness(t),record=await h.start();await h.flow.prepareStep(record.id);
  const write=h.store.file.write.bind(h.store.file),entered=gate(),release=gate();
  h.store.file.write=async value=>{await write(value);if(value.records[0].state==='cancelled'){entered.resolve();await release.promise;}};
  const action=h.flow.cancel(record.id);await entered.promise;
  try{
    assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),1);
    assert.equal(await h.store.pendingNetwork(record.binding.destinationNetwork.id),1);
  }finally{release.resolve();}
  assert.equal((await action).cancelled,true);
  assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),0);
  assert.equal(h.calls.send.length,0);
});

test('original observation: new route insert reserves both networks before its first write',async t=>{
  const h=await harness(t),old=await h.start();await h.flow.cancel(old.id);
  const quote=await h.flow.quote(copy(INPUT)),write=h.store.file.write.bind(h.store.file),entered=gate(),release=gate();
  h.store.file.write=async value=>{if(value.records.length===2){entered.resolve();await release.promise;}return write(value);};
  const action=h.flow.start(quote.quoteId);await entered.promise;
  try{
    assert.equal(await h.store.pendingNetwork(old.binding.sourceNetwork.id),1);
    assert.equal(await h.store.pendingNetwork(old.binding.destinationNetwork.id),1);
    await assert.rejects(h.store.insert({...copy(old),id:randomUUID(),state:'ready'}),code('CCTP_UNRESOLVED'));
  }finally{release.resolve();}
  const created=await action;assert.equal(created.state,'ready');assert.equal(h.calls.send.length,0);
});

test('original observation: network check retains an in-flight insert across a stale file read',async t=>{
  const h=await harness(t),old=await h.start();await h.flow.cancel(old.id);
  const stale=await h.store.file.read(),quote=await h.flow.quote(copy(INPUT)),write=h.store.file.write.bind(h.store.file),entered=gate(),release=gate();
  h.store.file.write=async value=>{if(value.records.length===2){entered.resolve();await release.promise;}return write(value);};
  const action=h.flow.start(quote.quoteId);await entered.promise;
  const read=h.store.file.read.bind(h.store.file),reading=gate(),finishRead=gate();
  h.store.file.read=async()=>{reading.resolve();await finishRead.promise;return copy(stale)};
  const checking=h.store.pendingNetwork(old.binding.sourceNetwork.id);await reading.promise;
  release.resolve();await action;finishRead.resolve();
  assert.equal(await checking,1);h.store.file.read=read;
  assert.equal(h.calls.send.length,0);
});

for (const expireAt of ['before-barrier','after-barrier']) test(`original review expiry ${expireAt} never enters Wallet custody`, async t => {
  const h=await harness(t,{allowanceUnits:'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);
  let checks=0;
  h.current.hooks.assert=async (_context,revision)=>{if(revision!==undefined&&++checks===(expireAt==='before-barrier'?1:2))h.current.time=review.expiresAt;};
  await assert.rejects(h.confirm(record,review));
  assert.equal(h.calls.send.length,0);
  const saved=await h.store.get(record.id);
  assert.equal(saved.state,'ready');assert.equal(saved.operations.at(-1).state,'review');
  assert.equal((await h.flow.cancel(record.id)).cancelled,true);
});

test('original review expiry with failed pre-custody restoration remains original UNKNOWN', async t => {
  const h=await harness(t,{allowanceUnits:'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);
  let checks=0,writes=0;const update=h.store.update.bind(h.store);
  h.current.hooks.assert=async (_context,revision)=>{if(revision!==undefined&&++checks===2)h.current.time=review.expiresAt;};
  h.store.update=async (...args)=>{if(++writes===2)throw multiError('FIXTURE_DISK','Controlled restoration failure');return update(...args)};
  await assert.rejects(h.confirm(record,review),error=>error.code==='CCTP_PERSISTENCE_UNKNOWN'&&error.cause?.code==='CCTP_CHECK_ORIGINAL'&&error.cleanupCause?.code==='FIXTURE_DISK');
  assert.equal((await h.store.get(record.id)).operations.at(-1).state,'dispatching');
  await assert.rejects(h.confirm(record,review),code('CCTP_CHECK_ORIGINAL'));
  assert.equal(h.calls.send.length,0);
});

test('reverted mint preserves the burned transfer and network lock for original-claim reconciliation',async t=>{
  const h=await harness(t),{record}=await h.mintReady(),mint=await h.flow.prepareStep(record.id);
  await h.confirm(record,mint);Object.assign(h.original.get(mint.id),{state:'reverted'});
  assert.equal((await h.flow.check(record.id)).state,'failed');
  assert.equal(await h.store.pendingNetwork(record.binding.destinationNetwork.id),1);
  await assert.rejects(h.start(),code('CCTP_UNRESOLVED'));
  const count=h.calls.check.length;await h.flow.check(record.id);assert.equal(h.calls.check.length,count+1);
});

for(const step of ['approve','burn']) test(`original observation: reverted ${step} remains query-only before finality`,async t=>{
  const h=await harness(t,{allowanceUnits:step==='approve'?'0':'1000000'}),record=await h.start(),review=await h.flow.prepareStep(record.id);
  assert.equal(review.step,step);await h.confirm(record,review);Object.assign(h.original.get(review.id),{state:'reverted'});
  const failed=await h.flow.check(record.id);assert.equal(failed.state,'failed');
  assert.equal(await h.store.pendingNetwork(record.binding.sourceNetwork.id),1);
  await assert.rejects(h.start(),code('CCTP_UNRESOLVED'));
  const cold=h.createFlow(new CctpStore({filePath:h.filePath})),before=h.calls.check.length;
  assert.equal((await cold.check(record.id)).operations[0].id,review.id);
  assert.equal(h.calls.check.length,before+1);
  Object.assign(h.original.get(review.id),{state:'unknown'});
  assert.equal((await cold.check(record.id)).operations[0].state,'unknown');
  Object.assign(h.original.get(review.id),{state:'included'});
  const recovered=await cold.check(record.id);assert.equal(recovered.operations[0].state,'included');
  assert.equal(recovered.state,step==='approve'?'burn-ready':'attestation-pending');
  assert.equal(h.calls.send.length,1);
});

for (const failure of ['unavailable','pending','wrong-nonce']) test(`original source proof must refresh before mint review when ${failure}`, async t => {
  const h=await harness(t), {record}=await h.mintReady(), beforePrepare=h.calls.prepare.length, beforeSend=h.calls.send.length;
  const oldProof=copy(record.proof);
  h.reader.attestation=async input=>{
    assert.equal(input.sourceTxHash,TX.burn);
    if(failure==='unavailable')throw multiError('FIXTURE_OFFLINE','Original source unavailable');
    if(failure==='pending')return null;
    return {...copy(oldProof),nonce:`0x${'ee'.repeat(32)}`};
  };
  await assert.rejects(h.flow.prepareStep(record.id));
  const saved=await h.store.get(record.id);
  assert.equal(saved.state,'attestation-pending');
  assert.deepEqual(saved.proof,oldProof);
  assert.equal(h.calls.prepare.length,beforePrepare);
  assert.equal(h.calls.send.length,beforeSend);
});

test('original source proof is refreshed against the original burn before mint review', async t => {
  const h=await harness(t), {record}=await h.mintReady(), order=[];
  const refresh=h.reader.attestation, prepare=h.wallet.prepareCctpStep;
  h.reader.attestation=async input=>{order.push('refresh');assert.equal(input.sourceTxHash,TX.burn);assert.equal((await h.store.get(record.id)).state,'attestation-pending');return refresh(input)};
  h.wallet.prepareCctpStep=async input=>{order.push('prepare');assert.equal(input.proof.nonce,record.proof.nonce);return prepare(input)};
  const review=await h.flow.prepareStep(record.id);
  assert.equal(review.step,'mint');assert.deepEqual(order,['refresh','prepare']);
  assert.equal(h.calls.send.length,1);
});

test('original source proof refresh cannot publish a mint review after account change', async t => {
  const h=await harness(t), {record}=await h.mintReady(), before=h.calls.prepare.length;
  const entered=gate(), release=gate(), refresh=h.reader.attestation;
  h.reader.attestation=async input=>{entered.resolve();await release.promise;return refresh(input)};
  const action=h.flow.prepareStep(record.id);await entered.promise;
  h.current.context.account=OTHER_ACCOUNT;release.resolve();
  await assert.rejects(action,code('MULTICHAIN_CONTEXT_CHANGED'));
  const saved=await h.store.get(record.id);
  assert.equal(saved.state,'attestation-pending');assert.deepEqual(saved.proof,record.proof);
  assert.equal(h.calls.prepare.length,before);assert.equal(h.calls.send.length,1);
});

for (const change of ['pending','unavailable','different-proof']) test(`original source proof changed after mint review: ${change} cannot enter custody`, async t => {
  const h=await harness(t), {record}=await h.mintReady(), review=await h.flow.prepareStep(record.id), sends=h.calls.send.length;
  h.reader.attestation=async input=>{
    assert.equal(input.sourceTxHash,TX.burn);
    if(change==='pending')return null;
    if(change==='unavailable')throw multiError('FIXTURE_OFFLINE','Original source unavailable');
    return {...copy(record.proof),attestation:`0x${'34'.repeat(65)}`};
  };
  await assert.rejects(h.confirm(record,review));
  assert.equal(h.calls.send.length,sends);
  const saved=await h.store.get(record.id);
  assert.equal(saved.operations.at(-1).state,'review');assert.deepEqual(saved.proof,record.proof);
  await assert.rejects(h.confirm(record,review),code('CCTP_CHECK_ORIGINAL'));
  assert.equal((await h.flow.cancel(record.id)).cancelled,true);
  assert.equal(h.calls.send.length,sends);
});

for (const change of ['expired','account']) test(`original source proof confirmation rejects ${change} during refresh`, async t => {
  const h=await harness(t), {record}=await h.mintReady(), review=await h.flow.prepareStep(record.id), sends=h.calls.send.length;
  const entered=gate(), release=gate(), refresh=h.reader.attestation;
  h.reader.attestation=async input=>{entered.resolve();await release.promise;return refresh(input)};
  const action=h.confirm(record,review);await entered.promise;
  if(change==='expired')h.current.time=review.expiresAt;else h.current.context.account=OTHER_ACCOUNT;
  release.resolve();await assert.rejects(action);
  assert.equal(h.calls.send.length,sends);
  const saved=await h.store.get(record.id);assert.equal(saved.operations.at(-1).state,'review');
  assert.deepEqual(saved.proof,record.proof);
});

// Main's local terminal observation is DATA about the original operation. It is
// neither a cross-chain cancellation nor authority to release the original lock.
async function terminalObservationFixture(t, { step = 'burn', knownHash = false, state = 'cancelled', observedHash } = {}) {
  const h = await harness(t, { allowanceUnits: step === 'approve' ? '0' : '1000000' });
  const record = step === 'mint' ? (await h.mintReady()).record : await h.start();
  const review = await h.flow.prepareStep(record.id);
  assert.equal(review.step, step);
  if (!knownHash) h.wallet.send = async (id, guard) => {
    guard.assert(); h.calls.send.push(id);
    throw multiError('ORIGINAL_AUTH_INTERRUPTED', 'Controlled failure before signing.');
  };
  await h.confirm(record, review);
  const network = copy(step === 'mint' ? record.binding.destinationNetwork : record.binding.sourceNetwork);
  const response = {
    id: review.id, account: ACCOUNT, network: copy(network),
    state, hash: observedHash === undefined ? (knownHash ? TX[step] : null) : observedHash,
    receipt: null, cctp: { version: 1, intentId: record.id, step },
  };
  const coldStore = new CctpStore({ filePath: h.filePath }), cold = h.createFlow(coldStore);
  const before = await coldStore.get(record.id), bytes = await readFile(h.filePath, 'utf8');
  const calls = copy(h.calls), reservations = await Promise.all([record.binding.sourceNetwork.id, record.binding.destinationNetwork.id].map(id => coldStore.pendingNetwork(id)));
  let writes = 0;
  for (const method of ['insert', 'update']) {
    const original = coldStore[method].bind(coldStore);
    coldStore[method] = async (...args) => { writes++; return original(...args); };
  }
  h.wallet.checkCctpStep = async input => {
    h.calls.check.push(copy(input));
    await h.current.hooks.check?.();
    return copy(response);
  };
  const unchanged = async () => {
    assert.equal(writes, 0, 'a query-only projection must not attempt any store mutation');
    assert.equal(await readFile(h.filePath, 'utf8'), bytes);
    assert.deepEqual(await coldStore.get(record.id), before);
    assert.deepEqual(await Promise.all([record.binding.sourceNetwork.id, record.binding.destinationNetwork.id].map(id => coldStore.pendingNetwork(id))), reservations);
    for (const name of ['prepare', 'send', 'cancel', 'quote', 'attestation', 'destination']) assert.deepEqual(h.calls[name], calls[name], name + ' must remain untouched');
    for (const input of h.calls.check.slice(calls.check.length)) assert.deepEqual(input, { id: review.id, network, account: ACCOUNT, intentId: record.id, step: review.step });
  };
  return { ...h, cold, coldStore, record, review, response, before, unchanged };
}

for (const scenario of [
  { name: 'unsigned approve cancelled after an auth interruption', step: 'approve' },
  { name: 'signed burn locally cancelled with its known original hash', knownHash: true, state: 'local-cancelled-before-broadcast' },
  { name: 'signed burn hash discovered through the original UNKNOWN lookup', state: 'local-cancelled-before-broadcast', observedHash: TX.burn },
  { name: 'signed mint locally cancelled while the included burn and proof remain', step: 'mint', knownHash: true, state: 'local-cancelled-before-broadcast' },
]) test('original terminal observation projects only query DATA: ' + scenario.name, async t => {
  const h = await terminalObservationFixture(t, scenario);
  const result = await h.cold.check(h.record.id);
  assert.deepEqual(result, {
    ...h.before,
    originalObservation: {
      version: 1, intentId: h.record.id, operationId: h.review.id, step: h.review.step,
      account: ACCOUNT, network: h.response.network, recordedState: h.response.state,
      hash: h.response.hash, view: 'query-only', routeOutcome: 'unknown',
    },
  });
  await h.unchanged();
  assert.deepEqual(await h.cold.history(), [h.before], 'ephemeral DATA must not become durable history');
  await assert.rejects(h.cold.prepareStep(h.record.id), code('CCTP_CHECK_ORIGINAL'));
  await assert.rejects(h.confirm(h.record, h.review, h.cold), code('CCTP_CHECK_ORIGINAL'));
  assert.deepEqual(await h.cold.cancel(h.record.id), { cancelled: false, reason: 'query-original', record: h.before });
  await assert.rejects(h.start(), code('CCTP_UNRESOLVED'));
  // The deliberately attempted new quote above is independent of the original
  // check. Every original reader/write boundary was already checked unchanged.
  assert.equal(h.calls.prepare.length, h.before.operations.length);
  assert.equal(h.calls.send.length, h.before.operations.length);
});

for (const [name, mutate] of [
  ['operation id', r => { r.id = randomUUID(); }],
  ['account', r => { r.account = OTHER_ACCOUNT; }],
  ['network RPC with the same chain id', r => { r.network.rpcUrl = 'https://replacement.example.org/'; }],
  ['network genesis with the same chain id', r => { r.network.genesis = `0x${'ee'.repeat(32)}`; }],
  ['CCTP intent id', r => { r.cctp.intentId = randomUUID(); }],
  ['CCTP step', r => { r.cctp.step = 'mint'; }],
  ['CCTP version', r => { r.cctp.version = 2; }],
  ['known original hash', r => { r.hash = TX.approve; }],
  ['cancelled with a signed hash', r => { r.state = 'cancelled'; }],
  ['local cancellation without its signed hash', r => { r.hash = null; }],
  ['malformed local cancellation hash', r => { r.hash = '0x1234'; }],
  ['missing local cancellation hash', r => { delete r.hash; }],
  ['a local terminal answer claiming a receipt', r => { r.receipt = { hash: r.hash, status: 1 }; }],
]) test('original terminal observation rejects substituted or invalid ' + name, async t => {
  const h = await terminalObservationFixture(t, { knownHash: true, state: 'local-cancelled-before-broadcast' });
  mutate(h.response);
  await assert.rejects(h.cold.check(h.record.id), error => ['CCTP_RESULT_MISMATCH', 'CCTP_RESULT_UNKNOWN'].includes(error?.code));
  await h.unchanged();
});

test('original terminal observation rejects a local signed cancellation with no hash even when UNKNOWN has none', async t => {
  const h = await terminalObservationFixture(t, { state: 'local-cancelled-before-broadcast' });
  assert.equal(h.before.operations.at(-1).hash, null);
  assert.equal(h.response.hash, null);
  await assert.rejects(h.cold.check(h.record.id), error => ['CCTP_RESULT_MISMATCH', 'CCTP_RESULT_UNKNOWN'].includes(error?.code));
  await h.unchanged();
});

for (const [name, strip] of [
  ['legacy id/state/hash only', r => { delete r.account; delete r.network; delete r.cctp; delete r.receipt; }],
  ['missing account', r => { delete r.account; }],
  ['missing network', r => { delete r.network; }],
  ['missing CCTP metadata', r => { delete r.cctp; }],
  ['missing CCTP version', r => { delete r.cctp.version; }],
  ['missing CCTP intent', r => { delete r.cctp.intentId; }],
  ['missing CCTP step', r => { delete r.cctp.step; }],
  ['missing explicit null receipt', r => { delete r.receipt; }],
]) test('original terminal observation keeps RESULT_UNKNOWN for ' + name, async t => {
  const h = await terminalObservationFixture(t);
  strip(h.response);
  await assert.rejects(h.cold.check(h.record.id), code('CCTP_RESULT_UNKNOWN'));
  await h.unchanged();
});

for (const [name, mutate] of [
  ['account', h => { h.current.context.account = OTHER_ACCOUNT; }],
  ['config revision', h => { h.current.revision++; }],
  ['lock', h => { h.current.context.locked = true; }],
]) test('original terminal observation waits for live ' + name + ' verification after Main lookup', async t => {
  const h = await terminalObservationFixture(t), entered = gate(), release = gate();
  h.current.hooks.check = async () => { entered.resolve(); await release.promise; };
  const checking = h.cold.check(h.record.id);
  const rejected = assert.rejects(checking, code('MULTICHAIN_CONTEXT_CHANGED'));
  try { await entered.promise; mutate(h); } finally { release.resolve(); }
  await rejected;
  await h.unchanged();
});

for (const recordedState of ['included', 'reverted']) test('original terminal observation cannot demote a recorded ' + recordedState + ' mint', async t => {
  const h = await terminalObservationFixture(t, { step: 'mint', knownHash: true, state: 'local-cancelled-before-broadcast' });
  // Keep the real earlier included burn/proof, while exercising an old confirmed
  // mint result. A local terminal response must not replace that chain evidence.
  await h.store.update(h.record.id, h.before.revision, r => {
    r.operations.at(-1).state = recordedState;
    r.state = recordedState === 'reverted' ? 'failed' : 'mint-pending';
  });
  const before = await readFile(h.filePath, 'utf8'), original = await h.store.get(h.record.id), calls = copy(h.calls);
  await assert.rejects(h.cold.check(h.record.id), error => ['CCTP_RESULT_MISMATCH', 'CCTP_RESULT_UNKNOWN'].includes(error?.code));
  assert.equal(await readFile(h.filePath, 'utf8'), before);
  assert.deepEqual(await h.store.get(h.record.id), original);
  assert.equal(await h.store.pendingNetwork(h.record.binding.destinationNetwork.id), 1);
  for (const name of ['prepare', 'send', 'cancel', 'quote', 'attestation', 'destination']) assert.deepEqual(h.calls[name], calls[name]);
});
test('PUBLIC original cross-chain same-process aliases retain observed history after disappearance',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const directory=await mkdtemp(join(tmpdir(),'ynx-cctp-alias-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'history.json'),alias=join(directory,'alias');await symlink(directory,alias,'dir');
 const first=new CctpStore({filePath}),second=new CctpStore({filePath:join(alias,'history.json')});await first.file.write({version:1,records:[]});const bytes=await readFile(filePath),held=filePath+'.held';await rename(filePath,held);
 await assert.rejects(first.list(ACCOUNT),{code:'CCTP_STORE_MISSING'});await assert.rejects(second.list(ACCOUNT),{code:'CCTP_STORE_MISSING'});assert.deepEqual(await readFile(held),bytes);
});
test('PUBLIC original cross-chain aliases reject missing during active write but recover after definite pre-rename failure',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const directory=await mkdtemp(join(tmpdir(),'ynx-cctp-active-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'history.json'),alias=join(directory,'alias');await symlink(directory,alias,'dir');
 const first=new CctpStore({filePath}),second=new CctpStore({filePath:join(alias,'history.json')}),entered=gate(),release=gate(),failure=Object.assign(Error('PUBLIC pre-rename failure'),{writePhase:'file-write'});
 t.mock.method(AtomicMultiFile.prototype,'write',async()=>{entered.resolve();await release.promise;throw failure});const write=first.file.write({version:1,records:[]});const rejected=assert.rejects(write,e=>e===failure);await entered.promise;
 try{await assert.rejects(second.list(ACCOUNT),{code:'CCTP_STORE_MISSING'});}finally{release.resolve();}await rejected;assert.deepEqual(await second.list(ACCOUNT),[]);
});
test('PUBLIC original cross-chain alias preserves unknown rename acknowledgement',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const directory=await mkdtemp(join(tmpdir(),'ynx-cctp-ack-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'history.json'),alias=join(directory,'alias');await symlink(directory,alias,'dir');
 const first=new CctpStore({filePath}),second=new CctpStore({filePath:join(alias,'history.json')}),failure=Object.assign(Error('PUBLIC rename acknowledgement unknown'),{writePhase:'rename'});
 t.mock.method(AtomicMultiFile.prototype,'write',async()=>{throw failure});await assert.rejects(first.file.write({version:1,records:[]}),e=>e===failure);await assert.rejects(second.list(ACCOUNT),{code:'CCTP_STORE_MISSING'});
});
test('PUBLIC original cross-chain actual publication followed by lost acknowledgement keeps same bytes and blocks absent alias',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const directory=await mkdtemp(join(tmpdir(),'ynx-cctp-actual-ack-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filePath=join(directory,'history.json'),alias=join(directory,'alias');await symlink(directory,alias,'dir');
 const first=new CctpStore({filePath}),second=new CctpStore({filePath:join(alias,'history.json')}),failure=Object.assign(Error('PUBLIC committed then lost ACK'),{writePhase:'rename'}),realWrite=AtomicMultiFile.prototype.write;let writes=0;
 t.mock.method(AtomicMultiFile.prototype,'write',async function(value){writes++;await realWrite.call(this,value);throw failure;});
 await assert.rejects(first.file.write({version:1,records:[]}),e=>e===failure);const before=await readFile(filePath),held=filePath+'.held';await rename(filePath,held);
 await assert.rejects(second.list(ACCOUNT),{code:'CCTP_STORE_MISSING'});assert.deepEqual(await readFile(held),before);assert.equal(writes,1);
});
test('PUBLIC original cross-chain definite capacity failure does not invent history',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'ynx-cctp-capacity-'));t.after(()=>rm(directory,{recursive:true,force:true}));const store=new CctpStore({filePath:join(directory,'history.json')});
 await assert.rejects(store.file.write({version:1,records:[],padding:'x'.repeat(4_000_001)}),{code:'MULTICHAIN_STORE_FULL'});assert.deepEqual(await store.list(ACCOUNT),[]);
});
